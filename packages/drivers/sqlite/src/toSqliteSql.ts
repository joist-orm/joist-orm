/**
 * Converts Joist's Postgres SQL into SQLite's dialect.
 *
 * This only covers the syntax with a direct SQLite equivalent. I.e. SQLite still rejects Postgres's regex (`~`) and
 * array (`@>`, `&&`) operators.
 */
export function toSqliteSql(sql: string): string {
  return sql.replace(postgresSyntax, (match) => {
    // SQLite columns can store any type, so it doesn't need casts
    if (match.startsWith("::")) return "";
    switch (match.toUpperCase()) {
      // SQLite has no arrays, so `toBinding` sends a list of ids as JSON
      case "= ANY(?)":
        return "IN (SELECT value FROM json_each(?))";
      case "!= ALL(?)":
        return "NOT IN (SELECT value FROM json_each(?))";
      // SQLite's LIKE already ignores the case of ASCII letters
      case "ILIKE":
        return "LIKE";
      // SQLite locks the whole database for a transaction, instead of rows
      case " FOR SHARE":
        return "";
      // Keep quoted text as it is, i.e. `'a::b'`
      default:
        return match;
    }
  });
}

const postgresSyntax = new RegExp(
  [
    // Match quoted strings and identifiers as a whole, so that we don't look for the other syntax inside of them
    `'(?:[^']|'')*'`,
    `"(?:[^"]|"")*"`,
    // Casts, i.e. `::int`, `::text[]`, `::numeric(10, 2)`, or one of the types with a space in its name
    `::(?:timestamp with(?:out)? time zone|character varying|double precision|\\w+)(?:\\([\\d, ]+\\))?(?:\\[\\])?`,
    `= ANY\\(\\?\\)`,
    `!= ALL\\(\\?\\)`,
    `\\bILIKE\\b`,
    ` FOR SHARE\\b`,
  ].join("|"),
  "gi",
);
