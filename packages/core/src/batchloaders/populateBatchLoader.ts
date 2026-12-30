import { getDbId, getForeignKeyDbId, getInstanceData } from "src/BaseEntity.ts";
import { type BatchLoader } from "src/batchloaders/BatchLoader.ts";
import { loadBatchLoader } from "src/batchloaders/loadBatchLoader.ts";
import { manyToManyBatchLoader } from "src/batchloaders/manyToManyBatchLoader.ts";
import { oneToManyBatchLoader } from "src/batchloaders/oneToManyBatchLoader.ts";
import { oneToOneBatchLoader } from "src/batchloaders/oneToOneBatchLoader.ts";
import { type Entity } from "src/Entity.ts";
import { type EntityMetadata, type ManyToOneField } from "src/EntityMetadata.ts";
import {
  AliasAssigner,
  type DbId,
  type EntityManager,
  type ParsedFindQuery,
  addTablePerClassJoinsAndClassTag,
  getEmInternalApi,
  indexBy,
  kqDot,
} from "src/index.ts";
import { type HintNode, buildHintTree } from "src/loading/HintTree.ts";
import { type LoadHint, isUnloadedM2o, m2oNotPeekable, peekUncreatedM2o } from "src/loading/loadHints.ts";
import { hintKey } from "src/normalizeHints.ts";
import { getRelationFromMaybePolyKey, isPolyHint } from "src/reactivity/reactiveHints.ts";
import { BasePropertyImpl } from "src/relations/hasProperty.ts";
import { ReactiveFieldImpl } from "src/relations/ReactiveField.ts";
import { ReactiveManyToManyImpl } from "src/relations/ReactiveManyToMany.ts";
import { ReactiveReferenceImpl } from "src/relations/ReactiveReference.ts";
import { hasAnyKey } from "src/utils.ts";

export const populateOperation = "populate";

