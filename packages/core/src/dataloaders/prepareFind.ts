import { collectFilterKeyAndBindings } from "src/dataloaders/collectFilterKeyAndBindings.ts";
import { fastWhereFilterHash } from "src/dataloaders/fastWhereFilterHash.ts";
import { type EntityManager, type FindOperation, getEmInternalApi } from "src/EntityManager.ts";
import type { EntityMetadata } from "src/EntityMetadata.ts";
import type { FindParseOptions, FindSettings } from "src/queries/find/EntityFilter.ts";
import { optimizeCollectionJoins } from "src/queries/find/QueryParser.collectionJoins.ts";
import {
  type CrossJoinTable,
  type JoinTable,
  type LateralJoinTable,
  type ParsedCteClause,
  type ParsedFindQuery,
  type ParsedGroupBy,
  type ParsedOrderBy,
  type ParsedSelect,
  type PrimaryTable,
  parseFindQuery,
} from "src/queries/find/QueryParser.ts";
import { isQueryProvablyEmpty, visitConditions } from "src/queries/find/QueryVisitor.ts";
import type {
  ColumnCondition,
  ExistsCondition,
  ParsedExpressionCondition,
  ParsedExpressionFilter,
  RawCondition,
} from "src/queries/parsedConditions.ts";
import { assertNever, fail } from "src/utils.ts";

/**
 * Maps one binding slot in the cached, post-`optimizeCollectionJoins` `PreparedFind.query` back
 * to where its value comes from on a cache hit (when we skip `optimizeCollectionJoins` and only
 * have the pre-optimization `inputBindings` from the parsed/post-plugin query):
 *
 * - `input`: pull the caller's value from `inputBindings[index]`. Needed when
 *   `optimizeCollectionJoins` reorders or drops conditions — i.e. `{ books: { title: "b1" }, firstName: "a1" }`
 *   has `inputBindings = ["b1", "a1"]` in the flat parsed `WHERE`, but after `books` moves into an
 *   `EXISTS` subquery at the end, the cached query expects `["a1", "b1"]` (`index: 1`, then `index: 0`).
 * - `constant`: reuse a fixed value baked into the cached query that wasn't in `inputBindings` —
 *   i.e. a plugin's join `ON` condition (like `b.tenant_id = 5`) moved into an `EXISTS` subquery's
 *   `WHERE`, or an STI subtype discriminator (`type_id = 1`) omitted from `collectFilterKeyAndBindings`.
 */
type BindingSource = { kind: "input"; index: number } | { kind: "constant"; value: any };

/**
 * Holds a query after `beforeFind` and `optimizeCollectionJoins` finish, so same-shaped calls on
 * the same `EntityManager` can reuse it.
 */
export interface PreparedFind {
  /** The cached, post-`optimizeCollectionJoins` AST. Treat it as immutable and call `cloneQueryWithBindings` once per batch. */
  query: ParsedFindQuery;
  findSettings: FindSettings;
  /** The post-prepare batch key that groups same-shaped calls into one `DataLoader`. */
  batchKey: string;
  /**
   * Maps each binding slot in the cached, post-`optimizeCollectionJoins` `query` to an `inputBindings`
   * index or a constant. `undefined` when `query`'s bindings already match `inputBindings` 1:1.
   */
  bindingSources: BindingSource[] | undefined;
}

/** One `em.find` call queued in a `DataLoader` batch: the shared prepared query plus this call's own bindings. */
export interface FindBatchEntry {
  prepared: PreparedFind;
  bindings: any[];
}

/**
 * Prepares a find query from raw `where` and `opts`, or returns `undefined` when the query
 * can match no rows (i.e. `{ id: [] }`).
 *
 * A cached query can skip parsing only when there are no `beforeFind` hooks. Each hook needs
 * the current call's logical query, even if a previous call cached the same filter.
 */
