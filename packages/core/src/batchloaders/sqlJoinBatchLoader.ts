import { getDbId, getForeignKeyDbId } from "src/BaseEntity.ts";
import { type BatchLoader } from "src/batchloaders/BatchLoader.ts";
import { loadOperation } from "src/batchloaders/loadBatchLoader.ts";
import { manyToManyLoadOperation } from "src/batchloaders/manyToManyBatchLoader.ts";
import { oneToManyLoadOperation, trimList } from "src/batchloaders/oneToManyBatchLoader.ts";
import { oneToOneLoadOperation } from "src/batchloaders/oneToOneBatchLoader.ts";
import { type Entity } from "src/Entity.ts";
import { type EntityManager, type EntityManagerInternalApi, getEmInternalApi } from "src/EntityManager.ts";
import { type EntityMetadata } from "src/EntityMetadata.ts";
import { type JoinRows } from "src/flush/JoinRows.ts";
import { type DbId } from "src/keys.ts";
import {
  type SqlJoinEntityQuery,
  type SqlJoinM2mQuery,
  type SqlJoinM2oRootQuery,
  type SqlJoinPlan,
  type SqlJoinQuery,
  type SqlJoinReverseFkQuery,
} from "src/loading/CompiledHintPlan.ts";
import { lazyExcludedSelects } from "src/queries/entityQueryUtils.ts";
import {
  type ParsedFindQuery,
  type ParsedTable,
  addTablePerClassJoinsAndClassTag,
} from "src/queries/find/QueryParser.ts";
import { type ColumnCondition } from "src/queries/parsedConditions.ts";
import { kqDot } from "src/queries/sql/keywords.ts";
import { EMPTY_FROZEN, abbreviation, assertNever, fail, maybeDedupe } from "src/utils.ts";

// SQL-join loaders use a dedicated `BatchLoader` operation so their `DbId`-keyed batches never collide with
// single-hop `o2m-load`, `o2o-load`, `m2m-load`, or `load` loaders. Overlapping hints in the same tick still
// share one query per common hop. I.e. if one caller runs `em.populate(a1, { books: { reviews: "critic" } })`
// and another runs `em.populate(a2, { books: "reviews" })`, both share `o2m:BookReview:book_id|books.author_id`.
// They then load both authors' reviews in one `WHERE _sj0.author_id = ANY($1)` query.
const sqlJoinBatchOperation = "sql-join";

/**
 * Delivers one SQL-join batch's results onto `parents`.
 *
 * Returns delivered child entities when `collectChildren` is true, a `Promise<void>` for `m2m` queries that
 * invoke `JoinRows.loadRows`, or `undefined` otherwise.
 */
type DeliverFn = (parents: readonly Entity[], collectChildren: boolean) => readonly Entity[] | Promise<void> | void;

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

/**
 * Delivers a nested `o2m` or `o2o` query's rows to unloaded `parents`.
 *
 * Returns the delivered children when `collectChildren` is true (a deeper query in `SqlJoinPlan.queries` uses
 * this query as its parent). Returns `undefined` when `collectChildren` is false or zero children are delivered.
 */
