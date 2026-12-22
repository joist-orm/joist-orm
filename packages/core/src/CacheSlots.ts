import { type EntityMetadata, type Field, getBaseMeta, getMetadata } from "src/EntityMetadata.ts";
import { getLazyFields } from "src/getProperties.ts";
import type { ReactiveTarget } from "src/reactivity/reactiveHints.ts";

/** Compiles reactive hints into type-level invalidation lists once, during metadata configuration. */
export class CacheSlots {
  // Maps base meta -> field/method name -> schema-wide slot, so subtypes share a slot for inherited caches.
  readonly #slotsByFamily = new Map<EntityMetadata, Map<string, number>>();

  /**
   * Maps each slot back to the `Field` copies in its inheritance family (base + subtypes), so `install`
   * can follow transitive dependencies (`#familyFieldsBySlot.length` is the next free slot). Reactive
   * methods have no `Field` and keep an empty array.
   *
   * I.e. `#familyFieldsBySlot[2]` holds `Publisher.favoriteAuthor`, `SmallPublisher.favoriteAuthor`, and
   * `LargePublisher.favoriteAuthor`; looking up each in `#direct` finds downstream caches like
   * `Publisher.favoriteAuthorName` (slot 5).
   */
  readonly #familyFieldsBySlot: Field[][] = [];

  /**
   * Maps each input `Field` to the slots it invalidates (direct at first; `install` adds transitive ones).
   *
   * I.e. if `Publisher.favoriteAuthor` is slot 2 and watches books, `#direct.get(Book.author)` includes 2.
   */
  readonly #direct = new Map<Field, Set<number>>();

  /** Records at boot which input fields can invalidate the named cache. */
  indexReactiveHint(meta: EntityMetadata, name: string, targets: readonly ReactiveTarget[]): void {
    const base = getBaseMeta(meta);
    let names = this.#slotsByFamily.get(base);
    if (!names) this.#slotsByFamily.set(base, (names = new Map()));
    // Subtypes share a slot for the same name (see `#familyFieldsBySlot`).
    const slot = names.get(name) ?? this.#familyFieldsBySlot.length;
    names.set(name, slot);
    const familyFields = (this.#familyFieldsBySlot[slot] ??= []);
    const field = meta.allFields[name];
    if (field) familyFields.push(field);

    // Include read-only inputs: they don't trigger flush recalcs, but cached in-memory reads still go stale.
    // Add to every subtype's `allFields` copy because `setField` looks up the concrete entity's `Field`.
    for (const target of targets) {
      const source = getMetadata(target.entity);
      for (const type of [source, ...source.subTypes]) {
        for (const fieldName of target.fields) this.#add(type.allFields[fieldName], slot);
      }
    }
  }

  /** Resolves transitive chains after all hints are indexed, then installs slot lists onto metadata and factories. */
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
      field.cacheSlots = [...slots];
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
        // Deletes only need relation fields: a cache that reads a related scalar also watches the relation.
        if (fk || field.kind === "primitive" || field.kind === "enum") {
          for (const slot of own) overwrite.add(slot);
        }
        if (fk || field.kind === "m2m" || field.kind === "m2mEnum") {
          for (const slot of own) deletion.add(slot);
        }

        // Inverse relations watch the owning FK (`Author.books` watches `Book.author`); join rows affect both sides.
        // Walk `[other, ...other.subTypes]` because the collection can be heterogeneous: `other` may be a base type
        // like `Publisher`, while subtype-specific caches only live on `SmallPublisher`/`LargePublisher`'s `Field` copy.
        if (field.kind === "o2m" || field.kind === "o2o" || field.kind === "m2m") {
          const other = field.otherMetadata();
          const slots = new Set(own);
          for (const type of [other, ...other.subTypes]) {
            for (const slot of type.allFields[field.otherFieldName]?.cacheSlots ?? []) slots.add(slot);
          }
          field.relationCacheSlots = [...slots];
        } else if (fk || field.kind === "m2mEnum") {
          field.relationCacheSlots = own;
        }
      }
      meta.overwriteCacheSlots = [...overwrite];
      meta.deleteCacheSlots = [...deletion];
    }
  }

  /** Records that changes to `input` invalidate `slot`. */
  #add(input: Field | undefined, slot: number): void {
    // Skip subtypes that don't declare this field.
    if (!input) return;
    let slots = this.#direct.get(input);
    if (!slots) this.#direct.set(input, (slots = new Set()));
    slots.add(slot);
  }
}
