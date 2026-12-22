import { type EntityMetadata, type Field, getBaseMeta, getMetadata, getMetadataForField } from "src/EntityMetadata.ts";
import { getLazyFields } from "src/getProperties.ts";
import type { ReactiveTarget } from "src/reactivity/reactiveHints.ts";

/**
 * Boot-time builder that assigns each cache target a schema-wide slot number and computes the
 * type-level trigger lists installed on trigger fields (`Field.cacheSlots`, `relationCacheSlots`)
 * and entity metadata (`deleteCacheSlots`, `overwriteCacheSlots`).
 */
export class CacheSlots {
  // Maps base meta -> target field/method name -> target slot, so subtypes share one slot for inherited caches.
  readonly #slotsByFamily = new Map<EntityMetadata, Map<string, number>>();

  /**
   * Reverse map from a target slot to the derived `Field` copies in its inheritance family (base + subtypes),
   * used by `install` to expand transitive chains (`#familyFieldsBySlot.length` is the next free slot).
   * Reactive methods and collection views are leaf targets and keep an empty array.
   *
   * I.e. `#familyFieldsBySlot[2]` holds `Publisher.favoriteAuthor`, `SmallPublisher.favoriteAuthor`, and
   * `LargePublisher.favoriteAuthor`; looking up each in `#direct` finds downstream target slots like
   * `Publisher.favoriteAuthorName` (slot 5).
   */
  readonly #familyFieldsBySlot: Field[][] = [];

  /**
   * Maps each trigger `Field` to the target slots it invalidates (direct at first; `install` expands transitive hops).
   *
   * I.e. `Publisher.favoriteAuthor` is slot 2 and watches `{ authors: "books" }` (reversed onto `Author.publisher`
   * and `Book.author`), so `#direct.get(Book.author)` includes 2.
   */
  readonly #direct = new Map<Field, Set<number>>();

  /**
   * Assigns target slots for built-in collections (`o2m`, `m2m`, `m2mEnum`), except `ReactiveManyToMany`
   * whose `cacheSlot` tracks its reactive hint (its frozen `.get` views stay on `registerAnyWrite`).
   *
   * Call before `indexReactiveHint` so collections get the lowest slot numbers; `CacheManager` resets slots
   * in ascending order so `onInvalidate` callbacks that read a collection (i.e. `author.books.get` after a
   * soft delete) don't see a stale frozen array.
   */
  indexCollections(metas: EntityMetadata[]): void {
    for (const meta of metas) {
      for (const field of Object.values(meta.allFields)) {
        if (field.kind !== "o2m" && field.kind !== "m2m" && field.kind !== "m2mEnum") continue;
        if (field.kind === "m2m" && field.derived === "async") continue;

        // Inherited collections share their base field's slot so subtypes don't duplicate entries in `cacheSlots`.
        const owner = getMetadataForField(meta, field.fieldName);
        if (owner !== meta) {
          const slot = this.#slotsByFamily.get(getBaseMeta(meta))?.get(field.fieldName);
          if (slot !== undefined && field.kind !== "o2m") {
            // Join-row writes on a subtype call `invalidateField` on the subtype's own `allFields` entry.
            this.#add(field, slot);
          }
          continue;
        }

        if (field.kind === "o2m" && field.orderBy) {
          const sort = field.otherMetadata().allFields[field.orderBy.field];
          // Custom getters and synchronous derivations lack reactive hints, so Joist cannot tell
          // which edits change the sort order. Reset these collections on every write.
          if (!sort || ("derived" in sort && sort.derived === "sync")) continue;
        }

        // Collection views are leaf targets: `#getOrCreateSlot` leaves `#familyFieldsBySlot[slot]` empty
        // (downstream reactive caches already watch the underlying FK/join-row fields via `indexReactiveHint`).
        const slot = this.#getOrCreateSlot(meta, field.fieldName);
        // When join rows change (i.e. `book.tags.add(tag)` or `publisher.logoColors.add(Color.Red)`),
        // `JoinRows` calls `cacheManager.invalidateField(field)` directly on the `m2m`/`m2mEnum` field itself,
        // so `field.cacheSlots` must include its own `cacheSlot` to reset its frozen array (for `m2mEnum`,
        // there is no other-side entity field at all). `o2m` fields never run `invalidateField`—they watch the
        // inverse FK below.
        if (field.kind !== "o2m") this.#add(field, slot);
        // Enum codes have no related entity whose fields could change the view.
        if (field.kind === "m2mEnum") continue;

        // Watch the inverse relation (FK edits / hard deletes), `deletedAt` (soft deletes), and `orderBy`
        // across `[other, ...other.subTypes]` because `setField` looks up the concrete subtype's `Field` copy.
        const other = field.otherMetadata();
        const filtersDeleted = field.softDeletes !== "include" || (field.kind === "m2m" && field.derived);
        const deletedAt = filtersDeleted && getBaseMeta(other).timestampFields?.deletedAt;
        for (const type of [other, ...other.subTypes]) {
          this.#add(type.allFields[field.otherFieldName], slot);
          if (deletedAt) this.#add(type.allFields[deletedAt], slot);
          if (field.kind === "o2m" && field.orderBy) this.#add(type.allFields[field.orderBy.field], slot);
        }
      }
    }
  }