function deliverReverseFkQuery(
  api: EntityManagerInternalApi,
  query: SqlJoinReverseFkQuery,
  byParentId: Map<DbId, readonly Entity[]> | undefined,
  parents: readonly Entity[],
  collectChildren: boolean,
): readonly Entity[] | undefined {
  const { key, field } = query.step;
  const collected = collectChildren ? ([] as Entity[]) : undefined;
  const delivery = api.loadedRelations.startDelivery(field);

  for (let p = 0; p < parents.length; p++) {
    const parent = parents[p];
    // Skip already-loaded parents and omit their children from `collected`. Another transaction may have moved
    // those cached children in Postgres, so deeper SQL joins would miss them and mark their nested relations
    // empty. `populateCompiledLayer` still walks those cached children and loads any unloaded relations per hop.
    if (!api.loadedRelations.isLoaded(parent, key)) {
      const list = byParentId?.get(getDbId(parent)!) ?? EMPTY_FROZEN;
      delivery.deliver(parent, list);
      if (collected !== undefined) {
        for (let j = 0; j < list.length; j++) collected.push(list[j]);
      }
    }
  }

  delivery.finish();
  return collected !== undefined && collected.length > 0 ? collected : undefined;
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
  dbRows: any[] | undefined,
  parents: readonly Entity[],
): Promise<void> | void {
  const { key, m2mMeta } = query.step;
  const unloaded = filterUnloaded(api, parents, key);
  if (unloaded.length === 0) return;

  // When some parents were already loaded, drop their rows so we never import externally added join rows into `JoinRows`.
  if (unloaded !== parents && dbRows !== undefined) {
    const unloadedIds = new Set(unloaded.map((p) => getDbId(p)!));
    dbRows = dbRows.filter((row) => unloadedIds.has(row[m2mMeta.columnName] as DbId));
  }

  const joinRows = api.joinRows(m2mMeta);
  if (joinRows.isEmpty && (dbRows === undefined || dbRows.length === 0)) {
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

/** Batches a nested `o2m` or `o2o` SQL-join query and returns a `DeliverFn` closing over the grouped children. */
function sqlJoinReverseFkBatchLoader(
  em: EntityManager,
  plan: SqlJoinPlan,
  relQuery: SqlJoinReverseFkQuery,
): BatchLoader<DbId, DeliverFn> {
  return em.getBatchLoader(sqlJoinBatchOperation, relQuery.batchKey, async (keys) => {
    const { field, ownerMeta } = relQuery.step;
    const isO2m = relQuery.kind === "o2m";
    const targetMeta = field.otherMetadata();
    const alias = abbreviation(targetMeta.tableName);
    const other = targetMeta.allFields[field.otherFieldName];

    const tables: ParsedTable[] = [{ alias, join: "primary", table: targetMeta.tableName }];
    const rootFilter = appendParentJoins(tables, plan, alias, field.otherColumnName, relQuery.parentQueryIndex!, keys);
    const query: ParsedFindQuery = {
      selects: targetMeta.hasLazyColumns ? lazyExcludedSelects(targetMeta, alias) : [`"${alias}".*`],
      tables,
      condition: { kind: "exp", op: "and", conditions: [rootFilter] },
      orderBys: isO2m ? [{ alias, column: "id", order: "ASC" }] : [],
    };
    addTablePerClassJoinsAndClassTag(query, targetMeta, alias, true);

    const api = getEmInternalApi(em);
    const operation = isO2m ? oneToManyLoadOperation : oneToOneLoadOperation;
    const rowData = await api.executeFindRowData(targetMeta, operation, query, {});
    const children = api.hydrateAndFinalize(targetMeta.cstr, rowData);
    if (children.length === 0) {
      return (parents, collectChildren) => deliverReverseFkQuery(api, relQuery, undefined, parents, collectChildren);
    }

    const isPoly = other.kind === "poly";
    const byParentId = new Map<DbId, Entity[]>();
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      const ownerDbId = getForeignKeyDbId(child, ownerMeta, field.otherFieldName, field.otherColumnName, isPoly);
      if (ownerDbId === undefined) continue;
      if (isO2m) {
        const list = byParentId.get(ownerDbId);
        if (list !== undefined) list.push(child);
        else byParentId.set(ownerDbId, [child]);
      } else {
        byParentId.set(ownerDbId, [child]);
      }
    }
    if (isO2m) byParentId.forEach(trimList);
    return (parents, collectChildren) => deliverReverseFkQuery(api, relQuery, byParentId, parents, collectChildren);
  });
}

/** Batches a SQL-join query on the join table for a nested `m2m` and returns a `DeliverFn` closing over the rows. */
function sqlJoinM2mBatchLoader(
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
    const rows = dbRows.length === 0 ? undefined : dbRows;
    return (parents) => deliverM2mQuery(api, relQuery, rows, parents);
  });
}

/** Batches a `WHERE EXISTS` query that pre-hydrates target entities into `IdentityMap`. */
function sqlJoinEntityBatchLoader(
  em: EntityManager,
  plan: SqlJoinPlan,
  entityQuery: SqlJoinEntityQuery,
): BatchLoader<DbId> {
  return em.getBatchLoader(sqlJoinBatchOperation, entityQuery.batchKey, async (keys) => {
    const { targetMeta, fkColumn, parentQueryIndex } = entityQuery;
    // The FK lives on `queries[parentQueryIndex]`'s table, so the `EXISTS` subquery starts there (`_sj0`)
    // and joins ancestor tables only when that parent has its own parent (`parent.nextParentIndex !== undefined`).
    // I.e. `Author -> books -> publisher` (`parentQueryIndex === 0`) scans `books AS _sj0` with no extra join.
    const parentAlias = "_sj0";
    const parent = resolveParentTable(plan, parentQueryIndex);
    const subTables: ParsedTable[] = [{ alias: parentAlias, join: "primary", table: parent.tableName }];
    const rootFilter =
      parent.nextParentIndex === undefined
        ? buildRootFilter(parentAlias, parent.fkColumn, plan.rootIdDbType, keys)
        : appendParentJoins(subTables, plan, parentAlias, parent.fkColumn, parent.nextParentIndex, keys, 1);

    const query = buildExistsTargetQuery(targetMeta, subTables, parentAlias, fkColumn, rootFilter);
    const api = getEmInternalApi(em);
    const rowData = await api.executeFindRowData(targetMeta, loadOperation, query, {});
    api.hydrateAndFinalize(targetMeta.cstr, rowData);
  });
}