export function prepareFindFromFilter(
  em: EntityManager,
  meta: EntityMetadata,
  operation: FindOperation,
  where: unknown,
  opts: FindParseOptions<any>,
  settings: FindSettings,
): FindBatchEntry | undefined {
  const { pluginManager, preparedFindCache } = getEmInternalApi(em);
  if (!pluginManager.hasHook("beforeFind")) {
    // Prefix raw-filter keys with `F|` so they cannot collide with parsed-query keys (`O|`).
    const prefix = `F|${meta.type}|${serializeFindSettings(settings)}|`;
    const collected = collectFilterKeyAndBindings(meta, where, opts, prefix);
    if (collected) {
      const cached = preparedFindCache.get(collected.key);
      if (cached === null) return undefined;
      if (cached) {
        const bindings = cached.bindingSources
          ? mapBindings(collected.bindings, cached.bindingSources)
          : collected.bindings;
        return { prepared: cached, bindings };
      }

      const query = parseFindQuery(meta, where, opts);
      const { indexes: inputIndexes, count: inputCount } = indexInputBindings(query, true);
      if (inputCount !== collected.bindings.length) {
        fail(
          `collectFilterKeyAndBindings extracted ${collected.bindings.length} bindings for ${meta.type}, but parseFindQuery produced ${inputCount} bindings`,
        );
      }
      return prepareAndCacheFind(
        preparedFindCache,
        collected.key,
        meta,
        query,
        { ...settings },
        inputIndexes,
        inputCount,
      );
    }
  }

  const query = parseFindQuery(meta, where, opts);
  return prepareFindForBatch(em, meta, operation, query, settings);
}

/**
 * Prepares a parsed find query using the `EntityManager`'s prepared-find cache, or returns
 * `undefined` when the query can match no rows (i.e. `{ id: [] }`).
 *
 * This allows plugins to see "pre-batched" / "logical" query ASTs, instead of our
 * more complicated `_find` batched queries, and the biggest perf win is that we
 * avoid calling `optimizeCollectionJoins` on every query in the batch.
 *
 * The flow is:
 *
 * - Pre-cache (every call): loader parses `originalQuery` and calls `prepareFindForBatch`, which
 *   runs `beforeFind` plugins on the logical AST and extracts `inputBindings` + `cacheKey`
 * - Cached (miss only): `optimizeCollectionJoins` rewrites collection joins into `EXISTS`, prunes
 *   unused joins, and caches the resulting `PreparedFind` on the `EntityManager`
 * - Post-cache (once per DataLoader batch): loader clones `prepared.query` with fresh bindings,
 *   embeds it into the `_find` batched query, and calls `executePreparedFind` / `executePreparedFindRowData`
 */
export function prepareFindForBatch(
  em: EntityManager,
  meta: EntityMetadata,
  operation: FindOperation,
  query: ParsedFindQuery,
  settings: FindSettings,
): FindBatchEntry | undefined {
  const { pluginManager, preparedFindCache } = getEmInternalApi(em);
  const findSettings: FindSettings = { ...settings };
  pluginManager.beforeFind(meta, operation, query, findSettings);

  // Hooks have applied any operation-specific changes. Join optimization depends only on the
  // resulting query and settings, so different operations can share a cached prepared find.
  const { bindings: inputBindings, batchKey: cacheKey } = collectBindingsAndBatchKey(meta, query, {
    prePrepare: true,
    prefix: `O|${meta.type}|${serializeFindSettings(findSettings)}|`,
  });

  const cached = preparedFindCache.get(cacheKey);
  if (cached === null) return undefined;
  if (cached) {
    const bindings = cached.bindingSources ? mapBindings(inputBindings, cached.bindingSources) : inputBindings;
    return { prepared: cached, bindings };
  }

  const { indexes: inputIndexes } = indexInputBindings(query, false);
  return prepareAndCacheFind(
    preparedFindCache,
    cacheKey,
    meta,
    query,
    findSettings,
    inputIndexes,
    inputBindings.length,
  );
}

/**
 * Clones `query` and fills its column conditions from `bindings`.
 *
 * Loaders call this once per batch before mutating the query for preloading, `_find` args, or
 * count/id selects. That keeps the cached `PreparedFind.query` untouched across batches.
 */
export function cloneQueryWithBindings(query: ParsedFindQuery, bindings: readonly any[]): ParsedFindQuery {
  const clone = cloneQuery(query);
  let index = 0;
  visitConditions(clone, {
    visitCond(c: ColumnCondition) {
      if (!("value" in c.cond)) return;
      if (c.cond.kind === "between") {
        c.cond.value = [bindings[index++], bindings[index++]];
      } else {
        c.cond.value = bindings[index++];
      }
    },
  });
  return clone;
}

