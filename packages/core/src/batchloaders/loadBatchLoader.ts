import { getInstanceData } from "src/BaseEntity.ts";
import { type BatchLoader } from "src/batchloaders/BatchLoader.ts";
import { type EntityManager, getEmInternalApi } from "src/EntityManager.ts";
import { type EntityMetadata } from "src/EntityMetadata.ts";
import { type DbId } from "src/keys.ts";
import { lazyExcludedSelects } from "src/queries/entityQueryUtils.ts";
import {
  type ParsedFindQuery,
  type ParsedTable,
  addTablePerClassJoinsAndClassTag,
} from "src/queries/find/QueryParser.ts";
import type { ParsedExpressionCondition } from "src/queries/parsedConditions.ts";
import { abbreviation, maybeDedupe } from "src/utils.ts";

export const loadOperation = "load";

/**
 * Batches `em.load` fetches and hydrates rows into the identity map instead of returning entities.
 * After the batch resolves, callers retrieve their entity from the internal identity map.
 */
export function loadBatchLoader(
  em: EntityManager,
  meta: EntityMetadata,
  overwriteExisting: boolean = false,
): BatchLoader<DbId> {
  return em.getBatchLoader(loadOperation, `${meta.type}-${overwriteExisting}`, async (loads) => {
    // Deduplicate `loads` so the query sends each ID once when multiple callers load the same row (i.e. many books
    // loading one author). Otherwise, Postgres returns fewer rows than `keys.length`, so the `sidecars` callback
    // below runs the missing-row scan.
    const keys = maybeDedupe(loads);

    const alias = abbreviation(meta.tableName);
    const query = buildEntityLoadQuery(meta, [{ alias, join: "primary", table: meta.tableName }], {
      kind: "column",
      alias,
      column: "id",
      dbType: meta.idDbType,
      cond: { kind: "in", value: keys },
    });
    const api = getEmInternalApi(em);
    const rowData = await api.executeFindRowData(meta, loadOperation, query, {});
    api.hydrateAndFinalize(meta.cstr, rowData, {
      overwriteExisting,
      sidecars: () => {
        // If we're missing any requested rows, mark any requested-but-not-found entities as deleted
        if (rowData.rowCount !== keys.length) {
          const foundIds = new Set<DbId>();
          for (let i = 0; i < rowData.rowCount; i++) foundIds.add(rowData.get(i, "id") as DbId);
          for (const dbId of keys) {
            if (!foundIds.has(dbId)) {
              const existingEntity = api.getEntityByDbId(meta, dbId);
              if (existingEntity) {
                getInstanceData(existingEntity).markDeletedBecauseNotFound();
              }
            }
          }
        }
      },
    });
  });
}

/**
 * Build an entity SELECT query with CTI joins, omitting any lazy columns.
 * Callers can pass a `WHERE` condition and opt out of the default `ORDER BY id`.
 */
export function buildEntityLoadQuery(
  meta: EntityMetadata,
  tables: ParsedTable[],
  condition?: ParsedExpressionCondition,
  orderById = true,
): ParsedFindQuery {
  const alias = tables[0].alias;
  const query: ParsedFindQuery = {
    selects: meta.hasLazyColumns ? lazyExcludedSelects(meta, alias) : [`"${alias}".*`],
    tables,
    ...(condition !== undefined
      ? { condition: condition.kind === "exp" ? condition : { kind: "exp", op: "and", conditions: [condition] } }
      : undefined),
    orderBys: orderById ? [{ alias, column: "id", order: "ASC" }] : [],
  };
  addTablePerClassJoinsAndClassTag(query, meta, alias, true);
  return query;
}
