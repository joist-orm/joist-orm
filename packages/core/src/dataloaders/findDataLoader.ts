import { buildCandidateBatchQuery } from "src/dataloaders/buildCandidateBatchQuery.ts";
import { collectFindArguments } from "src/dataloaders/collectFindArguments.ts";
import { fastWhereFilterHash } from "src/dataloaders/fastWhereFilterHash.ts";
import type { OpColumn } from "src/drivers/EntityWriter.ts";
import type { Entity } from "src/Entity.ts";
import { type EntityManager, type MaybeAbstractEntityConstructor, getEmInternalApi } from "src/EntityManager.ts";
import { type EntityMetadata, getMetadata } from "src/EntityMetadata.ts";
import { equal, equalArrays } from "src/fields.ts";
import { buildHintTree } from "src/loading/HintTree.ts";
import type { LoadHint } from "src/loading/loadHints.ts";
import { hintKey } from "src/normalizeHints.ts";
import type {
  FindFilter,
  FindJoinOptions,
  FindPaginationOptions,
  FindParseOptions,
} from "src/queries/find/EntityFilter.ts";
import { opToFn } from "src/queries/find/EntityGraphQLFilter.ts";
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
  getTables,
  parseAlias,
  parseFindQuery,
} from "src/queries/find/QueryParser.ts";
import { isQueryProvablyEmpty, visitConditions } from "src/queries/find/QueryVisitor.ts";
import type {
  ColumnCondition,
  ExistsCondition,
  ParsedExpressionCondition,
  ParsedExpressionFilter,
  ParsedValueFilter,
  RawCondition,
} from "src/queries/parsedConditions.ts";
import { kqDot } from "src/queries/sql/keywords.ts";
import { buildUnnestCte } from "src/queries/unnest.ts";
import { assertNever, fail } from "src/utils.ts";

export const findOperation = "find";

interface PreparedFindEntry {
  query: ParsedFindQuery;
  bindings: any[];
  findSettings: any;
  checkLimit: boolean | undefined;
}

