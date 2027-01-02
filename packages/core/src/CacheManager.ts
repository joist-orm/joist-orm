import { ANY_WRITE_TARGET_ID, getCacheTargetCount } from "src/CacheTargets.ts";
import { type Entity } from "src/Entity.ts";
import { type EntityMetadata, type Field, getMetadata } from "src/EntityMetadata.ts";
import { fail } from "src/utils.ts";

/**
 * Tracks cache invalidations across an EntityManager using per-target version counters.
 *
 * `setField` must invalidate caches synchronously before the next read, when intermediate relations
 * may be unloaded. Unlike `ReactionsManager` (async, **instance-level** at flush), `CacheManager`
 * uses **type-level** target id lists from `CacheTargets`:
 *
 * - `CacheTargets` assigns each **cache target** (derived field/ref/m2m, reactive property/method,
 *   or built-in collection) one schema-wide target id, reserving `ANY_WRITE_TARGET_ID` (0) for
 *   caches whose dependencies cannot be tracked per field.
 * - Each **trigger field** carries `Field.downstreamCacheTargetIds`, listing the target ids to
 *   invalidate when that field changes.
 *
 * Rather than storing every live relation instance in per-target `Set`s, `CacheManager` holds a flat
 * `#targetVersions` counter array. Each write bumps the counters for its affected target ids, and each
 * relation or derived field compares its cached version against `versionOf(targetId)` on the next read
 * (running any `onInvalidate` hook lazily on that read).
 *
 * I.e. `Publisher.foo` has target id 5 and watches `Book.title`, so `Book.title.downstreamCacheTargetIds`
 * includes 5. Changing any book's title increments `#targetVersions[5]` without loading the publisher.
 */
export class CacheManager {
  // Per-target version counters checked by relations and derived fields on read (slot 0 is `ANY_WRITE_TARGET_ID`).
  // Joist allocates this schema-sized array on the first write or invalidation so read-only EntityManagers skip it.
  #targetVersions: Uint32Array | undefined = undefined;
  // Joist increments this counter on every load and mutation (see `loadVersion`).
  #loadVersion = 0;
  // Write-then-read: target ids with an upstream mutation waiting for recalc at `em.flush()` (see `PendingRecalcTargets`).
  // Without this, a stored value read after a mutation (i.e. `newBook(...)` then `a1.numberOfBooks.get` while
  // `a1.books` is unloaded) would stay cached on the stale value until `em.flush()` runs `recalc()`.
  // `recordStaleRead` checks `#pendingRecalc.has(targetId)` to spot stale reads so `onAnyLoad()` bumps their versions earlier.
  // Derived fields also check it via `isPendingRecalc()` to keep their stored value when clean.
  #pendingRecalc: PendingRecalcTargets | undefined = undefined;
  // Target ids for derived fields that returned a stale stored value (plus downstream target ids).
  // `onAnyLoad()` bumps their versions once more data loads (see `recordStaleRead`).
  #staleReadTargetIds: Set<number> | undefined = undefined;

  /** Returns the current invalidation version for `targetId` (throws if `targetId` is out of range). */
  versionOf(targetId: number): number {
    const versions = this.#targetVersions;
    if (versions === undefined) {
      // Before the first write, every valid target is at version 0. We still check bounds
      // (including non-integers and `NaN`) so an out-of-range id or an uninstalled schema fails loudly.
      const count = getCacheTargetCount();
      if (!Number.isInteger(targetId) || targetId < 0 || targetId >= count) {
        fail(`Cache target id ${targetId} out of range (max ${count})`);
      }
      return 0;
    }
    // Typed arrays return `undefined` out of bounds instead of throwing; fail loudly so an EM
    // created before `CacheTargets.install` cannot treat `undefined` as a perpetually valid version.
    return versions[targetId] ?? fail(`Cache target id ${targetId} out of range (max ${versions.length})`);
  }

