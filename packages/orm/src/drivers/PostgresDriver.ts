import { createRequire } from "node:module";

import {
  type Driver,
  type DriverQueryResult,
  type EntityManager,
  type IdAssigner,
  type JoinRowTodo,
  type ParsedFindQuery,
  PojoRowData,
  type PreloadPlugin,
  type RowData,
  type RuntimeConfig,
  SequenceIdAssigner,
  type Todo,
  buildRawQuery,
  driverAfterBegin,
  driverAfterCommit,
  driverBeforeBegin,
  driverBeforeCommit,
  fail,
  getRuntimeConfig,
} from "joist-core";
import pg from "pg";
import { builtins, getTypeParser } from "pg-types";
import array from "postgres-array";

import { getBinaryTypeParser, registerDatabaseBinaryParsers, registerTemporalBinaryParsers } from "./binaryParsers.ts";
import { ensureLazyDataRows } from "./patchPgProtocol.ts";
import { flushPostgres, toPgParams } from "./postgresSql.ts";
import { WireRowData } from "./WireRowData.ts";

export interface PostgresDriverOpts {
  idAssigner?: IdAssigner;
  /** Sets a default `PreloadPlugin` for any `EntityManager` that uses this driver. */
  preloadPlugin?: PreloadPlugin;
  /** Observes SQL before submission; node-pg does not expose a query event. */
  onQuery?: (sql: string) => void;
  /**
   * Keeps entity find results as raw wire bytes and decodes cells on field access. Defaults to false.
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
}

/** PostgreSQL over node-pg, with optional patched lazy row decoding. */
export class PostgresDriver implements Driver<pg.PoolClient> {
  #databaseBinaryParsers: Promise<void> | undefined;
  readonly #idAssigner: IdAssigner;
  readonly #preloadPlugin: PreloadPlugin | undefined;
  private readonly onQuery: PostgresDriverOpts["onQuery"];
  readonly lazyRows: boolean;
  /** Its presence is the lazy-read capability signal checked by EntityManager. */
  readonly executeFindRowData: Driver["executeFindRowData"];

  constructor(
    readonly pool: pg.Pool,
    opts?: PostgresDriverOpts,
  ) {
    this.onQuery = opts?.onQuery;
    this.#preloadPlugin = opts?.preloadPlugin;

    // Sequences assign IDs before bulk insertion, including mutually dependent new entities.
    this.#idAssigner =
      opts?.idAssigner ??
      new SequenceIdAssigner(async (sql, txn) => (await this.query(txn as pg.PoolClient | undefined, sql, [])).rows);

    this.lazyRows = !!opts?.lazyRows && ensureLazyDataRows();
    this.executeFindRowData = this.lazyRows
      ? (em, parsed, settings) => this.findRowData(em, parsed, settings)
      : undefined;

    // Set the option before pg creates clients, but preserve an explicit consumer opt-out.
    pool.options.pipeline ??= true;
    if (opts?.lazyRows && !this.lazyRows) {
      console.warn("joist-orm: lazyRows was requested, but patching pg-protocol failed; using classic rows.");
    }
    setupLatestPgTypes(getRuntimeConfig().temporal);
  }

  /** Uses the transaction's socket when a transaction is active. */
  private query(txn: pg.PoolClient | undefined, sql: string, bindings: readonly unknown[]) {
    this.onQuery?.(sql);
    return (txn ?? this.pool).query(sql, encodeArrays(bindings));
  }

  /** Executes an entity find with the EntityManager's default limit. */
  async executeFind(
    em: EntityManager,
    parsed: ParsedFindQuery,
    settings: { limit?: number; offset?: number },
  ): Promise<any[]> {
    const { sql, bindings } = buildRawQuery(parsed, { limit: em.entityLimit, ...settings });
    return (await this.executeQuery(em, sql, bindings)).rows;
  }

  /** Returns native command counts and rows, including null counts for DDL. */
  async executeQuery(em: EntityManager, sql: string, bindings: readonly unknown[]): Promise<DriverQueryResult> {
    const { rowCount, rows } = await this.query(em.txn as pg.PoolClient | undefined, toPgParams(sql), bindings);
    return { rowCount, rows };
  }

