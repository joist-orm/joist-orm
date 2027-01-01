import type Database from "better-sqlite3";

import { type Action, Column, type Db, ForeignKey, Index, Items, Table } from "../pgMetadata.ts";
import { sqliteColumnType } from "./sqliteTypeMap.ts";

/**
 * Loads a SQLite database's schema into the same `Db` catalog model as `loadPgMetadata`.
 *
 * Codegen then reads SQLite tables through the same `Table`, `Column`, and `ForeignKey` objects as PostgreSQL tables.
 */
export function loadSqliteSchema(db: Database.Database): Db {
  const tables = new Items<Table>();
  // Skip virtual tables, and the "shadow" tables where they keep their data. I.e. for an `authors_fts` search index,
  // FTS5 creates `authors_fts_docsize`, which has an `id` column and would otherwise look like an entity.
  const rawTables = db
    .prepare(
      `SELECT m.name, m.sql FROM pragma_table_list t JOIN sqlite_master m ON m.name = t.name AND m.type = 'table'
       WHERE t.schema = 'main' AND t.type = 'table' AND t.name NOT LIKE 'sqlite_%' ORDER BY m.name`,
    )
    .all() as { name: string; sql: string }[];

  // SQLite has one schema per database file, but codegen only includes the `public` schema by default
  // Create every table before we load foreign keys, so that each foreign key can link to its target table.
  for (const { name } of rawTables) tables.push(new Table(name, { name: "public" }));

  for (const table of tables) {
    loadColumns(db, table);
    loadIndexes(db, table);
    loadForeignKeys(db, table, tables, rawTables.find((r) => r.name === table.name)!.sql);
  }

  return { tables, types: [] };
}

/** Adds the columns and primary key of `table`. */
function loadColumns(db: Database.Database, table: Table): void {
  // `table_xinfo` (instead of `table_info`) includes generated columns
  const rows = db.prepare(`PRAGMA table_xinfo(${quote(table.name)})`).all() as {
    name: string;
    type: string;
    notnull: number;
    dflt_value: string | null;
    pk: number;
    hidden: number;
  }[];

  const pkColumns: { column: Column; position: number }[] = [];
  for (const row of rows) {
    const column = new Column(
      row.name,
      // The declared type, i.e. `VARCHAR(255)`, or empty if the column doesn't have one
      sqliteColumnType(row.type || "text"),
      // SQLite reports `INTEGER PRIMARY KEY` columns as nullable, but they are the rowid, so never null
      row.notnull === 1 || row.pk > 0,
      row.dflt_value,
      // 2 is a VIRTUAL generated column, and 3 is a STORED generated column
      row.hidden === 2 || row.hidden === 3,
      // SQLite has no array types
      0,
      // SQLite has no column comments
      null,
    );
    table.columns.push(column);
    if (row.pk > 0) pkColumns.push({ column, position: row.pk });
  }

  if (pkColumns.length > 0) {
    pkColumns.sort((a, b) => a.position - b.position);
    table.primaryKey = { columns: pkColumns.map((pk) => pk.column) };
    for (const { column } of pkColumns) column.isPrimaryKey = true;
  }
}

/** Adds the indexes and unique constraints of `table`. */
function loadIndexes(db: Database.Database, table: Table): void {
  const rows = db.prepare(`PRAGMA index_list(${quote(table.name)})`).all() as {
    name: string;
    unique: number;
    origin: "c" | "u" | "pk";
    partial: number;
  }[];
  for (const row of rows) {
    const names = db.prepare(`PRAGMA index_info(${quote(row.name)})`).all() as { name: string | null }[];
    // An index on an expression, i.e. `lower(title)`, has a null name for it
    const columns = names.flatMap((c) => (c.name ? [table.columns.get(c.name)] : []));
    const index = new Index(row.name, columns, row.unique === 1, row.partial === 1);
    table.indexes.push(index);
    // Skip indexes with expressions. I.e. `UNIQUE (author_id, lower(title))` lets an author have many books, but without
    // its expression it looks like a unique `author_id`, and codegen would give each author only one book.
    const hasExpression = columns.length < names.length;
    if (index.isUnique && !hasExpression) for (const column of columns) column.uniqueIndexes.push(index);
    // SQLite creates an index with origin `u` for each UNIQUE constraint, so we don't have to parse the CREATE TABLE
    if (row.origin === "u") table.uniqueConstraints.push({ columns, index });
  }
}

