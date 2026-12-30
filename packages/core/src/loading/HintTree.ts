import { type Entity, isEntity } from "src/Entity.ts";
import type { DbId } from "src/keys.ts";
import type { LoadHint } from "src/loading/loadHints.ts";
import { hintKey, normalizeHint } from "src/normalizeHints.ts";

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
  /**
   * True when every node in this subtree shares this node's `entities` set.
   *
   * Lets `populateLayer` replace `entities` for the whole subtree at once instead of mapping children per parent.
   */
  isUniform: boolean;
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
    return newUniformHintNode<E>("none", new Set(), hints as LoadHint<any>);
  }
  const requests = hints as readonly HintRequest<E>[];
  const entitiesKind = isEntity(requests[0].entities[0]) ? "instances" : "ids";
  const entities = entitiesOf(requests);
  // When every request asks for the same hint, build the tree once from `requests[0].hint`.
  // This avoids looping over all `requests` at every node.
  if (requests.length === 1 || allSameHint(requests)) {
    return newUniformHintNode(entitiesKind, entities, requests[0].hint);
  }
  return newHintNode(entitiesKind, entities, requests);
}

/**
 * Returns whether every request in `requests` has the same hint by reference or `hintKey`.
 *
 * Returns `false` for equivalent hints in different shapes, i.e. `"books"` and `["books"]`,
 * so `buildHintTree` falls back to `newHintNode`.
 */
function allSameHint<E extends EntityOrId>(requests: readonly HintRequest<E>[]): boolean {
  const first = requests[0].hint;
  let firstKey: string | undefined;
  for (let i = 1; i < requests.length; i++) {
    const hint = requests[i].hint;
    // Check `===` first so callers sharing one hint reference skip `hintKey`.
    if (hint === first) continue;
    firstKey ??= hintKey(first);
    if (hintKey(hint) !== firstKey) return false;
  }
  return true;
}

/** Creates a uniform `HintNode` tree where every node shares `entities`. */
function newUniformHintNode<E extends EntityOrId>(
  entitiesKind: HintNode<E>["entitiesKind"],
  entities: ReadonlySet<E>,
  hint: LoadHint<any> | undefined,
): HintNode<E> {
  const hints: HintNode<E>["hints"] = {};
  if (hint) {
    const normalized = normalizeHint(hint) as Record<string, LoadHint<any>>;
    for (const key in normalized) {
      hints[key] = newUniformHintNode(entitiesKind, entities, normalized[key]);
    }
  }
  return { entitiesKind, entities, isUniform: true, hints };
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
  let isUniform = true;
  // Use `for...in` instead of `Object.entries` to avoid allocating `[key, keyRequests]` tuples per node.
  for (const key in requestsByKey) {
    const keyRequests = requestsByKey[key];
    // A request asks for `key` at most once, so if the lengths match, every request asked for it. Its node then has the
    // same entities as this node, so share our set instead of copying it. I.e. when 500 authors ask for
    // `{ books: "reviews" }` and 500 ask for `{ books: "comments" }`, the root and `books` nodes share one set of
    // 1,000 authors.
    //
    // Otherwise, use only the entities that need `key`, to prevent over-fetching. I.e. if we populate `a1` with `books`
    // and `a2` with `comments`, don't load the books of `a2`.
    const shared = keyRequests.length === requests.length;
    const keyEntities = shared ? entities : entitiesOf(keyRequests);
    const child =
      keyRequests.length === 1
        ? newUniformHintNode(entitiesKind, keyEntities, keyRequests[0].hint)
        : newHintNode(entitiesKind, keyEntities, keyRequests);
    if (!shared || !child.isUniform) isUniform = false;
    hints[key] = child;
  }
  return { entitiesKind, entities, isUniform, hints };
}

/** Returns the unique entities of all the `requests`. */
function entitiesOf<E extends EntityOrId>(requests: readonly HintRequest<E>[]): Set<E> {
  // It's tempting to filter out new entities here, but we need to call `.load()` on their
  // relations to ensure the `.get`s will later work, even if we don't look in the db for them.
  if (requests.length === 1) return new Set(requests[0].entities);
  const entities = new Set<E>();
  for (let i = 0; i < requests.length; i++) {
    const list = requests[i].entities;
    for (let j = 0; j < list.length; j++) entities.add(list[j]);
  }
  return entities;
}