export function findDataLoader<T extends Entity>(
  em: EntityManager,
  type: MaybeAbstractEntityConstructor<T>,
  where: FindFilter<T>,
  parseOpts: FindParseOptions<T>,
  findOpts: FindJoinOptions & FindPaginationOptions,
  hint: LoadHint<T> | undefined,
): Promise<T[]> {
  if ("limit" in findOpts || "offset" in findOpts) {
    throw new Error("Cannot use limit/offset with findDataLoader");
  }

  const meta = getMetadata(type);
  const query = parseFindQuery(meta, where, parseOpts);
  const { checkLimit, findSettings } = em["prepareFind"](meta, findOperation, query, {
    ...findOpts,
    limit: em.entityLimit,
  });
  if (isQueryProvablyEmpty(query)) return Promise.resolve([]);

  const { bindings, batchKey } = collectBindingsAndBatchKey(meta, query);
  const prepared = { query, bindings, findSettings, checkLimit } satisfies PreparedFindEntry;

  return em
    .getLoader<PreparedFindEntry, T[]>(
      findOperation,
      // It's unlikely we'll have simultaneous em.finds with the same WHERE clause structure
      // but lots of different load hints, and it'd be complicated to implement the preloading
      // in a way that doesn't naively over-fetch data (which our loadDataLoader does prevent,
      // but it's simpler b/c it's given exact ids to load), so for now just include the load
      // hint in the batch key.
      `${batchKey}-${hintKey(hint)}`,
      async (entries) => {
        // We're guaranteed that these queries all have the same structure

        // Don't bother with the CTE if there's only 1 query (or each query has exactly the same filter values)
        if (entries.length === 1) {
          const { query, findSettings, checkLimit } = entries[0];
          // Maybe add preload joins
          const { preloader } = getEmInternalApi(em);
          const preloadHydrator = preloader && hint && preloader.addPreloading(meta, buildHintTree(hint), query);
          const rowData = await em["executePreparedFindRowData"](meta, findOperation, query, findSettings, checkLimit);
          const entities = em["hydrateAndFinalize"](type, rowData, {
            sidecars: (entities) => preloadHydrator?.(rowData, entities),
          });
          return [filterDeletedEntities(em, entities)];
        }

        // WITH _find (tag, arg1, arg2) AS (
        //   SELECT unnest($0::int[]), unnest($0::varchar[]), unnest($0::varchar[])
        // )
        // SELECT a.*, array_agg(_find.tag) AS _tags
        // FROM authors a
        // CROSS JOIN _find AS _find
        // WHERE a.first_name = _find.arg0 OR a.last_name = _find.arg1
        // GROUP BY a.id

        // Build the list of 'arg1', 'arg2', ... strings
        const { query, findSettings, checkLimit } = entries[0];
        const { preloader } = getEmInternalApi(em);
        const preloadJoins = preloader && hint && preloader.getPreloadJoins(meta, buildHintTree(hint), query);

        // Without preload joins, we can use buildCandidateBatchQuery with computeConstantBindings.
        // With preload joins, the JSON-building expressions need the original query structure.
        let batchedQuery = !preloadJoins?.length
          ? buildCandidateBatchQuery(query, entries, computeConstantBindings(entries))
          : undefined;
        // If merging returned undefined, the query shape was unsupported. Fall back to the regular
        // CROSS JOIN / GROUP BY strategy, also used when preload joins prevented merging above.
        if (batchedQuery === undefined) {
          const args = collectAndReplaceArgs(query, entries);
          const argsColumns: OpColumn[] = [{ columnName: "tag", dbType: "int" }, ...args.map((a) => a.column)];
          const columnValues = createColumnValuesFromPrepared(args, entries);
          batchedQuery = {
            ...query,
            selects: ["array_agg(_find.tag) as _tags", ...query.selects],
            tables: [{ join: "cross", table: "_find", alias: "_find" }, ...query.tables],
            ctes: [buildUnnestCte("_find", argsColumns, columnValues), ...(query.ctes ?? [])],
          };
          if (preloadJoins) {
            batchedQuery.selects.push(
              ...preloadJoins.flatMap((j) =>
                // Because we 'group by primary.id' to collapse the "a1 matched multiple finds" into
                // a single row, we also need to pick just the first value of each preload column
                j.selects.map((s) => `(array_agg(${s.value}))[1] AS ${s.as}`),
              ),
            );
            batchedQuery.tables.push(...preloadJoins.map((j) => j.join));
          }

          // Because we want to use `array_agg(tag)`, add `GROUP BY`s to the values we're selecting
          batchedQuery.groupBys = buildGroupBys(batchedQuery.selects);

          // Also because of our `array_agg` group by, add any order bys to the group by
          const [primary] = getTables(batchedQuery);
          for (const { alias, column } of batchedQuery.orderBys) {
            if (alias !== primary.alias) {
              batchedQuery.groupBys.push({ alias, column });
            }
          }
        }

        const rowData = await em["executePreparedFindRowData"](
          meta,
          findOperation,
          batchedQuery,
          findSettings,
          checkLimit,
        );

        // Make an empty array for each batched query, per the dataloader contract
        const results = entries.map(() => [] as T[]);
        em["hydrateAndFinalize"](type, rowData, {
          sidecars: (entities) => {
            preloadJoins?.forEach((j) => j.hydrator(rowData, entities));
            // Put each row into the tagged query it matched
            for (let i = 0; i < entities.length; i++) {
              const entity = entities[i];
              if (!entity.isDeletedEntity) {
                for (const tag of rowData.get(i, "_tags")) results[tag].push(entity);
              }
            }
          },
        });
        return results;
      },
      // Our filter/order tuple is a complex object, so use a stable cache key to ensure caching works.
      { cacheKeyFn: queryFilterHash },
    )
    .load(prepared);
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
export function queryFilterHash(entry: { bindings: any[]; findSettings: object }): any {
  return whereFilterHash([entry.bindings, entry.findSettings]);
}

export function whereFilterHash(where: object): any {
  const key = fastWhereFilterHash(where);
  if (key === undefined) throw new Error("fastWhereFilterHash could not serialize find filter");
  return key;
}

/** Filters pending-delete entities in place to avoid allocating a replacement array for the common find path. */
export function filterDeletedEntities<T extends Entity>(em: EntityManager, entities: T[]): T[] {
  // Most EMs never delete entities, so skip even the findIndex scan until a delete has happened.
  if (!getEmInternalApi(em).hasAnyDeletes()) return entities;

  const firstDeleted = entities.findIndex((entity) => entity.isDeletedEntity);
  if (firstDeleted === -1) return entities;

  let writeIndex = firstDeleted;
  for (let readIndex = firstDeleted + 1; readIndex < entities.length; readIndex++) {
    const entity = entities[readIndex];
    if (!entity.isDeletedEntity) {
      entities[writeIndex++] = entity;
    }
  }
  entities.length = writeIndex;
  return entities;
}

class ArgCounter {
  private index = 0;
  next(): number {
    return this.index++;
  }
}

/**
 * A single batched arg: the `_find` CTE column to create, plus the index into each entry's `bindings`
 * array that fills it. `bindingIndex` can differ from the column's position because inlined constants
 * are skipped — see {@link collectAndReplaceArgs}.
 */
export interface CteArg {
  column: OpColumn;
  bindingIndex: number;
}

/**
 * Rewrites each batched arg in `query` into a `_find.argX` placeholder.
 *
 * Any condition whose value(s) are identical across every batched query is left inline (using
 * query's condition as-is from entity0), so it renders as `col = ?` for better query planning.
 *
 * The returned array has the non-constant CTE columns, one {@link CteArg} per `_find.argX`.
 *
 * Because constants are skipped, the 1st CTE column (i.e. for last name) might actually have a
 * binding index of `1` if we've skipped an early constant column (i.e. first name).
 *
 * @param query the initial query in the batch, that all other queries structurally match
 * @param entries the values (bindings) for each query in the batch
 */
export function collectAndReplaceArgs(query: ParsedFindQuery, entries: readonly { bindings: any[] }[]): CteArg[] {
  const args: CteArg[] = [];
  const argsIndex = new ArgCounter();
  const findArguments = collectFindArguments(query, computeConstantBindings(entries));
  const changingConditions = new Set(findArguments.map((arg) => arg.condition));
  for (const arg of findArguments) {
    for (let slot = 0; slot < arg.bindingIndexes.length; slot++) {
      args.push({
        column: arg.columns[slot],
        bindingIndex: arg.bindingIndexes[slot],
      });
    }
  }

  // Rewrite only after collecting: candidate batching uses the same collector without this mutation.
  visitConditions(query, {
    visitCond(c: ColumnCondition) {
      if (changingConditions.has(c)) return rewriteToRawCondition(c, argsIndex);
    },
  });
  return args;
}

function rewriteToRawCondition(c: ColumnCondition, argsIndex: ArgCounter): RawCondition {
  const [op, negate] = makeOp(c.cond, argsIndex);
  return {
    kind: "raw",
    aliases: [c.alias],
    condition: `${negate ? "NOT " : ""}${kqDot(c.alias, c.column)} ${op}`,
    pruneable: c.pruneable ?? false,
    bindings: [],
  };
}

/**
 * Builds the column-major values for the `_find` CTE.
 *
 * Column 0 is the per-entry `tag`; the remaining columns mirror `args` 1:1, each pulling its
 * `bindingIndex` from every entry's `bindings` (so inlined constants are naturally skipped).
 */
export function createColumnValuesFromPrepared(
  args: readonly CteArg[],
  entries: readonly { bindings: any[] }[],
): any[][] {
  const columnValues: any[][] = new Array(args.length + 1);
  for (let i = 0; i < columnValues.length; i++) columnValues[i] = [];
  entries.forEach((entry, i) => {
    columnValues[0].push(i);
    for (let k = 0; k < args.length; k++) {
      columnValues[k + 1].push(entry.bindings[args[k].bindingIndex]);
    }
  });
  return columnValues;
}

/** Returns true for select expressions that do not need to be represented in GROUP BY. */
function isAggregateSelect(select: string): boolean {
  return select.toLowerCase().includes("array_agg(");
}

/** Builds GROUP BYs for selected values, accounting for whole-row selects that are grouped by primary key. */
function buildGroupBys(selects: ParsedSelect[]): ParsedGroupBy[] {
  const sqlSelects = selects.map(selectSqlForGroupBy);
  const wholeRowAliases = new Set(
    sqlSelects
      .filter((select) => !isAggregateSelect(select) && stripSelectAlias(select).endsWith(".*"))
      .map(parseAlias),
  );
  return sqlSelects
    .filter((select) => !isAggregateSelect(select))
    .filter((select) => !isCoveredByWholeRowGroupBy(select, wholeRowAliases))
    .map((select) => groupBySelect(select));
}

/** Returns a SQL string for group-by analysis, until we support bindings in ParsedGroupBy. */
function selectSqlForGroupBy(select: ParsedSelect): string {
  if (typeof select === "string") {
    return select;
  }
  throw new Error(`find batching does not support grouped selects with bindings: ${select.sql}`);
}

/** Builds a GROUP BY for a selected value so `array_agg(_find.tag)` can coexist with plugin-rewritten selects. */
function groupBySelect(select: string): ParsedGroupBy {
  const expression = stripSelectAlias(select);
  if (expression.endsWith(".*")) {
    return { alias: parseAlias(expression), column: "id" };
  }
  return { expression };
}

/** Removes a trailing SQL alias from a select expression, i.e. `(a.id) as id` -> `(a.id)`. */
function stripSelectAlias(select: string): string {
  const match = /^(.*)\s+as\s+[^\s]+$/i.exec(select);
  return match?.[1] ?? select;
}

/** Returns true when an expression is functionally covered by an already-grouped whole-row alias. */
function isCoveredByWholeRowGroupBy(select: string, wholeRowAliases: Set<string>): boolean {
  const expression = stripSelectAlias(select);
  if (expression.endsWith(".*")) {
    return false;
  }
  const aliases = findSelectedAliases(expression);
  return aliases.length > 0 && aliases.every((alias) => wholeRowAliases.has(alias));
}

/** Finds SQL aliases referenced as `alias.column` or `"alias".column`, i.e. `a.first_name` -> `a`. */
function findSelectedAliases(expression: string): string[] {
  const aliases = new Set<string>();
  for (const match of expression.matchAll(/(?:"([^"]+)"|([a-zA-Z_][\w]*))\./g)) {
    aliases.add(match[1] ?? match[2]);
  }
  return [...aliases];
}

/** Returns [operator, argsTaken, negate], i.e. `["=", 1, false]`. */
function makeOp(cond: ParsedValueFilter<any>, argsIndex: ArgCounter): [string, boolean] {
  switch (cond.kind) {
    case "eq":
    case "ne":
    case "gte":
    case "gt":
    case "lte":
    case "lt":
    case "like":
    case "nlike":
    case "ilike":
    case "nilike":
    case "regex":
    case "nregex":
    case "iregex":
    case "niregex":
    case "jsonPathExists":
    case "jsonPathPredicate":
    case "contains":
    case "overlaps":
    case "containedBy": {
      const fn = opToFn[cond.kind] ?? fail(`Invalid operator ${cond.kind}`);
      return [`${fn} _find.arg${argsIndex.next()}`, false];
    }
    case "noverlaps":
    case "ncontains": {
      const fn = (opToFn as any)[cond.kind.substring(1)] ?? fail(`Invalid operator ${cond.kind}`);
      return [`${fn} _find.arg${argsIndex.next()}`, true];
    }
    case "is-null":
      return [`IS NULL`, false];
    case "not-null":
      return [`IS NOT NULL`, false];
    case "in":
      return [`= ANY(_find.arg${argsIndex.next()})`, false];
    case "nin":
      return [`!= ALL(_find.arg${argsIndex.next()})`, false];
    case "between":
      return [`BETWEEN _find.arg${argsIndex.next()} AND _find.arg${argsIndex.next()}`, false];
    default:
      assertNever(cond);
  }
}

/**
 * Creates a `VALUES (...), (...)` SQL string for use in a CTE, typically for our
 * batch INSERTs/UPDATEs where the CTE is how we inject N rows of data/params into
 * the single INSERT/UPDATE statement.
 *
 * The caller is responsible for filling in the `bindings`, which should have 1
 * entry for each `rows x columns` cell.
 *
 * @deprecated Use newUnnestCte instead because it uses arrays to have a bounded number of parameters.
 */
export function buildValuesCte(
  alias: string,
  columns: { columnName: string; dbType: string }[],
  rows: readonly any[],
  // Should have a value for each `row x column` cell.
  bindings: readonly any[],
): ParsedCteClause {
  return {
    alias,
    columns,
    query: {
      kind: "raw",
      sql: `VALUES
        ${rows.map((_, i) => `(${columns.map((c) => (i === 0 ? `?::${c.dbType}` : `?`)).join(", ")})`).join(", ")}
      `,
      bindings,
    },
  };
}

/** Returns, per binding slot, whether every batched query shares the same value. */
function computeConstantBindings(entries: readonly { bindings: any[] }[]): boolean[] {
  const length = entries[0].bindings.length;
  const constant = new Array<boolean>(length);
  for (let j = 0; j < length; j++) {
    const first = entries[0].bindings[j];
    let same = true;
    for (let i = 1; i < entries.length; i++) {
      if (!argsEqual(entries[i].bindings[j], first)) {
        same = false;
        break;
      }
    }
    constant[j] = same;
  }
  return constant;
}

/**
 * Deep-equals two find-arg values (scalars, Dates, Temporals, or arrays thereof), reusing the same
 * scalar/array equality `setField` uses for change detection.
 *
 * Only used to decide whether a condition can be inlined, so false negatives are safe (we just fall
 * back to the CTE); we only return true when the values are genuinely equal.
 */
function argsEqual(a: any, b: any): boolean {
  return equal(a, b) || (Array.isArray(a) && Array.isArray(b) && equalArrays(a, b));
}

/**
 * Extracts per-call filter values (`bindings`) and a structural `batchKey` without mutating `query`.
 *
 * Two queries get the same `batchKey` only when they share the same SQL structure and differ only
 * in their `WHERE` filter values. A dataloader uses `batchKey` to group those queries into one SQL
 * statement. It reads each call's values from `bindings` in `visitConditions` order; a `between`
 * condition adds two entries.
 */
export function collectBindingsAndBatchKey(
  meta: EntityMetadata,
  query: ParsedFindQuery,
): { bindings: any[]; batchKey: string } {
  const bindings: any[] = [];
  const parts: string[] = [];
  // Include the STI subtype because `appendConditionStructure` omits the discriminator filter's value.
  // Otherwise queries for different subtypes share a `batchKey` and reuse one loader's `meta` and `type`.
  if (meta.stiDiscriminatorValue) parts.push(meta.type, "|");

  // Push lateral subqueries before EXISTS subqueries and pop from the end to match `visitConditions`.
  // If the order drifts, `collectFindArguments` will read the wrong `bindings` slot for a filter.
  const todo: ParsedFindQuery[] = [query];
  while (todo.length > 0) {
    appendQueryStructure(todo.pop()!, parts, bindings, todo);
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
function appendQueryStructure(query: ParsedFindQuery, parts: string[], bindings: any[], todo: ParsedFindQuery[]): void {
  // Length-prefix free-form SQL strings such as selects, expressions, and raw conditions.
  // They can contain our delimiters (`:`, `;`, `]`), which would otherwise let two queries collide.
  parts.push("S[");
  for (let i = 0; i < query.selects.length; i++) {
    const select = query.selects[i];
    if (typeof select === "string") {
      parts.push("s", String(select.length), ":", select, ";");
    } else {
      parts.push("b", String(select.sql.length), ":", select.sql, ";");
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
        parts.push("P:", table.table, ":", table.alias, ";");
        break;
      case "cross":
        parts.push("X:", table.table, ":", table.alias, ";");
        break;
      case "lateral":
        parts.push(
          "L:",
          table.alias,
          ":",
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
        if (table.collection) parts.push(":c");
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
  if (query.condition) appendConditionStructure(query.condition, parts, bindings, todo);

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
          parts.push(cte.columns[j].columnName, ",");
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
): void {
  if (condition.kind === "exp") {
    parts.push(condition.op, "(");
    for (let i = 0; i < condition.conditions.length; i++) {
      appendConditionStructure(condition.conditions[i], parts, bindings, todo);
    }
    parts.push(")");
  } else if (condition.kind === "column") {
    const cond = condition.cond;
    parts.push("C:", condition.alias, ".", condition.column, ":", condition.dbType, ":", cond.kind, ";");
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
    parts.push(
      "R:",
      String(condition.condition.length),
      ":",
      condition.condition,
      ":",
      condition.bindings.length > 0 ? whereFilterHash(condition.bindings) : "0",
      ";",
    );
  } else if (condition.kind === "exists") {
    parts.push(condition.negate ? "!E;" : "E;");
    todo.push(condition.subquery);
  } else {
    assertNever(condition);
  }
}
