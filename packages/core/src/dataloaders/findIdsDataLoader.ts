import { collectAndReplaceArgs, createColumnValuesFromPrepared } from "src/dataloaders/findDataLoader.ts";
import {
  type FindBatchEntry,
  cloneQueryWithBindings,
  prepareFindFromFilter,
  queryFilterHash,
} from "src/dataloaders/prepareFind.ts";
import type { Entity } from "src/Entity.ts";
import { type EntityManager, type MaybeAbstractEntityConstructor, getEmInternalApi } from "src/EntityManager.ts";
import { getMetadata } from "src/EntityMetadata.ts";
import { keyToTaggedId } from "src/keys.ts";
import type {
  FindFilter,
  FindJoinOptions,
  FindPaginationOptions,
  FindParseOptions,
} from "src/queries/find/EntityFilter.ts";
import type { ParsedFindQuery } from "src/queries/find/QueryParser.ts";
import { kq } from "src/queries/sql/keywords.ts";
import { buildUnnestCte } from "src/queries/unnest.ts";
import { fail } from "src/utils.ts";

export const findIdsOperation = "find-ids";

export function findIdsDataLoader<T extends Entity>(
  em: EntityManager,
  type: MaybeAbstractEntityConstructor<T>,
  where: FindFilter<T>,
  parseOpts: FindParseOptions<T>,
  findOpts: FindJoinOptions & FindPaginationOptions,
): Promise<string[]> {
  if (findOpts.limit || findOpts.offset) {
    throw new Error("Cannot use limit/offset with findIdsDataLoader");
  }

  const meta = getMetadata(type);
  const entry = prepareFindFromFilter(em, meta, findIdsOperation, where, parseOpts, {
    ...findOpts,
    limit: undefined,
  });
  if (!entry) return Promise.resolve([]);

  return em
    .getLoader<FindBatchEntry, string[]>(
      findIdsOperation,
      entry.prepared.batchKey,
      async (entries) => {
        // We're guaranteed that these queries all have the same structure
        const { prepared, bindings } = entries[0];
        const { findSettings } = prepared;
        const query = cloneQueryWithBindings(prepared.query, bindings);

        // Don't bother with the CTE if there's only 1 query (or each query has exactly the same filter values)
        if (entries.length === 1) {
          const primary = query.tables.find((t) => t.join === "primary") ?? fail("No primary");
          query.selects = [`${kq(primary.alias)}.id as id`];
          query.orderBys = [{ alias: primary.alias, column: "id", order: "ASC" }];
          const rows = await getEmInternalApi(em).executePreparedFind(
            meta,
            findIdsOperation,
            query,
            findSettings,
            false,
          );
          return [rows.map((row: any) => keyToTaggedId(meta, row.id)!)];
        }

        // WITH _find (tag, arg1, arg2) AS (
        //   SELECT unnest($0::int[]) unnest($0::varchar[]), unnest($0::varchar[])
        // )
        // SELECT _find.tag, _data.id
        // FROM _find
        // CROSS JOIN LATERAL (
        //   SELECT distinct a.id as id
        //   FROM author a WHERE a.first_name = _find.arg1 OR a.last_name = _find.arg2
        // ) _data

        // Build the list of 'arg1', 'arg2', ... strings
        const args = collectAndReplaceArgs(query, entries);
        const argsColumns = [{ columnName: "tag", dbType: "int" }, ...args.map((a) => a.column)];

        // We're not returning the entities, just selecting their IDs
        const primary = query.tables.find((t) => t.join === "primary") ?? fail("No primary");
        query.selects = [`${kq(primary.alias)}.id as id`];
        query.orderBys = [{ alias: primary.alias, column: "id", order: "ASC" }];

        const query2: ParsedFindQuery = {
          selects: ["_find.tag as tag", "_data.id as id"],
          tables: [
            { join: "primary", table: "_find", alias: "_find" },
            { join: "lateral", query, table: meta.tableName, alias: "_data", fromAlias: "_f" },
          ],
          // For each unique query, capture its filter values in `bindings` to populate the CTE _find table
          ctes: [buildUnnestCte("_find", argsColumns, createColumnValuesFromPrepared(args, entries))],
          orderBys: [],
        };

        const rows = await getEmInternalApi(em).executePreparedFind(
          meta,
          findIdsOperation,
          query2,
          findSettings,
          false,
        );

        // Make an empty array for each batched query, per the dataloader contract
        const results: string[][] = entries.map(() => []);
        // Then put each row's ID into the tagged query it matched
        for (const row of rows) {
          results[row.tag].push(keyToTaggedId(meta, row.id)!);
        }
        return results;
      },
      // Our filter/order tuple is a complex object, so use a stable cache key to ensure caching works.
      { cacheKeyFn: queryFilterHash, batch: em.driver.batchQueries },
    )
    .load(entry);
}
