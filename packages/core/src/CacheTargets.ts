import { type EntityMetadata, type Field, getBaseMeta, getMetadata, getMetadataForField } from "src/EntityMetadata.ts";
import { getLazyFields } from "src/getProperties.ts";
import type { ReactiveTarget } from "src/reactivity/reactiveHints.ts";
import { fail } from "src/utils.ts";

/**
 * Reserved target id for version-checked caches that reset on every write.
 *
 * Covers custom and recursive relations, untracked properties (`hasProperty`), and collections with
 * an untrackable `orderBy`.
 *
 * A cache uses this fallback either because Joist cannot know its dependencies (i.e. `hasProperty` or a
 * `CustomReference`), or because we have not yet wired up per-field tracking for it (i.e. recursive collections).
 */
export const ANY_WRITE_TARGET_ID = 0;

// Total number of cache targets installed at boot (slot 0 is `ANY_WRITE_TARGET_ID`).
// `CacheManager` sizes its `#targetVersions` `Uint32Array` from this count.
let cacheTargetCount = 0;

/** Returns the size of `CacheManager`'s version-counter array. */
export function getCacheTargetCount(): number {
  return cacheTargetCount || fail("CacheTargets.install has not been called yet");
}

/**
 * Returns the `cacheTargetId` that `CacheTargets.install` stored on a `Field` or a `LazyRelation`.
 *
 * Throws if a caller reads a cache before `install` runs. Without a target id, writes could never reset that cache.
 */
export function requireCacheTargetId(source: { cacheTargetId?: number }, fieldName: string): number {
  return source.cacheTargetId ?? fail(`Missing cache target id for ${fieldName}`);
}

/**
 * Boot-time builder that assigns each cache target a schema-wide target id and computes the
 * type-level trigger lists installed on trigger fields (`Field.downstreamCacheTargetIds`, `relationCacheTargetIds`)
 * and entity metadata (`deleteCacheTargetIds`, `overwriteCacheTargetIds`).
 */
export class CacheTargets {
  // Maps base meta -> target field/method name -> target id, so subtypes share one id for inherited caches.
  readonly #targetIdsByFamily = new Map<EntityMetadata, Map<string, number>>();

  /**
   * Reverse map from a target id to the derived `Field` copies in its inheritance family (base + subtypes),
   * used by `install` to expand transitive chains (`#familyFieldsByTargetId.length` is the next free id).
   * We reserve slot 0 for `ANY_WRITE_TARGET_ID`. Reactive methods and collection views are leaf targets and
   * keep an empty array.
   *
   * I.e. `#familyFieldsByTargetId[2]` holds `Publisher.favoriteAuthor`, `SmallPublisher.favoriteAuthor`, and
   * `LargePublisher.favoriteAuthor`; looking up each in `#direct` finds downstream cache target ids like
   * `Publisher.favoriteAuthorName` (target id 5).
   */
  readonly #familyFieldsByTargetId: Field[][] = [[]];

  /**
   * Maps each trigger `Field` to the cache target ids it invalidates (direct at first; `install` expands transitive hops).
   *
   * I.e. `Publisher.favoriteAuthor` is target id 2 and watches `{ authors: "books" }` (reversed onto `Author.publisher`
   * and `Book.author`), so `#direct.get(Book.author)` includes 2.
   */
  readonly #direct = new Map<Field, Set<number>>();