export function populateBatchLoader(
  em: EntityManager,
  meta: EntityMetadata,
  hint: LoadHint<any>,
  mode: "preload" | "intermixed",
  opts: { forceReload?: boolean } = {},
): BatchLoader<{ entities: readonly Entity[]; hint: LoadHint<any> }> {
  // For batching populates, we want different levels of course-ness:
  // - preloading populates that are only SQL should be batched together as much as possible, but
  // - intermixed populates (some with custom relations) should be batched as separately as possible
  //   (while still batching identical populates together) to reduce the chance of promise deadlocks.
  //
  // I.e. if we know this is a sql-only hint, we can batch all loads for a given entity
  // together do leverage join-based preloading.
  //
  // However, intermixed batches can be prone to promise deadlocking (one relation .load getting
  // stuck in a batch that is asking for its own dependencies to load), so if this is an intermixed
  // hint, then use a batch key that includes the hint itself, which will make it unlikely
  // for non-sql relations to deadlock on each other/themselves.
  const batchKey =
    mode === "preload" ? `${meta.tagName}:${opts.forceReload}` : `${meta.tagName}:${hintKey(hint)}:${opts.forceReload}`;
  return em.getBatchLoader(populateOperation, batchKey, async (populates) => {
    const api = getEmInternalApi(em);
    async function populateLayer(layerMeta: EntityMetadata | undefined, layerNode: HintNode<Entity>): Promise<void> {
      // Skip join-based preloading if nothing in this layer needs loading. If any entity in the list
      // needs loading, just load everything
      const { preloader } = api;
      // We may not have a layerMeta if we're going through non-field properties
      if (preloader && layerMeta && needsLayerPreload(layerNode, opts.forceReload)) {
        // Do an up-front SQL call of `select id, ...preloads... from table`,
        const assigner = new AliasAssigner();
        const meta = layerMeta;
        const alias = assigner.getAlias(meta.tableName);
        const entities = [...layerNode.entities].filter((e) => !e.isNewEntity);
        const ids = entities.map((e) => getDbId(e)!);
        // Create a ParsedFindQuery for `addPreloading` to inject joins into
        const query: ParsedFindQuery = {
          // We already have the entities loaded, so can do just `SELECT a.id` + the preload columns
          selects: [kqDot(alias, "id")],
          tables: [{ alias, join: "primary", table: meta.tableName }],
          condition: {
            kind: "exp",
            op: "and",
            conditions: [
              { kind: "column", alias, column: "id", dbType: meta.idDbType, cond: { kind: "in", value: ids } },
            ],
          },
          orderBys: [],
        };
        // If we're selecting from small_publishers, join in our base class in case
        // the preloader wants to join on a column like `publishers.group_id`
        addTablePerClassJoinsAndClassTag(query, meta, alias, false);
        const hydrator = preloader.addPreloading(meta, layerNode, query);
        if (hydrator) {
          const rows = await api.executeFind(meta, populateOperation, query, {});
          const entitiesById = indexBy(entities, (e) => getDbId(e)!);
          const entitiesInOrder = rows.map((row) => entitiesById.get(row["id"] as DbId));
          hydrator(rows, entitiesInOrder);
        }
      }

      // First, batch SQL relations and let each derived field or property load the data it needs.
      const batchPromises = new Set<Promise<void>>();
      const relationsToPreload: { preload(): void }[] = [];
      const fallbackPromises: (Promise<any> | undefined)[] = [];
      // Tracks m2os loaded directly into the identity map so `checkNotFoundM2os` can preload any missing targets.
      let directM2oLoads: [string, Entity[]][] | undefined;

      for (const [key, tree] of Object.entries(layerNode.hints)) {
        const field = layerMeta?.allFields[key];
        // Hoist the poly-key parsing out of the per-entity loop; most keys are not poly
        const isPoly = isPolyHint(key);
        let loader: BatchLoader<any> | undefined;
        let batchPromise: Promise<void> | undefined;
        let directM2oEntities: Entity[] | undefined;
        for (const entity of tree.entities) {
          // Load uncreated m2os straight into the identity map to avoid allocating `ManyToOneReference` instances.
          if (!isPoly && !opts.forceReload) {
            const peeked = peekUncreatedM2o(entity, key);
            if (peeked !== m2oNotPeekable) {
              if (isUnloadedM2o(peeked)) {
                // When `layerMeta` defines this m2o, use its base target metadata so a CTI subtype doesn't narrow
                // the shared loader. For subtype-only m2os (or unknown `layerMeta`), read the entity's own field.
                const targetLoader =
                  field?.kind === "m2o"
                    ? (loader ??= loadBatchLoader(em, field.otherMetadata()))
                    : loadBatchLoader(
                        em,
                        (getInstanceData(entity).metadata.allFields[key] as ManyToOneField).otherMetadata(),
                      );
                batchPromises.add(targetLoader.load(peeked));
                (directM2oEntities ??= []).push(entity);
              }
              continue;
            }
          }
          const relation = isPoly ? getRelationFromMaybePolyKey(entity, key) : (entity as any)[key];
          // This happens to let through non-relation hints like 'name' on user, which wasn't intentional,
          // but currently doesn't blow up (somehow), and is depended on by internal tests.
          if (!relation || typeof relation.load !== "function") {
            // We don't want to throw on poly hints, because they're not actually loaded on the entity
            if (isPoly) continue;
            throw new Error(`Invalid load hint '${key}' on ${entity}`);
          }

          if (relation.isLoaded && !opts.forceReload) continue;
          if (relation.isPreloaded) {
            relation.preload();
            continue;
          }

          // Populating a derived field (ReactiveField, ReactiveReference, etc.) uses its stored value,
          // even if a mutation might have changed it, instead of loading its whole load hint to recalculate
          // it like `.load()` does. That way one derived field can depend on another derived field without
          // pulling in the other's subgraph. This includes `forceReload` populates, i.e. `em.recalc` reloading
          // one field's hint shouldn't recalculate every derived field in that hint.
          // We check the relation instead of `field.derived`, b/c `layerMeta` might be a base type that doesn't
          // have a subtype's derived field. AsyncReactiveFields aren't included, b/c their stored value can be
          // stale without a tracked mutation (see `AsyncReactiveFieldImpl.load`), so they keep the usual path:
          // the `isLoaded` skip above, otherwise the `.load()` fallback below.
          if (usesStoredValue(relation)) {
            fallbackPromises.push(relation.loadStored());
            continue;
          }

          // Populate ignores the result of `.load()`, so ask the property to load its dependencies
          // and skip the calculation here. That way we only calculate the value if a caller reads `.get`.
          if (relation instanceof BasePropertyImpl) {
            fallbackPromises.push(relation.loadDependencies(opts.forceReload));
            continue;
          }

          // For non-derived SQL relations on existing entities, use batch loaders directly
          // (1 shared promise per batch instead of per-entity async overhead).
          // Skip new entities (no id).
          if (!entity.isNewEntity && field) {
            if (field.kind === "o2m") {
              batchPromise = (loader ??= oneToManyBatchLoader(em, relation)).load(entity);
              relationsToPreload.push(relation);
              continue;
            } else if (field.kind === "m2m") {
              batchPromise = (loader ??= manyToManyBatchLoader(em, relation)).load({
                columnName: relation.columnName,
                entity,
              });
              relationsToPreload.push(relation);
              continue;
            } else if (field.kind === "o2o") {
              batchPromise = (loader ??= oneToOneBatchLoader(em, relation)).load(entity);
              relationsToPreload.push(relation);
              continue;
            } else if (field.kind === "m2o") {
              const otherMeta = field.otherMetadata();
              const dbId = getForeignKeyDbId(entity, otherMeta, field.fieldName, field.serde.columns[0].columnName);
              if (dbId !== undefined) {
                batchPromise = (loader ??= loadBatchLoader(em, otherMeta)).load(dbId);
                relationsToPreload.push(relation);
                continue;
              }
            }
          }
          fallbackPromises.push(relation.load(opts));
        }
        if (batchPromise) batchPromises.add(batchPromise);
        if (directM2oEntities) (directM2oLoads ??= []).push([key, directM2oEntities]);
      }

      if (batchPromises.size > 0 || fallbackPromises.length > 0) {
        await Promise.all([Promise.all(batchPromises), Promise.all(fallbackPromises)]);
      }
      for (const relation of relationsToPreload) {
        relation.preload();
      }
      if (directM2oLoads) {
        checkNotFoundM2os(directM2oLoads);
      }

      // 2nd breadth-width pass to do nested load hints, this will fan out at the sibling level.
      // i.e. populateLayer(...reviews...) & populateLayer(...comments...)
      let nestedLoadPromises: (Promise<void> | undefined)[] | undefined;
      for (const key in layerNode.hints) {
        const tree = layerNode.hints[key];
        if (!hasAnyKey(tree.hints)) continue;

        if (tree.isUniform) {
          // Every node in `tree` has the same parents, so they all get the same children.
          // Collect those children into one set instead of building the `childrenByParent` and `childrenOf` maps.
          const next = new Set<Entity>();
          for (const entity of tree.entities) {
            addChildren(next, getRawChildValue(entity, key, opts.forceReload));
          }
          if (next.size === 0) continue;
          assignEntities(tree, next);
        } else {
          // Map each parent to its loaded children, i.e. [a1, a2, a3] -> each author's books.
          const childrenByParent = new Map<Entity, ChildrenEntities>();
          for (const entity of tree.entities) {
            const value = getRawChildValue(entity, key, opts.forceReload);
            // Skip nullish values and empty collections so `childrenByParent.size === 0` catches all-empty layers.
            if (value != null && !isEmptyCollection(value)) {
              childrenByParent.set(entity, value);
            }
          }
          if (childrenByParent.size === 0) continue;

          // Rewrite our node.entities to be the next layer of children, i.e. children will be all books, for all of
          // `[a1, a2, a3]`, but only the books of `a2` need to recurse into `book: reviews` and only the books of
          // `a3` need to recurse into `book: comments`, so swap `node.entities` (which is currently authors)
          // with the books. This is what prevents our dataloader-merged TreeHint from over-fetching and loading
          // the superset load hint for all entities.
          //
          // Nodes may share a set of parents (see `newHintNode`). `childrenOf` maps each set of parents to the set of
          // their children, so that those nodes share the children too. I.e. when `a1` asks for
          // `{ books: { reviews: "author" } }` and `a2` asks for `{ books: "comments" }`, the `reviews` and `author`
          // nodes share one set of `a1`'s books.
          //
          // Create a new map for each `key`, because an author has different children for `books` and `publisher`.
          const childrenOf = new Map<ReadonlySet<Entity>, Set<Entity>>();
          rewriteEntities(tree, childrenByParent, childrenOf);
        }

        const nextMeta = (layerMeta?.allFields[key] as any)?.otherMetadata?.();
        (nestedLoadPromises ??= []).push(populateLayer(nextMeta, tree));
      }
      if (nestedLoadPromises) await Promise.all(nestedLoadPromises);
    }

    await populateLayer(meta, buildHintTree(populates));
  });
}

