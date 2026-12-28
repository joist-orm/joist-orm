import {
  type Driver,
  type DriverQueryResult,
  type EntityManager,
  type IdAssigner,
  type JoinRowTodo,
  type ParsedFindQuery,
  type PreloadPlugin,
  SequenceIdAssigner,
  type Todo,
  buildRawQuery,
  driverAfterBeginAsync,
  driverAfterBeginSql,
  driverAfterCommit,
  driverBeforeBegin,
  driverBeforeCommit,
  getRuntimeConfig,
  requireTemporal,
} from "joist-core";
import type postgres from "postgres";
import type { ISql, PendingQuery, ReservedSql, Row, RowList, Sql } from "postgres";

import { type Write, buildWrites, failIfRolledBack, finishWrites, toPgParams } from "./postgresSql.ts";

export interface PostgresJsDriverOpts {
  idAssigner?: IdAssigner;
  /** Sets a default `PreloadPlugin` for any `EntityManager` that uses this driver. */
  preloadPlugin?: PreloadPlugin;
  /** Receives each SQL string before the driver sends it to postgres.js. */
  onQuery?: (sql: string) => void;
  /**
   * Prepares queries on each connection so Postgres parses each SQL statement once. Defaults to true, and turns off
   * when the pool sets `prepare: false`.
   *
   * See "Prepared Statements" in the configuration docs for the risks with uneven data, migrations, and PgBouncer.
   */
  preparedStatements?: boolean;
}

/** Runs Joist queries against PostgreSQL through a postgres.js (`postgres` v4) pool. */
export class PostgresJsDriver implements Driver<ReservedSql> {
  readonly #idAssigner: IdAssigner;
  readonly #preloadPlugin: PreloadPlugin | undefined;
  readonly #prepare: boolean;
  readonly #parameterCtor: Function;
  private readonly onQuery: PostgresJsDriverOpts["onQuery"];
  /**
   * Caches parser overrides for `#buildQuery`. `#getParsers` populates this on the first query, after generated
   * metadata sets runtime config. It is `undefined` until then, and `null` when the pool doesn't need overrides.
   */
  #parsers: postgres.QueryParsers | null | undefined;

