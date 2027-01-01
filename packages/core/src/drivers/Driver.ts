import { type EntityManager } from "src/EntityManager.ts";
import type { JoinRowTodo, Todo } from "src/flush/Todo.ts";
import type { ParsedFindQuery } from "src/queries/find/QueryParser.ts";
import { type RowData } from "src/RowData.ts";

/**
 * Isolates all SQL calls that Joist needs to make to fetch/save data.
 *
 * @typeParam TX - the connection library-specific `Transaction` type, i.e. `Knex.Transaction`
 */
export interface Driver<TX = unknown> {
  /**
   * Whether `em.find`s in the same tick can share one SQL statement. Defaults to true.
   *
   * Set this to false if the database doesn't support `unnest`, because the shared statements rely on it. Joist then runs
   * each find on its own, but `em.load` and `em.populate` still load many entities per statement.
   */
  readonly batchQueries?: boolean;

  /**
   * Executes a low-level `ParsedFindQuery` against the database and returns the rows.
   *
   * Drivers must return canonical `DbId` values for primary and foreign key columns across `executeFind`,
   * `executeFindRowData`, and `executeQuery`: `number` for `int` (`int4`), and `string` for `bigint` (`int8`),
   * `uuid`, and `text`. Joist stores and compares these IDs directly without normalizing them. If a driver returns
   * the wrong JS type, Joist fails to find the loaded entity in its identity map.
   */
  executeFind(
    em: EntityManager,
    parsed: ParsedFindQuery,
    settings: { limit?: number; offset?: number },
  ): Promise<any[]>;

  /**
   * Executes a raw SQL query with bindings and returns its command count and rows.
   *
   * The count is reported by the database command, never inferred from the returned rows.
   * Commands without a count, such as DDL, return null; `em.execute` requires a nonnegative integer.
   */
  executeQuery(em: EntityManager, sql: string, bindings: any[]): Promise<DriverQueryResult>;

  /**
   * Like `executeFind`, but returns a lazy {@link RowData} instead of materialized POJO rows.
   *
   * This method's *presence* is the capability signal: drivers define it only when lazy rows
   * are supported + enabled (i.e. `PostgresDriver` with `lazyRows: true`), and entity-hydrating
   * loaders fall back to classic rows wrapped in a `PojoRowData` when it is undefined.
   */
  executeFindRowData?(
    em: EntityManager,
    parsed: ParsedFindQuery,
    settings: { limit?: number; offset?: number },
  ): Promise<RowData>;

  /**
   * Runs `fn` in a transaction, reusing `em.txn` if it's already open.
   *
   * To save a round trip, drivers can call `fn` before Postgres has replied to `BEGIN` and the `afterBeginSql`
   * statements. They then pass `begun`, which resolves once all of those have worked. `fn` can await it before running
   * code that needs an open transaction. If `begun` fails, `transaction` throws its error, even if `fn` didn't wait.
   *
   * `begun` is undefined if the driver already waited, or if it reused `em.txn`.
   */
  transaction<T>(em: EntityManager, fn: (txn: TX, begun?: Promise<unknown>) => Promise<T>): Promise<T>;

  assignNewIds(em: EntityManager, todos: Record<string, Todo>): Promise<void>;

  /**
   * Writes the changed entities and many-to-many rows to the database.
   *
   * If `em.txn` is unset, the caller passed `transaction: false`, so write without a transaction.
   *
   * If `commit` is true, these are the transaction's last writes. To save a round trip, drivers can send `COMMIT` right
   * behind them, and then unset `em.txn` so that `transaction` doesn't commit again. Otherwise `transaction` commits.
   *
   * Drivers should only do this if a failed write also stops the `COMMIT`. I.e. we check oplocks in SQL, so that an
   * oplock failure aborts the transaction.
   */
  flush(
    em: EntityManager,
    todos: Record<string, Todo>,
    joinRows: Record<string, JoinRowTodo>,
    commit?: boolean,
  ): Promise<void>;
}

/** Raw rows and the database command's affected-row count for mutations or selected-row count for reads. */
export interface DriverQueryResult {
  rowCount: number | null;
  rows: any[];
}
