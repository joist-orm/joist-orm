import { type Entity } from "src/Entity.ts";
import { type EntityMetadata, type Field, getMetadata } from "src/EntityMetadata.ts";
import { fail } from "src/utils.ts";

/** A relation or property that caches state in memory (e.g. an `isLoaded` flag or a frozen `.get` array). */
export interface Cacheable {
  resetCache(): void;
}

/**
 * A `Cacheable` target with a schema-wide `cacheSlot`, so `CacheManager` resets it only when a
 * trigger field for that slot changes.
 */
export interface ReactiveCacheable extends Cacheable {
  fieldName: string;
  /**
   * This target's slot in `CacheManager.#cachesBySlot` (not a trigger list).
   *
   * Set by `LazyRelation.create` from `CacheSlots`; optional because `getProperties` creates fake
   * instances before boot finishes and collections with untrackable `orderBy` lack a slot.
   */
  cacheSlot?: number;
}

/**
 * Invalidates in-memory caches across an EntityManager.
 *
 * `setField` must invalidate caches synchronously before the next read, when intermediate relations
 * may be unloaded. Unlike `ReactionsManager` (async, **instance-level** at flush), `CacheManager`
 * uses **type-level** slot lists precomputed by `CacheSlots` at boot:
 *
 * - Each **cache target** (derived field/ref/m2m, reactive property/method, or built-in collection)
 *   is assigned one schema-wide target slot and registers its live instances in `#cachesBySlot[slot]`.
 * - Each **trigger field** carries `Field.cacheSlots`: the target slots to reset when it changes.
 *
 * I.e. `Publisher.foo` is slot 5 and watches `Book.title`, so `Book.title.cacheSlots` includes 5.
 * Changing any book's title resets every registered `Publisher.foo` in `#cachesBySlot[5]` without
 * loading the publisher. Caches without trackable dependencies use `registerAnyWrite` instead.
 */
export class CacheManager {
  // Live instances registered per target slot; i.e. if `Publisher.foo` is slot 5, `#cachesBySlot[5]` holds `Set { p1.foo, p2.foo }`.
  #cachesBySlot: (Set<Cacheable> | undefined)[] = [];
  // Count of non-empty target slots so writes can skip invalidation in O(1).
  #activeSlots = 0;
  #anyWriteCaches = new Set<Cacheable>();

  /**
   * Registers a cache target under its `cacheSlot` so Joist resets it when a trigger field for that slot changes.
   *
   * I.e. `Author.someDerivedField` is slot 10, and we know at boot that changing `Author.firstName`
   * invalidates slot 10, so by calling `register`, `someDerivedField` is telling us that whenever
   * `firstName` changes (or any trigger field that invalidates slot 10), to call its `resetCache` method.
   */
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
    // Built-in collections use slots in `#cachesBySlot`, so `invalidateAnyWrite` clears `hasProperty`
    // and custom relations without evicting `o2m`/`m2m`/`m2mEnum` arrays.
    this.invalidateAnyWrite();
    if (this.#activeSlots) this.#reset(union(fields, (field) => field.cacheSlots ?? []));
  }

  /** Resets caches affected by deleting an entity of `meta` (hides it from both ends of its relations without `setField`). */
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

  /** Resets all any-write caches (custom relations, untracked properties, and collections with untrackable sort keys). */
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
function union<T>(items: Iterable<T>, slots: (item: T) => readonly number[]): number[] {
  const result = new Set<number>();
  for (const item of items) for (const slot of slots(item)) result.add(slot);
  // Restore collection-first order across fields (see CacheSlots).
  return [...result].sort((a, b) => a - b);
}
