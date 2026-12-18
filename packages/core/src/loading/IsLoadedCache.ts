import type { Entity } from "src/Entity.ts";
import { type EntityMetadata, getMetadata } from "src/EntityMetadata.ts";

/**
 * Interface for our relations that have dynamic & expensive `isLoaded` checks.
 *
 * ...and also `OneToManyCollection.get` and `ManyToManyCollection.get` calls.
 *
 * The primary m2o/o2m/m2m relations all have trivial `isLoaded` checks--are they
 * loaded or not.
 *
 * But for "composite relations", i.e. a ReactiveField or ReactiveRelation whose
 * "load-ness" is calculated by evaluating its load hint across a subgraph of entities
 * & relations, load-ness can be more dynamic true-then-false, as its subgraph changes.
 *
 * To avoid performance issues (see https://github.com/joist-orm/joist-orm/issues/1166),
 * we cache this dynamic/expensive `isLoaded` checks, and then do targeted, reactivity-driven
 * cache invalidation whenever relations are mutated (via a hook in `setField`).
 */
export interface IsLoadedCachable {
  entity: Entity;
  fieldName: string;
  isLoaded: boolean;
  resetIsLoaded(): void;
}

export class IsLoadedCache {
  // Cache of `{ tag -> { fieldName -> Set<IsLoadedCachable> } }` to hold derived relations
  // we can selectively invalidate by walking from the mutated field to any downstream
  // cacheables.
  #smartCache: Record<string, Record<string, Set<IsLoadedCachable>>> = {};
  // A dumb cache for things that are hard to selectively invalidate (o2m.get, m2m.get, recursive collections,
  // and custom references/collections), so any mutation resets these.
  #naiveCache = new Set<Pick<IsLoadedCachable, "resetIsLoaded">>();
  // Counter to skip reactive hint walking when no smart cache sets are populated.
  #smartDirtySets = 0;
  // Counter to fast-path resetIsLoaded when the naive cache is empty.
  #naiveDirtySets = 0;

  /** Adds a cache to invalidate when its field or explicitly reactive async method's dependencies change. */
  add(target: IsLoadedCachable): void {
    const meta = getMetadata(target.entity);
    const set = ((this.#smartCache[meta.tagName] ??= {})[target.fieldName] ??= new Set());
    if (set.size === 0) {
      this.#smartDirtySets++;
    }
    set.add(target);
  }

  addNaive(target: Pick<IsLoadedCachable, "resetIsLoaded">): void {
    if (this.#naiveCache.size === 0) this.#naiveDirtySets++;
    this.#naiveCache.add(target);
  }

  /** Resets any in-memory #isLoaded/#isCached caches that depend on `entity.fieldName`. */
  resetIsLoaded(entity: Entity, fieldName: string): void {
    if (this.#smartDirtySets === 0 && this.#naiveDirtySets === 0) return;
    // Reset caches that we can deterministically find by walking the reactivity hints
    if (this.#smartDirtySets > 0) {
      this.#resetDownstreamReactables(getMetadata(entity), fieldName);
    }
    // We could use this to invalidate m2o.get, but it doesn't work for collections
    // with an orderBy, when the orderBy changes, so for now we use the blunt naiveCache.
    // const field = meta.allFields[fieldName];
    // if (field.kind === "m2o") {
    //   const otherMeta = field.otherMetadata();
    //   const set = this.smartCache[otherMeta.tagName]?.[field.otherFieldName];
    //   if (set) {
    //     for (const target of set) target.resetIsLoaded();
    //     set.clear();
    //   }
    // }
    this.resetNaive();
  }

  /** Clears caches whose dependencies Joist cannot track individually. */
  resetNaive(): void {
    if (this.#naiveCache.size > 0) {
      for (const target of this.#naiveCache.values()) target.resetIsLoaded();
      this.#naiveCache.clear();
      this.#naiveDirtySets--;
    }
  }

  /**
   * Given a `meta+field`, statically find all downstream Reactables, and if any of those
   * Reactables are a) in-memory already, and b) registered themselves as cached,
   * tell them to reset.
   */
  #resetDownstreamReactables(meta: EntityMetadata, fieldName: string): void {
    // These are reactables in other entities that are watching/reacting to this entity/fieldName
    const reactables = meta.reactablesIncludingReadOnlyByField!.get(fieldName);
    if (reactables === undefined) return;
    for (const r of reactables) {
      if (this.#smartDirtySets === 0) return;
      // I.e. we've written to Author.firstName, and this reactable in Book/otherMeta depends on it
      const otherMeta = getMetadata(r.cstr);
      // Find any cache entries for this cstr + name
      const set = this.#smartCache[otherMeta.tagName]?.[r.name];
      if (set?.size > 0) {
        for (const target of set) {
          target.resetIsLoaded();
          // Is this target itself a RF/RR? If so, transitively reset its cache as well.
          const otherMeta = getMetadata(target.entity);
          const otherField = otherMeta.allFields[target.fieldName];
          // Check otherField b/c it won't be set for hasReactiveAsyncMethods
          if (otherField && "derived" in otherField && otherField.derived) {
            this.#resetDownstreamReactables(otherMeta, otherField.fieldName);
          }
        }
        set.clear();
        this.#smartDirtySets--;
      }
    }
  }
}
