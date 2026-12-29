import { ANY_WRITE_TARGET_ID, getCacheTargetCount } from "src/CacheTargets.ts";
import { type Entity } from "src/Entity.ts";
import { type EntityMetadata, type Field, getMetadata } from "src/EntityMetadata.ts";
import { fail } from "src/utils.ts";

// Shared empty fallback for `#invalidateBatch` callbacks so fields without downstream targets don't allocate `[]`.
const emptyTargetIds: readonly number[] = [];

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
   * This registered cache's target id in `CacheManager.#cachesByTargetId` (not a trigger list).
   *
   * `LazyRelation.create` sets this from `CacheTargets`. It stays `undefined` only when `getProperties`
   * creates fake instances before boot finishes.
   */
  cacheTargetId?: number;
}

/**
 * Invalidates in-memory caches across an EntityManager.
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
 * Instead of `CacheManager` tracking every cached relation instance to notify it on invalidation,
 * built-in collections check in with `CacheManager` on their next read (`#targetVersions[targetId]`)
 * to see "am I stale?", avoiding per-instance `Set` registration altogether. Targets that still need
 * eager `resetCache()` calls on writes (e.g. `onInvalidate` hooks or `registerAnyWrite`) register in
 * `#cachesByTargetId[targetId]` or `#anyWriteCaches`.
 *
 * I.e. `Publisher.foo` has target id 5 and watches `Book.title`, so `Book.title.downstreamCacheTargetIds`
 * includes 5. Changing any book's title increments `#targetVersions[5]` and resets every registered
 * `Publisher.foo` in `#cachesByTargetId[5]` without loading the publisher.
 */
export class CacheManager {
  // Per-target version counters checked by relations on read (slot 0 is `ANY_WRITE_TARGET_ID`).
  // We increment these on every invalidation, even when `#activeTargets` is zero, so readers never miss a write.
  readonly #targetVersions = new Uint32Array(getCacheTargetCount());
  // Read-then-write: live caches registered for eager `resetCache()` calls, indexed by target id.
  // I.e. `a1.numberOfBooks.get` registers in `#cachesByTargetId[5]`, then a later `newBook(...)` resets it.
  #cachesByTargetId: (Set<Cacheable> | undefined)[] = [];
  // Count of target ids with registered caches. When zero, writes skip `union()`, sorting, and Set lookups.
  #activeTargets = 0;
  #anyWriteCaches = new Set<Cacheable>();
  // Joist increments this counter on every load and mutation (see `epoch`).
  #epoch = 0;
  // Write-then-read: target ids with an upstream mutation waiting for recalc at `em.flush()` (see `PendingRecalcTargets`).
  // Without this, a stored value read after a mutation (i.e. `newBook(...)` then `a1.numberOfBooks.get` while
  // `a1.books` is unloaded) would stay cached on the stale value until `em.flush()` runs `recalc()`.
  // `#pendingRecalc.has(targetId)` tells `register` that the stored value is stale so `onAnyLoad()` resets it earlier.
  // Derived fields also check it via `isPendingRecalc()` to keep their stored value when clean.
  readonly #pendingRecalc = new PendingRecalcTargets();
  // Subset of `#pendingRecalc` whose stored value was actually read stale (plus downstream target ids),
  // so `onAnyLoad()` resets them once more data loads (see `register`).
  #staleTargetIds = new Set<number>();

  /** Returns the current invalidation version for `targetId` (throws if `targetId` is out of range). */
  versionOf(targetId: number): number {
    // Typed arrays return `undefined` out of bounds instead of throwing; fail loudly so an EM
    // created before `CacheTargets.install` cannot treat `undefined` as a perpetually valid version.
    return (
      this.#targetVersions[targetId] ??
      fail(`Cache target id ${targetId} out of range (max ${this.#targetVersions.length})`)
    );
  }