  /**
   * Returns the current load and mutation counter.
   *
   * Joist increments this counter on every load and mutation. Derived and custom `isLoaded` getters store it
   * when they return `false`, instead of using `#targetVersions`, because `true -> false` and `false -> true`
   * have opposite triggers and lifetimes:
   *
   * - `isLoaded === true` uses target versions (`CacheTargets`): only mutations can make a loaded graph become
   *   unloaded (loading more data can never flip `true -> false`). `true` is also the long-lived steady state—if
   *   1,000 loaded entities are in memory and an unrelated field changes or another entity loads, those 1,000
   *   `true` caches should survive.
   * - `isLoaded === false` uses `loadVersion`: loads flip `false -> true` without calling `setField` (and hydrating an
   *   `Author` doesn't tell us which `m2o` references elsewhere in the schema just became loaded). Because `false`
   *   is transient—mostly needed across a synchronous read/populate wave (like 10k children checking a shared
   *   parent before `await`)—a global integer gives O(1) caching with zero allocations and a single increment per
   *   load or mutation.
   */
  get loadVersion(): number {
    return this.#loadVersion;
  }

  /**
   * Marks `targetId` and downstream targets of `storedField` as stale when a mutation since the last flush
   * might have changed `targetId`. `onAnyLoad()` then bumps their versions once more data loads.
   *
   * Derived fields call this when they fall back to caching their stored value because their `loadHint` is unloaded.
   * Downstream caches that read that stored value can't tell it is stale, so `recordStaleRead` marks
   * `storedField.downstreamCacheTargetIds` as stale too.
   *
   * I.e. `a1` gains a book while `a1.books` is unloaded:
   *
   * - `a1.numberOfBooks.get` caches its stored value, 1, and records `Author.numberOfBooks` as stale.
   * - `a1.commentParentInfo.get` reads that 1 and caches `"books=1"`. It can't tell that `numberOfBooks` is stale,
   *   so `CacheManager.onAnyLoad()` invalidates `commentParentInfo` too via
   *   `Author.numberOfBooks.downstreamCacheTargetIds`.
   *
   * Once `a1.books` loads, both caches see the bumped version on their next read and recalculate with 2 books.
   */
  recordStaleRead(targetId: number, storedField: Field): void {
    if (!this.#pendingRecalc?.has(targetId)) return;
    const stale = (this.#staleReadTargetIds ??= new Set());
    stale.add(targetId);
    if (storedField.downstreamCacheTargetIds) {
      for (const downstream of storedField.downstreamCacheTargetIds) stale.add(downstream);
    }
  }

  /** Returns whether any mutation since the last flush might have changed `targetId` (directly or transitively). */
  isPendingRecalc(targetId: number): boolean {
    return this.#pendingRecalc?.has(targetId) ?? false;
  }

  /**
   * Increments `loadVersion` so `isLoaded` getters re-check cached `false` results, and bumps versions for any stale
   * target ids from `recordStaleRead`.
   *
   * Call this after an entity or relation finishes loading.
   */
  onAnyLoad(): void {
    const stale = this.#staleReadTargetIds;
    if (stale === undefined || stale.size === 0) {
      this.#loadVersion++;
      return;
    }
    // Any-write caches (such as `hasProperty`) may have read a stale field; this also increments `#loadVersion`.
    this.invalidateAnyWrite();
    const versions = this.#getTargetVersions();
    for (const targetId of stale) versions[targetId]++;
    stale.clear();
  }

  /**
   * Clears stale-read tracking, increments `loadVersion`, and invalidates any ORM-managed fields updated during `em.flush()`
   * without calling `setField` (such as driver-assigned `id`s).
   *
   * Call this after `em.flush()` clears `ReactionsManager`. Incrementing `loadVersion` lets cached `false` checks
   * in `isLoaded` and `isLoadedForRecalc` re-evaluate once flush clears pending recalculations.
   *
   * I.e. a no-op flush after creating and deleting a book lets a downstream field see `favoriteBook` as fresh again.
   */
  onFlush(ormManagedChangedFields?: Iterable<Field>): void {
    this.#pendingRecalc?.clear();
    // Flush recalculated every genuinely dirty field, so clear stale reads to avoid spurious resets on false positives.
    this.#staleReadTargetIds?.clear();
    if (ormManagedChangedFields) {
      this.invalidateAnyWrite();
      for (const field of ormManagedChangedFields) {
        if (field.downstreamCacheTargetIds) this.#bumpVersions(field.downstreamCacheTargetIds);
      }
    } else {
      this.#loadVersion++;
    }
  }

  /** Invalidates any-write caches and every cache that depends on the changed field. */
  invalidateField(field: Field): void {
    this.#addPendingRecalc(field.downstreamCacheTargetIds);
    this.invalidateAnyWrite();
    if (field.downstreamCacheTargetIds) this.#bumpVersions(field.downstreamCacheTargetIds);
  }

  /**
   * Batched `invalidateField` for non-`setField` state changes (i.e. `em.assignNewIds` assigning `id`, or
   * `em.flush` assigning `id` and flipping `isNewEntity`).
   *
   * Trackable built-in collections stay cached because assigning an id or saving an entity does not change membership.
   *
   * Reactive targets (`hasReactiveProperty`, `hasReactiveAsyncMethod`, `hasReactiveField`, etc.) are
   * intentionally NOT unconditionally invalidated here: their contract is to only invalidate for fields declared
   * in their reactive hint. Callbacks that read `id`/`idMaybe` must include `"id"` in their hint (so
   * `fields` containing `Entity.id` invalidates them); callbacks that depend on `isNewEntity` should use
   * `hasProperty` instead of `hasReactiveProperty`.
   */
  invalidateFields(fields: Iterable<Field>): void {
    // Trackable built-in collections read their own target version, so `invalidateAnyWrite` invalidates only
    // caches that track `ANY_WRITE_TARGET_ID`.
    this.invalidateAnyWrite();
    for (const field of fields) {
      this.#addPendingRecalc(field.downstreamCacheTargetIds);
      if (field.downstreamCacheTargetIds) this.#bumpVersions(field.downstreamCacheTargetIds);
    }
  }

  /** Invalidates caches affected by deleting an entity of `meta` (hides it from both ends of its relations without `setField`). */
  invalidateDelete(meta: EntityMetadata): void {
    this.#addPendingRecalc(meta.deleteCacheTargetIds);
    this.invalidateAnyWrite();
    this.#bumpVersions(meta.deleteCacheTargetIds!);
  }

  /** Invalidates caches that depend on stored fields after refresh or hydration overwrites rows without calling `setField`. */
  invalidateEntities(metas: Iterable<EntityMetadata>): void {
    this.invalidateAnyWrite();
    for (const meta of metas) {
      this.#addPendingRecalc(meta.overwriteCacheTargetIds);
      this.#bumpVersions(meta.overwriteCacheTargetIds!);
    }
  }

  /** Invalidates caches that depend on a relation when a reload replaces its previously readable data. */
  invalidateForceReload(relation: {
    entity: Entity;
    fieldName: string;
    isLoaded: boolean;
    hasBeenSet?: boolean;
  }): void {
    // Other caches cannot read an unloaded, unset relation, so its first load cannot make them stale.
    // A pending `set()` makes `.get` readable before the database rows load.
    if (!relation.isLoaded && !relation.hasBeenSet) {
      this.#loadVersion++;
      return;
    }
    const meta = getMetadata(relation.entity);
    const targetIds = meta.allFields[relation.fieldName]?.relationCacheTargetIds;
    if (!targetIds) fail(`Unknown relation field ${meta.type}.${relation.fieldName} in invalidateForceReload`);
    this.#addPendingRecalc(targetIds);
    this.invalidateAnyWrite();
    this.#bumpVersions(targetIds);
  }

  /**
   * Updates cache versions after a batch load stores results for `field` in `#loadedRelations`.
   * Invalidates caches that depend on `field` when `hadReload` is true because a reload replaced earlier data.
   */
  onBatchRelationLoad(field: Field, hadReload: boolean): void {
    if (hadReload) {
      this.invalidateRelations([field]);
    } else {
      this.#loadVersion++;
    }
    this.onAnyLoad();
  }

  /** Invalidates caches that depend on imported relations once the entire graph is readable. */
  invalidateRelations(fields: Iterable<Field>): void {
    this.invalidateAnyWrite();
    for (const field of fields) {
      this.#addPendingRecalc(field.relationCacheTargetIds);
      this.#bumpVersions(field.relationCacheTargetIds!);
    }
  }

  /**
   * Increments `loadVersion` and `ANY_WRITE_TARGET_ID` to invalidate cached unloaded checks and caches
   * that check `ANY_WRITE_TARGET_ID` on read (see `ANY_WRITE_TARGET_ID`).
   */
  invalidateAnyWrite(): void {
    this.#loadVersion++;
    this.#getTargetVersions()[ANY_WRITE_TARGET_ID]++;
  }

  /** Returns `#targetVersions`, allocating the array on the first write or invalidation. */
  #getTargetVersions(): Uint32Array {
    return (this.#targetVersions ??= new Uint32Array(getCacheTargetCount()));
  }

  /** Records non-empty `targetIds` in `#pendingRecalc`, allocating the tracker on the first invalidation. */
  #addPendingRecalc(targetIds: readonly number[] | undefined): void {
    if (targetIds !== undefined && targetIds.length > 0) {
      (this.#pendingRecalc ??= new PendingRecalcTargets()).add(targetIds);
    }
  }

  /** Increments version counters for `targetIds`. */
  #bumpVersions(targetIds: readonly number[]): void {
    if (targetIds.length === 0) return;
    const versions = this.#getTargetVersions();
    for (let i = 0; i < targetIds.length; i++) versions[targetIds[i]]++;
  }
}

/**
 * Tracks cache target ids waiting for recalculation after mutations since the last flush, lazily flattened
 * for O(1) lookup (CacheManager's type-level, transitive counterpart to `ReactionsManager.dirtyFields`).
 *
 * Normally `em.flush()` would eventually recalculate these targets and invalidate their caches via `setField`.
 * Tracking them here lets `recordStaleRead` spot when a derived field caches a stale stored value before `em.flush()`.
 * `onAnyLoad()` can then invalidate that cache as soon as its missing data loads, instead of waiting for `em.flush()`.
 *
 * On the hot write path (`setField`), `add` stores the precomputed `Field.downstreamCacheTargetIds` array
 * reference directly in `#lists` without iterating it. Repeated writes to the same field skip immediately
 * via `#lists.has(targetIds)`.
 *
 * Only when a derived field falls back to caching a stored value before `em.flush()` does `has` flatten
 * `#lists` into `#ids` so repeated checks stay O(1). Later `add` calls update `#ids` incrementally instead
 * of re-flattening.
 */
class PendingRecalcTargets {
  // Precomputed target-id arrays already recorded since the last flush (dedupes repeated writes by reference).
  #lists = new Set<readonly number[]>();
  // Lazily flattened union of `#lists`, created on the first `has` check after a mutation.
  #ids: Set<number> | undefined;

  /** Records a precomputed target-id list as pending recalc without iterating it unless `#ids` is already materialized. */
  add(targetIds: readonly number[]): void {
    if (this.#lists.has(targetIds)) return;
    this.#lists.add(targetIds);
    if (this.#ids) {
      for (const id of targetIds) this.#ids.add(id);
    }
  }

  /** Returns whether any mutation since the last flush left `targetId` pending recalc (directly or transitively). */
  has(targetId: number): boolean {
    if (!this.#lists.size) return false;
    if (!this.#ids) {
      const ids = new Set<number>();
      for (const list of this.#lists) {
        for (const id of list) ids.add(id);
      }
      this.#ids = ids;
    }
    return this.#ids.has(targetId);
  }

  /** Resets all pending-recalc state after `em.flush()` recalculates every dirty field. */
  clear(): void {
    this.#lists.clear();
    this.#ids = undefined;
  }
}
