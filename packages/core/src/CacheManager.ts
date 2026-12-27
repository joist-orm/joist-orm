import { type Entity } from "src/Entity.ts";
import { type EntityMetadata, type Field, getMetadata } from "src/EntityMetadata.ts";
import { fail } from "src/utils.ts";

/** A relation or property that caches state in memory (e.g. an `isLoaded` flag or a frozen `.get` array). */
export interface Cacheable {
  resetCache(): void;
}

/**
 * A `Cacheable` target with a schema-wide `cacheTargetId`, so `CacheManager` resets it only when a
 * trigger field that invalidates that target id changes.
 */
export interface ReactiveCacheable extends Cacheable {
  fieldName: string;
  /**
   * This target's id in `CacheManager.#cachesByTargetId` (not a trigger list).
   *
   * Set by `LazyRelation.create` from `CacheTargets`; optional because `getProperties` creates fake
   * instances before boot finishes and collections with untrackable `orderBy` lack a target id.
   */
  cacheTargetId?: number;
}

/**
 * Invalidates in-memory caches across an EntityManager.
 *
 * `setField` must invalidate caches synchronously before the next read, when intermediate relations
 * may be unloaded. Unlike `ReactionsManager` (async, **instance-level** at flush), `CacheManager`
 * uses **type-level** target id lists precomputed by `CacheTargets` at boot:
 *
 * - Each **cache target** (derived field/ref/m2m, reactive property/method, or built-in collection)
 *   is assigned one schema-wide target id and registers its live instances in `#cachesByTargetId[targetId]`.
 * - Each **trigger field** carries `Field.downstreamCacheTargetIds`: the cache target ids to reset when it changes.
 *
 * I.e. `Publisher.foo` has target id 5 and watches `Book.title`, so `Book.title.downstreamCacheTargetIds` includes 5.
 * Changing any book's title resets every registered `Publisher.foo` in `#cachesByTargetId[5]` without
 * loading the publisher. Caches without trackable dependencies use `registerAnyWrite` instead.
 */
export class CacheManager {
  // Live instances registered per target id; i.e. if `Publisher.foo` is target id 5, `#cachesByTargetId[5]` holds `Set { p1.foo, p2.foo }`.
  #cachesByTargetId: (Set<Cacheable> | undefined)[] = [];
  // Count of non-empty target buckets so writes can skip invalidation in O(1).
  #activeTargets = 0;
  #anyWriteCaches = new Set<Cacheable>();
  // Derived fields that might be stale, but can't recalculate until we load more data.
  // I.e. `a1.numberOfBooks`, after a1 gains a book while `a1.books` is unloaded.
  // We keep each `Field` so that we can also reset the caches that depend on it.
  #missingData = new Map<Cacheable, Field>();

