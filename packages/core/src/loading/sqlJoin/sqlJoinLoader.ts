import type { BatchLoader } from "src/batchloaders/BatchLoader.ts";
import type { Entity } from "src/Entity.ts";
import type { EntityManager, EntityManagerInternalApi } from "src/EntityManager.ts";
import type { DbId } from "src/keys.ts";
import { sqlJoinEntityBatchLoader } from "src/loading/sqlJoin/entitySqlJoin.ts";
import { sqlJoinM2mBatchLoader } from "src/loading/sqlJoin/m2mSqlJoin.ts";
import { sqlJoinReverseFkBatchLoader } from "src/loading/sqlJoin/reverseFkSqlJoin.ts";
import type {
  SqlJoinM2oRootQuery,
  SqlJoinPlan,
  SqlJoinQuery,
  SqlJoinReverseFkQuery,
} from "src/loading/sqlJoin/SqlJoinPlan.ts";
import { fail } from "src/utils.ts";

/**
 * Delivers one SQL-join batch's results onto `parents`.
 *
 * Returns delivered child entities when `collectChildren` is true, a `Promise<void>` for `m2m` queries that
 * invoke `JoinRows.loadRows`, or `undefined` otherwise.
 */
export type DeliverFn = (
  parents: readonly Entity[],
  collectChildren: boolean,
) => readonly Entity[] | Promise<void> | void;

/**
 * Queues `plan`'s nested queries (`queries[1..N]`) in parallel alongside the caller's `firstHopPromise` using
 * `rootDbIds`, and pushes the resulting promise(s) onto `promises`.
 *
 * When `plan.queries[0].hasChildren` is true (there are nested `o2m`/`o2o`/`m2m` queries to deliver), waits for
 * `firstHopPromise` and all nested queries to resolve, then calls `collectFirstHopChildren()` to read the loaded
 * first-hop entities and delivers nested relations into `#loadedRelations`, existing wrappers, and `JoinRows`
 * before `promises` settles. When `plan.queries[0].hasChildren` is false (only `entity` leaves), pushes each
 * promise straight onto `promises` because entities hydrate directly into `IdentityMap` with no delivery step.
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
  const { queries } = plan;
  const firstHop = queries[0] as SqlJoinM2oRootQuery | SqlJoinReverseFkQuery;

  if (!firstHop.hasChildren) {
    promises.push(firstHopPromise);
    for (let i = 1; i < queries.length; i++) {
      promises.push(getSqlJoinBatchLoader(em, plan, queries[i]).loadAll(rootDbIds));
    }
    return;
  }

  const stepPromises: Promise<DeliverFn | void>[] = [firstHopPromise];
  for (let i = 1; i < queries.length; i++) {
    stepPromises.push(getSqlJoinBatchLoader(em, plan, queries[i]).loadAll(rootDbIds));
  }

  promises.push(
    Promise.all(stepPromises).then((deliverFns) =>
      deliverSqlJoinLoad(api, queries, deliverFns, collectFirstHopChildren()),
    ),
  );
}

/**
 * Delivers a resolved SQL-join load into `#loadedRelations`, existing wrappers, and `JoinRows` so
 * `populateCompiledLayer` finds every pre-loaded relation in memory without re-querying.
 *
 * Returns a `Promise` only when an `m2m` delivery awaits `JoinRows.loadRows` (rare: STI `m2m` targets or
 * `READ COMMITTED` snapshot skew; in the common case all targets are already in `IdentityMap` and `loadRows`
 * issues zero SQL); returns `undefined` synchronously otherwise.
 */
function deliverSqlJoinLoad(
  api: EntityManagerInternalApi,
  queries: readonly SqlJoinQuery[],
  deliverFns: readonly (DeliverFn | void)[],
  firstHopEntities: readonly Entity[],
): Promise<void> | void {
  // If the caller mutated an entity or queued a percolation edit while the SQL-join queries ran, those queries
  // missed any newly attached children. Skip delivery so `populateCompiledLayer` loads per hop instead of
  // marking those children's nested relations empty.
  if (firstHopEntities.length === 0 || api.hasPendingWrites || !api.pendingPercolate.isEmpty) return;

  let deliveredEntities: (readonly Entity[] | undefined)[] | undefined;
  let asyncDeliveries: Promise<void>[] | undefined;

  // Index `0` was already delivered by its single-hop batchloader; invoke nested delivery callbacks from index `1`.
  for (let i = 1; i < queries.length; i++) {
    const deliver = deliverFns[i];
    if (deliver === undefined) continue;
    const query = queries[i];
    const parentIndex = query.parentQueryIndex!;
    const parents = parentIndex === 0 ? firstHopEntities : deliveredEntities?.[parentIndex];
    if (parents === undefined || parents.length === 0) continue;

    const collectChildren = (query.kind === "o2m" || query.kind === "o2o") && query.hasChildren;
    const result = deliver(parents, collectChildren);
    if (result === undefined) continue;
    if (result instanceof Promise) {
      (asyncDeliveries ??= []).push(result);
    } else {
      (deliveredEntities ??= new Array(queries.length))[i] = result;
    }
  }

  if (asyncDeliveries !== undefined) {
    return asyncDeliveries.length === 1 ? asyncDeliveries[0] : Promise.all(asyncDeliveries).then(() => undefined);
  }
}

/** Returns the SQL-join `BatchLoader` for a nested `o2m`, `o2o`, `m2m`, or `entity` query. */
function getSqlJoinBatchLoader(
  em: EntityManager,
  plan: SqlJoinPlan,
  query: SqlJoinQuery,
): BatchLoader<DbId, DeliverFn> | BatchLoader<DbId, void> {
  switch (query.kind) {
    case "entity":
      return sqlJoinEntityBatchLoader(em, plan, query);
    case "m2m":
      return sqlJoinM2mBatchLoader(em, plan, query);
    case "o2m":
    case "o2o":
      return sqlJoinReverseFkBatchLoader(em, plan, query);
    case "m2o":
      return fail("Root m2o queries run via loadBatchLoader, not getSqlJoinBatchLoader");
  }
}