  /**
   * Returns the current load and mutation counter.
   *
   * Joist increments this counter on every load and mutation. Derived and custom `isLoaded` getters store it
   * when they return `false`, instead of calling `register`, because `true -> false` and `false -> true` have
   * opposite triggers and lifetimes:
   *
   * - `isLoaded === true` uses `register` (`CacheTargets`): only mutations can make a loaded graph become unloaded
   *   (loading more data can never flip `true -> false`). `true` is also the long-lived steady state—if 1,000
   *   loaded entities are in memory and an unrelated field changes or another entity loads, those 1,000 `true`
   *   caches should survive.
   * - `isLoaded === false` uses `epoch`: loads flip `false -> true` without calling `setField` (and hydrating an
   *   `Author` doesn't tell us which `m2o` references elsewhere in the schema just became loaded). Using `register`
   *   for `false` would register every unloaded instance into `#cachesByTargetId` and run resets on every load,
   *   even in read-only workloads. Because `false` is transient—mostly needed across a synchronous read/populate
   *   wave (like 10k children checking a shared parent before `await`)—a global integer gives O(1) caching with
   *   zero allocations and a single increment per load or mutation.
   */
  get epoch(): number {
    return this.#epoch;
  }

  /**
   * Registers a cache target under its `cacheTargetId` so Joist resets it when a trigger field for that target changes.
   *
   * I.e. `Author.someDerivedField` is target id 10, and we know at boot that changing `Author.firstName`
   * invalidates target id 10, so by calling `register`, `someDerivedField` is telling us that whenever
   * `firstName` changes (or any trigger field that invalidates target id 10), to call its `resetCache` method.
   *
   * Pass `storedField` (`target`'s own `Field` metadata) when a derived field falls back to caching its stored
   * value because its `loadHint` is unloaded. If any mutation in this EM has dirtied `target`'s id (directly or
   * transitively via `Field.downstreamCacheTargetIds`), two triggers can reset this cache and downstream
   * `storedField.downstreamCacheTargetIds`:
   *
   * - A type-level mutation to an upstream trigger field (though the next read may still be missing data and
   *   fall back to the stored value again), or
   * - Any load of new data into the EntityManager via `CacheManager.onAnyLoad()` (so the next `.get`/`.isLoaded`
   *   re-checks whether `loadHint` is now loaded and can calculate a fresh value; if not, it re-registers as stale).
   *
   * I.e. a1 gains a book while `a1.books` is unloaded:
   *
   * - `a1.numberOfBooks.get` returns and caches its stored value, 1, passing `Author.numberOfBooks` as `storedField`.
   * - `a1.commentParentInfo.get` reads that 1 and caches `"books=1"`. It can't tell that `numberOfBooks` is stale,
   *   so `CacheManager.onAnyLoad()` resets it via `Author.numberOfBooks`.
   *
   * Once `a1.books` loads, both caches reset and recalculate with 2 books.
   */
  register(target: ReactiveCacheable, storedField?: Field): void {
    const targetId = target.cacheTargetId ?? fail(`Missing cache target id for ${target.fieldName}`);
    const set = (this.#cachesByTargetId[targetId] ??= new Set());
    if (!set.size) this.#activeTargets++;
    set.add(target);
    if (storedField && this.#pendingRecalc.has(targetId)) {
      this.#staleTargetIds.add(targetId);
      if (storedField.downstreamCacheTargetIds) {
        for (const downstream of storedField.downstreamCacheTargetIds) this.#staleTargetIds.add(downstream);
      }
    }
  }

  /** Returns whether any mutation since the last flush might have changed `target` (directly or transitively). */
  isPendingRecalc(target: ReactiveCacheable): boolean {
    const targetId = target.cacheTargetId ?? fail(`Missing cache target id for ${target.fieldName}`);
    return this.#pendingRecalc.has(targetId);
  }

  /** Registers `target` to reset on any entity mutation in this EntityManager. */
  registerAnyWrite(target: Cacheable): void {
    this.#anyWriteCaches.add(target);
  }

  /**
   * Increments `epoch` so `isLoaded` getters re-check cached `false` results, and resets any stale target ids
   * registered via `register(target, storedField)`.
   *
   * Call this after an entity or relation finishes loading.
   */
  onAnyLoad(): void {
    this.#epoch++;
    if (!this.#staleTargetIds.size) return;
    // Any-write caches (such as `hasProperty`) may have read a stale field.
    // Clear them first so `onInvalidate` callbacks see fresh state even if a callback throws.
    this.invalidateAnyWrite();
    if (this.#activeTargets) {
      // Sort ascending so built-in collections (lowest target ids) reset before reactive `onInvalidate` callbacks run.
      const targetIds = [...this.#staleTargetIds].sort((a, b) => a - b);
      // Clear before callbacks run so an `onInvalidate` hook that reads a still-stale field registers it again.
      this.#staleTargetIds.clear();
      this.#reset(targetIds);
    } else {
      // Skip sorting because `#activeTargets` is zero, so this path only bumps target versions without running `onInvalidate` callbacks.
      for (const targetId of this.#staleTargetIds) this.#targetVersions[targetId]++;
      this.#staleTargetIds.clear();
    }
  }

  /**
   * Clears stale-read tracking, increments `epoch`, and invalidates any ORM-managed fields updated during `em.flush()`
   * without calling `setField` (such as driver-assigned `id`s).
   *
   * Call after `em.flush()` clears `ReactionsManager`. Dropping `#staleTargetIds` avoids spurious resets on
   * false-positive stale reads (since flush recalculated every genuinely dirty field), and incrementing `epoch`
   * lets cached `isLoaded`/`isLoadedForRecalc` `false` checks re-evaluate now that no fields are pending recalculation
   * (i.e. a no-op flush after creating and deleting a book lets a downstream field see `favoriteBook` as fresh again).
   */
  onFlush(ormManagedChangedFields?: Iterable<Field>): void {
    this.#pendingRecalc.clear();
    this.#staleTargetIds.clear();
    if (ormManagedChangedFields) {
      this.invalidateAnyWrite();
      this.#invalidateBatch(ormManagedChangedFields, (field) => field.downstreamCacheTargetIds ?? emptyTargetIds);
    } else {
      this.#epoch++;
    }
  }

  /** Resets any-write caches and every cache that depends on the changed field. */
  invalidateField(field: Field): void {
    this.#pendingRecalc.add(field.downstreamCacheTargetIds);
    // Clear any-write caches first so `onInvalidate` callbacks see fresh collections even if a callback throws.
    this.invalidateAnyWrite();
    if (field.downstreamCacheTargetIds) this.#invalidateTargets(field.downstreamCacheTargetIds);
  }

  /**
   * Batched `invalidateField` for non-`setField` state changes (i.e. `em.assignNewIds` assigning `id`, or
   * `em.flush` assigning `id` and flipping `isNewEntity`).
   *
   * Trackable built-in collections stay cached because assigning an id or saving an entity does not change membership.
   *
   * Reactive targets (`hasReactiveProperty`, `hasReactiveAsyncMethod`, `hasReactiveField`, etc.) are
   * intentionally NOT unconditionally reset here: their contract is to only invalidate for fields declared
   * in their reactive hint. Callbacks that read `id`/`idMaybe` must include `"id"` in their hint (so
   * `fields` containing `Entity.id` resets them); callbacks that depend on `isNewEntity` should use
   * `hasProperty` instead of `hasReactiveProperty`.
   */
  invalidateFields(fields: Iterable<Field>): void {
    for (const field of fields) this.#pendingRecalc.add(field.downstreamCacheTargetIds);
    // Trackable built-in collections read their own target version, so `invalidateAnyWrite` resets only
    // `hasProperty`, custom relations, and untrackable `orderBy` collections.
    this.invalidateAnyWrite();
    this.#invalidateBatch(fields, (field) => field.downstreamCacheTargetIds ?? emptyTargetIds);
  }

  /** Resets caches affected by deleting an entity of `meta` (hides it from both ends of its relations without `setField`). */
  invalidateDelete(meta: EntityMetadata): void {
    this.#pendingRecalc.add(meta.deleteCacheTargetIds);
    this.invalidateAnyWrite();
    this.#invalidateTargets(meta.deleteCacheTargetIds!);
  }

  /** Resets caches that depend on stored fields after refresh or hydration overwrites rows without calling `setField`. */
  invalidateEntities(metas: Iterable<EntityMetadata>): void {
    for (const meta of metas) this.#pendingRecalc.add(meta.overwriteCacheTargetIds);
    this.invalidateAnyWrite();
    this.#invalidateBatch(metas, (meta) => meta.overwriteCacheTargetIds!);
  }

  /** Resets caches that depend on a relation when a reload replaces its previously readable data. */
  invalidateForceReload(relation: {
    entity: Entity;
    fieldName: string;
    isLoaded: boolean;
    hasBeenSet?: boolean;
  }): void {
    // Other caches cannot read an unloaded, unset relation, so its first load cannot make them stale.
    // A pending `set()` makes `.get` readable before the database rows load.
    if (!relation.isLoaded && !relation.hasBeenSet) {
      this.#epoch++;
      return;
    }
    const meta = getMetadata(relation.entity);
    const targetIds = meta.allFields[relation.fieldName]?.relationCacheTargetIds;
    if (!targetIds) fail(`Unknown relation field ${meta.type}.${relation.fieldName} in invalidateForceReload`);
    this.#pendingRecalc.add(targetIds);
    this.invalidateAnyWrite();
    this.#invalidateTargets(targetIds);
  }

  /** Resets caches that depend on imported relations once the entire graph is readable. */
  invalidateRelations(fields: Iterable<Field>): void {
    for (const field of fields) this.#pendingRecalc.add(field.relationCacheTargetIds);
    this.invalidateAnyWrite();
    this.#invalidateBatch(fields, (field) => field.relationCacheTargetIds!);
  }

  /** Resets all any-write caches (custom relations, untracked properties, and collections with untrackable sort keys). */
  invalidateAnyWrite(): void {
    this.#epoch++;
    this.#targetVersions[ANY_WRITE_TARGET_ID]++;
    if (!this.#anyWriteCaches.size) return;
    for (const target of this.#anyWriteCaches) target.resetCache();
    this.#anyWriteCaches.clear();
  }

  /** Bumps versions for `targetIds` and resets any registered caches. */
  #invalidateTargets(targetIds: readonly number[]): void {
    if (this.#activeTargets) {
      this.#reset(targetIds);
    } else {
      this.#bumpVersions(targetIds);
    }
  }

  /** Bumps versions and resets registered caches for every target id across changed `Field`s or overwritten `EntityMetadata`s. */
  #invalidateBatch<T>(items: Iterable<T>, getTargetIds: (item: T) => readonly number[]): void {
    if (this.#activeTargets) {
      this.#reset(union(items, getTargetIds));
    } else {
      // Skip `union()` and sorting because `#activeTargets` is zero; bumping a version twice equals bumping it once.
      for (const item of items) this.#bumpVersions(getTargetIds(item));
    }
  }

  /** Increments version counters for `targetIds` without checking `#cachesByTargetId`. */
  #bumpVersions(targetIds: readonly number[]): void {
    const versions = this.#targetVersions;
    for (let i = 0; i < targetIds.length; i++) versions[targetIds[i]]++;
  }

  /**
   * Bumps each target's version and resets its registered caches in ascending id order.
   *
   * Finishes resetting all targets before rethrowing the first callback error so a throw cannot leave later targets stale.
   */
  #reset(targetIds: Iterable<number>): void {
    let firstFailure: { error: unknown } | undefined;
    for (const targetId of targetIds) {
      // Bump each target's version right before resetting its registered caches so higher-id targets stay
      // untouched until their turn, matching the ascending-id order of `onInvalidate` callbacks.
      this.#targetVersions[targetId]++;
      const set = this.#cachesByTargetId[targetId];
      if (!set) continue;
      // Detach before callbacks run so they can register fresh results under this target id.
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

/**
 * Tracks cache target ids waiting for recalculation after mutations since the last flush, lazily flattened
 * for O(1) lookup (CacheManager's type-level, transitive counterpart to `ReactionsManager.dirtyFields`).
 *
 * Normally `em.flush()` would eventually recalculate these targets and invalidate their caches via `setField`.
 * Tracking them here lets `register(target, storedField)` recognize when a pre-flush stored fallback read is
 * already stale, so `onAnyLoad()` resets it as soon as its missing data loads instead of waiting for `em.flush()`.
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
  add(targetIds: readonly number[] | undefined): void {
    if (!targetIds?.length || this.#lists.has(targetIds)) return;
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
