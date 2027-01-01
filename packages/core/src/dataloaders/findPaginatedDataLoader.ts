import {
  collectAndReplaceArgs,
  createColumnValuesFromPrepared,
  filterDeletedEntities,
  findOperation,
} from "src/dataloaders/findDataLoader.ts";
import {
  type FindBatchEntry,
  cloneQueryWithBindings,
  prepareFindFromFilter,
  queryFilterHash,
} from "src/dataloaders/prepareFind.ts";
import type { Entity } from "src/Entity.ts";
import { type EntityManager, type MaybeAbstractEntityConstructor, getEmInternalApi } from "src/EntityManager.ts";
import { getMetadata } from "src/EntityMetadata.ts";
import type {
  FindFilter,
  FindJoinOptions,
  FindPaginationOptions,
  FindParseOptions,
} from "src/queries/find/EntityFilter.ts";
import type { ParsedFindQuery } from "src/queries/find/QueryParser.ts";
import { buildUnnestCte } from "src/queries/unnest.ts";

/** Returns a dataloader that batches paginated finds by applying pagination inside each lateral subquery. */
export function findPaginatedDataLoader<T extends Entity>(
  em: EntityManager,
  type: MaybeAbstractEntityConstructor<T>,
  where: FindFilter<T>,
  parseOpts: FindParseOptions<T>,
  findOpts: FindJoinOptions & FindPaginationOptions,
): Promise<T[]> {
  const meta = getMetadata(type);
  const entry = prepareFindFromFilter(em, meta, findOperation, where, parseOpts, findOpts);
  if (!entry) return Promise.resolve([]);

  const { findSettings } = entry.prepared;
  const batchKey = [entry.prepared.batchKey, findSettings.limit, findSettings.offset].join("-");

  return em
    .getLoader<FindBatchEntry, T[]>(
      findOperation,
      batchKey,
      async (entries) => {
        const { prepared, bindings } = entries[0];
        const { findSettings } = prepared;
        const query = cloneQueryWithBindings(prepared.query, bindings);
        const api = getEmInternalApi(em);

        if (entries.length === 1) {
          // Skip batching & just execute the query as-is
          const rowData = await api.executePreparedFindRowData(meta, findOperation, query, findSettings, false);
          const entities = api.hydrateAndFinalize(type, rowData);
          return [filterDeletedEntities(em, entities)];
        }

        // Now craft the actual batched query
        const args = collectAndReplaceArgs(query, entries);
        const argsColumns = [{ columnName: "tag", dbType: "int" }, ...args.map((a) => a.column)];
        const columnValues = createColumnValuesFromPrepared(args, entries);
        const query2: ParsedFindQuery = {
          selects: ["_find.tag as tag", "_data.*"],
          tables: [
            { join: "primary", table: "_find", alias: "_find" },
            {
              join: "lateral",
              query,
              table: meta.tableName,
              alias: "_data",
              fromAlias: "_find",
              settings: { limit: findSettings.limit, offset: findSettings.offset },
            },
          ],
          ctes: [buildUnnestCte("_find", argsColumns, columnValues)],
          orderBys: [],
        };

        const rowData = await api.executePreparedFindRowData(
          meta,
          findOperation,
          query2,
          { ...findSettings, limit: undefined, offset: undefined },
          false,
        );
        const results = entries.map(() => [] as T[]);
        api.hydrateAndFinalize(type, rowData, {
          sidecars: (entities) => {
            // Read tags before compaction drops rows already present in the identity map.
            for (let i = 0; i < entities.length; i++) {
              const entity = entities[i];
              if (!entity.isDeletedEntity) {
                results[rowData.get(i, "tag")].push(entity);
              }
            }
          },
        });
        return results;
      },
      { cacheKeyFn: queryFilterHash, batch: em.driver.batchQueries },
    )
    .load(entry);
}
