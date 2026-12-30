import { type Entity, isEntity } from "src/Entity.ts";
import type { DbId } from "src/keys.ts";
import type { LoadHint } from "src/loading/loadHints.ts";
import { normalizeHint } from "src/normalizeHints.ts";

// We support preloading in `populate` with existing entities, or `load` with `DbId`s.
// (We could ask `populate` to convert its entities to ids, but it's convenient for it
// to keep the HintTree populated with Entities so that newly-created entities can have
// their collections marked as loaded.
export type EntityOrId = Entity | DbId;

export type HintNode<E extends EntityOrId> = {
  /**
   * These entities are the root entities of our preload, i.e. we use them to trim the tree to prevent over-fetching.
   *
   * Several nodes may share this set, so to change one node's entities, assign it a new set.
   */
  entities: ReadonlySet<E>;
  /**
   * A runtime indication of the type of `E`.
   *
   * `em.find` builds its tree before its query runs, so it uses `"none"` and leaves `entities` empty. `"none"` tells
   * the preloader to load the hints for every entity that the query finds.
   */
  entitiesKind: "instances" | "ids" | "none";
  /** The hints to preload at this node, i.e. if `E` is `Author`, the `books: "reviews"` or just `comments: {}`. */
  hints: { [key: string]: HintNode<E> };
};

/**
 * Some entities, and the hint to load for them, i.e. `em.populate([a1, a2], "books")`.
 *
 * The `hint` is undefined for `em.load` calls without one.
 */
type HintRequest<E extends EntityOrId> = { entities: readonly E[]; hint: LoadHint<any> | undefined };

/**
 * Given a number of potentially overlapping load hints, i.e. `{ authors: "books" }` and
 * `{ authors: "reviews" }`, combines them into a single `HintNode` tree, with bookkeeping
 * of which entities requested each specific node of the tree.
 *
 * I.e. if we're populating three publishers, two with `{ authors: "books" }` and one with
 * `{ authors: "reviews" }`, we'll end up with a tree like:
 *
 * ```
 *  {
 *    authors: {
 *      entities: [p1, p2, p3],
 *      hints: {
 *        books: { entities: [p1, p2], hints: {} },
 *        reviews: { entities: [p3], hints: {} },
 *      }
 *    }
 *  }
 * ```
 *
 * Which will let us preload `authors` for all three publishers, but `books` only for the
 * first two, and `reviews` only for the third, i.e. we can prevent over-fetching.
 */
export function buildHintTree<E extends EntityOrId>(hints: readonly HintRequest<E>[] | LoadHint<any>): HintNode<E> {
  // `em.find` passes only a load hint, i.e. `{ books: "reviews" }`, `["books"]`, or `[]`.
  if (!Array.isArray(hints) || hints.length === 0 || typeof hints[0] === "string") {
    return newHintNode<E>("none", new Set(), [{ entities: [], hint: hints as LoadHint<any> }]);
  }
  const requests = hints as readonly HintRequest<E>[];
  const entitiesKind = isEntity(requests[0].entities[0]) ? "instances" : "ids";
  return newHintNode(entitiesKind, entitiesOf(requests), requests);
}

/**
 * Creates a node for `requests`, and a child node for each relation in their hints.
 *
 * `entities` has the unique entities of all the `requests`. Callers pass it in so that nodes can share one set.
 */
function newHintNode<E extends EntityOrId>(
  entitiesKind: HintNode<E>["entitiesKind"],
  entities: ReadonlySet<E>,
  requests: readonly HintRequest<E>[],
): HintNode<E> {
  // Group the requests by relation, and keep only the nested hint for the recursive call below.
  // I.e. `{ entities: [a1], hint: { books: "reviews" } }` adds `{ entities: [a1], hint: "reviews" }` to `books`.
  const requestsByKey: Record<string, HintRequest<E>[]> = {};
  for (const { entities, hint } of requests) {
    // This request still counts in `requests.length` below, so we don't load `books` for its entities
    if (!hint) continue;
    // Use `for...in` instead of `Object.entries` so batched populates don't allocate entry arrays
    // for every request, especially on empty `{}` leaf hints.
    const normalized = normalizeHint(hint) as Record<string, LoadHint<any>>;
    for (const key in normalized) {
      (requestsByKey[key] ??= []).push({ entities, hint: normalized[key] });
    }
  }

  const hints: HintNode<E>["hints"] = {};
  // Use `for...in` instead of `Object.entries` to avoid allocating `[key, keyRequests]` tuples per node.
  for (const key in requestsByKey) {
    const keyRequests = requestsByKey[key];
    // A request asks for `key` at most once, so if the lengths match, every request asked for it. Its node then has the
    // same entities as this node, so share our set instead of copying it. I.e. when populating 1,000 authors with
    // `{ books: "reviews" }`, the root, `books`, and `reviews` nodes share one set of 1,000 authors.
    //
    // Otherwise, use only the entities that need `key`, to prevent over-fetching. I.e. if we populate `a1` with `books`
    // and `a2` with `comments`, don't load the books of `a2`.
    const keyEntities = keyRequests.length === requests.length ? entities : entitiesOf(keyRequests);
    hints[key] = newHintNode(entitiesKind, keyEntities, keyRequests);
  }
  return { entitiesKind, entities, hints };
}

/** Returns the unique entities of all the `requests`. */
function entitiesOf<E extends EntityOrId>(requests: readonly HintRequest<E>[]): Set<E> {
  // It's tempting to filter out new entities here, but we need to call `.load()` on their
  // relations to ensure the `.get`s will later work, even if we don't look in the db for them.
  const entities = new Set<E>();
  for (const request of requests) {
    for (const entity of request.entities) entities.add(entity);
  }
  return entities;
}