/**
 * Returns a stable cache key for a find loader that already separates queries by `batchKey`.
 *
 * Because `batchKey` already captures the query structure (see `collectBindingsAndBatchKey`),
 * this function hashes only `bindings` and `findSettings` instead of re-walking the AST. It
 * includes `findSettings` so calls with different options like `limit` get distinct keys. It
 * avoids raw `where` filters because `fastWhereFilterHash` cannot serialize scope proxies. If a
 * caller does not separate loaders by `batchKey`, queries with different structures and the same
 * values collide in the cache.
 *
 * I.e. `Author.adult` (`age >= 18`) and `Author.senior` (`age >= 65`) share a `batchKey`.
 * Their `bindings` (`[18]` and `[65]`) still give them distinct cache keys.
 */
export function queryFilterHash(entry: FindBatchEntry): any {
  return whereFilterHash([entry.bindings, entry.prepared.findSettings]);
}

export function whereFilterHash(where: object): any {
  const key = fastWhereFilterHash(where);
  if (key === undefined) throw new Error("fastWhereFilterHash could not serialize find filter");
  return key;
}

/**
 * Walks an already-parsed `ParsedFindQuery` AST to extract per-call `bindings` and a structural
 * `batchKey` without mutating `query`.
 *
 * Unlike `collectFilterKeyAndBindings` (which runs *before* `parseFindQuery` on raw `(where, opts)`
 * when no `beforeFind` hooks exist), this runs *after* `parseFindQuery` at two points in the
 * lifecycle:
 *
 * - **Post-parse, pre-optimize (`opts.prePrepare: true`):** called by `prepareFindForBatch` after
 *   `beforeFind` hooks run (when hooks exist or `collectFilterKeyAndBindings` bailed out) to key
 *   `preparedFindCache` (`O|...`) and skip `optimizeCollectionJoins` on cache hits. Adds
 *   pre-optimization metadata so queries that `optimizeCollectionJoins` would rewrite differently
 *   do not share a cached entry.
 * - **Post-optimize (default):** called on a `preparedFindCache` miss in `prepareAndCacheFind`
 *   after `optimizeCollectionJoins` finishes, producing the `DataLoader` `batchKey` that groups
 *   same-SQL queries into one batch and extracting `bindings` in `visitConditions` order (a
 *   `between` condition adds two entries).
 */
function collectBindingsAndBatchKey(
  meta: EntityMetadata,
  query: ParsedFindQuery,
  opts: { prePrepare?: boolean; prefix?: string } = {},
): { bindings: any[]; batchKey: string } {
  const prePrepare = opts.prePrepare === true;
  const bindings: any[] = [];
  const parts: string[] = [];
  if (opts.prefix) {
    // Callers passing `prefix` already include `meta.type`, so skip the STI subtype prefix below.
    parts.push(opts.prefix);
  } else if (meta.stiDiscriminatorValue) {
    // Include the STI subtype because `appendConditionStructure` omits the discriminator filter's value.
    // Otherwise queries for different subtypes share a `batchKey` and reuse one loader's `meta` and `type`.
    parts.push(meta.type, "|");
  }

  // Push lateral subqueries before EXISTS subqueries and pop from the end to match `visitConditions`.
  // If the order drifts, `collectFindArguments` will read the wrong `bindings` slot for a filter.
  const todo: ParsedFindQuery[] = [query];
  while (todo.length > 0) {
    appendQueryStructure(todo.pop()!, parts, bindings, todo, prePrepare);
    if (todo.length > 0) parts.push("|Q|");
  }
  return { bindings, batchKey: parts.join("") };
}

