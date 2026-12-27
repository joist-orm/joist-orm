import { createHash } from "node:crypto";

import {
  type ColumnDefinition,
  type ColumnDefinitions,
  type DropOptions,
  type MigrationBuilder,
  PgLiteral,
  type TableOptions,
} from "node-pg-migrate";
import pluralize from "pluralize";

const { singular } = pluralize;

/**
 * Creates an entity table with our conventions.
 *
 * Specifically an `id` auto-increment column (via a sequence) and `created_at` and `updated_at`
 * columns.
 */
export function createEntityTable(b: MigrationBuilder, tableName: string, columns: ColumnDefinitions): void {
  b.createTable(tableName, {
    id: "id",
    ...columns,
    created_at: { type: "timestamptz", notNull: true },
    updated_at: { type: "timestamptz", notNull: true },
  });

  // Postgres doesn't automatically index foreign keys, so any column def points at
  // another table, assume we'll be doing a lot of lookups on this column and should fk it.
  Object.entries(columns).forEach(([name, def]) => {
    if (typeof def === "object" && def.references) {
      b.addIndex(tableName, [name], { method: "btree", name: indexName(tableName, [name]) });
    }
  });

  createTriggers(b, tableName);
}

/**
 * Creates a subtype table using class-per-table inheritance.
 *
 * The subtable will use the base table's id as its identity, and when loading rows of the base
 * type, Joist will automatically stitch together rows across each table into a single instance.
 */
export function createSubTable(
  b: MigrationBuilder,
  baseTableName: string,
  subTableName: string,
  columns: ColumnDefinitions,
): void {
  b.createTable(subTableName, {
    id: {
      type: "int",
      references: `${baseTableName}`,
      primaryKey: true,
      deferrable: true,
      deferred: true,
      onDelete: "CASCADE",
    },
    ...columns,
  });
  // Postgres doesn't automatically index foreign keys, so any column def points at
  // another table, assume we'll be doing a lot of lookups on this column and should fk it.
  Object.entries(columns).forEach(([name, def]) => {
    if (typeof def === "object" && def.references) {
      b.addIndex(subTableName, [name], { method: "btree", name: indexName(subTableName, [name]) });
    }
  });
}

export function createEnumTable(b: MigrationBuilder, tableName: string, values: Array<[string, string]>): void {
  b.createTable(tableName, {
    id: "id",
    code: { type: "text", notNull: true },
    name: { type: "text", notNull: true },
  });
  b.addConstraint(tableName, `${tableName}_unique_enum_code_constraint`, "UNIQUE (code)");
  values.forEach((value) => addEnumValue(b, tableName, value));
}
export function addEnumValue(b: MigrationBuilder, tableName: string, value: [string, string]): void {
  const [code, name] = value;
  validateEnumCode(code);
  b.sql(`INSERT INTO ${tableName} (code, name) VALUES ('${code}', '${name.replace("'", "''")}');`);
}

export function updateEnumValue(
  b: MigrationBuilder,
  tableName: string,
  previousCode: string,
  value: [string, string],
): void {
  const [code, name] = value;
  validateEnumCode(code);
  b.sql(`UPDATE ${tableName} SET code ='${code}', name = '${name.replace("'", "''")}' WHERE code = '${previousCode}';`);
}

function validateEnumCode(code: string): void {
  const codeRegex = /^[A-Z0-9_]+$/;
  if (!codeRegex.test(code))
    throw `ERROR: Invalid enum code specified: ${code}. Codes must match the regex: ${codeRegex}`;
}

/** Makes a trigger to update the `updated_at` column. */
export function createTriggers(b: MigrationBuilder, tableName: string): void {
  b.createTrigger(tableName, `${tableName}_created_at`, {
    when: "BEFORE",
    operation: "INSERT",
    level: "ROW",
    function: "trigger_maybe_set_created_at",
  });
  b.createTrigger(tableName, `${tableName}_updated_at`, {
    when: "BEFORE",
    operation: "UPDATE",
    level: "ROW",
    function: "trigger_maybe_set_updated_at",
  });
}

