import { isPlainObject } from "joist-utils";
import { isEntity } from "src/Entity.ts";
import type { EntityMetadata } from "src/EntityMetadata.ts";
import { isAlias } from "src/queries/find/Aliases.ts";
import type { FindParseOptions } from "src/queries/find/EntityFilter.ts";
import { findFilterField } from "src/queries/find/QueryParser.ts";
import { isScope } from "src/queries/find/scopes.ts";
import { ORDER_BY_DIRECTIONS } from "src/queries/sql/query.ts";
import { isReferenceLike, shouldPruneValueFilter } from "src/queries/valueFilters.ts";
import type { Column } from "src/serde/columns.ts";

/** The pre-parse cache key and db-mapped bindings returned by `collectFilterKeyAndBindings`. */
export interface FilterKeyAndBindings {
  key: string;
  bindings: any[];
}

/**
 * Collects a `preparedFindCache` key (prefixed with `prefix`, e.g. `F|...`) and db-mapped bindings
 * directly from raw `(where, opts)` objects *before* `parseFindQuery`, letting `prepareFindFromFilter`
 * skip both `parseFindQuery` and `optimizeCollectionJoins` on cache hits.
 *
 * Compare with `collectBindingsAndBatchKey` in `prepareFind.ts`, which operates *after*
 * `parseFindQuery` on a `ParsedFindQuery` AST:
 *
 * 1. `collectFilterKeyAndBindings` (pre-parse): runs first on raw JS `(where, opts)` when the EM
 *    has no `beforeFind` hooks. Returns `undefined` for dynamic/tricky filters so the caller falls
 *    back to `parseFindQuery`.
 * 2. `collectBindingsAndBatchKey(..., { prePrepare: true })` (post-parse, pre-optimize): runs after
 *    `parseFindQuery` and `beforeFind` hooks (whenever hooks exist or step 1 bailed out) to build
 *    an `O|...` cache key and skip `optimizeCollectionJoins` on cache hits.
 * 3. `collectBindingsAndBatchKey(...)` (post-optimize): runs on a `preparedFindCache` miss after
 *    `optimizeCollectionJoins` to produce the `DataLoader` `batchKey` and that call's bindings.
 *
 * Returns `undefined` for dynamic or tricky filters (`Scope`, `Alias`, `and`/`or`,
 * `opts.conditions`, polymorphic fields, empty or `null`-containing `in` arrays, unsaved entities,
 * `{ op, value }`, `{ gte, lte }`, unknown `orderBy` fields/directions) so `parseFindQuery`
 * handles them.
 */
export function collectFilterKeyAndBindings(
  meta: EntityMetadata,
  where: unknown,
  opts: FindParseOptions<any>,
  prefix: string,
): FilterKeyAndBindings | undefined {
  const { conditions, orderBy, softDeletes: rawSoftDeletes, ...restOpts } = opts;
  // Compile error if a new key is added to `FindParseOptions` without handling it here.
  const _exhaustive: Record<string, never> = restOpts;
  void _exhaustive;
  if (conditions !== undefined) return undefined;
  if (!isPlainObject(where)) return undefined;
  const whereObj = where as Record<string, any>;
  if (isUnsupportedRootSingleKey(whereObj)) return undefined;

  const out: FilterKeyAndBindings = {
    key: rawSoftDeletes === "include" ? `${prefix}I|` : `${prefix}E|`,
    bindings: [],
  };
  if (orderBy !== undefined && !collectOrderBy(meta, orderBy, out)) return undefined;
  out.key += "|";
  if (!collectObject(meta, whereObj, out)) return undefined;
  return out;
}

/** Collects a plain filter object for `meta` into `out`, returning `false` when it hits an unsupported construct. */
function collectObject(meta: EntityMetadata, filter: Record<string, any>, out: FilterKeyAndBindings): boolean {
  for (const key in filter) {
    if (key === "as" || key === "and" || key === "or") return false;
    const value = filter[key];
    if (value === undefined) continue;

    const field = findFilterField(meta, key);
    if (!field) return false;
    out.key += key;

    if (field.kind === "primitive" || field.kind === "primaryKey" || field.kind === "enum") {
      if (!collectValue(field.serde.columns[0], value, out)) return false;
    } else if (field.kind === "m2o" || field.kind === "o2o" || field.kind === "o2m" || field.kind === "m2m") {
      if (!collectRelation(field, value, out)) return false;
    } else {
      return false;
    }
  }
  return true;
}