/** Returns the table, FK column to its parent, and next parent index for `plan.queries[queryIndex]`. */
function resolveParentTable(
  plan: SqlJoinPlan,
  queryIndex: number,
): { tableName: string; fkColumn: string; nextParentIndex: number | undefined } {
  const parent = plan.queries[queryIndex];
  if (parent.kind === "m2o") {
    return { tableName: parent.step.otherMeta.tableName, fkColumn: "id", nextParentIndex: undefined };
  } else if (parent.kind === "m2m") {
    return {
      tableName: parent.step.m2mMeta.joinTableName,
      fkColumn: parent.step.m2mMeta.columnName,
      nextParentIndex: parent.parentQueryIndex,
    };
  } else if (parent.kind === "o2m" || parent.kind === "o2o") {
    return {
      tableName: parent.step.field.otherMetadata().tableName,
      fkColumn: parent.step.field.otherColumnName,
      nextParentIndex: parent.parentQueryIndex,
    };
  } else if (parent.kind === "entity") {
    return fail("Entity queries cannot be parents in SqlJoinPlan");
  } else {
    return assertNever(parent.kind);
  }
}

/**
 * Appends `INNER JOIN` clauses walking `parentQueryIndex` back to `plan.queries[0]` and returns the root
 * filter `<rootAlias>.<fkColumn> = ANY($1)`.
 *
 * I.e. for `Author -> books -> reviews -> comment` starting from `comments c` (`parent_book_review_id`,
 * `parentQueryIndex: 1`), appends `JOIN book_reviews _sj0 ON c.parent_book_review_id = _sj0.id` and
 * `JOIN books _sj1 ON _sj0.book_id = _sj1.id`, returning `_sj1.author_id = ANY($1)`.
 */
function appendParentJoins(
  tables: ParsedTable[],
  plan: SqlJoinPlan,
  childAlias: string,
  childFk: string,
  parentQueryIndex: number,
  keys: readonly DbId[],
  nextAliasIndex = 0,
): ColumnCondition {
  let idx = parentQueryIndex;
  let curAlias = childAlias;
  let curFk = childFk;
  let aliasIndex = nextAliasIndex;
  while (true) {
    // Under a root `m2o` step (`queries[0].kind === "m2o"`), `keys` are already the first-hop table's
    // own IDs, so filter `curAlias.curFk = ANY($1)` directly instead of joining that table on its primary key.
    if (idx === 0 && plan.queries[0].kind === "m2o") {
      return buildRootFilter(curAlias, curFk, plan.rootIdDbType, keys);
    }
    const alias = `_sj${aliasIndex++}`;
    const parent = resolveParentTable(plan, idx);
    tables.push({
      join: "inner",
      alias,
      table: parent.tableName,
      col1: kqDot(curAlias, curFk),
      col2: kqDot(alias, "id"),
    });
    if (parent.nextParentIndex === undefined) {
      return buildRootFilter(alias, parent.fkColumn, plan.rootIdDbType, keys);
    }
    curAlias = alias;
    curFk = parent.fkColumn;
    idx = parent.nextParentIndex;
  }
}

/** Builds the root predicate `<alias>.<fkColumn> = ANY($1)`. */
function buildRootFilter(
  alias: string,
  fkColumn: string,
  rootIdDbType: string,
  keys: readonly DbId[],
): ColumnCondition {
  return {
    kind: "column",
    alias,
    column: fkColumn,
    dbType: rootIdDbType,
    cond: { kind: "in", value: maybeDedupe(keys) },
  };
}

/**
 * Builds a `WHERE EXISTS (SELECT 1 FROM ... WHERE <corr> = <alias>.id AND <rootFilter>)` query.
 *
 * Uses `EXISTS` instead of `SELECT DISTINCT` so Postgres keeps a semi-join plan even after it switches a
 * prepared statement to a generic plan.
 */
function buildExistsTargetQuery(
  targetMeta: EntityMetadata,
  subTables: ParsedTable[],
  correlationAlias: string,
  correlationColumn: string,
  rootFilter: ColumnCondition,
): ParsedFindQuery {
  const alias = abbreviation(targetMeta.tableName);
  const query: ParsedFindQuery = {
    selects: targetMeta.hasLazyColumns ? lazyExcludedSelects(targetMeta, alias) : [`"${alias}".*`],
    tables: [{ alias, join: "primary", table: targetMeta.tableName }],
    condition: {
      kind: "exp",
      op: "and",
      conditions: [
        {
          kind: "exists",
          negate: false,
          outerAliases: [alias],
          subquery: {
            selects: ["1"],
            tables: subTables,
            condition: {
              kind: "exp",
              op: "and",
              conditions: [
                {
                  kind: "raw",
                  aliases: [correlationAlias, alias],
                  condition: `${kqDot(correlationAlias, correlationColumn)} = ${kqDot(alias, "id")}`,
                  bindings: [],
                  pruneable: false,
                },
                rootFilter,
              ],
            },
            orderBys: [],
          },
        },
      ],
    },
    orderBys: [{ alias, column: "id", order: "ASC" }],
  };
  addTablePerClassJoinsAndClassTag(query, targetMeta, alias, true);
  return query;
}
