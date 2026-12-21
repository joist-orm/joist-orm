import type { Entity } from "src/Entity.ts";
import { type EntityMetadata, getMetadata } from "src/EntityMetadata.ts";

/**
 * Interface for our relations that have dynamic & expensive `isLoaded` checks.
 *
 * We also cache `OneToManyCollection.get` and `ManyToManyCollection.get`. Watching only
 * foreign keys and join rows would miss changes to the returned array. I.e. if `author.books`
 * uses `orderBy: "order"`, changing `book.order` can reorder the books without changing `book.author`.
 * Similarly, setting `book.deletedAt` can hide it from `tag.books` without removing the join row.
 * That's why we use `#naiveCache` for both and invalidate them on any mutation.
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

  /** Registers `target` so `IsLoadedCache` resets it when any field in its reactive hint changes. */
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
    // A collection can also depend on a scalar field, e.g. books ordered by title.
    this.#resetNaive();
  }

  /**
   * Invalidates cached collections and reactive values because deleting an entity can change
   * collection membership without calling `setField`.
   *
   * I.e. deleting a book changes `Author.books` even though nobody set `Book.author`.
   */
  resetOnDelete(meta: EntityMetadata): void {
    if (this.#smartDirtySets > 0) {
      // A hint like { books: "title" } already watches Book.author. Joist tracks inverse
      // relations through their owning fields, so we can skip the inverse side.
      for (const field of Object.values(meta.allFields)) {
        if (field.kind === "m2o" || field.kind === "poly" || field.kind === "m2m" || field.kind === "m2mEnum") {
          this.#resetDownstreamReactables(meta, field.fieldName);
        }
      }
    }
    // Even an entity with only scalar fields can disappear from a custom collection
    // because custom collections have lambdas that can do arbitrary reads.
    this.#resetNaive();
  }

  /**
   * Resets caches when `relation.load({ forceReload: true })` replaces a relation's data
   * without triggering the usual cache invalidation in `setField` or `JoinRows`.
   *
   * I.e. `author.reviews` uses `hasManyThrough` to collect reviews from all of the author's books.
   * If another transaction adds a review, reloading `book.reviews` must invalidate `author.reviews`
   * so the next read includes the new review.
   *
   * `em.refresh()` also forces a reload of relations that were already loaded.
   */
  resetOnForceReload(relation: { isLoaded: boolean; hasBeenSet?: boolean }): void {
    if (this.#smartDirtySets === 0 && this.#naiveDirtySets === 0) return;
    // A pending set() makes .get readable even before the collection loads its database rows.
    if (!relation.isLoaded && !relation.hasBeenSet) return;
    this.resetOnUntrackedChange();
  }

  /**
   * Resets caches when imports, row replacements or custom callbacks change data outside `setField` and `JoinRows`.
   *
   * I.e. refreshing a book can change `Book.deletedAt` without reloading any collection that contains the book.
   */
  resetOnUntrackedChange(): void {
    this.#resetNaive();
    if (this.#smartDirtySets === 0) return;

    // We don't know which fields changed, so reset all cached checks and notify the application.
    // I.e. refreshing an author's books can add a book whose tags haven't loaded yet.
    // Start a fresh cache before calling `onInvalidate` so callbacks can register new checks.
    const cache = this.#smartCache;
    this.#smartCache = {};
    this.#smartDirtySets = 0;
    // Reset every entry in the old cache before rethrowing the first callback error.
    const errors: unknown[] = [];
    for (const fields of Object.values(cache)) {
      for (const targets of Object.values(fields)) {
        for (const target of targets) {
          try {
            target.resetIsLoaded();
          } catch (error) {
            errors.push(error);
          }
        }
      }
    }
    if (errors.length > 0) throw errors[0];
  }

  /** Clears caches whose dependencies Joist cannot track individually. */
  #resetNaive(): void {
    if (this.#naiveCache.size === 0) return;
    for (const target of this.#naiveCache) target.resetIsLoaded();
    this.#naiveCache.clear();
    this.#naiveDirtySets--;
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
          // `allFields` omits `hasReactiveAsyncMethod` and `hasReactiveProperty`.
          // We don't need a transitive reset for them because `reverseReactiveHint` already inlines their hints.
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