/** Collects a primitive, primary-key, or enum filter value into `out`. */
function collectValue(column: Column, value: any, out: FilterKeyAndBindings): boolean {
  if (value === null) {
    out.key += ":n;";
    return true;
  }
  if (Array.isArray(value)) {
    // Empty arrays short-circuit to no rows, and arrays containing `null` split into `IS NULL OR IN`.
    if (value.length === 0 || value.includes(null)) return false;
    out.key += ":a;";
    out.bindings.push(mapArrayToDb(column, value));
    return true;
  }
  if (isPlainObject(value)) {
    return collectValueOps(column, value, out);
  }
  // Bail out on aliases, scopes, entities, and references. For example, `{ id: unsavedAuthor }`
  // or `{ id: book.author }` can resolve to an empty `in: []` filter instead of `= $1`, so
  // `parseFindQuery` must handle them.
  if (isAlias(value) || isScope(value) || isEntity(value) || isReferenceLike(value)) return false;
  out.key += ":s;";
  out.bindings.push(column.mapToDb(value));
  return true;
}

/** Collects a `ValueFilter` operator object such as `{ gt: 10, lt: 20 }` or `{ between: [1, 5] }` into `out`. */
function collectValueOps(column: Column, ops: Record<string, any>, out: FilterKeyAndBindings): boolean {
  // Bail out on GraphQL `{ op, value }` filters because the operator name lives in the value.
  // Also bail out on `{ gte, lte }` because `parseValueFilter` rewrites the 2-key form into `between`.
  if ("op" in ops || ("gte" in ops && "lte" in ops)) return false;
  out.key += ":{";

  for (const op in ops) {
    const opVal = ops[op];
    if (shouldPruneValueFilter(op, opVal)) continue;

    switch (op) {
      case "eq":
      case "ne":
        if (opVal === null) {
          out.key += `${op}:n;`;
          break;
        }
      // falls through
      case "gt":
      case "gte":
      case "lt":
      case "lte":
      case "like":
      case "nlike":
      case "ilike":
      case "nilike":
      case "regex":
      case "nregex":
      case "iregex":
      case "niregex":
        if (opVal === null || isPlainObject(opVal) || Array.isArray(opVal)) return false;
        out.key += `${op};`;
        out.bindings.push(column.mapToDb(opVal));
        break;
      case "in":
        // Empty arrays short-circuit to no rows, and arrays containing `null` split into `IS NULL OR IN`.
        if (!Array.isArray(opVal) || opVal.length === 0 || opVal.includes(null)) return false;
        out.key += "in;";
        out.bindings.push(mapArrayToDb(column, opVal));
        break;
      case "nin":
        // `nin: []` still queries the database, so keep it on the fast path; bail on array columns so `mapToDb` throws.
        if (!Array.isArray(opVal) || column.isArray) return false;
        out.key += "nin;";
        out.bindings.push(opVal.map((item) => column.mapToDb(item)));
        break;
      case "between":
        if (!Array.isArray(opVal) || opVal.length !== 2) return false;
        out.key += "between;";
        out.bindings.push(column.mapToDb(opVal[0]), column.mapToDb(opVal[1]));
        break;
      case "contains":
      case "overlaps":
      case "containedBy":
        if (!column.isArray && column.dbType !== "jsonb") return false;
        out.key += `${op};`;
        out.bindings.push(column.isArray ? column.mapToDb(opVal) : opVal);
        break;
      case "pathExists":
      case "pathIsTrue":
        if (typeof opVal !== "string") return false;
        out.key += `${op};`;
        out.bindings.push(opVal);
        break;
      default:
        return false;
    }
  }
  out.key += "};";
  return true;
}