export function createUpdatedAtFunction(b: MigrationBuilder): void {
  b.createFunction(
    "trigger_maybe_set_updated_at",
    [],
    { replace: true, language: "plpgsql", returns: "TRIGGER" },
    "BEGIN IF NEW.updated_at = OLD.updated_at THEN NEW.updated_at = NOW(); END IF; RETURN NEW; END;",
  );
}

/**
 * Unnests a 2d array like `[[a, b], [c, d]]` into two rows of `[a, b]` and `[c, d]`.
 *
 * This custom function is a key part of Joist's bulk INSERT/UPDATE that sends "all firstNames as
 * a single param", because it lets us support array columns as a single parameter (i.e. an array
 * of arrays).
 *
 * Postgres's built-in `unnest` is too aggressive when flattening, and will unnest the 2d array
 * of `[[a, b], [c, d]]` into four rows of `a`, `b`, `c`, and `d`, which is not what we want.
 *
 * Additionally, Postgres does not support "jagged arrays", i.e. 2D arrays where some
 * sub-arrays are longer than others, e.g. `[[a, b], [c, d, e]]`. Instead, it treats arrays
 * more as the mathematical concept of a matrix, than "a list of lists".
 *
 * To work around this, our PostgresDriver auto-pads all 2D arrays to the same length, by
 * appending `NULL`, and then `unnest_arrays` prunes all `NULL`s from the resulting 1D arrays.
 * See `fillArrayWithNulls`.
 *
 *
 * This means we purposefully do not/cannot support `NULL` values _within_ array columns,
 * i.e. `nick_names=[a, NULL, b]` (without some additional heuristics).
 *
 * That said, we do need to support nullable array columns, i.e. `nick_names=NULL`, which we
 * detect by prefixing an additional marker element to each sub-array that indicates whether the
 * array column is null or not, and then conditionally enabling this with the `nullable=true`
 * param to `unnest_arrays`. The null/set marker uses the column codec's physical db type
 * (i.e. a string for Temporal dates), and is always removed before storage.
 */
export const unnest_arrays = `
CREATE OR REPLACE FUNCTION unnest_arrays(arr ANYARRAY, nullable BOOLEAN = false, OUT a ANYARRAY)
  RETURNS SETOF ANYARRAY
  LANGUAGE plpgsql IMMUTABLE STRICT AS
$func$
BEGIN
  FOREACH a SLICE 1 IN ARRAY arr LOOP
    IF nullable THEN
      IF a[1] IS NULL THEN a := NULL;
      ELSE a := a[2:array_length(a, 1)];
      END IF;
    END IF;
    a := array_remove(a, NULL);
    RETURN NEXT;
  END LOOP;
END
$func$;
`;

export function createUnnestArraysFunction(b: MigrationBuilder): void {
  b.sql(unnest_arrays);
}

/**
 * Raises the error for an `UPDATE` that didn't update all of its rows, because another request changed them first.
 *
 * Joist's `UPDATE`s only call this when they fail. I.e. for `ids` of 1, 2, and 3, and `updated_ids` of 1 and 3, the error
 * is `Oplock failure for authors rows 2`. If the `UPDATE` didn't update any rows, `updated_ids` is null.
 */
export const joist_oplock_failure = `
CREATE OR REPLACE FUNCTION joist_oplock_failure(table_name TEXT, ids ANYARRAY, updated_ids ANYARRAY)
  RETURNS VOID
  LANGUAGE plpgsql AS
$func$
BEGIN
  RAISE EXCEPTION 'Oplock failure for % rows %', table_name, (
    SELECT string_agg(id::text, ', ') FROM unnest(ids) AS id WHERE id <> ALL(coalesce(updated_ids, '{}'))
  ) USING ERRCODE = 'serialization_failure';
END
$func$;
`;