/**
 * Whether `em.populate` should use `relation`'s stored value, i.e. it's a ReactiveField, (Async)ReactiveReference,
 * or ReactiveManyToMany.
 */
function usesStoredValue(relation: unknown): relation is { loadStored(): Promise<unknown> } {
  return (
    relation instanceof ReactiveFieldImpl ||
    relation instanceof ReactiveReferenceImpl ||
    relation instanceof ReactiveManyToManyImpl
  );
}

/** Returns whether any relation in `layerNode` still needs SQL preloading. */
function needsLayerPreload(layerNode: HintNode<Entity>, forceReload: boolean | undefined): boolean {
  for (const [key, hint] of Object.entries(layerNode.hints)) {
    for (const entity of hint.entities) {
      // Check uncreated m2os in the identity map first so this pre-scan does not allocate `ManyToOneReference` instances.
      if (!forceReload) {
        const peeked = peekUncreatedM2o(entity, key);
        if (peeked !== m2oNotPeekable) {
          // The m2o's target row is not in memory yet, so this layer needs the preloader to fetch it.
          if (isUnloadedM2o(peeked)) return true;
          // The m2o is already resolved (unset FK or target already in memory); skip reading `entity[key]`.
          continue;
        }
      }
      const rel = (entity as any)[key];
      // Check `=== false` so keys that aren't on this entity (i.e. poly keys like `books@Author` or
      // subtype-only keys, where `rel?.isLoaded` is undefined) don't trigger a preload, and skip
      // relations whose data is already in memory or the preloader cache (`isPreloaded`).
      if (rel?.isLoaded === false && !rel.isPreloaded) return true;
    }
  }
  return false;
}

