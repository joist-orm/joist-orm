import { AsyncLocalStorage } from "node:async_hooks";

import type Database from "better-sqlite3";
import {
  type Driver,
  type DriverQueryResult,
  type EntityManager,
  type IdAssigner,
  type JoinRowTodo,
  type ParsedFindQuery,
  type Todo,
  buildRawQuery,
  driverAfterBeginAsync,
  driverAfterBeginSql,
  driverAfterCommit,
  driverBeforeBegin,
  driverBeforeCommit,
} from "joist-core";

import { toBinding } from "./bindings.ts";
import { parseRows } from "./parseRows.ts";
import { SqliteIdAssigner } from "./SqliteIdAssigner.ts";
import { toSqliteSql } from "./toSqliteSql.ts";
import { writeTodos } from "./writeTodos.ts";

export interface SqliteDriverOpts {
  /**
   * A second connection to the same database, for `EntityManager`s that read outside of a transaction.
   *
   * Without it, they would read other `EntityManager`s' uncommitted rows, so the driver requires it for database files.
   * Leave it undefined for `:memory:` databases, because SQLite can't open a second connection to them.
   */
  readDb?: Database.Database;
  /** Assigns the ids of new entities. Defaults to {@link SqliteIdAssigner}, which needs AUTOINCREMENT ids. */
  idAssigner?: IdAssigner;
}

/**
 * SQLite over better-sqlite3.
 *
 * Create one driver per database, and share it between `EntityManager`s. The driver makes them take turns to write (see
 * `#takeTurn`).
 *
 * We don't use a pool of connections for writes, because it wouldn't let two `EntityManager`s write at the same time.
 * SQLite locks the whole database for a write transaction, even when the other writer has its own connection.
 * better-sqlite3 also waits for that lock synchronously. I.e. if em1's transaction awaits a hook, em2's `BEGIN
 * IMMEDIATE` blocks the event loop, so the hook can't finish, and em2 fails with `SQLITE_BUSY`.
 *
 * Reads don't take turns. Within a transaction, an `EntityManager` reads from `db`, so that it sees its own writes.
 * Otherwise it reads from `readDb`, so that it only sees committed rows. `:memory:` databases have no `readDb`, so an
 * `EntityManager` can read uncommitted rows from another `EntityManager`'s open transaction.
 */
export class SqliteDriver implements Driver<Database.Database> {
  /** SQLite doesn't have `unnest`. It also runs in this process, so batching finds wouldn't save round trips. */
  readonly batchQueries = false;
  readonly #db: Database.Database;
  /** The connection for reads outside of a transaction. This is the same as `#db` for `:memory:` databases. */
  readonly #readDb: Database.Database;
  readonly #idAssigner: IdAssigner;
  /** Resolves once every `EntityManager` that has asked to write so far is done. */
  #lastTurn: Promise<unknown> = Promise.resolve();
  /** The turn that started the current async work, even if that turn is already done. Undefined outside of any turn. */
  readonly #currentTurn = new AsyncLocalStorage<{ done: boolean }>();

  constructor(db: Database.Database, opts?: SqliteDriverOpts) {
    const readDb = opts?.readDb ?? db;
    if (!db.memory && readDb === db) {
      throw new Error(
        "SqliteDriver needs a second connection for reads, so that they don't see uncommitted rows. " +
          "Pass `{ readDb: new Database(path, { readonly: true }) }`.",
      );
    }
    this.#db = db;
    this.#readDb = readDb;
    this.#idAssigner = opts?.idAssigner ?? new SqliteIdAssigner(db);
    // SQLite ignores foreign keys unless each connection asks for them
    db.pragma("foreign_keys = ON");
  }

  async executeFind(
    em: EntityManager,
    parsed: ParsedFindQuery,
    settings: { limit?: number; offset?: number },
  ): Promise<any[]> {
    const { sql, bindings } = buildRawQuery(withoutDistinctOn(parsed), { limit: em.entityLimit, ...settings });
    return (await this.executeQuery(em, sql, bindings)).rows;
  }

