import type { Entity } from "src/Entity.ts";
import type { EntityManager, EntityManagerInternalApi } from "src/EntityManager.ts";
import type { DbId } from "src/keys.ts";
import { sqlJoinEntityBatchLoader } from "src/loading/sqlJoin/entitySqlJoin.ts";
import { sqlJoinM2mBatchLoader } from "src/loading/sqlJoin/m2mSqlJoin.ts";
import { sqlJoinReverseFkBatchLoader } from "src/loading/sqlJoin/reverseFkSqlJoin.ts";
import type { SqlJoinPlan, SqlJoinQuery } from "src/loading/sqlJoin/SqlJoinPlan.ts";

/**
 * Deliver a shared SQL batch's results to one caller's `parents`. Each caller can request different descendants.
 * Reverse FK queries append to `children` when a later relation needs those entities as parents.
 * Otherwise the caller passes `undefined`. Only `m2m` delivery can return a promise.
 */
type DeliverFn = (parents: readonly Entity[], children: Entity[] | undefined) => void | Promise<void>;

/** Return the compiled plan if this batch can run it now, or `undefined` to load one hop at a time. */
export function getSqlJoinPlanIfRunnable(
  api: EntityManagerInternalApi,
  plan: SqlJoinPlan | undefined,
  canPeek: boolean,
): SqlJoinPlan | undefined {
  // SQL-join delivery skips already-loaded relations, so `forceReload` must reload per hop.
  // Writing directly to `#loadedRelations` would also bypass `beforeGetField` hooks.
  if (!plan || !canPeek) return undefined;
  if (hasPendingEdits(api)) return undefined;
  // Joined intermediate tables bypass `beforeFind` hooks for those intermediate entity types.
  if (api.pluginManager.hasHook("beforeFind")) return undefined;
  return plan;
}

/**
 * Queue `plan.queries` alongside the caller's `firstHopPromise` using `rootDbIds`. Add the work to `promises`
 * so `populateCompiledLayer` waits for both SQL and delivery before visiting nested hints.
 *
 * If `needsRootEntities` is true, wait for the first hop and all nested queries before calling
 * `collectFirstHopChildren()`. This gives relation queries their parents and lets `m2m` delivery reuse targets
 * from the parallel `EXISTS` queries. Entity-only plans hydrate the identity map directly and skip delivery.
 */
export function queueSqlJoinLoad(
  em: EntityManager,
  api: EntityManagerInternalApi,
  plan: SqlJoinPlan,
  rootDbIds: DbId[],
  firstHopPromise: Promise<void>,
  collectFirstHopChildren: () => readonly Entity[],
  promises: Promise<unknown>[],
): void {
  const { queries, needsRootEntities } = plan;
  // Entity queries hydrate the identity map directly. Only plans with relations need a separate delivery list.
  const pending: Promise<DeliverFn | void>[] | undefined = needsRootEntities ? [] : undefined;
  const destination = pending ?? promises;
  for (const query of queries) {
    destination.push(loadQuery(em, query, rootDbIds));
  }
  // Keep the nested results aligned with their query indices.
  destination.push(firstHopPromise);
  if (pending) {
    promises.push(
      Promise.all(pending).then((deliveries) => {
        // If a caller changed an entity or queued a percolation edit while SQL ran, joins may miss new children.
        // Skip delivery so `populateCompiledLayer` loads their relations per hop instead of marking them empty.
        if (hasPendingEdits(api)) return;
        return deliverSqlJoinLoad(queries, deliveries, collectFirstHopChildren());
      }),
    );
  }
}

/** Postgres cannot see pending writes or percolation edits, so joins could miss newly attached children. */
function hasPendingEdits(api: EntityManagerInternalApi): boolean {
  return api.hasPendingWrites || !api.pendingPercolate.isEmpty;
}

/** Batch by SQL path so concurrent hints can share a query even when they request different descendants. */
function loadQuery(em: EntityManager, query: SqlJoinQuery, ids: DbId[]): Promise<DeliverFn | void> {
  switch (query.kind) {
    case "entity":
      return sqlJoinEntityBatchLoader(em, query).loadAll(ids);
    case "m2m":
      return sqlJoinM2mBatchLoader(em, query).loadAll(ids);
    case "o2m":
    case "o2o":
      return sqlJoinReverseFkBatchLoader(em, query).loadAll(ids);
  }
}

/**
 * Deliver relations in parent order to `#loadedRelations`, existing wrappers, and `JoinRows` so the next
 * `populateCompiledLayer` pass can read them from memory.
 *
 * Return a promise only when `m2m` delivery calls `JoinRows.loadRows`. It usually finds all targets in the
 * identity map, but can issue SQL for STI subtypes or when parallel queries see different `READ COMMITTED` snapshots.
 */
function deliverSqlJoinLoad(
  queries: readonly SqlJoinQuery[],
  deliveries: readonly (DeliverFn | void)[],
  roots: readonly Entity[],
): Promise<void> | void {
  if (roots.length === 0) return;
  let children: Entity[][] | undefined;
  let pending: Promise<void>[] | undefined;
  for (let i = 0; i < queries.length; i++) {
    const query = queries[i];
    if (query.kind === "entity") continue;
    const parents = query.parentIndex === undefined ? roots : children?.[query.parentIndex];
    if (!parents?.length) continue;

    // Two hints can share a loader but only one may need to walk the delivered children.
    let collected: Entity[] | undefined;
    if (query.kind !== "m2m" && query.hasChildren) {
      collected = [];
      (children ??= [])[i] = collected;
    }
    const deliver = deliveries[i];
    if (!deliver) throw new Error(`Missing delivery for ${query.batchKey}`);
    const result = deliver(parents, collected);
    if (result) (pending ??= []).push(result);
  }
  if (pending) return pending.length === 1 ? pending[0] : Promise.all(pending).then(() => undefined);
}
