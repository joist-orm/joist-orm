import { getDbId } from "src/BaseEntity.ts";
import type { BatchLoader } from "src/batchloaders/BatchLoader.ts";
import { manyToManyLoadOperation } from "src/batchloaders/manyToManyBatchLoader.ts";
import type { Entity } from "src/Entity.ts";
import { type EntityManager, type EntityManagerInternalApi, getEmInternalApi } from "src/EntityManager.ts";
import type { JoinRows } from "src/flush/JoinRows.ts";
import type { DbId } from "src/keys.ts";
import type { DeliverFn } from "src/loading/sqlJoin/sqlJoinLoader.ts";
import type { SqlJoinM2mQuery, SqlJoinPlan } from "src/loading/sqlJoin/SqlJoinPlan.ts";
import { appendParentJoins, sqlJoinBatchOperation } from "src/loading/sqlJoin/sqlJoinQueryBuilder.ts";
import type { ParsedFindQuery, ParsedTable } from "src/queries/find/QueryParser.ts";
import { EMPTY_FROZEN, abbreviation, groupBy } from "src/utils.ts";

/** Batches a SQL-join query on the join table for a nested `m2m` and returns a `DeliverFn` closing over the rows. */
export function sqlJoinM2mBatchLoader(
  em: EntityManager,
  plan: SqlJoinPlan,
  relQuery: SqlJoinM2mQuery,
): BatchLoader<DbId, DeliverFn> {
  return em.getBatchLoader(sqlJoinBatchOperation, relQuery.batchKey, async (keys) => {
    const { m2mMeta } = relQuery.step;
    const alias = abbreviation(m2mMeta.joinTableName);

    const tables: ParsedTable[] = [{ alias, join: "primary", table: m2mMeta.joinTableName }];
    const rootFilter = appendParentJoins(tables, plan, alias, m2mMeta.columnName, relQuery.parentQueryIndex, keys);
    const query: ParsedFindQuery = {
      selects: [`"${alias}".*`],
      tables,
      condition: { kind: "exp", op: "and", conditions: [rootFilter] },
      orderBys: m2mMeta.hasJoinTableId
        ? [{ alias, column: "id", order: "ASC" }]
        : [
            { alias, column: m2mMeta.columnName, order: "ASC" },
            { alias, column: m2mMeta.otherColumnName, order: "ASC" },
          ],
    };

    const api = getEmInternalApi(em);
    const dbRows = await api.executeFind(relQuery.step.otherMeta, manyToManyLoadOperation, query, { limit: undefined });
    // Concurrent hints share these rows, but each caller delivers only its own unloaded parents.
    const byParent = dbRows.length === 0 ? undefined : groupBy(dbRows, (row) => row[m2mMeta.columnName] as DbId);
    return (parents) => deliverM2mQuery(api, relQuery, byParent, parents);
  });
}

/**
 * Loads one `m2m` SQL-join query into `JoinRows` and delivers each unloaded parent's members.
 *
 * Runs after parents and pre-hydrated targets enter `IdentityMap`, so `JoinRows.loadRows` normally issues zero
 * SQL and resolves in a microtask. It still awaits `loadRows` for two rare cases where a target is missing from
 * `IdentityMap`: STI `m2m` targets (which skip `WHERE EXISTS`) and `READ COMMITTED` snapshot skew (when another
 * transaction inserts a join row + target between the parallel join-table and target queries). Returns `void`
 * synchronously when `JoinRows` is empty and the query returned zero rows.
 */
function deliverM2mQuery(
  api: EntityManagerInternalApi,
  query: SqlJoinM2mQuery,
  byParent: Map<DbId, Record<string, unknown>[]> | undefined,
  parents: readonly Entity[],
): Promise<void> | void {
  const { key, m2mMeta } = query.step;
  const unloaded = filterUnloaded(api, parents, key);
  if (unloaded.length === 0) return;

  // Collect rows only for the unloaded parents in this call. Another caller may have already loaded a collection
  // before a new link appeared in the database. Importing the whole batch would add that link to JoinRows
  // while the cached collection still excludes it.
  let dbRows: Record<string, unknown>[] | undefined;
  if (byParent !== undefined) {
    for (let i = 0; i < unloaded.length; i++) {
      const rows = byParent.get(getDbId(unloaded[i])!);
      if (rows === undefined) continue;
      dbRows ??= [];
      for (let j = 0; j < rows.length; j++) dbRows.push(rows[j]);
    }
  }

  const joinRows = api.joinRows(m2mMeta);
  if (joinRows.isEmpty && dbRows === undefined) {
    deliverM2mParents(api, query, unloaded, undefined);
    return;
  }

  // Pass `tuples` only when `JoinRows` already holds rows (e.g. from the opposite side) so `loadRows` clears stale ones.
  const tuples: [string, Entity][] = joinRows.isEmpty ? [] : unloaded.map((p) => [m2mMeta.columnName, p]);
  return joinRows.loadRows(tuples, dbRows ?? []).then(() => deliverM2mParents(api, query, unloaded, joinRows));
}

/** Returns the subset of `parents` whose `key` relation is unloaded, or `parents` itself when all are unloaded. */
function filterUnloaded(api: EntityManagerInternalApi, parents: readonly Entity[], key: string): readonly Entity[] {
  let unloaded: Entity[] | undefined;
  for (let i = 0; i < parents.length; i++) {
    const parent = parents[i];
    if (api.loadedRelations.isLoaded(parent, key)) {
      unloaded ??= parents.slice(0, i);
    } else if (unloaded !== undefined) {
      unloaded.push(parent);
    }
  }
  return unloaded ?? parents;
}

/**
 * Delivers `m2m` members for unloaded `parents` through `RelationDeliveryBatch`.
 *
 * Pass `joinRows` as `undefined` when both `JoinRows` and the query are empty so every unloaded parent
 * receives `EMPTY_FROZEN`.
 */
function deliverM2mParents(
  api: EntityManagerInternalApi,
  query: SqlJoinM2mQuery,
  parents: readonly Entity[],
  joinRows: JoinRows | undefined,
): void {
  const { key, field, m2mMeta } = query.step;
  const colName = m2mMeta.columnName;
  const delivery = api.loadedRelations.startDelivery(field);

  for (let p = 0; p < parents.length; p++) {
    const parent = parents[p];
    if (!api.loadedRelations.isLoaded(parent, key)) {
      const others =
        joinRows !== undefined ? (joinRows.getOthers(colName, parent, true) as readonly Entity[]) : EMPTY_FROZEN;
      delivery.deliver(parent, others);
    }
  }

  delivery.finish();
}
