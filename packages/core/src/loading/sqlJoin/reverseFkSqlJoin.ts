import { getDbId } from "src/BaseEntity.ts";
import type { BatchLoader } from "src/batchloaders/BatchLoader.ts";
import { loadReverseFkChildren } from "src/batchloaders/reverseFkBatchLoader.ts";
import type { Entity } from "src/Entity.ts";
import { type EntityManager, type EntityManagerInternalApi, getEmInternalApi } from "src/EntityManager.ts";
import type { DbId } from "src/keys.ts";
import type { SqlJoinReverseFkQuery } from "src/loading/sqlJoin/SqlJoinPlan.ts";
import { buildJoinTables, sqlJoinBatchOperation } from "src/loading/sqlJoin/sqlJoinQueryBuilder.ts";
import { EMPTY_FROZEN, abbreviation } from "src/utils.ts";

/** Batches a nested `o2m` or `o2o` SQL-join query and returns a `DeliverFn` closing over the grouped children. */
export function sqlJoinReverseFkBatchLoader(
  em: EntityManager,
  relQuery: SqlJoinReverseFkQuery,
): BatchLoader<DbId, (parents: readonly Entity[], collected: Entity[] | undefined) => void> {
  return em.getBatchLoader(sqlJoinBatchOperation, relQuery.batchKey, async (keys) => {
    const { field, ownerMeta } = relQuery.step;
    const alias = abbreviation(relQuery.path.tableName);
    const { tables, rootFilter } = buildJoinTables(relQuery.path, alias, keys);
    const api = getEmInternalApi(em);
    const byParentId = await loadReverseFkChildren(api, ownerMeta, field, tables, rootFilter);
    return (parents, collected) => deliverReverseFkQuery(api, relQuery, byParentId, parents, collected);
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