  /**
   * Assigns cache target ids for built-in collections (`o2m`, `m2m`, `m2mEnum`) and `ReactiveManyToMany` views.
   *
   * `ReactiveManyToMany` gets a separate `viewCacheTargetId` here while `indexReactiveHint` assigns its
   * recalculation `cacheTargetId`; see `ManyToManyField.viewCacheTargetId`.
   */
  indexCollections(metas: EntityMetadata[]): void {
    for (const meta of metas) {
      for (const field of Object.values(meta.allFields)) {
        if (field.kind !== "o2m" && field.kind !== "m2m" && field.kind !== "m2mEnum") continue;

        const isReactiveM2m = field.kind === "m2m" && field.derived === "async";
        // Inherited collections share their base field's target id so subtypes don't duplicate entries in `downstreamCacheTargetIds`.
        const owner = getMetadataForField(meta, field.fieldName);
        if (owner !== meta) {
          // The base type copies `viewCacheTargetId` to subtypes below, and views don't watch join-row writes.
          if (isReactiveM2m) continue;
          const targetId = this.#targetIdsByFamily.get(getBaseMeta(meta))?.get(field.fieldName);
          if (targetId !== undefined && field.kind !== "o2m") {
            // Join-row writes on a subtype call `invalidateField` on the subtype's own `allFields` entry.
            this.#add(field, targetId);
          }
          continue;
        }

        if (field.kind === "o2m" && field.orderBy) {
          const sort = field.otherMetadata().allFields[field.orderBy.field];
          // Custom getters and synchronous derivations lack reactive hints, so Joist cannot tell
          // which edits change the sort order. Map these collections to `ANY_WRITE_TARGET_ID` so
          // every write invalidates them without adding slot 0 to any trigger list.
          if (!sort || ("derived" in sort && sort.derived === "sync")) {
            this.#namesFor(meta).set(field.fieldName, ANY_WRITE_TARGET_ID);
            continue;
          }
        }

        let targetId: number;
        if (isReactiveM2m) {
          // Allocate outside `#targetIdsByFamily` so `indexReactiveHint` keeps `cacheTargetId` for recalc triggers.
          // The loop below watches the inverse relation (hard deletes) and `deletedAt` (soft deletes).
          targetId = this.#familyFieldsByTargetId.length;
          this.#familyFieldsByTargetId.push([]);
          for (const type of [meta, ...meta.subTypes]) {
            const m2m = type.allFields[field.fieldName];
            if (m2m?.kind === "m2m") m2m.viewCacheTargetId = targetId;
          }
        } else {
          // Collection views are leaf targets: `#getOrCreateTargetId` leaves `#familyFieldsByTargetId[targetId]` empty
          // (downstream reactive caches already watch the underlying FK/join-row fields via `indexReactiveHint`).
          targetId = this.#getOrCreateTargetId(meta, field.fieldName);
          // When join rows change (i.e. `book.tags.add(tag)` or `publisher.logoColors.add(Color.Red)`),
          // `JoinRows` calls `cacheManager.invalidateField(field)` directly on the `m2m`/`m2mEnum` field itself,
          // so `field.downstreamCacheTargetIds` must include its own `cacheTargetId` to reset its frozen array (for `m2mEnum`,
          // there is no other-side entity field at all). `o2m` fields never run `invalidateField`—they watch the
          // inverse FK below.
          if (field.kind !== "o2m") this.#add(field, targetId);
          // Enum codes have no related entity whose fields could change the view.
          if (field.kind === "m2mEnum") continue;
        }

        // Watch the inverse relation (FK edits / hard deletes), `deletedAt` (soft deletes), and `orderBy`
        // across `[other, ...other.subTypes]` because `setField` looks up the concrete subtype's `Field` copy.
        const other = field.otherMetadata();
        const filtersDeleted = field.softDeletes !== "include" || (field.kind === "m2m" && field.derived);
        const deletedAt = filtersDeleted && getBaseMeta(other).timestampFields?.deletedAt;
        for (const type of [other, ...other.subTypes]) {
          this.#add(type.allFields[field.otherFieldName], targetId);
          if (deletedAt) this.#add(type.allFields[deletedAt], targetId);
          if (field.kind === "o2m" && field.orderBy) this.#add(type.allFields[field.orderBy.field], targetId);
        }
      }
    }
  }

  /** Assigns a cache target id for `meta.name` and records which trigger fields invalidate it. */
  indexReactiveHint(meta: EntityMetadata, name: string, triggers: readonly ReactiveTarget[]): void {
    // Subtypes share a target id for the same name (see `#familyFieldsByTargetId`).
    const targetId = this.#getOrCreateTargetId(meta, name);
    const field = meta.allFields[name];
    if (field) this.#familyFieldsByTargetId[targetId].push(field);

    // Include read-only inputs: they don't trigger flush recalcs, but cached in-memory reads still go stale.
    // Add to every subtype's `allFields` copy because `setField` looks up the concrete entity's `Field`.
    for (const trigger of triggers) {
      const source = getMetadata(trigger.entity);
      for (const type of [source, ...source.subTypes]) {
        for (const fieldName of trigger.fields) this.#add(type.allFields[fieldName], targetId);
      }
    }
  }

