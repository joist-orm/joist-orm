import type { DbId } from "src/keys.ts";
import type { SqlJoinPlan } from "src/loading/sqlJoin/SqlJoinPlan.ts";
import type { ParsedTable } from "src/queries/find/QueryParser.ts";
import type { ColumnCondition } from "src/queries/parsedConditions.ts";
import { kqDot } from "src/queries/sql/keywords.ts";
import { assertNever, fail, maybeDedupe } from "src/utils.ts";

// SQL-join loaders use a dedicated `BatchLoader` operation so their `DbId`-keyed batches never collide with
// single-hop `o2m-load`, `o2o-load`, `m2m-load`, or `load` loaders. Overlapping hints in the same tick still
// share one query per common hop. I.e. if one caller runs `em.populate(a1, { books: { reviews: "critic" } })`
// and another runs `em.populate(a2, { books: "reviews" })`, both share `o2m:BookReview:book_id|books.author_id`.
// They then load both authors' reviews in one `WHERE _sj0.author_id = ANY($1)` query.
export const sqlJoinBatchOperation = "sql-join";

/** Returns the table, FK column to its parent, and next parent index for `plan.queries[queryIndex]`. */
export function resolveParentTable(
  plan: SqlJoinPlan,
  queryIndex: number,
): { tableName: string; fkColumn: string; nextParentIndex: number | undefined } {
  const parent = plan.queries[queryIndex];
  if (parent.kind === "m2o") {
    return { tableName: parent.step.otherMeta.tableName, fkColumn: "id", nextParentIndex: undefined };
  } else if (parent.kind === "m2m") {
    return {
      tableName: parent.step.m2mMeta.joinTableName,
      fkColumn: parent.step.m2mMeta.columnName,
      nextParentIndex: parent.parentQueryIndex,
    };
  } else if (parent.kind === "o2m" || parent.kind === "o2o") {
    return {
      tableName: parent.step.field.otherMetadata().tableName,
      fkColumn: parent.step.field.otherColumnName,
      nextParentIndex: parent.parentQueryIndex,
    };
  } else if (parent.kind === "entity") {
    return fail("Entity queries cannot be parents in SqlJoinPlan");
  } else {
    return assertNever(parent.kind);
  }
}

/**
 * Appends `INNER JOIN` clauses walking `parentQueryIndex` back to `plan.queries[0]` and returns the root
 * filter `<rootAlias>.<fkColumn> = ANY($1)`.
 *
 * I.e. for `Author -> books -> reviews -> comment` starting from `comments c` (`parent_book_review_id`,
 * `parentQueryIndex: 1`), appends `JOIN book_reviews _sj0 ON c.parent_book_review_id = _sj0.id` and
 * `JOIN books _sj1 ON _sj0.book_id = _sj1.id`, returning `_sj1.author_id = ANY($1)`.
 */
export function appendParentJoins(
  tables: ParsedTable[],
  plan: SqlJoinPlan,
  childAlias: string,
  childFk: string,
  parentQueryIndex: number,
  keys: readonly DbId[],
  nextAliasIndex = 0,
): ColumnCondition {
  let idx = parentQueryIndex;
  let curAlias = childAlias;
  let curFk = childFk;
  let aliasIndex = nextAliasIndex;
  while (true) {
    // Under a root `m2o` step (`queries[0].kind === "m2o"`), `keys` are already the first-hop table's
    // own IDs, so filter `curAlias.curFk = ANY($1)` directly instead of joining that table on its primary key.
    if (idx === 0 && plan.queries[0].kind === "m2o") {
      return buildRootFilter(curAlias, curFk, plan.rootIdDbType, keys);
    }
    const alias = `_sj${aliasIndex++}`;
    const parent = resolveParentTable(plan, idx);
    tables.push({
      join: "inner",
      alias,
      table: parent.tableName,
      col1: kqDot(curAlias, curFk),
      col2: kqDot(alias, "id"),
    });
    if (parent.nextParentIndex === undefined) {
      return buildRootFilter(alias, parent.fkColumn, plan.rootIdDbType, keys);
    }
    curAlias = alias;
    curFk = parent.fkColumn;
    idx = parent.nextParentIndex;
  }
}

/** Builds the root predicate `<alias>.<fkColumn> = ANY($1)`. */
export function buildRootFilter(
  alias: string,
  fkColumn: string,
  rootIdDbType: string,
  keys: readonly DbId[],
): ColumnCondition {
  return {
    kind: "column",
    alias,
    column: fkColumn,
    dbType: rootIdDbType,
    cond: { kind: "in", value: maybeDedupe(keys) },
  };
}