// TypeScript flags new AST fields here so we review how each field affects batching.
// If a field changes the SQL structure, include it in `batchKey`. Otherwise the loader can run
// the first find's SQL for both finds and return the wrong rows.
// The checklist also includes `pruneable`, which can't affect the SQL once pruning finishes.
type AssertNever<T extends never> = T;
// Distribute over unions because `keyof` alone only checks fields common to every variant.
type Unreviewed<T, Reviewed extends string> = T extends unknown ? Exclude<keyof T, Reviewed> : never;
type _BatchKeyFields = [
  AssertNever<Unreviewed<ParsedFindQuery, "selects" | "tables" | "condition" | "orderBys" | "groupBys" | "ctes">>,
  AssertNever<Unreviewed<Exclude<ParsedSelect, string>, "sql" | "bindings" | "aliases">>,
  AssertNever<Unreviewed<PrimaryTable, "join" | "table" | "alias" | "idJoin">>,
  AssertNever<Unreviewed<CrossJoinTable, "join" | "table" | "alias">>,
  AssertNever<Unreviewed<LateralJoinTable, "join" | "table" | "alias" | "fromAlias" | "query" | "settings">>,
  AssertNever<Unreviewed<LateralJoinTable["settings"], "limit" | "offset">>,
  AssertNever<
    Unreviewed<
      JoinTable,
      "join" | "table" | "alias" | "col1" | "col2" | "distinct" | "collection" | "idJoin" | "condition"
    >
  >,
  AssertNever<Unreviewed<JoinTable["collection"], "kind" | "parentAlias" | "rootAlias">>,
  AssertNever<Unreviewed<JoinTable["idJoin"], "alias" | "table" | "col1" | "col2" | "fkColumn">>,
  AssertNever<Unreviewed<ParsedExpressionFilter, "kind" | "op" | "conditions">>,
  AssertNever<Unreviewed<ColumnCondition, "kind" | "alias" | "column" | "dbType" | "cond" | "pruneable">>,
  AssertNever<Unreviewed<ColumnCondition["cond"], "kind" | "value">>,
  AssertNever<Unreviewed<RawCondition, "kind" | "aliases" | "condition" | "bindings" | "pruneable">>,
  AssertNever<Unreviewed<ExistsCondition, "kind" | "negate" | "outerAliases" | "subquery">>,
  AssertNever<Unreviewed<ParsedOrderBy, "alias" | "column" | "order">>,
  AssertNever<Unreviewed<Extract<ParsedGroupBy, { expression: string }>, "expression">>,
  AssertNever<Unreviewed<Exclude<ParsedGroupBy, { expression: string }>, "alias" | "column">>,
  AssertNever<Unreviewed<ParsedCteClause, "alias" | "columns" | "query" | "recursive" | "materialized">>,
  AssertNever<Unreviewed<NonNullable<ParsedCteClause["columns"]>[number], "columnName" | "dbType">>,
  AssertNever<Unreviewed<Extract<ParsedCteClause["query"], { kind: "raw" }>, "kind" | "sql" | "bindings">>,
  AssertNever<Unreviewed<Extract<ParsedCteClause["query"], { kind: "ast" }>, "kind" | "query">>,
];

/**
 * Appends structural tokens for one `ParsedFindQuery` to `parts`, pushes its `WHERE` column values
 * to `bindings`, and queues child subqueries onto `todo`.
 */