  constructor(
    readonly sql: Sql,
    opts?: PostgresJsDriverOpts,
  ) {
    failIfQueryTimeout(sql);
    this.onQuery = opts?.onQuery;
    this.#preloadPlugin = opts?.preloadPlugin;
    this.#prepare = opts?.preparedStatements !== false && sql.options.prepare !== false;
    // postgres.js does not export its `Parameter` class, so capture its constructor to recognize `sql.typed(...)` values.
    this.#parameterCtor = sql.typed(null, 0).constructor;

    this.#idAssigner =
      opts?.idAssigner ??
      new SequenceIdAssigner(async (s, txn) => (await this.#query(txn as ReservedSql | undefined, s, [], false)).rows);
  }

  /** Executes an entity find with the EntityManager's default limit. */
  async executeFind(
    em: EntityManager,
    parsed: ParsedFindQuery,
    settings: { limit?: number; offset?: number },
  ): Promise<any[]> {
    const { sql, bindings } = buildRawQuery(parsed, { limit: em.entityLimit, ...settings });
    return (await this.#query(em.txn as ReservedSql | undefined, toPgParams(sql), bindings, true)).rows;
  }

  /** Runs raw SQL and returns its command count and rows, including `null` counts for DDL. */
  executeQuery(em: EntityManager, sql: string, bindings: readonly unknown[]): Promise<DriverQueryResult> {
    return this.#query(em.txn as ReservedSql | undefined, toPgParams(sql), bindings, false);
  }

  /** Assigns identifiers with the configured strategy before dependent writes. */
  async assignNewIds(em: EntityManager, todos: Record<string, Todo>): Promise<void> {
    await this.#idAssigner.assignNewIds(todos, em.txn);
  }

  /** Flushes writes on the active transaction, or reserves one connection when `em.txn` is undefined. */
  async flush(
    em: EntityManager,
    entityTodos: Record<string, Todo>,
    joinRows: Record<string, JoinRowTodo>,
    commit: boolean = false,
  ): Promise<void> {
    const txn = em.txn as ReservedSql | undefined;
    // For `transaction: false`, reserve one connection so we can batch the writes in a single round trip
    const client = txn ?? (await this.sql.reserve());
    try {
      await this.#idAssigner.assignNewIds(entityTodos, client);
      const writes = buildWrites(entityTodos, joinRows);
      // Without any writes, i.e. after adding and removing the same new tag, let `transaction` send `COMMIT`.
      // `transaction` checks whether Postgres rolled back instead (see `PostgresDriver.flush`).
      if (writes.length === 0) commit = false;
      // Log every write before sending any, so if `onQuery` throws, `flush` aborts before sending anything to Postgres.
      for (const { sql } of writes) this.onQuery?.(sql);
      if (commit) this.onQuery?.("COMMIT;");

      const sent = this.#sendBatch(client, writes, commit);
      await finishWrites(writes, sent, joinRows);
      if (commit) em.txn = undefined;
    } finally {
      if (!txn) client.release();
    }
  }

  /**
   * Runs hooks and SQL on one reserved postgres.js connection.
   *
   * Nested calls reuse the active transaction rather than starting a second one.
   */
  async transaction<T>(em: EntityManager, fn: (txn: ReservedSql, begun?: Promise<unknown>) => Promise<T>): Promise<T> {
    if (em.txn) return fn(em.txn as ReservedSql);
    const client = await this.sql.reserve();
    let result: T;
    try {
      await driverBeforeBegin(em, client);
      // Build and log the `afterBeginSql` statements before sending `BEGIN`, so a throwing hook leaves the connection
      // outside any transaction and safe to release.
      const beginSqlStatements = driverAfterBeginSql(em).map(({ sql, bindings }) => ({
        sql: toPgParams(sql),
        bindings,
      }));
      this.onQuery?.("BEGIN;");
      for (const { sql } of beginSqlStatements) this.onQuery?.(sql);

      // Don't wait for the replies. Postgres runs a connection's statements in order, so `fn` can pipeline behind them.
      // Use `noParsers` because Joist ignores `afterBeginSql` rows. If a custom parser threw on an unread row,
      // `em.flush` would fail even though Postgres already ran (and may have committed) the writes
      // (see `PostgresDriver.transaction`).
      const begun = Promise.all([
        client.unsafe("BEGIN").transform(false),
        ...beginSqlStatements.map(({ sql, bindings }) =>
          client
            .unsafe(sql, encodeBindings(client, bindings, this.#parameterCtor) as any, { prepare: false })
            .transform(false)
            .parsers(noParsers),
        ),
      ]);
      // Prevent an unhandled rejection if `begun` fails before we await it; awaiting `begun` below still throws
      begun.catch(() => {});
      em.txn = client;
      try {
        await driverAfterBeginAsync(em, client, begun);
        result = await fn(client, begun);
        // `fn` may not have waited for `begun`, i.e. when a flush has no writes. Throw its error before committing.
        await begun;
        // If `em.txn` is unset, `flush` has already sent `COMMIT`. `em.flush` only allows that when there are no
        // `beforeCommit` hooks, so we don't skip any here (see `PostgresDriver.transaction`).
        if (em.txn) {
          await driverBeforeCommit(em, client);
          this.onQuery?.("COMMIT;");
          failIfRolledBack((await client.unsafe("COMMIT").transform(false)).command);
        }
      } catch (e) {
        // If `ROLLBACK` fails, still throw the original error below; `client.release()` closes any connection
        // still in a transaction.
        await client
          .unsafe("ROLLBACK")
          .transform(false)
          .catch(() => {});
        // Prefer the `begun` error if an `afterBeginSql` statement failed and caused later statements to fail with
        // 25P02 ("transaction is aborted").
        await begun;
        throw e;
      } finally {
        em.txn = undefined;
      }
      await driverAfterCommit(em, client);
    } finally {
      // postgres.js checks `connection.status !== 'I'` (not idle) on release and closes the connection if a
      // transaction is still open.
      client.release();
    }
    return result;
  }

  get defaultPlugins() {
    return { preloadPlugin: this.#preloadPlugin };
  }

  /** Logs and runs `sql` on `txn`, or on the pool when `txn` is undefined. */
  async #query(
    txn: ReservedSql | undefined,
    sql: string,
    bindings: readonly unknown[],
    allowZeroBindingPrepare: boolean,
  ): Promise<DriverQueryResult> {
    this.onQuery?.(sql);
    // Don't prepare SQL in a transaction, because it may be a `SELECT a.*`. If a migration adds a column, a prepared
    // `SELECT a.*` fails, and Postgres rejects any retry in the same transaction.
    // Unless `allowZeroBindingPrepare` is true (i.e. `executeFind`'s single `SELECT`), skip preparing when `bindings`
    // is empty. Raw SQL may contain several statements (i.e. `SELECT 1; SELECT 2`), and Postgres cannot prepare
    // multi-statement queries.
    const prepare = this.#prepare && !txn && (allowZeroBindingPrepare || bindings.length > 0);
    const query = this.#buildQuery(txn ?? this.sql, sql, bindings, prepare);
    return toDriverResult(await query);
  }

  /** Builds a postgres.js `PendingQuery` with Joist's query options and type settings. */
  #buildQuery(client: ISql, sql: string, bindings: readonly unknown[], prepare: boolean): PendingQuery<Row[]> {
    const params = encodeBindings(client, bindings, this.#parameterCtor);
    // postgres.js uses the simple protocol by default for 0-binding `unsafe` queries, which skips prepared statements.
    // Force `simple: false` so 0-binding prepared finds reuse statements.
    const options = prepare ? { prepare: true, simple: false } : { prepare: false };
    // Disable pool column transforms (i.e. `postgres.camel`) so Joist receives Postgres's untransformed column names.
    const query = client.unsafe<Row[]>(sql, params as any, options).transform(false);
    const parsers = this.#getParsers();
    return parsers ? query.parsers(parsers) : query;
  }

  /** Returns per-query parser overrides when the pool's parsers conflict with Joist, or `undefined` otherwise. */
  #getParsers(): postgres.QueryParsers | undefined {
    if (this.#parsers === undefined) {
      const temporal = getRuntimeConfig().temporal;
      if (temporal) requireTemporal();
      // Reuse postgres.js's text-array parser (`cstring[]`, OID 1263). It parses 1D and nested Postgres arrays into JS
      // arrays and leaves their elements as raw strings.
      const textArrayParser = this.sql.options.parsers[1263];
      const map: Record<number, ((raw: string) => unknown) | null> = {};
      // Probe OID 20 (`int8`) because postgres.js returns strings by default unless the pool sets a custom parser
      // (i.e. `postgres.BigInt`).
      if (this.sql.options.parsers[20]("42") !== "42") {
        // Joist requires `int8` (OID 20) as strings for its `DbId` contract (see `Driver.executeFind`).
        // `null` skips parsing for `int8` scalars, and `textArrayParser` parses `int8[]` (OID 1016) into string arrays.
        map[20] = null;
        map[1016] = textArrayParser;
      }
      if (temporal) {
        // Keep date, timestamp, and timestamptz scalars (OIDs 1082, 1114, 1184) and array elements (1182, 1115, 1185)
        // as raw strings. Otherwise postgres.js parses them into JS `Date` values, which lose microsecond precision.
        map[1082] = null;
        map[1114] = null;
        map[1184] = null;
        map[1182] = textArrayParser;
        map[1115] = textArrayParser;
        map[1185] = textArrayParser;
      }
      this.#parsers = Object.keys(map).length > 0 ? map : null;
    }
    return this.#parsers ?? undefined;
  }

  /**
   * Sends all of the `writes` (and an optional early `COMMIT`) in one postgres.js batch with a single trailing `Sync`.
   *
   * If a write fails, Postgres skips the rest of the batch, so it does not run the `COMMIT`. Outside of a transaction,
   * Postgres runs the batch as one implicit transaction and checks deferred constraints at the `Sync`.
   */
  async #sendBatch(client: ReservedSql, writes: Write[], commit: boolean): Promise<DriverQueryResult[]> {
    // Flush writes list columns by name (never `SELECT *`), so we can safely prepare them inside a transaction
    // (see `#query`).
    const queries = writes.map((write) => this.#buildQuery(client, write.sql, write.bindings, this.#prepare));
    if (commit) queries.push(client.unsafe<Row[]>("COMMIT", [], { prepare: false }).transform(false));
    const results = await client.batch(queries);
    return results.slice(0, writes.length).map(toDriverResult);
  }
}

const UNKNOWN_OID = 705;
const BYTEA_OID = 17;
const BYTEA_ARRAY_OID = 1001;

/** Returns `null` for every OID so postgres.js skips custom parsers and leaves column values as raw strings. */
function noParsers(): null {
  return null;
}

/**
 * Throws if `sql` sets `query_timeout`, because Postgres could still save a flush that times out.
 *
 * `query_timeout` runs a client-side timer in postgres.js. If `flush` already sent an early `COMMIT`, Postgres may
 * finish the slow write and commit before the cancel request arrives. Even so, `em.flush` still throws.
 */
function failIfQueryTimeout(sql: Sql): void {
  if (!sql.options.query_timeout) return;
  throw new Error(
    "Joist doesn't support postgres.js's `query_timeout`, because a flush that times out could still be saved. " +
      "Use `statement_timeout` instead.",
  );
}

/**
 * Wraps bindings with explicit Postgres OIDs so postgres.js skips its cold `Describe` round trip and does not
 * double-encode Joist's pre-stringified JSON values.
 */
function encodeBindings(client: ISql, bindings: readonly unknown[], parameterCtor: Function): unknown[] {
  if (bindings.length === 0) return [];
  return bindings.map((value) => {
    // postgres.js throws `UNDEFINED_VALUE` on `undefined`, so send `null` instead.
    if (value === undefined) return client.typed(null, UNKNOWN_OID);
    // Leave caller-supplied `sql.typed(...)` parameters untouched so we preserve their OID and don't double-wrap them.
    if (value !== null && typeof value === "object" && value.constructor === parameterCtor) return value;
    // Tag byte views as `bytea` (17) so postgres.js hex-encodes them instead of stringifying them.
    if (ArrayBuffer.isView(value)) return client.typed(value as Uint8Array, BYTEA_OID);
    if (Array.isArray(value)) {
      const normalized = replaceUndefined(value);
      return client.typed(normalized, isByteArray(normalized) ? BYTEA_ARRAY_OID : UNKNOWN_OID);
    }
    // Use OID `705` (`unknown`) so Postgres infers each parameter's type from SQL context, just like OID `0`.
    // With OID `705`, postgres.js skips its `Parse + Describe + Flush` wait and avoids `JSON.stringify`.
    return client.typed(value, UNKNOWN_OID);
  });
}

/** Returns whether `values` is an array of `Uint8Array`/`Buffer` views, i.e. a `bytea` column's UNNEST values. */
function isByteArray(values: readonly unknown[]): boolean {
  const first = values.find((v) => v !== null && v !== undefined);
  return first !== undefined && ArrayBuffer.isView(first);
}

/**
 * Replaces `undefined` array elements with `null`, because postgres.js throws `UNDEFINED_VALUE` on `undefined`.
 *
 * Returns the original array unchanged when it contains no `undefined` elements.
 */
function replaceUndefined(values: readonly unknown[]): unknown[] {
  let copy: unknown[] | undefined;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    const next = v === undefined ? null : Array.isArray(v) ? replaceUndefined(v) : v;
    if (next !== v) {
      copy ??= values.slice();
      copy[i] = next;
    }
  }
  return copy ?? (values as unknown[]);
}

/** Converts a postgres.js `RowList` (or multi-statement result array) into Joist's `DriverQueryResult`. */
function toDriverResult(result: RowList<Row[]>): DriverQueryResult {
  // Multi-statement simple queries (i.e. `SELECT 1; SELECT 2`) resolve to a plain array of `RowList`s without a
  // `command` property. Take the last statement's `RowList` to match node-pg.
  const last =
    result.command === undefined && result.length > 0
      ? (result[result.length - 1] as unknown as RowList<Row[]>)
      : result;
  return {
    rowCount: last.count ?? null,
    rows: last,
  };
}
