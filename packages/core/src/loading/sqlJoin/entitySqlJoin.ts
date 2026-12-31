import type { BatchLoader } from "src/batchloaders/BatchLoader.ts";
import { loadOperation } from "src/batchloaders/loadBatchLoader.ts";
import { type EntityManager, getEmInternalApi } from "src/EntityManager.ts";
import type { EntityMetadata } from "src/EntityMetadata.ts";
import type { DbId } from "src/keys.ts";
import type { SqlJoinEntityQuery } from "src/loading/sqlJoin/SqlJoinPlan.ts";
import { buildJoinTables, sqlJoinBatchOperation } from "src/loading/sqlJoin/sqlJoinQueryBuilder.ts";
import { lazyExcludedSelects } from "src/queries/entityQueryUtils.ts";
import {
  type ParsedFindQuery,
  type ParsedTable,
  addTablePerClassJoinsAndClassTag,
} from "src/queries/find/QueryParser.ts";
import type { ColumnCondition } from "src/queries/parsedConditions.ts";
import { kqDot } from "src/queries/sql/keywords.ts";
import { abbreviation } from "src/utils.ts";

/** Batches a `WHERE EXISTS` query that pre-hydrates target entities into `IdentityMap`. */
export function sqlJoinEntityBatchLoader(em: EntityManager, entityQuery: SqlJoinEntityQuery): BatchLoader<DbId> {
  return em.getBatchLoader(sqlJoinBatchOperation, entityQuery.batchKey, async (keys) => {
    const { targetMeta, fkColumn, path } = entityQuery;
    // Start EXISTS at the table that holds the FK to the target. When that table also holds the root IDs,
    // the subquery can filter `_sj0` directly without joining another table.
    const parentAlias = "_sj0";
    const { tables: subTables, rootFilter } = buildJoinTables(path, parentAlias, keys, 1);

    const query = buildExistsTargetQuery(targetMeta, subTables, parentAlias, fkColumn, rootFilter);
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