  /**
   * Registers a cache target under its `cacheTargetId` so Joist resets it when a trigger field for that target changes.
   *
   * I.e. `Author.someDerivedField` is target id 10, and we know at boot that changing `Author.firstName`
   * invalidates target id 10, so by calling `register`, `someDerivedField` is telling us that whenever
   * `firstName` changes (or any trigger field that invalidates target id 10), to call its `resetCache` method.
   */
  register(target: ReactiveCacheable): void {
    const targetId = target.cacheTargetId ?? fail(`Missing cache target id for ${target.fieldName}`);
    const set = (this.#cachesByTargetId[targetId] ??= new Set());
    if (!set.size) this.#activeTargets++;
    set.add(target);
  }

  /** Registers `target` to reset on any entity mutation in this EntityManager. */
  registerAnyWrite(target: Cacheable): void {
    this.#anyWriteCaches.add(target);
  }

  /**
   * Registers a derived field that might be stale but can't recalculate yet, so Joist resets it when we load more data.
   *
   * `register` isn't enough, because it resets a cache only when a field changes, and loading data doesn't change any
   * fields.
   *
   * I.e. a1 gains a book, but `a1.books` isn't loaded:
   *
   * - `a1.numberOfBooks.isLoaded` is false, and `.get` returns its stored value, 1. This field registers itself.
   * - `a1.commentParentInfo` reads that 1, so its `isLoaded` is true, but it caches the stale "books=1". It can't tell
   *   that it's stale, so it doesn't register. We reset it because it depends on `numberOfBooks`.
   *
   * After we load `a1.books`, both recalculate with 2 books.
   */
  registerMissingData(target: Cacheable, field: Field): void {
    this.#missingData.set(target, field);
  }

  /**
   * Resets the fields from `registerMissingData`, and the caches that depend on them.
   *
   * We don't track the missing data per field, so call this after any relation or entity loads. If a field is still
   * missing data, it registers again on its next read.
   */
  invalidateMissingData(): void {
    if (!this.#missingData.size) return;
    const missingData = this.#missingData;
    // Swap the map first, because an `onInvalidate` callback might read a field that is still missing data,
    // and that read registers the field again.
    this.#missingData = new Map();
    this.invalidateAnyWrite();
    try {
      resetAll(missingData.keys());
    } finally {
      // Also reset the dependent caches, because they might hold a result from the stale value.
      // I.e. `a1.commentParentInfo` caches "books=1" from `a1.numberOfBooks`.
      this.invalidateFields(new Set(missingData.values()));
    }
  }

  /** Resets any-write caches and every registered cache that depends on the changed field. */
  invalidateField(field: Field): void {
    if (!this.#activeTargets && !this.#anyWriteCaches.size) return;
    // Clear any-write caches first so `onInvalidate` callbacks see fresh collections even if a callback throws.
    this.invalidateAnyWrite();
    if (this.#activeTargets && field.downstreamCacheTargetIds) this.#reset(field.downstreamCacheTargetIds);
  }

  /**
   * Batched `invalidateField` for non-`setField` state changes (i.e. `em.assignNewIds` assigning `id`, or
   * `em.flush` assigning `id` and flipping `isNewEntity`).
   *
   * Built-in collections stay cached because assigning an id or saving an entity doesn't change membership.
   *
   * Reactive targets (`hasReactiveProperty`, `hasReactiveAsyncMethod`, `hasReactiveField`, etc.) are
   * intentionally NOT unconditionally reset here: their contract is to only invalidate for fields declared
   * in their reactive hint. Callbacks that read `id`/`idMaybe` must include `"id"` in their hint (so
   * `fields` containing `Entity.id` resets them); callbacks that depend on `isNewEntity` should use
   * `hasProperty` instead of `hasReactiveProperty`.
   */
  invalidateFields(fields: Iterable<Field>): void {
    // Built-in collections register in `#cachesByTargetId`, so `invalidateAnyWrite` clears `hasProperty`
    // and custom relations without evicting `o2m`/`m2m`/`m2mEnum` arrays.
    this.invalidateAnyWrite();
    if (this.#activeTargets) this.#reset(union(fields, (field) => field.downstreamCacheTargetIds ?? []));
  }

  /** Resets caches affected by deleting an entity of `meta` (hides it from both ends of its relations without `setField`). */
  invalidateDelete(meta: EntityMetadata): void {
    this.invalidateAnyWrite();
    if (this.#activeTargets) this.#reset(meta.deleteCacheTargetIds!);
  }

  /** Resets caches that depend on stored fields after refresh or hydration overwrites rows without calling `setField`. */
  invalidateEntities(metas: Iterable<EntityMetadata>): void {
    this.invalidateAnyWrite();
    if (this.#activeTargets) this.#reset(union(metas, (meta) => meta.overwriteCacheTargetIds!));
  }

  /** Resets caches that depend on a relation when a reload replaces its previously readable data. */
  invalidateForceReload(relation: {
    entity: Entity;
    fieldName: string;
    isLoaded: boolean;
    hasBeenSet?: boolean;
  }): void {
    if (!this.#activeTargets && !this.#anyWriteCaches.size) return;
    // Other caches cannot read an unloaded, unset relation, so its first load cannot make them stale.
    // A pending `set()` makes `.get` readable before the database rows load.
    if (!relation.isLoaded && !relation.hasBeenSet) return;
    this.invalidateAnyWrite();
    if (!this.#activeTargets) return;
    const meta = getMetadata(relation.entity);
    const targetIds = meta.allFields[relation.fieldName]?.relationCacheTargetIds;
    if (!targetIds) fail(`Unknown relation field ${meta.type}.${relation.fieldName} in invalidateForceReload`);
    this.#reset(targetIds);
  }

  /** Resets caches that depend on imported relations once the entire graph is readable. */
  invalidateRelations(fields: Iterable<Field>): void {
    this.invalidateAnyWrite();
    if (this.#activeTargets) this.#reset(union(fields, (field) => field.relationCacheTargetIds!));
  }

  /** Resets all any-write caches (custom relations, untracked properties, and collections with untrackable sort keys). */
  invalidateAnyWrite(): void {
    if (!this.#anyWriteCaches.size) return;
    for (const target of this.#anyWriteCaches) target.resetCache();
    this.#anyWriteCaches.clear();
  }

  /** Resets every affected target before rethrowing the first callback error, so a throw cannot leave later targets stale. */
  #reset(targetIds: Iterable<number>): void {
    let firstFailure: { error: unknown } | undefined;
    for (const targetId of targetIds) {
      const set = this.#cachesByTargetId[targetId];
      if (!set) continue;
      // Detach before callbacks so they can register fresh results under this target id.
      this.#cachesByTargetId[targetId] = undefined;
      this.#activeTargets--;
      try {
        resetAll(set);
      } catch (error) {
        firstFailure ??= { error };
      }
    }
    if (firstFailure) throw firstFailure.error;
  }
}

/** Resets every target before rethrowing the first callback error, so a throw cannot leave later targets stale. */
function resetAll(targets: Iterable<Cacheable>): void {
  let firstFailure: { error: unknown } | undefined;
  for (const target of targets) {
    try {
      target.resetCache();
    } catch (error) {
      firstFailure ??= { error };
    }
  }
  if (firstFailure) throw firstFailure.error;
}

/** Returns each target id once per batch. A second reset would clear fresh results from the first callback. */
function union<T>(items: Iterable<T>, getTargetIds: (item: T) => readonly number[]): number[] {
  const result = new Set<number>();
  for (const item of items) for (const targetId of getTargetIds(item)) result.add(targetId);
  // Restore collection-first order across fields (see CacheTargets).
  return [...result].sort((a, b) => a - b);
}
