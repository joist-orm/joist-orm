import type { BatchLoader } from "src/batchloaders/BatchLoader.ts";
import { buildEntityLoadQuery, loadOperation } from "src/batchloaders/loadBatchLoader.ts";
import { type EntityManager, getEmInternalApi } from "src/EntityManager.ts";
import type { DbId } from "src/keys.ts";
import type { SqlJoinEntityQuery } from "src/loading/sqlJoin/SqlJoinPlan.ts";
import { buildJoinTables, sqlJoinBatchOperation } from "src/loading/sqlJoin/sqlJoinQueryBuilder.ts";
import type { ParsedFindQuery } from "src/queries/find/QueryParser.ts";
import { kqDot } from "src/queries/sql/keywords.ts";
import { abbreviation } from "src/utils.ts";

/** Batches a `WHERE EXISTS` query that pre-hydrates target entities into `IdentityMap`. */
export function sqlJoinEntityBatchLoader(em: EntityManager, entityQuery: SqlJoinEntityQuery): BatchLoader<DbId> {
  return em.getBatchLoader(sqlJoinBatchOperation, entityQuery.batchKey, async (keys) => {
    const { targetMeta } = entityQuery;
    const query = buildExistsTargetQuery(entityQuery, keys);
    const api = getEmInternalApi(em);
    const rowData = await api.executeFindRowData(targetMeta, loadOperation, query, {});
    api.hydrateAndFinalize(targetMeta.cstr, rowData);
  });
}

/**
 * Builds a `WHERE EXISTS (SELECT 1 FROM ... WHERE <corr> = <alias>.id AND <rootFilter>)` query.
 *
 * Uses `EXISTS` instead of `SELECT DISTINCT` so Postgres keeps a semi-join plan even after it switches a
 * prepared statement to a generic plan.
 */
function buildExistsTargetQuery(entityQuery: SqlJoinEntityQuery, keys: readonly DbId[]): ParsedFindQuery {
  const { targetMeta, fkColumn, path } = entityQuery;
  // Start EXISTS at the table that holds the FK to the target. When that table also holds the root IDs,
  // the subquery can filter `_sj0` directly without joining another table.
  const correlationAlias = "_sj0";
  const { tables, rootFilter } = buildJoinTables(path, correlationAlias, keys, 1);
  const alias = abbreviation(targetMeta.tableName);
  return buildEntityLoadQuery(targetMeta, [{ alias, join: "primary", table: targetMeta.tableName }], {
    kind: "exists",
    negate: false,
    outerAliases: [alias],
    subquery: {
      selects: ["1"],
      tables,
      condition: {
        kind: "exp",
        op: "and",
        conditions: [
          {
            kind: "raw",
            aliases: [correlationAlias, alias],
            condition: `${kqDot(correlationAlias, fkColumn)} = ${kqDot(alias, "id")}`,
            bindings: [],
            pruneable: false,
          },
          rootFilter,
        ],
      },
      orderBys: [],
    },
  });
}