  /** Assigns a target slot for `meta.name` and records which trigger fields invalidate it. */
  indexReactiveHint(meta: EntityMetadata, name: string, targets: readonly ReactiveTarget[]): void {
    // Subtypes share a slot for the same name (see `#familyFieldsBySlot`).
    const slot = this.#getOrCreateSlot(meta, name);
    const field = meta.allFields[name];
    if (field) this.#familyFieldsBySlot[slot].push(field);

    // Include read-only inputs: they don't trigger flush recalcs, but cached in-memory reads still go stale.
    // Add to every subtype's `allFields` copy because `setField` looks up the concrete entity's `Field`.
    for (const target of targets) {
      const source = getMetadata(target.entity);
      for (const type of [source, ...source.subTypes]) {
        for (const fieldName of target.fields) this.#add(type.allFields[fieldName], slot);
      }
    }
  }

  /** Expands transitive chains across derived targets, then installs trigger lists onto metadata and factories. */
  install(metas: EntityMetadata[]): void {
    for (const [field, slots] of this.#direct) {
      // Expand transitive dependencies across derived fields so a write resets downstream caches
      // even when intermediate fields aren't currently cached in the EM.
      // `for..of` on a JS Set acts as a BFS queue: `slots.add(next)` appends unseen slots to the
      // active iteration (handling arbitrary hops, i.e. 2 -> 5 -> 9) and ignores already-seen
      // slots so cycles terminate.
      for (const slot of slots) {
        for (const familyField of this.#familyFieldsBySlot[slot]) {
          for (const next of this.#direct.get(familyField) ?? []) slots.add(next);
        }
      }
      field.cacheSlots = sorted(slots);
    }

    for (const meta of metas) {
      // Each subtype has its own factories, i.e. SmallPublisher and LargePublisher both get Publisher's slot.
      const names = this.#slotsByFamily.get(getBaseMeta(meta));
      if (names) {
        for (const [name, lazy] of getLazyFields(meta)) {
          const slot = names.get(name);
          if (slot !== undefined) lazy.cacheSlot = slot;
        }
      }

      const overwrite = new Set<number>();
      const deletion = new Set<number>();
      for (const field of Object.values(meta.allFields)) {
        const own = field.cacheSlots ?? [];
        const fk = field.kind === "m2o" || field.kind === "poly";
        // Refresh replaces unread columns without comparing them, so any stored value except the id may change.
        if (fk || field.kind === "primitive" || field.kind === "enum") {
          for (const slot of own) overwrite.add(slot);
        }

        // Inverse relations watch the owning FK (`Author.books` watches `Book.author`); join rows affect both sides.
        // Walk `[other, ...other.subTypes]` because the collection can be heterogeneous: `other` may be a base type
        // like `Publisher`, while subtype-specific caches only live on `SmallPublisher`/`LargePublisher`'s `Field` copy.
        if (field.kind === "o2m" || field.kind === "lo2m" || field.kind === "o2o" || field.kind === "m2m") {
          const other = field.otherMetadata();
          const slots = new Set(own);
          for (const type of [other, ...other.subTypes]) {
            for (const slot of type.allFields[field.otherFieldName]?.cacheSlots ?? []) slots.add(slot);
          }
          field.relationCacheSlots = sorted(slots);
        } else if (fk || field.kind === "m2mEnum") {
          field.relationCacheSlots = own;
        }

        // Deleting an entity hides it from both ends of its relations (i.e. deleting a `PublisherGroup`
        // makes `critic.group.get` return `undefined`, and deleting a `Book` removes it from `author.books.get`).
        // Scalars don't need walking because any cache reading a related scalar also watches the relation to it.
        if (field.relationCacheSlots) {
          for (const slot of field.relationCacheSlots) deletion.add(slot);
        }
      }
      meta.overwriteCacheSlots = sorted(overwrite);
      meta.deleteCacheSlots = sorted(deletion);
    }
  }

  /** Returns the target slot for `name` within `meta`'s inheritance family, allocating one if needed. */
  #getOrCreateSlot(meta: EntityMetadata, name: string): number {
    const base = getBaseMeta(meta);
    let names = this.#slotsByFamily.get(base);
    if (!names) this.#slotsByFamily.set(base, (names = new Map()));
    let slot = names.get(name);
    if (slot === undefined) {
      slot = this.#familyFieldsBySlot.length;
      names.set(name, slot);
      this.#familyFieldsBySlot.push([]);
    }
    return slot;
  }

  /** Records that changes to `trigger` invalidate target `slot`. */
  #add(trigger: Field | undefined, slot: number): void {
    // Skip subtypes that don't declare this field.
    if (!trigger) return;
    let slots = this.#direct.get(trigger);
    if (!slots) this.#direct.set(trigger, (slots = new Set()));
    slots.add(slot);
  }
}

/**
 * Sorts slots ascending so collections (assigned lowest) reset before reactive `onInvalidate` callbacks.
 *
 * Otherwise an `onInvalidate` callback that reads a collection (i.e. `author.books.get` after soft-deleting
 * a book) would see the stale frozen array before the collection resets.
 */
function sorted(slots: Set<number>): number[] {
  return [...slots].sort((a, b) => a - b);
}
