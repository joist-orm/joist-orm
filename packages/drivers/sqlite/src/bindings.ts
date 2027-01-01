/** Converts a JS value into a better-sqlite3 binding: a string, a number, a bigint, bytes, or null. */
export function toBinding(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value instanceof Date) return value.toISOString();
  // Joist stores arrays and jsonb objects as JSON, and `toSqliteSql` reads a list of ids with `json_each`
  if (typeof value === "object" && !ArrayBuffer.isView(value)) return JSON.stringify(value, bigintsToStrings);
  return value;
}

/** Writes bigints as strings, because `JSON.stringify` throws on them, and JS numbers would lose digits. */
function bigintsToStrings(_key: string, value: unknown): unknown {
  return typeof value === "bigint" ? value.toString() : value;
}
