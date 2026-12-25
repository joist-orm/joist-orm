import type { Entity } from "src/Entity.ts";
import type { TaggedId } from "src/EntityManager.ts";
import type { LoadHint } from "src/loading/loadHints.ts";
import { normalizeHint } from "src/normalizeHints.ts";

// We support preloading in `populate` with existing entities, or `load` with just ids.
// (We could ask `populate` to convert its entities to ids, but it's convenient for it
// to keep the HintTree populated with Entities so that newly-created entities can have
// their collections marked as loaded.
export type EntityOrId = Entity | TaggedId;

export type HintNode<E extends EntityOrId> = {
  /** These entities are the root entities of our preload, i.e. we use them to trim the tree to prevent over-fetching. */
  entities: Set<E>;
  /** A runtime indication of the type of `E`. */
  entitiesKind: "instances" | "ids" | "none";
  /** The hints to preload at this node, i.e. if `E` is `Author`, the `books: "reviews` or just `comments: {}`. */
  hints: { [key: string]: HintNode<E> };
};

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
export function buildHintTree<E extends EntityOrId>(
  hints: readonly { entities: readonly E[]; hint: LoadHint<any> | undefined }[] | LoadHint<any>,
): HintNode<E> {
  if (Array.isArray(hints)) {
    // This might be a top-level LoadHint string[] like ["books"]
    const isLoadHint = hints.length > 0 && typeof hints[0] === "string";
    if (isLoadHint) {
      const root: HintNode<E> = { entitiesKind: "none", entities: new Set(), hints: {} };
      addHintNode(root, [], hints as LoadHint<any>);
      return root;
    } else {
      const entitiesKind = typeof hints[0].entities[0] === "string" ? ("ids" as const) : ("instances" as const);
      const root: HintNode<E> = { entitiesKind, entities: new Set(), hints: {} };
      for (const { entities, hint } of hints) addHintNode(root, entities, hint);
      return root;
    }
  } else {
    const root: HintNode<E> = { entitiesKind: "none", entities: new Set(), hints: {} };
    addHintNode(root, [], hints as LoadHint<any>);
    return root;
  }
}

/** Adds `entities` to `node`, and to the node for each relation in `hint`; `entities` is empty for `em.find` hints. */
function addHintNode<E extends EntityOrId>(
  node: HintNode<E>,
  entities: readonly E[],
  hint: LoadHint<any> | undefined,
): void {
  // It's tempting to filter out new entities here, but we need to call `.load()` on their
  // relations to ensure the `.get`s will later work, even if we don't look in the db for them.
  for (const entity of entities) node.entities.add(entity);
  if (hint) {
    for (const [key, nestedHint] of Object.entries(normalizeHint(hint))) {
      const child = (node.hints[key] ??= { entitiesKind: node.entitiesKind, entities: new Set(), hints: {} });
      addHintNode(child, entities, nestedHint);
    }
  }
}
