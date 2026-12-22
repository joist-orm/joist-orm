import type { Reactable } from "src/config.ts";
import type { Entity } from "src/Entity.ts";
import { type EntityMetadata, type Field, getMetadata } from "src/EntityMetadata.ts";
import { fail } from "src/utils.ts";

/** A relation or property that caches state in memory and clears it when `CacheManager` invalidates it. */
export interface Cacheable {
  resetCache(): void;
}

/** A `Cacheable` whose reactive hint lets `CacheManager` reset it only when a watched field changes. */
export interface ReactiveCacheable extends Cacheable {
  entity: Entity;
  fieldName: string;
}

/**
 * Invalidates in-memory caches across an EntityManager.
 *
 * Relations and properties own their own cached state, such as `isLoaded` flags, sorted `.get` arrays,
 * and derived values. Because cache invalidation runs synchronously on every `setField` hot path—where
 * intermediate relations may not be loaded and traversal must stay extremely fast—`CacheManager` cannot
 * walk runtime entity graphs the way `ReactionsManager` does asynchronously at flush.
 *
 * Instead, targets register here in two tiers:
 *
 * - Reactive caches (`register`): derived relations and properties with a reactive hint. Unlike
 *   `ReactionsManager`'s async **instance-level** graph walking (`b:1 -> a:1`), `CacheManager` does
 *   fast, synchronous **type-level** invalidation using static schema metadata (`Field` and
 *   `EntityMetadata`) instead of entity instances. I.e. changing `b:1.title` clears `Author.search`
 *   on every cached `Author` in memory (Ann and Bob alike), without walking `b:1.author`, while leaving
 *   unrelated caches untouched.
 * - Any-write caches (`registerAnyWrite`): collections, custom relations, and plain properties. Joist
 *   cannot track their field dependencies per target, so it clears them on any entity mutation. I.e.
 *   changing `book.order` can reorder `author.books`, and setting `book.deletedAt` can hide a book
 *   from `tag.books` without changing the join row.
 */
export class CacheManager {
  // Indexes reactive caches by entity tag and field/property name, e.g. `#reactiveCaches["p"]["foo"]`
  // holds `Set { p1.foo, p2.foo }`. Because `CacheManager` is type-level, a change to a watched field
  // jumps straight to `[otherMeta.tagName][r.name]` (ignoring `r.path`) and resets every cached instance.
  #reactiveCaches: Record<string, Record<string, Set<ReactiveCacheable>>> = {};
  // Joist clears these caches on any mutation because it cannot track their dependencies individually.
  #anyWriteCaches = new Set<Cacheable>();
  // Counts active sets in `#reactiveCaches` so `CacheManager` can check in O(1) whether it tracks any
  // reactive caches. Deleting a field entry leaves empty entity maps, so `#reactiveCaches` can still have keys.
  #reactiveDirtySets = 0;

