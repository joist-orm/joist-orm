import { createHash } from "node:crypto";

import {
  type Driver,
  type DriverQueryResult,
  type EntityManager,
  type IdAssigner,
  type JoinRowTodo,
  type ParsedFindQuery,
  PojoRowData,
  type RowData,
  type RuntimeConfig,
  SequenceIdAssigner,
  type Todo,
  buildRawQuery,
  driverAfterBeginAsync,
  driverAfterBeginSql,
  driverAfterCommit,
  driverBeforeBegin,
  driverBeforeCommit,
  getRuntimeConfig,
} from "joist-core";
import pg, { type DatabaseError } from "pg";
import { builtins, getTypeParser } from "pg-types";
import array from "postgres-array";

import { registerDatabaseBinaryParsers, registerTemporalBinaryParsers } from "./binaryParsers.ts";
import { ensureLazyDataRows } from "./patchPgProtocol.ts";
import { executeRowDataQuery, isRowDataCapableClient, prepareValue } from "./pgRowDataQuery.ts";
import { type Write, buildWrites, failIfRolledBack, finishWrites, toPgParams } from "./postgresSql.ts";

export interface PostgresDriverOpts {
  idAssigner?: IdAssigner;
  /** Observes SQL before submission; node-pg does not expose a query event. */
  onQuery?: (sql: string) => void;
  /**
   * Keeps entity find results as raw wire bytes and decodes cells on field access. Defaults to true.
   *
   * Applies to em.find, em.load and o2m/o2o/recursive relation loads.
   * Other loaders deliberately stay classic: m2m join-table
   * rows (narrow, fully read and mutated by JoinRows), lazy columns, and id/count loaders.
   *
   * Binary cells use Joist's parser registry; JOIST_LAZY_BINARY=0 requests text results instead.
   * If patching pg-protocol fails or the client is unsupported (i.e. pg-native), we warn and
   * use classic rows. An unpatched duplicate pg-protocol discovered mid-query fails loudly
   * rather than silently degrading. Deferred parsing also defers custom-parser errors from
   * await em.find to field access. See JS-ROW-STORE-DESIGN.md.
   */
  lazyRows?: boolean;
  /**
   * Prepares the SQL of common queries, so that each connection parses it once. Defaults to true.
   *
   * See "Prepared Statements" in the configuration docs for the risks with uneven data, migrations, and PgBouncer.
   */
  preparedStatements?: boolean;
}

/** PostgreSQL over node-pg, with patched lazy row decoding enabled by default. */
export class PostgresDriver implements Driver<pg.PoolClient> {
  #databaseBinaryParsers: Promise<void> | undefined;
  readonly #idAssigner: IdAssigner;
  /** Undefined if the `preparedStatements` option is off. */
  readonly #statementNames: StatementNames | undefined;
  private readonly onQuery: PostgresDriverOpts["onQuery"];
  readonly lazyRows: boolean;
  /** Its presence is the lazy-read capability signal checked by EntityManager. */
  readonly executeFindRowData: Driver["executeFindRowData"];

