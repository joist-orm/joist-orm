import { getInstanceData } from "src/BaseEntity.ts";
import { type BatchLoader } from "src/batchloaders/BatchLoader.ts";
import { type EntityManager, getEmInternalApi } from "src/EntityManager.ts";
import { type EntityMetadata } from "src/EntityMetadata.ts";
import { type DbId } from "src/keys.ts";
import { buildHintTree } from "src/loading/HintTree.ts";
import type { LoadHint } from "src/loading/loadHints.ts";
import { lazyExcludedSelects } from "src/queries/entityQueryUtils.ts";
import { type ParsedFindQuery, addTablePerClassJoinsAndClassTag } from "src/queries/find/QueryParser.ts";
import { abbreviation, maybeDedupe } from "src/utils.ts";

export const loadOperation = "load";

/**
 * Either a bare `DbId` (the common zero-allocation case) or a batch of `DbId`s paired with a
 * `LoadHint` when the join preloader needs to inject lateral joins into the SELECT.
 */
export type LoadBatchKey = DbId | { dbIds: readonly DbId[]; hint: LoadHint<any> };

/**
 * Batches em.load-style fetches, writing to identity map (via hydrate) instead of returning values.
 * After the batch resolves, callers retrieve their entity from the internal identity map.
 *
 * Callers pass bare `DbId`s unless both a `LoadHint` and a preloader are active, avoiding per-ID
 * wrapper objects on the common path.
 */
export function loadBatchLoader(
  em: EntityManager,
  meta: EntityMetadata,
  overwriteExisting: boolean = false,
): BatchLoader<LoadBatchKey> {
  return em.getBatchLoader(loadOperation, `${meta.type}-${overwriteExisting}`, async (loads) => {
    let hasHinted = false;
    for (let i = 0; i < loads.length; i++) {
      if (typeof loads[i] === "object") {
        hasHinted = true;
        break;
      }
    }

    let keys: DbId[];
    let hintedLoads: { entities: readonly DbId[]; hint: LoadHint<any> | undefined }[] | undefined;
    if (!hasHinted) {
      // Deduplicate `loads` so the query sends each ID once when multiple callers load the same row (i.e. many books
      // loading one author). Otherwise, Postgres returns fewer rows than `keys.length`, so the `sidecars` callback
      // below runs the missing-row scan.
      keys = maybeDedupe(loads as DbId[]);
    } else {
      const unique = new Set<DbId>();
      hintedLoads = [];
      let hasUnhinted = false;
      for (let i = 0; i < loads.length; i++) {
        const load = loads[i];
        if (typeof load === "object") {
          for (let j = 0; j < load.dbIds.length; j++) unique.add(load.dbIds[j]);
          hintedLoads.push({ entities: load.dbIds, hint: load.hint });
        } else {
          hasUnhinted = true;
          unique.add(load);
        }
      }
      keys = [...unique];
      // Include unhinted batch IDs in `root.entities` so `JsonAggregatePreloader` knows the hint only covers a subset.
      if (hasUnhinted) hintedLoads.push({ entities: keys, hint: undefined });
    }

    const alias = abbreviation(meta.tableName);
    const query = {
      selects: meta.hasLazyColumns ? lazyExcludedSelects(meta, alias) : [`"${alias}".*`],
      tables: [{ alias, join: "primary", table: meta.tableName }],
      condition: {
        kind: "exp",
        op: "and",
        conditions: [{ kind: "column", alias, column: "id", dbType: meta.idDbType, cond: { kind: "in", value: keys } }],
      },
      orderBys: [{ alias, column: "id", order: "ASC" }],
    } satisfies ParsedFindQuery;
    addTablePerClassJoinsAndClassTag(query, meta, alias, true);
    // Inject preloading joins into the query if enabled and at least one caller supplied a hint
    const api = getEmInternalApi(em);
    const { preloader } = api;
    const preloadHydrator =
      preloader && hintedLoads ? preloader.addPreloading(meta, buildHintTree(hintedLoads), query) : undefined;
    const rowData = await api.executeFindRowData(meta, loadOperation, query, {});
    api.hydrateAndFinalize(meta.cstr, rowData, {
      overwriteExisting,
      sidecars: (entities) => {
        preloadHydrator && preloadHydrator(rowData, entities);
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