  /** Stores the target ids and trigger lists, so `CacheManager` knows which caches each write invalidates. */
  install(metas: EntityMetadata[]): void {
    for (const [field, targetIds] of this.#direct) {
      // Expand transitive dependencies across derived fields so a write resets downstream caches
      // even when intermediate fields aren't currently cached in the EM.
      // `for..of` on a JS Set acts as a BFS queue: `targetIds.add(next)` appends unseen ids to the
      // active iteration (handling arbitrary hops, i.e. 2 -> 5 -> 9) and ignores already-seen
      // ids so cycles terminate.
      for (const targetId of targetIds) {
        for (const familyField of this.#familyFieldsByTargetId[targetId]) {
          for (const next of this.#direct.get(familyField) ?? []) targetIds.add(next);
        }
      }
      field.downstreamCacheTargetIds = sorted(targetIds);
    }

    for (const meta of metas) {
      // Each subtype has its own `LazyRelation`s and `allFields` entries, so set the id on each subtype's copy.
      // I.e. SmallPublisher and LargePublisher both get Publisher's target id.
      const names = this.#targetIdsByFamily.get(getBaseMeta(meta));
      if (names) {
        for (const [name, lazy] of getLazyFields(meta)) {
          // Set every target's id, although only reactive properties and methods read it from here;
          // see `LazyRelation.cacheTargetId`.
          const targetId = names.get(name);
          if (targetId !== undefined) lazy.cacheTargetId = targetId;
        }
      }

      const overwrite = new Set<number>();
      const deletion = new Set<number>();
      for (const field of Object.values(meta.allFields)) {
        const targetId = names?.get(field.fieldName);
        if (targetId !== undefined) field.cacheTargetId = targetId;
        const own = field.downstreamCacheTargetIds ?? [];
        const fk = field.kind === "m2o" || field.kind === "poly";
        // Refresh replaces unread columns without comparing them, so any stored value except the id may change.
        if (fk || field.kind === "primitive" || field.kind === "enum") {
          for (const targetId of own) overwrite.add(targetId);
        }

        // Inverse relations watch the owning FK (`Author.books` watches `Book.author`); join rows affect both sides.
        // Walk `[other, ...other.subTypes]` because the collection can be heterogeneous: `other` may be a base type
        // like `Publisher`, while subtype-specific caches only live on `SmallPublisher`/`LargePublisher`'s `Field` copy.
        if (field.kind === "o2m" || field.kind === "lo2m" || field.kind === "o2o" || field.kind === "m2m") {
          const other = field.otherMetadata();
          const targetIds = new Set(own);
          for (const type of [other, ...other.subTypes]) {
            for (const targetId of type.allFields[field.otherFieldName]?.downstreamCacheTargetIds ?? []) {
              targetIds.add(targetId);
            }
          }
          field.relationCacheTargetIds = sorted(targetIds);
        } else if (fk || field.kind === "m2mEnum") {
          field.relationCacheTargetIds = own;
        }

        // Deleting an entity hides it from both ends of its relations (i.e. deleting a `PublisherGroup`
        // makes `critic.group.get` return `undefined`, and deleting a `Book` removes it from `author.books.get`).
        // Scalars don't need walking because any cache reading a related scalar also watches the relation to it.
        if (field.relationCacheTargetIds) {
          for (const targetId of field.relationCacheTargetIds) deletion.add(targetId);
        }
      }
      meta.overwriteCacheTargetIds = sorted(overwrite);
      meta.deleteCacheTargetIds = sorted(deletion);
    }
    cacheTargetCount = this.#familyFieldsByTargetId.length;
  }

  /** Returns the target-id map for `meta`'s inheritance family, creating it if missing. */
  #namesFor(meta: EntityMetadata): Map<string, number> {
    const base = getBaseMeta(meta);
    let names = this.#targetIdsByFamily.get(base);
    if (!names) this.#targetIdsByFamily.set(base, (names = new Map()));
    return names;
  }

  /** Returns the cache target id for `name` within `meta`'s inheritance family, allocating one if needed. */
  #getOrCreateTargetId(meta: EntityMetadata, name: string): number {
    const names = this.#namesFor(meta);
    let targetId = names.get(name);
    if (targetId === undefined) {
      targetId = this.#familyFieldsByTargetId.length;
      names.set(name, targetId);
      this.#familyFieldsByTargetId.push([]);
    }
    return targetId;
  }

  /** Records that changes to `trigger` invalidate `targetId`. */
  #add(trigger: Field | undefined, targetId: number): void {
    // Skip subtypes that don't declare this field.
    if (!trigger) return;
    let targetIds = this.#direct.get(trigger);
    if (!targetIds) this.#direct.set(trigger, (targetIds = new Set()));
    targetIds.add(targetId);
  }
}

/** Returns target ids in ascending order so installed metadata arrays stay deterministic. */
function sorted(targetIds: Set<number>): number[] {
  return [...targetIds].sort((a, b) => a - b);
}