function appendQueryStructure(
  query: ParsedFindQuery,
  parts: string[],
  bindings: any[],
  todo: ParsedFindQuery[],
  prePrepare: boolean,
): void {
  // Length-prefix free-form SQL strings such as selects, expressions, and raw conditions.
  // They can contain our delimiters (`:`, `;`, `]`), which would otherwise let two queries collide.
  parts.push("S[");
  for (let i = 0; i < query.selects.length; i++) {
    const select = query.selects[i];
    if (typeof select === "string") {
      parts.push("s", String(select.length), ":", select, ";");
    } else {
      parts.push("b", String(select.sql.length), ":", select.sql, ";");
      if (prePrepare) parts.push(select.aliases.join(","), ";");
      parts.push(select.bindings.length > 0 ? whereFilterHash(select.bindings) : "0", ";");
    }
  }

  // Keep `tables` before `condition` so lateral subqueries are pushed onto `todo` before EXISTS
  // subqueries, preserving `visitConditions`'s LIFO traversal order.
  parts.push("]T[");
  for (let i = 0; i < query.tables.length; i++) {
    const table = query.tables[i];
    switch (table.join) {
      case "primary":
        parts.push("P:", table.table, ":", table.alias);
        if (prePrepare && table.idJoin) appendIdJoin(table.idJoin, parts);
        parts.push(";");
        break;
      case "cross":
        parts.push("X:", table.table, ":", table.alias, ";");
        break;
      case "lateral":
        parts.push("L:", table.alias, ":");
        if (prePrepare) parts.push(table.table, ":", table.fromAlias, ":");
        parts.push(
          table.settings?.limit !== undefined ? String(table.settings.limit) : "",
          ":",
          table.settings?.offset !== undefined ? String(table.settings.offset) : "",
          ";",
        );
        todo.push(table.query);
        break;
      case "inner":
      case "outer":
        parts.push(table.join, ":", table.table, ":", table.alias, ":", table.col1, "=", table.col2);
        if (table.distinct !== undefined) parts.push(":d", table.distinct ? "1" : "0");
        if (table.collection) {
          if (prePrepare) {
            parts.push(
              ":c:",
              table.collection.kind,
              ":",
              table.collection.parentAlias,
              ":",
              table.collection.rootAlias,
            );
          } else {
            parts.push(":c");
          }
        }
        if (prePrepare && table.idJoin) appendIdJoin(table.idJoin, parts);
        // Batching does not extract join ON values into `_find`, so include the condition and its values
        // in `batchKey`. Otherwise finds with different ON values share a batch and run the first find's filter.
        if (table.condition) parts.push(":on:", whereFilterHash(table.condition));
        parts.push(";");
        break;
      default:
        assertNever(table);
    }
  }

  parts.push("]C[");
  if (query.condition) appendConditionStructure(query.condition, parts, bindings, todo, prePrepare);

  parts.push("]O[");
  for (let i = 0; i < query.orderBys.length; i++) {
    const o = query.orderBys[i];
    parts.push(o.alias, ".", o.column, ":", o.order, ";");
  }

  if (query.groupBys && query.groupBys.length > 0) {
    parts.push("]G[");
    for (let i = 0; i < query.groupBys.length; i++) {
      const g = query.groupBys[i];
      if ("expression" in g) {
        parts.push("e", String(g.expression.length), ":", g.expression, ";");
      } else {
        parts.push("c:", g.alias, ".", g.column, ";");
      }
    }
  }

  if (query.ctes && query.ctes.length > 0) {
    parts.push("]W[");
    for (let i = 0; i < query.ctes.length; i++) {
      const cte = query.ctes[i];
      parts.push(cte.alias, cte.recursive ? ":R" : "", cte.materialized ? ":M" : "");
      if (cte.columns) {
        parts.push("(");
        for (let j = 0; j < cte.columns.length; j++) {
          parts.push(cte.columns[j].columnName);
          if (prePrepare) parts.push(":", cte.columns[j].dbType);
          parts.push(",");
        }
        parts.push(")");
      }
      // Batching does not extract CTE values into `_find`, so include raw bindings and AST queries
      // in `batchKey`. Otherwise finds with different CTE values share a batch and run the first find's CTE.
      if (cte.query.kind === "raw") {
        parts.push(":r", String(cte.query.sql.length), ":", cte.query.sql, ":");
        parts.push(cte.query.bindings.length > 0 ? whereFilterHash(cte.query.bindings) : "0", ";");
      } else if (cte.query.kind === "ast") {
        parts.push(":a", whereFilterHash(cte.query.query), ";");
      } else {
        assertNever(cte.query);
      }
    }
  }
  parts.push("]");
}

/**
 * Appends structural tokens for `condition` to `parts`, pushes column values to `bindings`,
 * and queues `EXISTS` subqueries onto `todo`.
 */
function appendConditionStructure(
  condition: ParsedExpressionCondition,
  parts: string[],
  bindings: any[],
  todo: ParsedFindQuery[],
  prePrepare: boolean,
): void {
  if (condition.kind === "exp") {
    parts.push(condition.op, "(");
    for (let i = 0; i < condition.conditions.length; i++) {
      appendConditionStructure(condition.conditions[i], parts, bindings, todo, prePrepare);
    }
    parts.push(")");
  } else if (condition.kind === "column") {
    const cond = condition.cond;
    // Tag empty `in` lists as `in0` before `isQueryProvablyEmpty` runs. Otherwise `{ id: [] }`
    // and `{ id: [1] }` would share a cache entry even though `{ id: [] }` short-circuits to empty.
    const kind = prePrepare && cond.kind === "in" && cond.value.length === 0 ? "in0" : cond.kind;
    parts.push("C:", condition.alias, ".", condition.column, ":", condition.dbType, ":", kind);
    if (prePrepare && condition.pruneable) parts.push(":p");
    parts.push(";");
    if ("value" in cond) {
      if (cond.kind === "between") {
        bindings.push(cond.value[0], cond.value[1]);
      } else {
        bindings.push(cond.value);
      }
    }
  } else if (condition.kind === "raw") {
    // Batching leaves raw conditions inline instead of moving their bindings into `_find`.
    // Include `condition.bindings` in `batchKey` so queries with different raw values do not share a batch.
    parts.push("R:", String(condition.condition.length), ":", condition.condition, ":");
    if (prePrepare) parts.push(condition.aliases.join(","), condition.pruneable ? ":p:" : "::");
    parts.push(condition.bindings.length > 0 ? whereFilterHash(condition.bindings) : "0", ";");
  } else if (condition.kind === "exists") {
    parts.push(condition.negate ? "!E" : "E");
    if (prePrepare) parts.push(":", condition.outerAliases.join(","));
    parts.push(";");
    todo.push(condition.subquery);
  } else {
    assertNever(condition);
  }
}