/** Links each of `table`'s foreign keys to its columns and its target table. `sql` is the table's CREATE TABLE. */
function loadForeignKeys(db: Database.Database, table: Table, tables: Items<Table>, sql: string): void {
  // There is a row per column, and `id` groups the rows of a foreign key with several columns
  const rows = db.prepare(`PRAGMA foreign_key_list(${quote(table.name)})`).all() as {
    id: number;
    table: string;
    from: string;
    on_delete: string;
  }[];
  // SQLite numbers the foreign keys from last to first, so reverse them to match their order in the `sql`
  const ids = [...new Set(rows.map((row) => row.id))].sort((a, b) => b - a);
  const deferrals = parseDeferrals(sql);
  if (deferrals.length !== ids.length) {
    throw new Error(`Expected ${ids.length} foreign keys in the SQL of ${table.name}, but found ${deferrals.length}`);
  }

  ids.forEach((id, i) => {
    const fkRows = rows.filter((row) => row.id === id);
    const { table: targetName, on_delete } = fkRows[0];
    // SQLite ignores the case of table names, and lets foreign keys refer to tables that don't exist
    const target = tables.find((t) => t.name.toLowerCase() === targetName.toLowerCase());
    if (!target) return;
    const columns = fkRows.map((row) => table.columns.get(row.from));
    const { isDeferred, isDeferrable } = deferrals[i];
    const foreignKey = new ForeignKey(
      // SQLite doesn't tell us the constraint's name, so use PostgreSQL's default one
      `${table.name}_${columns.map((c) => c.name).join("_")}_fkey`,
      table,
      target,
      columns,
      isDeferred,
      isDeferrable,
      deleteAction(on_delete),
    );
    // The `Table` getters find the m2o, o2m, and m2m relations from these three lists
    table.foreignKeys.push(foreignKey);
    target.foreignKeysToThis.push(foreignKey);
    for (const column of columns) column.foreignKeys.push(foreignKey);
  });
}

/**
 * Returns whether each foreign key in a CREATE TABLE is deferrable and initially deferred, in declaration order.
 *
 * SQLite has a PRAGMA for everything else about a foreign key, but not for deferral.
 */
function parseDeferrals(sql: string): { isDeferrable: boolean; isDeferred: boolean }[] {
  const words = (sql.match(sqlTokens) ?? [])
    .filter((token) => !token.startsWith("--") && !token.startsWith("/*"))
    .map((token) => token.toUpperCase());

  return words.flatMap((word, start) => {
    if (word !== "REFERENCES") return [];
    // A foreign key ends at the comma before the next column, or at the `)` that ends the table. I.e. for
    // `REFERENCES authors (id) DEFERRABLE, title TEXT`, skip over `(id)` and stop at the comma.
    let depth = 0;
    let end = start + 1;
    for (; end < words.length; end++) {
      if (words[end] === "(") depth++;
      else if (words[end] === ")" && --depth < 0) break;
      else if (words[end] === "," && depth === 0) break;
    }
    const clause = words.slice(start, end).join(" ");
    const isDeferrable = /\bDEFERRABLE\b/.test(clause) && !clause.includes("NOT DEFERRABLE");
    return [{ isDeferrable, isDeferred: isDeferrable && clause.includes("INITIALLY DEFERRED") }];
  });
}

/** Matches comments, quoted strings and identifiers as a whole, so that we don't look for keywords inside of them. */
const sqlTokens = /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|\w+|[(),]/g;

function deleteAction(action: string): Action {
  switch (action.toUpperCase().replace(/\s+/g, " ")) {
    case "CASCADE":
      return "CASCADE";
    case "RESTRICT":
      return "RESTRICT";
    case "SET NULL":
      return "SET NULL";
    case "SET DEFAULT":
      return "SET DEFAULT";
    default:
      return "NO ACTION";
  }
}

/** Quotes an identifier for use in a PRAGMA argument. */
function quote(name: string): string {
  return `"${name.replaceAll(`"`, `""`)}"`;
}
