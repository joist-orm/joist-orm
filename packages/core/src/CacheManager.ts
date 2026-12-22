import { type Entity } from "src/Entity.ts";
import { type EntityMetadata, type Field, getMetadata } from "src/EntityMetadata.ts";
import { fail } from "src/utils.ts";

/** A relation or property that owns cached state such as an `isLoaded` flag or a sorted array. */
export interface Cacheable {
  resetCache(): void;
}

/** A `Cacheable` whose reactive hint lets `CacheManager` reset it only when a watched field changes. */
export interface ReactiveCacheable extends Cacheable {
  fieldName: string;
  /** Assigned by `LazyRelation.create` from `CacheSlots`; optional because `getProperties` creates fake instances before boot finishes. */
  cacheSlot?: number;
}

/**
 * Invalidates in-memory caches across an EntityManager.
 *
 * `setField` must invalidate caches synchronously before the next read, when intermediate relations
 * may be unloaded. Unlike `ReactionsManager` (async, **instance-level** at flush), `CacheManager`
 * uses **type-level** slot lists precomputed by `CacheSlots` at boot.
 *
 * I.e. if `Publisher.foo` watches book titles and has slot 5, `Book.title.cacheSlots` includes 5.
 * Changing one title resets every registered `Publisher.foo` in this EM without loading the publisher.
 * Targets without known dependencies register for every write instead.
 */
export class CacheManager {
  // Indexed by schema-wide slot; i.e. if `Publisher.foo` is slot 5, `#cachesBySlot[5]` holds `Set { p1.foo, p2.foo }`.
  #cachesBySlot: (Set<Cacheable> | undefined)[] = [];
  // Count of non-empty slots so writes can skip invalidation in O(1).
  #activeSlots = 0;
  #anyWriteCaches = new Set<Cacheable>();

  /** Registers `target` so Joist resets its cache when a field in its reactive hint changes. */
  register(target: ReactiveCacheable): void {
    const slot = target.cacheSlot ?? fail(`Missing cache slot for ${target.fieldName}`);
    const set = (this.#cachesBySlot[slot] ??= new Set());
    if (!set.size) this.#activeSlots++;
    set.add(target);
  }

  /** Registers `target` to reset on any entity mutation in this EntityManager. */
  registerAnyWrite(target: Cacheable): void {
    this.#anyWriteCaches.add(target);
  }

  /** Resets any-write caches and every registered cache that depends on the changed field. */
  invalidateField(field: Field): void {
    if (!this.#activeSlots && !this.#anyWriteCaches.size) return;
    // Clear any-write caches first so `onInvalidate` callbacks see fresh collections even if a callback throws.
    this.invalidateAnyWrite();
    if (this.#activeSlots && field.cacheSlots) this.#reset(field.cacheSlots);
  }

  /** Resets caches affected by deleting an entity of `meta` (changes relation membership without calling `setField`). */
  invalidateDelete(meta: EntityMetadata): void {
    this.invalidateAnyWrite();
    if (this.#activeSlots) this.#reset(meta.deleteCacheSlots!);
  }

  /** Resets caches that depend on stored fields after refresh or hydration overwrites rows without calling `setField`. */
  invalidateEntities(metas: Iterable<EntityMetadata>): void {
    this.invalidateAnyWrite();
    if (this.#activeSlots) this.#reset(union(metas, (meta) => meta.overwriteCacheSlots!));
  }

  /** Resets caches that depend on a relation when a reload replaces its previously readable data. */
  invalidateForceReload(relation: {
    entity: Entity;
    fieldName: string;
    isLoaded: boolean;
    hasBeenSet?: boolean;
  }): void {
    if (!this.#activeSlots && !this.#anyWriteCaches.size) return;
    // Other caches cannot read an unloaded, unset relation, so its first load cannot make them stale.
    // A pending `set()` makes `.get` readable before the database rows load.
    if (!relation.isLoaded && !relation.hasBeenSet) return;
    this.invalidateAnyWrite();
    if (!this.#activeSlots) return;
    const meta = getMetadata(relation.entity);
    const slots = meta.allFields[relation.fieldName]?.relationCacheSlots;
    if (!slots) fail(`Unknown relation field ${meta.type}.${relation.fieldName} in invalidateForceReload`);
    this.#reset(slots);
  }

  /** Resets caches that depend on imported relations once the entire graph is readable. */
  invalidateRelations(fields: Iterable<Field>): void {
    this.invalidateAnyWrite();
    if (this.#activeSlots) this.#reset(union(fields, (field) => field.relationCacheSlots!));
  }

  /** Resets all any-write caches (collections, custom relations, and untracked properties). */
  invalidateAnyWrite(): void {
    if (!this.#anyWriteCaches.size) return;
    for (const target of this.#anyWriteCaches) target.resetCache();
    this.#anyWriteCaches.clear();
  }

  /** Resets every affected slot before rethrowing the first callback error, so a throw cannot leave later slots stale. */
  #reset(slots: Iterable<number>): void {
    let firstFailure: { error: unknown } | undefined;
    for (const slot of slots) {
      const set = this.#cachesBySlot[slot];
      if (!set) continue;
      // Detach before callbacks so they can register fresh results in this slot.
      this.#cachesBySlot[slot] = undefined;
      this.#activeSlots--;
      for (const target of set) {
        try {
          target.resetCache();
        } catch (error) {
          firstFailure ??= { error };
        }
      }
    }
    if (firstFailure) throw firstFailure.error;
  }
}

/** Returns each slot once per batch. A second reset would clear fresh results from the first callback. */
function union<T>(items: Iterable<T>, slots: (item: T) => readonly number[]): Set<number> {
  const result = new Set<number>();
  for (const item of items) for (const slot of slots(item)) result.add(slot);
  return result;
}
