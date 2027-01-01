import type { DbId } from "src/keys.ts";
import type { SqlJoinPath } from "src/loading/sqlJoin/SqlJoinPlan.ts";
import type { ParsedTable } from "src/queries/find/QueryParser.ts";
import type { ColumnCondition } from "src/queries/parsedConditions.ts";
import { kqDot } from "src/queries/sql/keywords.ts";
import { maybeDedupe } from "src/utils.ts";

// Use a separate operation because nested queries batch by root ID and path. Single-hop loaders use entities
// or target IDs. Concurrent hints can still share a nested query in the same tick. I.e. both `books.reviews`
// and `books.reviews.critic` load reviews in one query with `books.author_id = ANY($1)`.
export const sqlJoinBatchOperation = "sql-join";

/**
 * Build the primary table, the `INNER JOIN` chain back to the root IDs, and the `= ANY($1)` filter.
 * `EXISTS` starts at `_sj0`, so its first intermediate join uses `_sj1`.
 *
 * I.e. for `Author → books → reviews → comment`, start at `comments c` and append
 * `JOIN book_reviews _sj0 ON c.parent_book_review_id = _sj0.id JOIN books _sj1 ON _sj0.book_id = _sj1.id`.
 * The resulting root filter is `_sj1.author_id = ANY($1)`.
 */
export function buildJoinTables(
  path: SqlJoinPath,
  alias: string,
  keys: readonly DbId[],
  nextAlias = 0,
): { tables: ParsedTable[]; rootFilter: ColumnCondition } {
  const tables: ParsedTable[] = [{ alias, join: "primary", table: path.tableName }];
  while (path.parent) {
    const parentAlias = `_sj${nextAlias++}`;
    tables.push({
      join: "inner",
      alias: parentAlias,
      table: path.parent.tableName,
      col1: kqDot(alias, path.column),
      col2: kqDot(parentAlias, "id"),
    });
    alias = parentAlias;
    path = path.parent;
  }
  const rootFilter: ColumnCondition = {
    kind: "column",
    alias,
    column: path.column,
    dbType: path.rootIdDbType,
    cond: { kind: "in", value: maybeDedupe(keys) },
  };
  return { tables, rootFilter };
}