  /** Registers `target` to reset when any field in its reactive hint changes. */
  register(target: ReactiveCacheable): void {
    const meta = getMetadata(target.entity);
    const set = ((this.#reactiveCaches[meta.tagName] ??= {})[target.fieldName] ??= new Set());
    if (set.size === 0) {
      this.#reactiveDirtySets++;
    }
    set.add(target);
  }

  /** Registers `target` to reset on any entity mutation in this EntityManager. */
  registerAnyWrite(target: Cacheable): void {
    this.#anyWriteCaches.add(target);
  }

  /** Resets any-write caches and type-level reactive caches that depend on the changed `field`. */
  invalidateField(field: Field): void {
    if (this.#reactiveDirtySets === 0 && this.#anyWriteCaches.size === 0) return;
    // Clear any-write caches first so an `onInvalidate` callback reads fresh collections
    // and throwing callbacks cannot leave collections stale.
    // A collection can also depend on a scalar field, e.g. books ordered by title.
    this.invalidateAnyWrite();
    // Walk `field.downstream` to reset only the reactive caches that depend on this field.
    if (this.#reactiveDirtySets > 0) {
      const errors = this.#resetReactiveCaches(field);
      if (errors) throw errors[0];
    }
  }

  /**
   * Invalidates cached collections and reactive values when a caller deletes an entity.
   *
   * Deleting an entity can change collection membership without calling `setField`.
   * I.e. deleting a book changes `Author.books` even though the caller does not change `Book.author`.
   */
  invalidateDelete(meta: EntityMetadata): void {
    // Even an entity with only scalar fields can disappear from a custom collection
    // because custom collections run callbacks that can read any field.
    this.invalidateAnyWrite();
    if (this.#reactiveDirtySets === 0) return;

    // Walk only owning and join-table relations (`m2o`, `poly`, `m2m`, `m2mEnum`), because Joist
    // attaches downstream reactables there instead of on inverse `o2m`/`o2o` fields. We skip scalar
    // fields because any related cache that reads a scalar on this entity also watches the relation
    // to it. I.e. when a caller deletes a book, Joist walks `Book.author` and resets an author cache
    // that watches `{ books: "title" }`.
    const seen = new Set<Reactable>();
    let errors: unknown[] | undefined;
    for (const field of Object.values(meta.allFields)) {
      if (field.kind === "m2o" || field.kind === "poly" || field.kind === "m2m" || field.kind === "m2mEnum") {
        errors = this.#resetReactiveCaches(field, errors, seen);
      }
    }
    if (errors) throw errors[0];
  }

  /**
   * Clears any-write caches and type-level reactive caches that depend on each entity type's stored fields.
   *
   * Call this after `em.refresh()` or `em.hydrate(..., { overwriteExisting: true })` overwrites
   * rows without going through `setField`.
   */
  invalidateEntities(metas: Iterable<EntityMetadata>): void {
    this.invalidateAnyWrite();
    if (this.#reactiveDirtySets === 0) return;

    // Walk every stored field (`primitive`, `enum`, `m2o`, `poly`). Joist does not deserialize unread
    // columns to diff the old and new rows, so any column may have changed. Skip `primaryKey` because
    // ids cannot change, and skip collections and inverse relations because callers reload them separately.
    const seen = new Set<Reactable>();
    let errors: unknown[] | undefined;
    for (const meta of metas) {
      for (const field of Object.values(meta.allFields)) {
        if (field.kind === "primitive" || field.kind === "enum" || field.kind === "m2o" || field.kind === "poly") {
          errors = this.#resetReactiveCaches(field, errors, seen);
        }
      }
    }
    if (errors) throw errors[0];
  }

  /**
   * Clears any-write caches and reactive caches that depend on a relation when a reload replaces its loaded data.
   *
   * I.e. `author.reviews` uses `hasManyThrough` to collect reviews from all of the author's books.
   * If another transaction adds a review, reloading `book.reviews` must invalidate `author.reviews`
   * so the next read includes it.
   */
  invalidateForceReload(relation: {
    entity: Entity;
    fieldName: string;
    isLoaded: boolean;
    hasBeenSet?: boolean;
  }): void {
    if (this.#reactiveDirtySets === 0 && this.#anyWriteCaches.size === 0) return;
    // Other caches cannot read an unloaded, unset relation, so loading it cannot make them stale.
    // A pending `set()` makes `.get` readable even before the collection loads its database rows.
    if (!relation.isLoaded && !relation.hasBeenSet) return;
    this.invalidateAnyWrite();
    if (this.#reactiveDirtySets === 0) return;

    const meta = getMetadata(relation.entity);
    const field = meta.allFields[relation.fieldName];
    if (!field) fail(`Unknown relation field ${meta.type}.${relation.fieldName} in invalidateForceReload`);
    const errors = this.#resetRelationCaches(field);
    if (errors) throw errors[0];
  }

  /** Clears any-write caches and type-level reactive caches that depend on a batch of imported relation `fields`. */
  invalidateRelations(fields: Iterable<Field>): void {
    this.invalidateAnyWrite();
    if (this.#reactiveDirtySets === 0) return;

    const seen = new Set<Reactable>();
    let errors: unknown[] | undefined;
    for (const field of fields) {
      errors = this.#resetRelationCaches(field, errors, seen);
    }
    if (errors) throw errors[0];
  }

  /** Clears any-write caches when a change cannot affect reactive hints, leaving reactive caches intact. */
  invalidateAnyWrite(): void {
    if (this.#anyWriteCaches.size === 0) return;
    for (const target of this.#anyWriteCaches) target.resetCache();
    this.#anyWriteCaches.clear();
  }

  /** Clears reactive caches that depend on a reloaded or imported relation `field`. */
  #resetRelationCaches(field: Field, errors?: unknown[], seen?: Set<Reactable>): unknown[] | undefined {
    if (field.kind === "o2m" || field.kind === "o2o") {
      // Joist attaches downstream reactables for inverse relations on the owning side's field.
      // I.e. caches that watch `Author.books` live on `Book.author`.
      return this.#resetReactiveCachesForSubtypes(field.otherMetadata(), field.otherFieldName, errors, seen);
    } else if (field.kind === "m2m") {
      // Reloading or importing join rows can change membership on both sides of the many-to-many relation.
      // `field` is already on the concrete entity's metadata, so only the other side needs a subtype walk.
      seen ??= new Set<Reactable>();
      errors = this.#resetReactiveCaches(field, errors, seen);
      return this.#resetReactiveCachesForSubtypes(field.otherMetadata(), field.otherFieldName, errors, seen);
    } else if (field.kind === "m2mEnum" || field.kind === "m2o" || field.kind === "poly") {
      return this.#resetReactiveCaches(field, errors, seen);
    } else {
      fail(`Unsupported field kind ${field.kind} for ${field.fieldName} in #resetRelationCaches`);
    }
  }

  /** Clears reactive caches for `fieldName` on `meta` and every subtype that inherits it. */
  #resetReactiveCachesForSubtypes(
    meta: EntityMetadata,
    fieldName: string,
    errors?: unknown[],
    seen?: Set<Reactable>,
  ): unknown[] | undefined {
    // `configure.ts` flattens reactables downward (`base -> subtype`) b/c this works great for firing
    // reactions on a specific entity, i.e. `lp:1` is a `LargePublisher`, and its `field.downstream`s
    // don't want to see `SmallPublisher` fields.
    //
    // However, here we're in a collection of potentially heterogeneous entities, and `field.otherMetadata()`
    // is the base type `Publisher`, but we might have both intermixed `SmallPublisher`s and `LargePublisher`s
    // so we need to look into subtypes for any applicable reactions.
    //
    // We don't technically check which specific large/small publishers the relation had, because this
    // cache invalidation is overall a cheap thing to over-invalidate.
    //
    // Subtypes copy base reactables, so track visited ones in `seen` to avoid clearing fresh `onInvalidate` caches.
    if (!seen && meta.subTypes.length > 0) seen = new Set();
    const field = meta.allFields[fieldName];
    if (field) errors = this.#resetReactiveCaches(field, errors, seen);
    for (const subMeta of meta.subTypes) {
      const subField = subMeta.allFields[fieldName];
      if (subField) errors = this.#resetReactiveCaches(subField, errors, seen);
    }
    return errors;
  }

  /**
   * Clears reactive caches that depend on `field`, walking through derived fields as well.
   *
   * Returns any `onInvalidate` errors instead of throwing so callers finish resetting all fields first.
   */
  #resetReactiveCaches(field: Field, errors?: unknown[], seen?: Set<Reactable>): unknown[] | undefined {
    if (!field.downstream) return errors;
    // Include `r.isReadOnly` entries here. Marking a dependency `_ro` means `ReactionsManager` won't
    // trigger a flush-time recalc, but `CacheManager` still clears the in-memory cache so if the field
    // runs again (e.g. a later `.get` or a new entity's first flush), it sees the latest value.
    // I.e. `Publisher.bookAdvanceTitlesSnapshot` watches `status_ro`, so if `ba.status` changes while
    // the publisher's advances are loaded, the next `.get` reflects the new status.
    for (const r of field.downstream) {
      if (this.#reactiveDirtySets === 0) return errors;
      // A reaction runs a callback during flush and has no cached value to reset.
      if (r.kind === "reaction") continue;
      // Multi-field callers share `seen` because one reactable can appear on several fields or subtypes.
      // If an `onInvalidate` callback immediately registers a fresh cache, Joist skips that reactable
      // on later fields so the fresh cache stays intact.
      if (seen) {
        if (seen.has(r)) continue;
        seen.add(r);
      }
      // `field.downstream` already flattens multi-hop hints at boot (e.g. `Tag.name` -> `(Publisher, "foo")`).
      // Ignore `r.path` and jump straight to `#reactiveCaches["p"]["foo"]` to clear every cached instance.
      const otherMeta = getMetadata(r.cstr);
      const byField = this.#reactiveCaches[otherMeta.tagName];
      const set = byField?.[r.name];
      if (set && set.size > 0) {
        // Detach the set before resetting so an `onInvalidate` callback can register fresh caches
        // without this loop clearing them, and a recursive cycle cannot loop forever.
        delete byField[r.name];
        this.#reactiveDirtySets--;

        // `reverseReactiveHint` does not inline derived fields' hints, so collect distinct derived
        // fields across targets (subtypes can have their own `Field` metadata) and walk each once.
        let derivedFields: Set<Field> | undefined;
        // Finish resetting every entry before rethrowing the first callback error, because we already
        // detached the set and aborting mid-loop would leave remaining entries stale and untracked.
        for (const target of set) {
          try {
            target.resetCache();
          } catch (error) {
            (errors ??= []).push(error);
          }
          const targetMeta = getMetadata(target.entity);
          const otherField = targetMeta.allFields[target.fieldName];
          // `allFields` omits `hasReactiveAsyncMethod` and `hasReactiveProperty`.
          // They do not need a transitive reset because `reverseReactiveHint` already inlines their hints.
          if (otherField && "derived" in otherField && otherField.derived) {
            (derivedFields ??= new Set()).add(otherField);
          }
        }
        if (derivedFields) {
          for (const derivedField of derivedFields) {
            errors = this.#resetReactiveCaches(derivedField, errors, seen);
          }
        }
      }
    }
    return errors;
  }
}
