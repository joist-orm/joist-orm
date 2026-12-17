import { BaseExpr, type ExprContext } from "src/queries/sql/Expr.ts";
import { isObject } from "src/queries/sql/expressions/parseExpression.ts";
import { type ParsedSql, joinSql } from "src/queries/sql/ParsedSqlExpression.ts";
import type { QueryCondition } from "src/queries/sql/query.ts";
import type { TypeInfo } from "src/serde/TypeInfo.ts";

/** BOOL_OR tests whether at least one row satisfies the condition. */
export interface BoolOrInput {
  readonly boolOr: QueryCondition | undefined;
  readonly boolAnd?: never;
}

/** BOOL_AND tests whether every non-NULL result of the condition is true. */
export interface BoolAndInput {
  readonly boolAnd: QueryCondition | undefined;
  readonly boolOr?: never;
}

/** Both aggregates ignore NULL inputs and return NULL only for empty or all-NULL inputs. */
export type BooleanAggregateInput = BoolOrInput | BoolAndInput;

/** Check for the key, since an optional filter can leave its value undefined. */
export function isBooleanAggregate(input: unknown): input is BooleanAggregateInput {
  return isObject(input) && ("boolOr" in input || "boolAnd" in input);
}

/** Parse the same expression literal in SELECT, HAVING, and nested expressions. */
export function parseBooleanAggregate(input: BooleanAggregateInput): BooleanAggregateExpr {
  return "boolOr" in input
    ? new BooleanAggregateExpr("bool_or", input.boolOr)
    : new BooleanAggregateExpr("bool_and", input.boolAnd);
}

/** Keep the condition until the query can resolve table aliases and prune optional filters. */
class BooleanAggregateExpr extends BaseExpr {
  constructor(
    private readonly name: "bool_or" | "bool_and",
    private readonly condition: QueryCondition | undefined,
  ) {
    super();
  }

  get outputType(): TypeInfo {
    return { dbType: "bool", domain: Boolean, arrayElementSafe: true };
  }

  get sqlNullable(): boolean {
    return true;
  }

  /** Returns `undefined` when Joist prunes the entire argument so HAVING can omit just this aggregate. */
  parsePredicate(ctx: ExprContext): ParsedSql | undefined {
    const predicate = this.condition === undefined ? undefined : ctx.parseCondition(this.condition);
    return predicate && joinSql([`${this.name}(`, predicate, ")"]);
  }

  /** Keeps the aggregate in SELECT even when Joist prunes its argument. */
  parseSql(ctx: ExprContext): ParsedSql {
    // `SELECT bool_or(NULL) FROM authors` returns one row even when the table is empty.
    // `SELECT NULL FROM authors` would return one row per author instead.
    return this.parsePredicate(ctx) ?? joinSql([`${this.name}(NULL)`]);
  }
}