  constructor(
    readonly pool: pg.Pool,
    opts?: PostgresDriverOpts,
  ) {
    failIfQueryTimeout(pool);
    this.onQuery = opts?.onQuery;
    this.#statementNames = opts?.preparedStatements === false ? undefined : new StatementNames();

    // Sequences assign IDs before bulk insertion, including mutually dependent new entities.
    this.#idAssigner =
      opts?.idAssigner ??
      new SequenceIdAssigner(async (sql, txn) => (await this.#query(txn as pg.PoolClient | undefined, sql, [])).rows);

    const wantLazyRows = opts?.lazyRows !== false;
    this.lazyRows = wantLazyRows && ensureLazyDataRows();
    this.executeFindRowData = this.lazyRows
      ? (em, parsed, settings) => this.#findRowData(em, parsed, settings)
      : undefined;

    // Set the option before pg creates clients, but preserve an explicit consumer opt-out.
    pool.options.pipeline ??= true;
    if (wantLazyRows && !this.lazyRows) {
      console.warn("joist-orm: lazyRows is enabled, but patching pg-protocol failed; using classic rows.");
    }
    setupLatestPgTypes(getRuntimeConfig().temporal);
  }

  /** Logs and runs `sql` in the `txn` transaction, or on any of the pool's connections if `txn` is undefined. */
  async #query(txn: pg.PoolClient | undefined, sql: string, bindings: readonly unknown[]): Promise<pg.QueryResult> {
    this.onQuery?.(sql);
    // Don't prepare SQL in a transaction, because it may be a `SELECT a.*`. If a migration adds a column, a prepared
    // `SELECT a.*` fails, and Postgres then rejects a retry in the same transaction.
    return this.#send(txn, sql, encodeArrays(bindings), !txn);
  }

  /**
   * Sends `sql` without logging it, for callers that already called `onQuery`.
   *
   * If `prepare` is true, Postgres can reuse the SQL's plan. Only pass true in a transaction if the SQL lists its
   * columns by name (see `#query`).
   */
  async #send(
    txn: pg.PoolClient | undefined,
    sql: string,
    bindings: unknown[],
    prepare: boolean,
  ): Promise<pg.QueryResult> {
    const client = txn ?? this.pool;
    // Don't prepare SQL without bindings, because it may have several statements, i.e. `SET ...; SELECT ...`, and
    // Postgres can only prepare one
    const name = prepare && bindings.length > 0 ? this.#statementNames?.nameOf(sql) : undefined;
    if (!name) return client.query(sql, bindings);
    try {
      return await client.query({ name, text: sql, values: bindings });
    } catch (err) {
      // Postgres rejects every query in a transaction after one fails, so only retry outside of a transaction
      if (!this.#statementNames!.forgetIfBroken(sql, name, err) || txn) throw err;
      return client.query(sql, bindings);
    }
  }

  /** Executes an entity find with the EntityManager's default limit. */
  async executeFind(
    em: EntityManager,
    parsed: ParsedFindQuery,
    settings: { limit?: number; offset?: number },
  ): Promise<any[]> {
    const { sql, bindings } = buildRawQuery(parsed, { limit: em.entityLimit, ...settings });
    const txn = em.txn as pg.PoolClient | undefined;
    return (await this.#query(txn, toPgParams(sql), bindings)).rows;
  }

  /** Returns native command counts and rows, including null counts for DDL. */
  async executeQuery(em: EntityManager, sql: string, bindings: readonly unknown[]): Promise<DriverQueryResult> {
    const { rowCount, rows } = await this.#query(em.txn as pg.PoolClient | undefined, toPgParams(sql), bindings);
    return { rowCount, rows };
  }

  /** Assigns identifiers with the configured strategy before dependent writes. */
  async assignNewIds(em: EntityManager, todos: Record<string, Todo>): Promise<void> {
    await this.#idAssigner.assignNewIds(todos, em.txn);
  }

  /** Flushes PostgreSQL operations on the active node-pg transaction, or on one pooled connection without it. */
  async flush(
    em: EntityManager,
    entityTodos: Record<string, Todo>,
    joinRows: Record<string, JoinRowTodo>,
    commit: boolean = false,
  ): Promise<void> {
    const txn = em.txn as pg.PoolClient | undefined;
    // For `transaction: false`, still use one connection, so that we can pipeline the statements and keep their order
    const client = txn ?? (await this.#connect());
    try {
      await this.#idAssigner.assignNewIds(entityTodos, client);
      // Build, log, and encode every write before we send any. If one fails, i.e. because a value can't be converted to
      // JSON, we throw here instead of sending a `COMMIT` for the other writes.
      const writes = buildWrites(entityTodos, joinRows).map((write) => {
        this.onQuery?.(write.sql);
        return { ...write, bindings: encodeBindings(write.bindings) };
      });
      // Without any writes, i.e. after adding and removing the same new tag, let `transaction` send the `COMMIT`. It
      // checks whether Postgres rolled back instead. With writes, we don't need to check, because they would fail too.
      if (writes.length === 0) commit = false;
      if (commit) this.onQuery?.("COMMIT;");

      const sent = finishWrites(writes, this.#sendWrites(client, writes), joinRows);
      if (commit) {
        // Send an early `COMMIT`, i.e. without waiting for the writes. If a write fails, i.e. with an oplock failure,
        // Postgres aborts the transaction, and turns this `COMMIT` into a rollback. The `COMMIT` itself doesn't return
        // an error, so we also await `sent`, which throws the write's error.
        await Promise.all([sent, client.query("COMMIT")]);
        em.txn = undefined;
      } else {
        await sent;
      }
    } finally {
      if (!txn) this.#release(client);
    }
  }

  /** Checks out a connection from the pool. Callers must pass it to `#release` when they're done. */
  async #connect(): Promise<pg.PoolClient> {
    const client = await this.pool.connect();
    // If the connection closes, i.e. for a database restart, pg emits an `error` event, and Node exits if nobody
    // listens for it. The pool only listens to its idle connections. We don't need the event, because our queries fail
    // as well.
    client.on("error", ignoreError);
    return client;
  }

  /** Returns `client` to the pool, or closes it if we pass an `err`. */
  #release(client: pg.PoolClient, err?: Error): void {
    client.release(err);
    client.off("error", ignoreError);
  }

  /** Sends all of the `writes` right away, and returns their results once they have all finished. */
  async #sendWrites(client: pg.PoolClient, writes: Write[]): Promise<DriverQueryResult[]> {
    const sent = writes.map((write) => this.#send(client, write.sql, write.bindings, true));
    // The other statements may still be running after one fails, so wait for them all. With `transaction: false`,
    // `flush` releases the connection next, and it shouldn't go back to the pool while it's busy.
    await Promise.allSettled(sent);
    // Throw the first failure, because it has the actual cause. After a statement fails in a transaction, Postgres
    // rejects the later ones too, saying only that the transaction is aborted.
    const results: DriverQueryResult[] = [];
    for (const result of sent) results.push(await result);
    return results;
  }

  /** Decodes immutable pg-protocol rows, falling back only for known unsupported clients. */
  async #findRowData(
    em: EntityManager,
    parsed: ParsedFindQuery,
    settings: { limit?: number; offset?: number },
  ): Promise<RowData> {
    const { sql, bindings: _bindings } = buildRawQuery(parsed, { limit: em.entityLimit, ...settings });
    const pgSql = toPgParams(sql);
    const bindings = encodeArrays(_bindings);
    this.onQuery?.(pgSql);
    // pg-pool rejects Submittables in pool.query; choose classic-vs-lazy before submitting.
    const txn = em.txn as pg.PoolClient | undefined;
    const client = txn ?? (await this.#connect());
    // Don't prepare finds in a transaction (see `#query`)
    const name = txn ? undefined : this.#statementNames?.nameOf(pgSql);
    try {
      // Auto-register binary parsers for the db's dynamic-oid text-likes (native enums, citext)
      // once, before our first lazy query; on failure, reset so the next query retries.
      //
      // Use the connection we already have. If we asked the pool for another one, a find in a transaction could wait
      // forever, i.e. when that transaction holds the only connection.
      await (this.#databaseBinaryParsers ??= registerDatabaseBinaryParsers(client).catch((err) => {
        this.#databaseBinaryParsers = undefined;
        throw err;
      }));
      return await executeFindQuery(client, pgSql, bindings, name);
    } catch (err) {
      if (!name || !this.#statementNames!.forgetIfBroken(pgSql, name, err)) throw err;
      return await executeFindQuery(client, pgSql, bindings, undefined);
    } finally {
      if (!txn) this.#release(client);
    }
  }

  /**
   * Runs hooks and SQL on one checked-out native pg client.
   *
   * Nested calls reuse the active transaction rather than starting a second one.
   */
  async transaction<T>(
    em: EntityManager,
    fn: (txn: pg.PoolClient, begun?: Promise<unknown>) => Promise<T>,
  ): Promise<T> {
    if (em.txn) return fn(em.txn as pg.PoolClient);
    const client = await this.#connect();
    let result: T;
    let rollbackError: Error | undefined;
    try {
      await driverBeforeBegin(em, client);
      // Create the `afterBeginSql` statements before we send `BEGIN`. If a hook throws, we skip the `ROLLBACK` below,
      // and return the connection to the pool. After a `BEGIN`, the next user of the connection would join our
      // transaction.
      //
      // Log and encode their SQL now too, because we can't stop an early `COMMIT` if that fails later (see `flush`).
      const beginSqlStatements = driverAfterBeginSql(em).map(({ sql, bindings }) => ({
        sql: toPgParams(sql),
        bindings: encodeBindings(bindings),
      }));
      this.onQuery?.("BEGIN;");
      for (const { sql } of beginSqlStatements) this.onQuery?.(sql);
      // Don't wait for the replies. Postgres runs a connection's statements in order, so `fn` can already send more.
      const begun = Promise.all([
        client.query("BEGIN"),
        // Nobody reads these statements' rows, so don't parse them. If a parser threw, `em.flush` would fail, but
        // Postgres wouldn't know, and an early `COMMIT` would still save the writes.
        ...beginSqlStatements.map(({ sql, bindings }) =>
          client.query({ text: sql, values: bindings, types: rawTypes }),
        ),
      ]);
      // If `begun` fails before we await it, Node exits because of the unhandled rejection. This only prevents the
      // exit: when we do await `begun`, it still throws.
      begun.catch(() => {});
      em.txn = client;
      try {
        await driverAfterBeginAsync(em, client, begun);
        result = await fn(client, begun);
        // `fn` may not have waited for `begun`, i.e. when a flush has no writes. If an `afterBeginSql` statement
        // failed, throw its error before we run the `beforeCommit` hooks or send a `COMMIT`.
        await begun;
        // If `em.txn` is unset, `flush` has already committed. `em.flush` only allows that when there aren't any
        // `beforeCommit` hooks, so we don't skip any here.
        if (em.txn) {
          await driverBeforeCommit(em, client);
          this.onQuery?.("COMMIT;");
          failIfRolledBack((await client.query("COMMIT")).command);
        }
      } catch (e) {
        // If we already sent a `COMMIT`, the transaction is over, and this `ROLLBACK` does nothing. If the `ROLLBACK`
        // itself fails, still throw the original error below, because it has the actual cause.
        await client.query("ROLLBACK").catch((err) => (rollbackError = err));
        // If an `afterBeginSql` statement failed, Postgres rejected every later statement too, saying only that the
        // transaction is aborted. Throw the first error instead, because it has the actual cause.
        await begun;
        throw e;
      } finally {
        em.txn = undefined;
      }
      await driverAfterCommit(em, client);
    } finally {
      // If the `ROLLBACK` failed, the transaction may still be open. Have the pool close the connection, so that the
      // next request doesn't write inside our transaction.
      this.#release(client, rollbackError);
    }
    return result;
  }
}

/**
 * Configures the `pg` driver with the best type parsers.
 *
 * In particular, pg's default `TIMESTAMPTZ` parser is very inefficient, and even just
 * pulling in the latest `pg-types` and installing the fixed parser makes a noticeable difference.
 */
export function setupLatestPgTypes(temporal: RuntimeConfig["temporal"]): void {
  if (temporal) {
    // Don't eagerly parse the strings, instead defer to the serde logic. This only governs
    // classic *text* results (knex, pool.query, non-lazy drivers); binary lazy cells construct
    // Temporal values directly, with no strings involved (see registerTemporalBinaryParsers).
    function noop(s: string) {
      return s;
    }
    function noopArray(s: string) {
      return array.parse(s, noop);
    }
    const { TIMESTAMP, TIMESTAMPTZ, DATE } = pg.types.builtins;
    pg.types.setTypeParser(DATE, noop);
    pg.types.setTypeParser(TIMESTAMP, noop);
    pg.types.setTypeParser(TIMESTAMPTZ, noop);
    // Use `as number` b/c the typings of shadowed pg-types from `pg` and `pg-types` top-level don't line up.
    pg.types.setTypeParser(1182 as number, noopArray); // date[]
    pg.types.setTypeParser(1115 as number, noopArray); // timestamp[]
    pg.types.setTypeParser(1185 as number, noopArray); // timestamptz[]
    registerTemporalBinaryParsers();
  } else {
    pg.types.setTypeParser(pg.types.builtins.TIMESTAMPTZ, getTypeParser(builtins.TIMESTAMPTZ));
    // The binary registry's date/timestamp/timestamptz builtins already decode to Dates.
  }
}

/**
 * Decides which of a driver's queries to prepare, and names them.
 *
 * We only pass the name to node-pg, which does the preparing. Postgres keeps prepared statements per connection, so
 * node-pg remembers which names each connection has. The first time a connection sees a name, node-pg asks Postgres to
 * parse the SQL and save it as that name. After that, node-pg sends only the name and the parameters.
 */
class StatementNames {
  /** Maps SQL to its statement name, i.e. `SELECT a.* FROM authors AS a WHERE a.id = $1` to `joist_0_5f3a...`. */
  readonly #names = new Map<string, string>();
  /** Counts the runs of SQL that doesn't have a name yet. */
  readonly #runs = new Map<string, number>();
  /** Counts the names we've used. Never resets, because open connections still have the statements with old names. */
  #used = 0;
  /** Counts the migrations that broke a statement, so that we can give the same SQL a new name after each one. */
  #migrations = 0;