/** Collects a relation filter (`id`, persisted entity, reference, id array, or nested entity filter) into `out`. */
function collectRelation(
  field: { kind: "m2o" | "o2o" | "o2m" | "m2m"; otherMetadata(): EntityMetadata; serde?: { columns: Column[] } },
  value: any,
  out: FilterKeyAndBindings,
): boolean {
  // `parseEntityFilter` maps both `null` and `false` to `is-null`, so they share `:n;`.
  if (value === null || value === false) {
    out.key += ":n;";
    return true;
  }
  if (value === true) {
    out.key += ":t;";
    return true;
  }

  const singleId =
    typeof value === "string" || typeof value === "number"
      ? value
      : isEntity(value) || isReferenceLike(value)
        ? value.idTaggedMaybe
        : undefined;
  if (singleId !== undefined) {
    out.key += ":s;";
    out.bindings.push(relationIdColumn(field).mapToDb(singleId));
    return true;
  }
  if (isEntity(value) || isReferenceLike(value)) return false;

  if (Array.isArray(value)) {
    if (value.length === 0) return false;
    const col = relationIdColumn(field);
    const ids = new Array(value.length);
    for (let i = 0; i < value.length; i++) {
      const item = value[i];
      if (typeof item === "string" || typeof item === "number") {
        ids[i] = col.mapToDb(item);
      } else if (isEntity(item) && item.idTaggedMaybe !== undefined) {
        ids[i] = col.mapToDb(item.idTaggedMaybe);
      } else {
        return false;
      }
    }
    out.key += ":a;";
    out.bindings.push(ids);
    return true;
  }

  if (isPlainObject(value)) {
    const singleKey = getSingleKey(value);
    if (singleKey === "ne") return false;
    if (singleKey === "id") {
      // Mirror `parseEntityFilter`: single-key `{ id: ... }` skips the join on m2o and differs from
      // multi-key `{ id: ..., other: undefined }`. Unwrap direct id/null/entity/array values onto
      // `collectRelation`'s direct id/null/array handling, and bail on `undefined`, references, or
      // operator objects.
      const id = value.id;
      if (id === null || typeof id === "string" || typeof id === "number" || isEntity(id) || Array.isArray(id)) {
        return collectRelation(field, id, out);
      }
      return false;
    }
    out.key += ":{";
    if (!collectObject(field.otherMetadata(), value, out)) return false;
    out.key += "};";
    return true;
  }

  return false;
}

/** Maps an `in` / array value filter to db values for `column`. */
function mapArrayToDb(column: Column, values: readonly any[]): any {
  // For array columns, `mapToDb` rewrites `in` to `contains` and converts the whole array in one call.
  return column.isArray ? column.mapToDb(values) : values.map((item) => column.mapToDb(item));
}

/** Returns the column used to map a direct id filter on a relation field. */
function relationIdColumn(field: {
  kind: "m2o" | "o2o" | "o2m" | "m2m";
  otherMetadata(): EntityMetadata;
  serde?: { columns: Column[] };
}): Column {
  return field.kind === "m2o" ? field.serde!.columns[0] : field.otherMetadata().fields["id"].serde!.columns[0];
}

/**
 * Returns true when a top-level `where` object hits `parseEntityFilter`'s single-key `ne` or
 * complex `id` branch (such as `{ id: { gt, lt } }`, where `parseEntityFilter` keeps only the
 * first condition from `parseValueFilter`).
 */
function isUnsupportedRootSingleKey(where: Record<string, any>): boolean {
  const singleKey = getSingleKey(where);
  if (singleKey === "ne") return true;
  if (singleKey === "id") {
    const id = where.id;
    return id === undefined || isPlainObject(id) || isEntity(id) || isReferenceLike(id);
  }
  return false;
}

/** Returns the sole own key of `obj` if it has exactly one, or `undefined` if it has zero or multiple keys. */
function getSingleKey(obj: Record<string, any>): string | undefined {
  let singleKey: string | undefined;
  for (const key in obj) {
    if (singleKey !== undefined) return undefined;
    singleKey = key;
  }
  return singleKey;
}

/** Collects `orderBy` (a single object or array of objects) into `out.key`. */
function collectOrderBy(meta: EntityMetadata, orderBy: unknown, out: FilterKeyAndBindings): boolean {
  if (Array.isArray(orderBy)) {
    out.key += "[";
    for (let i = 0; i < orderBy.length; i++) {
      if (!collectOrderByObject(meta, orderBy[i], out)) return false;
      out.key += ",";
    }
    out.key += "]";
    return true;
  }
  return collectOrderByObject(meta, orderBy, out);
}

/** Collects a plain `orderBy` object into `out.key`, returning `false` for invalid shapes, fields, or directions. */
function collectOrderByObject(meta: EntityMetadata, orderBy: unknown, out: FilterKeyAndBindings): boolean {
  if (!isPlainObject(orderBy)) return false;
  const orderByObj = orderBy as Record<string, unknown>;
  out.key += "{";
  for (const key in orderByObj) {
    const value = orderByObj[key];
    if (!value) continue;
    const field = meta.allFields[key];
    if (!field) return false;
    out.key += `${key}:`;
    if (typeof value === "string") {
      if (
        (field.kind !== "primitive" && field.kind !== "primaryKey" && field.kind !== "enum") ||
        !ORDER_BY_DIRECTIONS.includes(value as any)
      ) {
        return false;
      }
      out.key += `${value};`;
    } else if (isPlainObject(value)) {
      if (field.kind !== "m2o" || !collectOrderByObject(field.otherMetadata(), value, out)) return false;
      out.key += ";";
    } else {
      return false;
    }
  }
  out.key += "}";
  return true;
}