  /** Assigns identifiers with the configured strategy before dependent writes. */
  async assignNewIds(em: EntityManager, todos: Record<string, Todo>): Promise<void> {
    await this.#idAssigner.assignNewIds(todos, em.txn);
  }

  /** Flushes PostgreSQL operations on the active node-pg transaction. */
  async flush(
    em: EntityManager,
    entityTodos: Record<string, Todo>,
    joinRows: Record<string, JoinRowTodo>,
  ): Promise<void> {
    const txn = (em.txn ?? fail("Expected EntityManager.txn to be set")) as pg.PoolClient;
    await this.#idAssigner.assignNewIds(entityTodos, txn);
    await flushPostgres((sql, bindings) => this.query(txn, sql, bindings), entityTodos, joinRows);
  }

  get defaultPlugins() {
    return { preloadPlugin: this.#preloadPlugin };
  }

  /** Decodes immutable pg-protocol rows, falling back only for known unsupported clients. */
  private async findRowData(
    em: EntityManager,
    parsed: ParsedFindQuery,
    settings: { limit?: number; offset?: number },
  ): Promise<RowData> {
    // Auto-register binary parsers for the db's dynamic-oid text-likes (native enums, citext)
    // once, before our first lazy query; on failure, reset so the next query retries.
    await (this.#databaseBinaryParsers ??= registerDatabaseBinaryParsers(this.pool).catch((err) => {
      this.#databaseBinaryParsers = undefined;
      throw err;
    }));
    const { sql, bindings: _bindings } = buildRawQuery(parsed, { limit: em.entityLimit, ...settings });
    const pgSql = toPgParams(sql);
    const bindings = encodeArrays(_bindings);
    this.onQuery?.(pgSql);
    // pg-pool rejects Submittables in pool.query; choose classic-vs-lazy before submitting.
    const txn = em.txn as pg.PoolClient | undefined;
    const client = txn ?? (await this.pool.connect());
    try {
      if (!isRowDataCapableClient(client)) {
        warnUnsupportedClientOnce();
        return new PojoRowData((await (client as pg.PoolClient).query(pgSql, bindings)).rows);
      }
      return await executeRowDataQuery(client, pgSql, bindings);
    } finally {
      if (!txn) client.release();
    }
  }