/** Creates the `joist_oplock_failure` function, which Joist needs to update entities. */
export function createOplockFailureFunction(b: MigrationBuilder): void {
  b.sql(joist_oplock_failure);
}

export function createCreatedAtFunction(b: MigrationBuilder): void {
  b.createFunction(
    "trigger_maybe_set_created_at",
    [],
    { replace: true, language: "plpgsql", returns: "TRIGGER" },
    "BEGIN IF NEW.created_at IS NULL THEN NEW.created_at = NOW(); END IF; IF NEW.updated_at IS NULL THEN NEW.updated_at = NOW(); END IF; RETURN NEW; END;",
  );
}

export type FieldNameOverrides = {
  fieldName?: string;
  otherFieldName?: string;
};
type ForeignKeyOpts = Partial<ColumnDefinition> & Required<Pick<ColumnDefinition, "notNull">> & FieldNameOverrides;
export function foreignKey(otherTable: string, opts: ForeignKeyOpts): ColumnDefinition {
  return {
    type: "integer",
    references: otherTable,
    deferrable: true,
    deferred: true,
    ...foreignKeyOptsWithMaybeComment(opts),
  };
}

export type RenameRelationOpts = FieldNameOverrides & Pick<ColumnDefinition, "comment">;
export function renameRelation(b: MigrationBuilder, tableName: string, columnName: string, opts: RenameRelationOpts) {
  b.alterColumn(tableName, columnName, foreignKeyOptsWithMaybeComment(opts));
}

export function commentData(data: any, comment?: string | null): string {
  return `${comment ?? ""}[pg-structure]${JSON.stringify(data)}[/pg-structure]`;
}

function foreignKeyOptsWithMaybeComment<T extends RenameRelationOpts, R extends Omit<T, keyof FieldNameOverrides>>(
  opts: T,
): R {
  let { comment, fieldName, otherFieldName, ...rest } = opts;
  if (fieldName || otherFieldName) {
    const overrides = { fieldName, otherFieldName };
    return { ...(rest as R), comment: commentData(overrides, comment) };
  } else if (comment) {
    return { ...(rest as R), comment };
  } else {
    return rest as R;
  }
}

export function enumArrayColumn(enumTable: string, opts?: Pick<ColumnDefinition, "notNull">): ColumnDefinition {
  // We use `notNull: false` to facilitate adding to tables with existing rows,
  // but note that we coalesce null to `[]` anyway in the serde logic, so it
  // doesn't really matter to application logic whether it's notNull or not.
  return {
    type: "integer[]",
    comment: `enum=${enumTable}`,
    notNull: false,
    default: PgLiteral.create("array[]::integer[]"),
    ...opts,
  };
}

type ManyToManyColumn = {
  /** The target table for this m2m table, i.e. for a `books_to_tags`, this might be `books`. */
  table: string;
  /** The column name within the m2m table, i.e. for a `books_to_tags`, this might be `book_id`. */
  column?: string;
  /**
   * The name of the collection that *points to* these rows, i.e. for `books_to_tags` and the `book_id`
   * column, `collectionName=taggedBooks` b/c `t1.taggedBooks` does a `SELECT book_id WHERE tag_id=t:1`.
   *
   * For self-referential m2m tables, i.e. `author_to_mentors`, these names can be confusing, i.e.:
   *
   * ```
   * createManyToManyTable(
   *   b,
   *   "author_to_mentors",
   *   // column=mentor_id, collectionName=mentors ==> `a.mentors` does `select mentor_id WHERE mentee_id=a:1`
   *   { table: "authors", column: "mentor_id", collectionName: "mentors" },
   *   // column=mentee_id, collectionName=mentees ==> `a.mentees` does `select mentee_id WHERE mentor_id=a:1`
   *   { table: "authors", column: "mentee_id", collectionName: "mentees" },
   * );
   * ````
   */
  collectionName?: string;
};

