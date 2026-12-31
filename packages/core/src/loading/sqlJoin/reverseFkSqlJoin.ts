import { getDbId, getForeignKeyDbId } from "src/BaseEntity.ts";
import type { BatchLoader } from "src/batchloaders/BatchLoader.ts";
import { oneToManyLoadOperation, trimList } from "src/batchloaders/oneToManyBatchLoader.ts";
import { oneToOneLoadOperation } from "src/batchloaders/oneToOneBatchLoader.ts";
import type { Entity } from "src/Entity.ts";
import { type EntityManager, type EntityManagerInternalApi, getEmInternalApi } from "src/EntityManager.ts";
import type { DbId } from "src/keys.ts";
import type { SqlJoinReverseFkQuery } from "src/loading/sqlJoin/SqlJoinPlan.ts";
import { buildJoinTables, sqlJoinBatchOperation } from "src/loading/sqlJoin/sqlJoinQueryBuilder.ts";
import { lazyExcludedSelects } from "src/queries/entityQueryUtils.ts";
import { type ParsedFindQuery, addTablePerClassJoinsAndClassTag } from "src/queries/find/QueryParser.ts";
import { EMPTY_FROZEN, abbreviation } from "src/utils.ts";

/** Batches a nested `o2m` or `o2o` SQL-join query and returns a `DeliverFn` closing over the grouped children. */
export function sqlJoinReverseFkBatchLoader(
  em: EntityManager,
  relQuery: SqlJoinReverseFkQuery,
): BatchLoader<DbId, (parents: readonly Entity[], collected: Entity[] | undefined) => void> {
  return em.getBatchLoader(sqlJoinBatchOperation, relQuery.batchKey, async (keys) => {
    const { field, ownerMeta } = relQuery.step;
    const isO2m = relQuery.kind === "o2m";
    const targetMeta = field.otherMetadata();
    const alias = abbreviation(targetMeta.tableName);
    const other = targetMeta.allFields[field.otherFieldName];

    const { tables, rootFilter } = buildJoinTables(relQuery.path, alias, keys);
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

/**
 * Delivers a nested `o2m` or `o2o` query's rows to unloaded `parents`.
 *
 * Appends children to `collected` when a deeper query needs them as parents.
 */
function deliverReverseFkQuery(
  api: EntityManagerInternalApi,
  query: SqlJoinReverseFkQuery,
  byParentId: Map<DbId, readonly Entity[]> | undefined,
  parents: readonly Entity[],
  collected: Entity[] | undefined,
): void {
  const { key, field } = query.step;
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
}