/** Appends a table's many-to-many `idJoin` metadata to `parts` for pre-prepare cache keys. */
function appendIdJoin(idJoin: NonNullable<JoinTable["idJoin"]>, parts: string[]): void {
  parts.push(":ij:", idJoin.alias, ":", idJoin.table, ":", idJoin.col1, "=", idJoin.col2, ":", idJoin.fkColumn);
}

/**
 * Encodes `FindSettings` into a cache-key segment, keeping an own `limit: undefined` distinct
 * from an omitted `limit` (`findIdsDataLoader` passes `{ limit: undefined }` so `executePreparedFind`
 * skips its `entityLimit` check).
 */
function serializeFindSettings(findSettings: FindSettings): string {
  const { limit, offset, allowMultipleLeftJoins, optimizeJoinsToExists, pruneJoins, keepAliases, ...rest } =
    findSettings;
  // Compile error if a new key is added to `FindSettings` without encoding it into the cache key.
  const _exhaustive: Record<string, never> = rest;
  void _exhaustive;
  const limitKey = "limit" in findSettings ? (limit === undefined ? "u" : String(limit)) : "-";
  const offsetKey = offset !== undefined ? String(offset) : "-";
  const keepAliasesKey = keepAliases?.length ? keepAliases.map((a) => `${a.length}:${a}`).join("") : "-";
  return `${limitKey}:${offsetKey}:${boolTag(allowMultipleLeftJoins)}:${boolTag(optimizeJoinsToExists)}:${boolTag(pruneJoins)}:${keepAliasesKey}`;
}

/** Returns `-` for undefined, `1` for true, and `0` for false so cache keys preserve explicit booleans. */
function boolTag(value: boolean | undefined): string {
  return value === undefined ? "-" : value ? "1" : "0";
}

/** Caches the optimized query and returns this call's batch entry, or `undefined` if no rows can match. */
function prepareAndCacheFind(
  preparedFindCache: Map<string, PreparedFind | null>,
  cacheKey: string,
  meta: EntityMetadata,
  query: ParsedFindQuery,
  findSettings: FindSettings,
  inputIndexes: Map<ColumnCondition, number>,
  inputBindingCount: number,
): FindBatchEntry | undefined {
  optimizeCollectionJoins(query, findSettings);

  if (isQueryProvablyEmpty(query)) {
    preparedFindCache.set(cacheKey, null);
    return undefined;
  }

  // Compute the post-prepare `batchKey` once so different pre-prepare shapes that prune to the
  // same SQL still share one DataLoader batch, and reuse its extracted `bindings` for this call.
  const { bindings, batchKey } = collectBindingsAndBatchKey(meta, query);
  const bindingSources = buildBindingSources(inputIndexes, inputBindingCount, query);
  const prepared: PreparedFind = {
    query,
    findSettings,
    batchKey,
    bindingSources,
  };
  preparedFindCache.set(cacheKey, prepared);
  return { prepared, bindings };
}

/**
 * Maps each `ColumnCondition` in `query` to its starting index in `inputBindings` and returns the count.
 *
 * Pass `skipPruneable: true` for `collectFilterKeyAndBindings` misses so `pruneable: true` system
 * conditions stay out of `indexes` and become constant entries in `buildBindingSources`.
 */
