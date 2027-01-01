import type Database from "better-sqlite3";
import { getRuntimeConfig } from "joist-core";

/**
 * Runs a query, and returns its rows with the same JS types as Postgres drivers.
 *
 * Joist's serdes expect the driver to return a `timestamptz` as a `Date`, a `boolean` as a boolean, and so on. SQLite
 * only stores text, numbers, and blobs, so we convert each value by its column's declared type, i.e. `created_at
 * TIMESTAMPTZ`.
 *
 * SQLite doesn't know the declared type of an expression, i.e. `max(created_at)`, so those keep their stored type.
 */
export function parseRows(stmt: Database.Statement, bindings: readonly unknown[]): any[] {
  // Ignore sizes, i.e. treat `BIGINT(20)` as `bigint`
  const columns = stmt.columns().map(({ name, type }) => ({
    name,
    type: (type ?? "")
      .replace(/\([^)]*\)/g, "")
      .trim()
      .toLowerCase(),
  }));

  // By default better-sqlite3 returns integers as JS numbers, which rounds the large ones. I.e. 9007199254740993 would
  // become 9007199254740992. If there's a bigint column, read every integer as a BigInt, and then convert the others
  // back.
  const hasBigInts = columns.some(({ type }) => isBigInt(type));
  if (hasBigInts) stmt.safeIntegers(true);

  // Key the parsers by name, because subtype tables can both have a column, i.e. `SELECT p.*, sp.*`. The row only has
  // the last one's value, so parse it once.
  const parsersByName = new Map<string, Parser>();
  for (const { name, type } of columns) parsersByName.set(name, columnParser(type, hasBigInts));
  const parsers = [...parsersByName].flatMap(([name, parse]) => (parse ? [{ name, parse }] : []));

  const rows = stmt.all(...bindings) as Record<string, unknown>[];
  if (parsers.length === 0) return rows;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    for (let j = 0; j < parsers.length; j++) {
      const { name, parse } = parsers[j];
      if (row[name] !== null) row[name] = parse(row[name]);
    }
  }
  return rows;
}

/** Converts a non-null SQLite value to its JS type. Undefined if SQLite already returns the right one. */
type Parser = ((value: any) => unknown) | undefined;

/** Returns the parser for a lower-cased declared type. If `hasBigInts` is true, the query returns integers as BigInts. */
function columnParser(type: string, hasBigInts: boolean): Parser {
  // Drivers return `bigint` ids as strings (see `Driver.executeFind`)
  if (isBigInt(type)) return String;
  const parse = typeParser(type);
  if (!hasBigInts) return parse;
  return (value) => {
    const converted = typeof value === "bigint" ? Number(value) : value;
    return parse ? parse(converted) : converted;
  };
}

function typeParser(type: string): Parser {
  // Check arrays first, because a `boolean[]` column stores the whole array as JSON
  if (type.endsWith("[]") || type.startsWith("json")) return parseJson;
  if (type.startsWith("bool")) return (value) => value === 1;
  // With Temporal, the serdes parse the strings themselves
  const isDate = type === "date" || type.startsWith("datetime") || type.startsWith("timestamp");
  return isDate && !getRuntimeConfig().temporal ? parseDate : undefined;
}

/** Returns whether codegen creates a `bigint` field for this type. Keep this the same as codegen's `sqliteTypeMap.ts`. */
function isBigInt(type: string): boolean {
  return type === "bigint" || type === "int8" || type === "unsigned big int";
}

/** Parses JSON, unless SQLite stored it as a number. I.e. for a `jsonb` column, SQLite stores the JSON `5` as 5. */
function parseJson(value: unknown): unknown {
  return typeof value === "string" ? JSON.parse(value) : value;
}

/** Matches SQLite's own date format, i.e. `2018-01-01 10:00:00` from `CURRENT_TIMESTAMP`, which has no time zone. */
const sqliteDateTime = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;

function parseDate(value: string | number): Date {
  // SQLite's date functions return UTC, but without a time zone `new Date` would use this machine's
  if (typeof value === "string" && sqliteDateTime.test(value)) return new Date(`${value.replace(" ", "T")}Z`);
  return new Date(value);
}