  /** Returns SQLite's changed-row count for writes, and the selected-row count for reads. */
  async executeQuery(em: EntityManager, sql: string, bindings: readonly unknown[]): Promise<DriverQueryResult> {
    const sqliteSql = toSqliteSql(sql);
    if (em.txn) return execute(this.#db.prepare(sqliteSql), bindings);
    // Prepare on `#readDb` to find out whether this is a read. SQLite allows this for writes too, and only fails if we run
    // them there.
    const stmt = this.#readDb.prepare(sqliteSql);
    if (stmt.readonly) return execute(stmt, bindings);
    // Without a turn, this write would join another EntityManager's open transaction, and be lost if that rolls back
    return this.#takeTurn(async () => execute(this.#db.prepare(sqliteSql), bindings));
  }

  async transaction<T>(em: EntityManager, fn: (txn: Database.Database) => Promise<T>): Promise<T> {
    const db = this.#db;
    if (em.txn) return fn(db);
    // Run the `beforeBegin` and `afterCommit` hooks outside of our turn, so that they can use other EntityManagers to
    // write. Inside of our turn, those writes would wait for us, while we wait for the hook.
    await driverBeforeBegin(em, db);
    const result = await this.#takeTurn(async () => {
      // Lock the database for writing now. A plain BEGIN waits until our first write, and if another process has written
      // since our first read, that write fails.
      db.exec("BEGIN IMMEDIATE");
      em.txn = db;
      try {
        for (const { sql, bindings } of driverAfterBeginSql(em)) await this.executeQuery(em, sql, bindings);
        await driverAfterBeginAsync(em, db);
        const result = await fn(db);
        // If `em.txn` is unset, `flush` has already committed
        if (em.txn) {
          await driverBeforeCommit(em, db);
          db.exec("COMMIT");
        }
        return result;
      } catch (e) {
        // After some errors, i.e. a full disk, SQLite has already rolled back, and another ROLLBACK would throw
        if (db.inTransaction) db.exec("ROLLBACK");
        throw e;
      } finally {
        em.txn = undefined;
      }
    });
    await driverAfterCommit(em, db);
    return result;
  }

  async assignNewIds(em: EntityManager, todos: Record<string, Todo>): Promise<void> {
    if (em.txn) return this.#idAssigner.assignNewIds(todos, em.txn);
    return this.#takeTurn(() => this.#idAssigner.assignNewIds(todos, undefined));
  }

  async flush(
    em: EntityManager,
    entityTodos: Record<string, Todo>,
    joinRows: Record<string, JoinRowTodo>,
    commit: boolean = false,
  ): Promise<void> {
    const db = this.#db;
    if (!em.txn) {
      // `transaction: false` saves Postgres the round trips of BEGIN and COMMIT. SQLite doesn't have round trips, and
      // without a transaction it would sync every row to disk, so still use one.
      return this.#takeTurn(async () => {
        await this.#idAssigner.assignNewIds(entityTodos, undefined);
        db.transaction(() => writeTodos(db, entityTodos, joinRows)).immediate();
      });
    }
    await this.#idAssigner.assignNewIds(entityTodos, em.txn);
    writeTodos(db, entityTodos, joinRows);
    // Commit before we return to the event loop. Otherwise, in `:memory:` databases, other EntityManagers could read these
    // writes before we commit them. The `transaction` method sees that `em.txn` is unset, and doesn't commit again.
    if (commit) {
      db.exec("COMMIT");
      em.txn = undefined;
    }
  }

  /**
   * Runs `fn` once every earlier `EntityManager` has finished writing.
   *
   * SQLite can't open a second transaction on the same connection. I.e. while author 1's flush awaits a hook, author 2's
   * flush would fail with "cannot start a transaction within a transaction".
   *
   * Fails if the caller is already inside of another `EntityManager`'s turn.
   */
  async #takeTurn<T>(fn: () => Promise<T>): Promise<T> {
    // I.e. em1's transaction awaits em2's flush. em2 would wait for em1's turn to end, while em1 waits for em2, so both
    // would hang, and so would every later write. We can't tell whether em1 awaits em2, so fail even if it doesn't.
    //
    // If em1's turn is done, then em1 only started this work, and it's safe to wait.
    if (this.#currentTurn.getStore()?.done === false) {
      throw new Error(
        "SqliteDriver can't write with a second EntityManager inside of an open transaction, because SQLite only " +
          "allows one write transaction at a time. Write with the transaction's own EntityManager, or write after it " +
          "commits, i.e. in an `afterCommit` hook.",
      );
    }

    const turn = { done: false };
    const result = this.#lastTurn.then(() => this.#currentTurn.run(turn, fn)).finally(() => (turn.done = true));
    // If our turn fails, our caller gets the error, and the next turn should still run
    this.#lastTurn = result.catch(() => {});
    return result;
  }
}

/** Runs `stmt`, and converts its rows to the right JS types for Joist's serdes. */
function execute(stmt: Database.Statement, bindings: readonly unknown[]): DriverQueryResult {
  const values = bindings.map(toBinding);
  // `reader` is true for SELECTs, and for writes with a RETURNING clause
  if (!stmt.reader) return { rowCount: stmt.run(...values).changes, rows: [] };
  const rows = parseRows(stmt, values);
  return { rowCount: rows.length, rows };
}

/**
 * Replaces `buildRawQuery`'s `DISTINCT ON` with an equivalent `GROUP BY`.
 *
 * Joining to a collection can return an author once per book, so Joist asks Postgres for `DISTINCT ON (a.id) a.*`.
 * SQLite doesn't have `DISTINCT ON`, but unlike Postgres, it can select columns that aren't in the `GROUP BY`.
 */
function withoutDistinctOn(parsed: ParsedFindQuery): ParsedFindQuery {
  if (!parsed.tables.some((t) => t.join === "outer" && t.distinct !== false)) return parsed;
  const tables = parsed.tables.map((t) => (t.join === "outer" ? { ...t, distinct: false } : t));
  // Counts already have their own `count(distinct ...)`, and a `GROUP BY` would return one count per row
  if (parsed.groupBys?.length || parsed.selects.some((s) => typeof s === "string" && s.startsWith("count("))) {
    return { ...parsed, tables };
  }
  const primary = parsed.tables.find((t) => t.join === "primary")!;
  // Group by the same columns as `buildRawQuery`'s `DISTINCT ON`, which are the ORDER BY columns and then the id
  const groupBys = [
    ...parsed.orderBys.map(({ alias, column }) => ({ alias, column })),
    { alias: primary.alias, column: "id" },
  ];
  return { ...parsed, tables, groupBys };
}