function indexInputBindings(
  query: ParsedFindQuery,
  skipPruneable: boolean,
): { indexes: Map<ColumnCondition, number>; count: number } {
  const indexes = new Map<ColumnCondition, number>();
  let count = 0;
  visitConditions(query, {
    visitCond(c: ColumnCondition) {
      // Skip `pruneable: true` system conditions (like `stiSubtypeFilter`) when caching a
      // `collectFilterKeyAndBindings` entry because it only collects bindings from `where`.
      // Since `indexes` omits them, `buildBindingSources` emits them as constants instead.
      if ((skipPruneable && c.pruneable) || !("value" in c.cond)) return;
      if (!indexes.has(c)) indexes.set(c, count);
      count += c.cond.kind === "between" ? 2 : 1;
    },
  });
  return { indexes, count };
}

/**
 * Maps each post-prepare binding slot to an `inputBindings` index or constant value, because
 * preparation can reorder, remove, or add conditions. Returns `undefined` when `inputBindings`
 * already matches the prepared query 1:1.
 *
 * I.e. `optimizeCollectionJoins` can move a collection filter into `EXISTS` after outer filters,
 * and move an `ON` condition into the subquery's `WHERE` clause.
 */
function buildBindingSources(
  inputIndexes: Map<ColumnCondition, number>,
  inputBindingCount: number,
  preparedQuery: ParsedFindQuery,
): BindingSource[] | undefined {
  const sources: BindingSource[] = [];
  let isIdentity = true;
  visitConditions(preparedQuery, {
    visitCond(c: ColumnCondition) {
      if (!("value" in c.cond)) return;
      const inputIndex = inputIndexes.get(c);
      if (inputIndex !== undefined) {
        if (inputIndex !== sources.length) isIdentity = false;
        if (c.cond.kind === "between") {
          sources.push({ kind: "input", index: inputIndex }, { kind: "input", index: inputIndex + 1 });
        } else {
          sources.push({ kind: "input", index: inputIndex });
        }
      } else {
        // The cache key identifies these constants, so every call can reuse them.
        // I.e. the parsed query key includes ON values, and the key prefix includes `meta.type` (the subtype).
        isIdentity = false;
        if (c.cond.kind === "between") {
          sources.push({ kind: "constant", value: c.cond.value[0] }, { kind: "constant", value: c.cond.value[1] });
        } else {
          sources.push({ kind: "constant", value: c.cond.value });
        }
      }
    },
  });
  // Check `sources.length` too: if preparation pruned trailing conditions, `isIdentity` stays true
  // even though `inputBindings` still holds those removed values.
  return isIdentity && sources.length === inputBindingCount ? undefined : sources;
}

/** Builds a call's post-prepare `bindings` array from `inputBindings` and any constants in `sources`. */
function mapBindings(inputBindings: readonly any[], sources: readonly BindingSource[]): any[] {
  const bindings = new Array(sources.length);
  for (let i = 0; i < sources.length; i++) {
    const source = sources[i];
    bindings[i] = source.kind === "input" ? inputBindings[source.index] : source.value;
  }
  return bindings;
}

/** Returns a fresh mutable clone of `query` so batch-time mutations never alter a cached prepared find. */
function cloneQuery(query: ParsedFindQuery): ParsedFindQuery {
  return {
    selects: query.selects.map((s) =>
      typeof s === "string" ? s : { sql: s.sql, bindings: [...s.bindings], aliases: [...s.aliases] },
    ),
    tables: query.tables.map((t) => (t.join === "lateral" ? { ...t, query: cloneQuery(t.query) } : { ...t })),
    condition: query.condition ? (cloneCondition(query.condition) as ParsedExpressionFilter) : undefined,
    groupBys: query.groupBys ? [...query.groupBys] : undefined,
    orderBys: [...query.orderBys],
    ctes: query.ctes ? [...query.ctes] : undefined,
  };
}

/** Clones a condition tree, giving every `ColumnCondition` its own `cond` object for per-batch binding values. */
function cloneCondition(condition: ParsedExpressionCondition): ParsedExpressionCondition {
  if (condition.kind === "exp") {
    return { ...condition, conditions: condition.conditions.map(cloneCondition) };
  }
  if (condition.kind === "column") {
    return { ...condition, cond: { ...condition.cond } };
  }
  if (condition.kind === "exists") {
    return { ...condition, subquery: cloneQuery(condition.subquery) };
  }
  return { ...condition };
}