/**
 * Checks whether any uncreated m2o targets were not returned by the batch query and preloads them.
 *
 * I.e. `["author", [b1, b2, b3]]` checks whether each book's author was found during the batch load.
 *
 * A row can be missing if another transaction deleted it after the child loaded, Postgres RLS hid it, or the
 * column has no database FK constraint. Calling `preload()` caches `undefined` so `.get` does not throw "was not loaded".
 */
function checkNotFoundM2os(directM2oLoads: [string, Entity[]][]): void {
  for (const [key, entities] of directM2oLoads) {
    for (const entity of entities) {
      const peeked = peekUncreatedM2o(entity, key);
      if (isUnloadedM2o(peeked)) {
        (entity as any)[key].preload();
      } else if (peeked === m2oNotPeekable) {
        // A concurrent caller may have accessed `entity[key]` during the batch load without loading it.
        const rel = (entity as any)[key];
        if (!rel.isLoaded) rel.preload();
      }
    }
  }
}

/** A single loaded child entity or a collection's zero-copy backing array or `Set`. */
type ChildrenEntities = Entity | readonly Entity[] | ReadonlySet<Entity>;

/** Replaces `entities` on every node in a uniform `HintNode` subtree with `next`. */
function assignEntities(node: HintNode<Entity>, next: ReadonlySet<Entity>): void {
  // Reassign instead of mutating the old set because sibling nodes may still share it (see `HintNode.entities`).
  node.entities = next;
  for (const childKey in node.hints) assignEntities(node.hints[childKey], next);
}

/** Replaces each node's parent set in `node` with the matching child set, preserving sharing across nodes. */
function rewriteEntities(
  node: HintNode<Entity>,
  childrenByParent: Map<Entity, ChildrenEntities>,
  childrenOf: Map<ReadonlySet<Entity>, Set<Entity>>,
): void {
  let next = childrenOf.get(node.entities);
  if (!next) {
    childrenOf.set(node.entities, (next = new Set()));
    for (const entity of node.entities) {
      addChildren(next, childrenByParent.get(entity));
    }
  }
  // Don't change the old set in place, because other nodes may still need it. I.e. the `publisher` node needs
  // the authors to find their publishers.
  node.entities = next;
  // Use `for...in` instead of `Object.values(...).forEach(...)` to avoid allocating an array and closure per node.
  for (const childKey in node.hints) rewriteEntities(node.hints[childKey], childrenByParent, childrenOf);
}

/**
 * Returns the loaded child entity, array, or set for `entity[key]`, or `undefined` when the relation is unset or
 * absent.
 *
 * Returns single entities directly instead of wrapping them in an array. Collection results are unsorted backing
 * storage and include deleted members.
 */
function getRawChildValue(
  entity: Entity,
  key: string,
  forceReload: boolean | undefined,
): ChildrenEntities | null | undefined {
  if (!forceReload) {
    // Read uncreated m2os from the identity map so we don't allocate `ManyToOneReference` instances.
    const peeked = peekUncreatedM2o(entity, key);
    if (peeked !== m2oNotPeekable && !isUnloadedM2o(peeked)) {
      // Include deleted targets to match `getWithDeleted` below.
      return peeked;
    }
  }
  const relation = getRelationFromMaybePolyKey(entity, key);
  if (!relation) return undefined;
  // `loadedMembers` is zero-copy (returns the collection's backing array or `Set` directly), so `em.populate`
  // skips copying, filtering, sorting, and freezing collection views. It includes deleted rows and bypasses
  // visibility hooks, matching `getWithDeleted` in trusted context.
  const members = (relation as { loadedMembers?: readonly Entity[] | ReadonlySet<Entity> }).loadedMembers;
  if (members !== undefined) return members;
  // Population runs in trusted context, so these getters return all values regardless of visibility.
  return "getWithDeleted" in relation ? relation.getWithDeleted : relation.get;
}

/** Returns whether `value` is an empty array or `Set`. */
function isEmptyCollection(value: ChildrenEntities): boolean {
  return Array.isArray(value) ? value.length === 0 : value instanceof Set && value.size === 0;
}

/** Adds a single entity, array, or set of entities to `out`, ignoring `null` and `undefined`. */
function addChildren(out: Set<Entity>, value: ChildrenEntities | null | undefined): void {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) out.add(value[i]);
  } else if (value instanceof Set) {
    value.forEach((e) => out.add(e));
  } else if (value != null) {
    out.add(value as Entity);
  }
}