  /**
   * Returns whether `err` means that a migration broke the statement called `name`, and if so, stops using every name.
   *
   * If this returns true, callers can retry without a name. PgBouncer matches named statements by their SQL, so with
   * another name it would reuse the broken one. A retry can't write rows twice, because Postgres rejects a broken
   * statement before running it.
   */
  forgetIfBroken(sql: string, name: string, err: unknown): boolean {
    // After `ALTER TABLE authors ADD COLUMN`, a connection's prepared `SELECT a.*` fails until the connection closes.
    // Check which Postgres function failed, because the error's code is generic, and its message may be translated.
    if ((err as DatabaseError).routine !== "RevalidateCachedQuery") return false;
    // The migration may have broken other statements too, so forget all of the names. Common queries soon get new ones.
    // If ten finds fail together, only the first one clears the names, so that the others don't discard new names.
    if (this.#names.get(sql) === name) {
      this.#names.clear();
      this.#migrations++;
    }
    return true;
  }

  /** Returns the name for `sql`, or undefined if it isn't common yet, or we've used `maxStatementNames` names. */
  nameOf(sql: string): string | undefined {
    const name = this.#names.get(sql);
    if (name !== undefined || this.#used >= maxStatementNames) return name;

    // Don't name one-off queries, because each connection would keep their statements until it closes
    const runs = (this.#runs.get(sql) ?? 0) + 1;
    if (runs < minRunsToPrepare) {
      // Limit our own memory by forgetting the counts when there are too many. Common queries soon get counted again.
      if (runs === 1 && this.#runs.size >= maxStatementNames) this.#runs.clear();
      this.#runs.set(sql, runs);
      return undefined;
    }

    this.#runs.delete(sql);
    this.#used++;
    // Use a hash, so that every process has the same SQL for a name. Some connection poolers let processes share a
    // connection, and with names like `joist_1`, one process could run the other's SQL.
    const hash = createHash("sha256").update(sql).digest("hex").slice(0, 32);
    const newName = `joist_${this.#migrations}_${hash}`;
    this.#names.set(sql, newName);
    return newName;
  }
}

/** Prepares a query on its 5th run in this process. pgjdbc also defaults to 5, but counts per connection. */
const minRunsToPrepare = 5;

/** Limits Postgres's memory, because each connection keeps ~16KB per statement until it closes, i.e. 16MB in total. */
const maxStatementNames = 1_000;

/** Runs a find, falling back to classic rows if `client` doesn't support lazy rows. */
async function executeFindQuery(
  client: pg.PoolClient,
  sql: string,
  bindings: unknown[],
  name: string | undefined,
): Promise<RowData> {
  if (isRowDataCapableClient(client)) return executeRowDataQuery(client, sql, bindings, name);
  warnUnsupportedClientOnce();
  return new PojoRowData((await (client as pg.PoolClient).query({ name, text: sql, values: bindings })).rows);
}

let warnedUnsupportedClient = false;

/**
 * Throws if the `pool` sets `query_timeout`, because a flush that times out could still be saved.
 *
 * `query_timeout` is a timer inside node-pg, so Postgres doesn't know when it fires. If `flush` has already sent the
 * `COMMIT`, Postgres finishes the slow write, and then commits it, even though `em.flush` threw.
 */
function failIfQueryTimeout(pool: pg.Pool): void {
  // Ask a new, unconnected client, because `query_timeout` can also come from the connection string or `pg.defaults`
  const client = new pg.Client(pool.options) as pg.Client & { connectionParameters: pg.ClientConfig };
  if (!client.connectionParameters.query_timeout) return;
  throw new Error(
    "Joist doesn't support pg's `query_timeout`, because a flush that times out could still be saved. " +
      "Use `statement_timeout` instead. If you need `query_timeout`, please upvote or comment on " +
      "https://github.com/joist-orm/joist-orm/issues/2315",
  );
}

/** Listens for a connection's `error` events, so that Node doesn't exit (see `PostgresDriver.#connect`). */
function ignoreError(): void {}

/** Returns each value as the text that Postgres sent, without calling the application's type parsers. */
const rawTypes = { getTypeParser: () => (value: unknown) => value };

/** Warns once when lazyRows degrades to classic rows for an unsupported client, i.e. pg-native. */
function warnUnsupportedClientOnce(): void {
  if (warnedUnsupportedClient) return;
  warnedUnsupportedClient = true;
  console.warn("joist-orm: lazyRows is enabled, but this client does not support it; using classic rows.");
}

/**
 * Encodes only the arrays in `bindings`. We use this for reads, i.e. finds and loads, and for `executeQuery`.
 *
 * This is just an optimization. node-pg encodes the other values when it sends the query.
 *
 * `bindings` has one entry per parameter, so creating a new array is cheap. I.e. loading 1,000 authors has one binding,
 * which is an array of 1,000 ids.
 */
function encodeArrays(bindings: readonly unknown[]): unknown[] {
  return bindings.map((value) => encodeIfArray(value));
}

/**
 * Encodes every value in `bindings`. We use this for a flush's writes, and for the `afterBeginSql` statements.
 *
 * If a value can't be encoded, this throws before we send anything. node-pg would encode the values itself, but only as
 * it sends each statement, which is too late to stop an early `COMMIT`. Encoding a value again doesn't change it, so we
 * can still pass the result to node-pg.
 *
 * As with `encodeArrays`, `bindings` is small. I.e. inserting 1,000 authors has one binding per column, not per author.
 */
function encodeBindings(bindings: readonly unknown[]): unknown[] {
  return bindings.map((value) => prepareValue(encodeIfArray(value)));
}

/**
 * Encodes an array as a Postgres array literal, i.e. `["a", null]` as `{"a",NULL}`, and returns other values as they
 * are.
 *
 * Joist's batching sends a lot of arrays. An `INSERT` or `UPDATE` writes many rows by sending one array per column,
 * i.e. `unnest($1::int[], $2::text[])`, and a load sends one array with all of the ids.
 *
 * node-pg can encode these arrays too, but it turns each element into a string, runs two regexes on it to escape `\`
 * and `"`, and then creates another string to add the quotes. We use a simpler algorithm: check that nothing in the
 * array needs escaping, then quote only the strings and join. This takes about half the time for strings, and less for
 * ids.
 *
 * node-pg's encoder has to handle any value, i.e. nested arrays, `Buffer`s, and objects with a `toPostgres` method,
 * so it works on one element at a time. When an array has more than simple values, we let node-pg encode it.
 *
 * node-pg doesn't need to know that we already encoded an array. It would have turned the array into this same kind of
 * string, and it sends strings to Postgres as they are. Postgres then parses the text as the parameter's type, i.e.
 * `int[]`.
 */
function encodeIfArray(value: unknown): unknown {
  return Array.isArray(value) ? (encodeArray(value) ?? value) : value;
}

/** Returns `values` as a Postgres array literal, i.e. `{"a",NULL}`, or undefined if node-pg should encode them. */
function encodeArray(values: readonly unknown[]): string | undefined {
  // Track whether elements need quoting (`string`) or `"NULL"` (`null`), and whether every element is a string.
  // All-number, all-boolean, and all-string arrays then skip the `.map(...)` copy below.
  let needsMapping = false;
  let allStrings = values.length > 0;
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    if (typeof value === "string") {
      // Let node-pg escape these, i.e. `say "hi"`, or any jsonb object like `{"a":1}`. Escaping is the slow part, so
      // for a jsonb column, where almost every value needs it, doing it ourselves was no faster than node-pg.
      if (value.includes('"') || value.includes("\\")) return undefined;
      needsMapping = true;
    } else if (value === null) {
      needsMapping = true;
      allStrings = false;
    } else if (typeof value === "number" || typeof value === "boolean") {
      allStrings = false;
    } else {
      // I.e. a `text[]` column's nested arrays, or a `bytea` column's `Buffer`s. Dates in entity columns are already
      // strings by now, because `DateSerde` calls `toISOString`, but `executeQuery` callers can still pass a `Date`.
      return undefined;
    }
  }
  // We tried `+=` in a single loop, but `join` creates less garbage for 10+ elements, and is much faster on Bun. I.e.
  // for 1,000 numbers, Bun took 6us with `join` and 30us with `+=`. On Node, `+=` was 10-20% faster.
  // `values.join(",")` already formats numbers, booleans, and empty arrays, so skip the `.map(...)` copy (i.e. on
  // numeric ID arrays).
  if (!needsMapping) return `{${values.join(",")}}`;
  // For NOT NULL string/timestamp/uuid columns, joining with `","` quotes every element without a `.map(...)` copy.
  if (allStrings) return `{"${values.join('","')}"}`;
  // Quote strings, because Postgres reads an unquoted `b,c` as two elements, and an unquoted `NULL` as a null
  const elements = values.map((value) => (value === null ? "NULL" : typeof value === "string" ? `"${value}"` : value));
  return `{${elements.join(",")}}`;
}