  /**
   * Runs hooks and SQL on one checked-out native pg client.
   *
   * Nested calls reuse the active transaction rather than starting a second one.
   */
  async transaction<T>(em: EntityManager, fn: (txn: pg.PoolClient) => Promise<T>): Promise<T> {
    if (em.txn) return fn(em.txn as pg.PoolClient);
    const client = await this.pool.connect();
    let result: T;
    try {
      await driverBeforeBegin(em, client);
      this.onQuery?.("BEGIN;");
      await client.query("BEGIN");
      em.txn = client;
      try {
        await driverAfterBegin(em, client);
        result = await fn(client);
        await driverBeforeCommit(em, client);
        this.onQuery?.("COMMIT;");
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK");
        throw e;
      } finally {
        em.txn = undefined;
      }
      await driverAfterCommit(em, client);
    } finally {
      client.release();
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

let warnedUnsupportedClient = false;

const runtimeRequire = createRequire(import.meta.url);

// pg's internal-but-exported Query class; subclassing it reuses its extended-protocol
// submit/bind logic while letting us intercept row handling (the same seam pg-cursor uses).
// eslint-disable-next-line @typescript-eslint/no-require-imports
const PgQuery: any = runtimeRequire("pg/lib/query");

// The prototype escape hatch for binary results, i.e. for A/B benchmarking; read once at load.
const BINARY_BY_DEFAULT = process.env.JOIST_LAZY_BINARY !== "0";

/** A pg Query that diverts DataRows into a {@link WireRowData} instead of a `Result`. */
class RowDataQuery extends PgQuery {
  #wire = new WireRowData();

  constructor(
    config: { text: string; values: any[]; binary?: boolean; queryMode?: string },
    callback: (err: unknown) => void,
  ) {
    super(config, undefined, callback);
  }

  /**
   * The query's result rows, i.e. once our callback has fired.
   *
   * If a small-result materialization threshold ever seems attractive, this is where it would
   * go — but see the "Small results deliberately stay lazy" note on WireRowData: lazy
   * won the measured comparison at every row count for sparse access, so no threshold exists.
   */
  get rowData(): RowData {
    return this.#wire;
  }

  handleRowDescription(msg: any): void {
    if (this._canceledDueToError) return;
    try {
      super.handleRowDescription(msg);
      // Resolve active text parsers through the client's TypeOverrides chain (client.js
      // injects `_types` at submit time). Binary fields use Joist's binary registry instead
      // of pg's broken binary parsing of UTF-8 strings.
      const types = this._result?._types;
      this.#wire.setColumnDecoders(
        pgColumnDecoders(msg.fields, types && ((oid: number) => types.getTypeParser(oid, "text"))),
      );
    } catch (err) {
      // Mirror pg's Query error containment: record + reject at ReadyForQuery, keeping the
      // connection's protocol state intact.
      this._canceledDueToError = err;
    }
  }

  handleDataRow(msg: any): void {
    if (this._canceledDueToError) return;
    try {
      if (msg.bytes === undefined) {
        // This connection's pg-protocol copy is unpatched (i.e. the pool came from a different
        // `pg` install than the one joist-orm patched), so lazyRows cannot work — fail loudly
        // rather than silently degrade; any CI build/smoketest will surface this immediately.
        throw new Error(
          "joist-orm: lazyRows is enabled, but this connection's pg-protocol emits classic" +
            " DataRows (likely a duplicate pg install); fix the install or disable lazyRows.",
        );
      }
      // `msg.length` includes the int32 length field itself, so the payload is `length - 4`;
      // our patched message carries the real length from `handlePacket`'s argument.
      this.#wire.addRow(msg.bytes, msg.offset, msg.length - 4);
    } catch (err) {
      this._canceledDueToError = err;
    }
  }
}

/**
 * Executes `sql` on an already-checked-out client, returning a {@link RowData} instead of
 * materialized POJO rows.
 *
 * Uses a `pg` Query subclass that records each DataRow's raw payload bytes into the result
 * (via the lazy DataRow message from `patchPgProtocol`) and never materializes per-cell
 * strings or per-row objects. If the client's connection turns out to use an unpatched
 * pg-protocol copy (i.e. the app's pool was built from a different `pg` install than the one
 * joist-orm patched), the query fails with a descriptive error — a misconfiguration any CI
 * build/smoketest will surface immediately, so we fail loudly rather than silently degrade.
 * The rows already streamed are discarded; the connection itself stays usable.
 *
 * By default the query requests binary result format via the extended protocol.
 * Pass `binary: false` for classic text-format results, or set `JOIST_LAZY_BINARY=0`
 * for A/B benchmarking or as an escape hatch.
 */
export function executeRowDataQuery(
  client: pg.PoolClient,
  sql: string,
  bindings: readonly any[],
  opts?: { binary?: boolean },
): Promise<RowData> {
  const binary = opts?.binary ?? BINARY_BY_DEFAULT;
  return new Promise((resolve, reject) => {
    const query = new RowDataQuery(
      // Binary results require the extended protocol; `queryMode` forces it for bindings-less queries.
      binary
        ? { text: sql, values: bindings as any[], binary: true, queryMode: "extended" }
        : { text: sql, values: bindings as any[] },
      (err: unknown) => {
        if (err) reject(err);
        else resolve(query.rowData);
      },
    );
    client.query(query as any);
  });
}

/** Returns whether `client` supports the lazy row-data query path, before submitting anything. */
function isRowDataCapableClient(client: unknown): client is pg.PoolClient {
  // Require the pure-JS pg client (pg-native has no `connection` and different query internals).
  return (
    typeof client === "object" &&
    client !== null &&
    typeof (client as any).query === "function" &&
    (client as any).connection !== undefined &&
    (client as any).native === undefined
  );
}

/**
 * Resolves each column's decoder from the query's RowDescription.
 *
 * Binary-format fields decode through Joist's own binary registry only (see
 * `setBinaryTypeParser`) — `pg.types`/`TypeOverrides` are never consulted, and a column whose
 * oid has no registered binary parser fails the query here, before any rows arrive, rather
 * than guessing at a lossy decoding. Text-format fields (the `binary: false` escape hatch)
 * decode by utf8-slicing the cell into the active text parser, resolved via `getTypeParser`
 * (i.e. the pool/client `TypeOverrides` chain) or the global registry.
 */
export function pgColumnDecoders(
  fields: Array<{ name: string; dataTypeID: number; format?: string }>,
  getTypeParser?: (dataTypeID: number) => (value: any) => any,
) {
  return fields.map((field) => {
    const { name, dataTypeID, format } = field;
    let decode;
    if (format === "binary") {
      decode = getBinaryTypeParser(dataTypeID);
      if (decode === undefined) {
        throw new Error(
          `joist-orm: no binary type parser registered for oid ${dataTypeID} (column "${name}");` +
            ` register one with setBinaryTypeParser (i.e. binaryTextParser for text-like types)`,
        );
      }
    } else {
      const parse = getTypeParser?.(dataTypeID) ?? pg.types.getTypeParser(dataTypeID, "text");
      decode = textCellDecoder(parse);
    }
    return { name, decode };
  });
}

/** Builds a text-format cell decoder: utf8-slice the cell bytes into the active text parser. */
function textCellDecoder(parse: (value: any) => any): (chunk: Buffer, start: number, length: number) => any {
  return (chunk, start, length) => parse(chunk.toString("utf8", start, start + length));
}

/** Warns once when lazyRows degrades to classic rows for an unsupported client, i.e. pg-native. */
function warnUnsupportedClientOnce(): void {
  if (warnedUnsupportedClient) return;
  warnedUnsupportedClient = true;
  console.warn("joist-orm: lazyRows is enabled, but this client does not support it; using classic rows.");
}

/**
 * Encodes arrays in `bindings` as Postgres array literals, i.e. `["a", null]` as `{"a",NULL}`.
 *
 * Joist's batching sends a lot of arrays. An `INSERT` or `UPDATE` writes many rows by sending one array per column,
 * i.e. `unnest($1::int[], $2::text[])`, and a load sends one array with all of the ids.
 *
 * node-pg can encode these arrays too, but it turns each element into a string, runs two regexes on it to escape `\` and
 * `"`, and then creates another string to add the quotes. We use a simpler algorithm: check that nothing in the array
 * needs escaping, then quote only the strings and join. This takes about half the time for strings, and less for ids.
 *
 * node-pg's encoder has to handle any value, i.e. nested arrays, `Buffer`s, and objects with a `toPostgres` method,
 * so it works on one element at a time. When an array has more than simple values, we let node-pg encode it.
 *
 * node-pg doesn't need to know that we already encoded an array. It would have turned the array into this same kind of
 * string, and it sends strings to Postgres as they are. Postgres then parses the text as the parameter's type, i.e.
 * `int[]`.
 */
function encodeArrays(bindings: readonly unknown[]): unknown[] {
  return bindings.map((value) => (Array.isArray(value) ? (encodeArray(value) ?? value) : value));
}

/** Returns `values` as a Postgres array literal, i.e. `{"a",NULL}`, or undefined if node-pg should encode them. */
function encodeArray(values: readonly unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string") {
      // Let node-pg escape these, i.e. `say "hi"`, or any jsonb object like `{"a":1}`. Escaping is the slow part, so
      // for a jsonb column, where almost every value needs it, doing it ourselves was no faster than node-pg.
      if (value.includes('"') || value.includes("\\")) return undefined;
    } else if (typeof value !== "number" && typeof value !== "boolean" && value !== null) {
      // I.e. a `text[]` column's nested arrays, or a `bytea` column's `Buffer`s. Dates in entity columns are already
      // strings by now, because `DateSerde` calls `toISOString`, but `executeQuery` callers can still pass a `Date`.
      return undefined;
    }
  }
  // Quote strings, because Postgres reads an unquoted `b,c` as two elements, and an unquoted `NULL` as a null
  const elements = values.map((value) => (value === null ? "NULL" : typeof value === "string" ? `"${value}"` : value));
  // We tried `+=` in a single loop, but `join` creates less garbage for 10+ elements, and is much faster on Bun. I.e. for
  // 1,000 numbers, Bun took 6us with `join` and 30us with `+=`. On Node, `+=` was 10-20% faster.
  return `{${elements.join(",")}}`;
}