function maybeTableOrColumn(maybeTableOrColumn: string | ManyToManyColumn): [string, string, string | undefined] {
  if (typeof maybeTableOrColumn === "string") {
    return [maybeTableOrColumn, `${singular(maybeTableOrColumn)}_id`, undefined];
  } else {
    const { table, column, collectionName } = maybeTableOrColumn;
    return [table, column ?? `${singular(table)}_id`, collectionName];
  }
}

/** Creates a many-to-many table between `table1` and `table2` with our conventions. */
export function createManyToManyTable(
  b: MigrationBuilder,
  tableName: string,
  table1: string,
  table2: string,
  options?: TableOptions & DropOptions,
): void;
export function createManyToManyTable(
  b: MigrationBuilder,
  tableName: string,
  column1: ManyToManyColumn,
  column2: ManyToManyColumn,
  options?: TableOptions & DropOptions,
): void;
export function createManyToManyTable(
  b: MigrationBuilder,
  tableName: string,
  table1: string,
  column2: ManyToManyColumn,
  options?: TableOptions & DropOptions,
): void;
export function createManyToManyTable(
  b: MigrationBuilder,
  tableName: string,
  column1: ManyToManyColumn,
  table2: string,
  options?: TableOptions & DropOptions,
): void;
export function createManyToManyTable(
  b: MigrationBuilder,
  tableName: string,
  tableOrColumn1: string | ManyToManyColumn,
  tableOrColumn2: string | ManyToManyColumn,
  options?: TableOptions & DropOptions,
) {
  const [table1, column1, otherFieldName1] = maybeTableOrColumn(tableOrColumn1);
  const [table2, column2, otherFieldName2] = maybeTableOrColumn(tableOrColumn2);
  b.createTable(
    tableName,
    {
      id: "id",
      [column1]: foreignKey(table1, { notNull: true, onDelete: "CASCADE", otherFieldName: otherFieldName1 }),
      [column2]: foreignKey(table2, { notNull: true, onDelete: "CASCADE", otherFieldName: otherFieldName2 }),
      created_at: { type: "timestamptz", notNull: true, default: b.func("NOW()") },
    },
    options,
  );
  b.createIndex(tableName, [column1, column2], {
    unique: true,
    ifNotExists: options?.ifNotExists,
    name: indexName(tableName, [column1, column2], true),
  });
  b.createIndex(tableName, [column2], { name: indexName(tableName, [column2]) }); // Improves lookup performance when querying just column2
}

/** Adds columns + auto-indexes any foreign keys. */
export function addColumns(b: MigrationBuilder, tableName: string, columns: ColumnDefinitions): void {
  b.addColumns(tableName, columns);
  Object.entries(columns).forEach(([name, def]) => {
    if (typeof def === "object" && def.references) {
      b.addIndex(tableName, [name], { method: "btree", name: indexName(tableName, [name]) });
    }
  });
}

/**
 * Returns the index name node-pg-migrate would generate, shortened when it is over Postgres' 63 byte limit.
 *
 * Postgres silently truncates longer names, so two indexes on the same table can end up with the same name.
 * In that case we keep a prefix of the name (so it still sorts next to its table) and replace the tail with
 * a hash of the full name, which keeps it deterministic and unique.
 */
function indexName(tableName: string, columns: string[], unique = false): string {
  const name = `${tableName}_${columns.join("_")}${unique ? "_unique" : ""}_index`;
  // Postgres' limit is 63 bytes (not chars), so a multibyte name can overflow while being under 63 chars
  if (Buffer.byteLength(name) <= 63) return name;
  return `${truncateBytes(name, 54)}_${createHash("sha1").update(name).digest("hex").slice(0, 8)}`;
}

/** Returns the longest prefix of `s` that fits in `maxBytes` of UTF-8, without splitting a code point. */
function truncateBytes(s: string, maxBytes: number): string {
  let bytes = 0;
  let prefix = "";
  for (const char of s) {
    bytes += Buffer.byteLength(char);
    if (bytes > maxBytes) break;
    prefix += char;
  }
  return prefix;
}

export function fail(message?: string): never {
  throw new Error(message || "Failed");
}
