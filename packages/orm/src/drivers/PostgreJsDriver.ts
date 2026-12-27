import {
  type Driver,
  type DriverQueryResult,
  type EntityManager,
  type IdAssigner,
  type JoinRowTodo,
  type ParsedFindQuery,
  type PreloadPlugin,
  type RowData,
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
import * as native from "postgrejs";
import type {
  AnyParseFunction,
  Connection,
  DataMappingOptions,
  FieldInfo,
  Pool,
  QueryOptions,
  QueryResult,
} from "postgrejs";

import { buildWrites, failIfRolledBack, finishWrites, toPgParams } from "./postgresSql.ts";
import { WireRowData } from "./WireRowData.ts";

export interface PostgreJsDriverOpts {
  idAssigner?: IdAssigner;
  /** Sets a default `PreloadPlugin` for any `EntityManager` that uses this driver. */
  preloadPlugin?: PreloadPlugin;
  /** Observes SQL before submission to PostgreJS. */
  onQuery?: (sql: string) => void;
}

/** PostgreSQL over native PostgreJS pools and transaction connections. */
export class PostgreJsDriver implements Driver<Connection> {
  readonly #idAssigner: IdAssigner;
  readonly #preloadPlugin: PreloadPlugin | undefined;
  private readonly onQuery: PostgreJsDriverOpts["onQuery"];

  constructor(
    readonly pool: Pool,
    opts?: PostgreJsDriverOpts,
  ) {
    this.onQuery = opts?.onQuery;
    this.#preloadPlugin = opts?.preloadPlugin;

    this.#idAssigner =
      opts?.idAssigner ??
      new SequenceIdAssigner(async (sql, txn) => (await this.query(txn as Connection | undefined, sql, [])).rows);
  }

  /** Executes through the native pool or the transaction's native connection. */
  private query(txn: Connection | undefined, sql: string, bindings: readonly unknown[]): Promise<DriverQueryResult> {
    this.onQuery?.(sql);
    return executeNativeQuery(txn ?? this.pool, sql, bindings);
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

  /** Returns PostgreJS command counts and rows through Joist's query boundary. */
  executeQuery(em: EntityManager, sql: string, bindings: readonly unknown[]): Promise<DriverQueryResult> {
    return this.query(em.txn as Connection | undefined, toPgParams(sql), bindings);
  }

  /** Assigns identifiers with the configured strategy before dependent writes. */
  async assignNewIds(em: EntityManager, todos: Record<string, Todo>): Promise<void> {
    await this.#idAssigner.assignNewIds(todos, em.txn);
  }

  /** Flushes PostgreSQL operations on the active PostgreJS transaction, or on one pooled connection without it. */
  async flush(
    em: EntityManager,
    entityTodos: Record<string, Todo>,
    joinRows: Record<string, JoinRowTodo>,
    commit: boolean = false,
  ): Promise<void> {
    const txn = em.txn as Connection | undefined;
    // For `transaction: false`, still use one connection, so that we can send the writes together
    const client = txn ?? (await this.pool.acquire());
    try {
      await this.#idAssigner.assignNewIds(entityTodos, client);
      const writes = buildWrites(entityTodos, joinRows);
      // Without any writes, i.e. after adding and removing the same new tag, let `transaction` send the `COMMIT`. It
      // checks whether Postgres rolled back instead (see `PostgresDriver.flush`).
      if (writes.length === 0) commit = false;
      for (const { sql } of writes) this.onQuery?.(sql);
      if (commit) this.onQuery?.("COMMIT;");
      // If a value can't be encoded, `sendPipeline` doesn't send anything. If a write fails, Postgres skips the rest of
      // the pipeline, so it doesn't run the `COMMIT`.
      const sent = sendPipeline(client, commit ? [...writes, { sql: "COMMIT" }] : writes);
      await finishWrites(writes, sent, joinRows);
      if (commit) em.txn = undefined;
    } finally {
      if (!txn) await client.close();
    }
  }

  get defaultPlugins() {
    return { preloadPlugin: this.#preloadPlugin };
  }

  /**
   * Supplies lazy entity rows through PostgreJS's native decoder hook.
   *
   * EntityManager uses this for finds, loads and o2m/o2o/recursive loads.
   * M2m join-table rows, lazy columns and id/count queries use eager results.
   * Deferred parser errors surface on field access.
   */
  async executeFindRowData(
    em: EntityManager,
    parsed: ParsedFindQuery,
    settings: { limit?: number; offset?: number },
  ): Promise<RowData> {
    const { sql, bindings } = buildRawQuery(parsed, { limit: em.entityLimit, ...settings });
    const pgSql = toPgParams(sql);
    this.onQuery?.(pgSql);
    const decoder = new PostgreJsRowDecoder();
    const client = (em.txn as Connection | undefined) ?? this.pool;
    await client.query(pgSql, {
      ...mappingOptions(true),
      params: bindings as unknown[],
      rowDecoder: decoder,
    });
    return decoder.rows;
  }

  /**
   * Preserves transaction hooks and rollback on a dedicated native connection.
   *
   * The callback and all ORM queries share this Connection; close returns it to its pool.
   */
  async transaction<T>(em: EntityManager, fn: (txn: Connection, begun?: Promise<unknown>) => Promise<T>): Promise<T> {
    if (em.txn) return fn(em.txn as Connection);
    const client = await this.pool.acquire();
    let result: T;
    try {
      await driverBeforeBegin(em, client);
      // Create these before we send `BEGIN`, in case a hook throws (see `PostgresDriver.transaction`)
      const beginSqlStatements = driverAfterBeginSql(em).map(({ sql, bindings }) => ({
        sql: toPgParams(sql),
        bindings,
      }));
      this.onQuery?.("BEGIN;");
      for (const { sql } of beginSqlStatements) this.onQuery?.(sql);
      // Don't wait for the replies (see `PostgresDriver.transaction`). Use `sendPipeline` instead of `query`, because it
      // always sends its SQL right away. PostgreJS's `query` may prepare the SQL first, and then our writes, or a
      // `txn.execute` in `fn`, would run before the `BEGIN`.
      const begun = Promise.all([
        sendPipeline(client, [{ sql: "BEGIN" }]),
        // Nobody reads these statements' rows, so don't decode them (see `PostgresDriver.transaction`)
        sendPipeline(client, beginSqlStatements, { typeMap: noTypes }),
      ]);
      // Don't let Node exit if this fails before we await it
      begun.catch(() => {});
      em.txn = client;
      try {
        // If an `afterBeginSql` value can't be encoded, PostgreJS doesn't send any of those statements, and Postgres never
        // knows, so an early `COMMIT` would still save the writes. If that's possible, i.e. for JSON, wait to find out.
        if (!beginSqlStatements.every(({ bindings }) => bindings.every(alwaysEncodes))) await begun;
        await driverAfterBeginAsync(em, client, begun);
        result = await fn(client, begun);
        // `fn` may not have waited for this. If `BEGIN` failed, throw its error instead of committing.
        await begun;
        // If `em.txn` is unset, `flush` has already committed (see `PostgresDriver.transaction`)
        if (em.txn) {
          await driverBeforeCommit(em, client);
          this.onQuery?.("COMMIT;");
          // Call `client.query` directly, because `executeNativeQuery` doesn't return the `command`
          failIfRolledBack((await client.query("COMMIT", mappingOptions())).command);
        }
      } catch (error) {
        // If this fails, still throw the original error below, because it has the actual cause. If the transaction is
        // still open, `client.close` sends another `ROLLBACK`.
        await executeNativeQuery(client, "ROLLBACK", []).catch(() => {});
        // Prefer the first error, because it has the actual cause (see `PostgresDriver.transaction`)
        await begun;
        throw error;
      } finally {
        em.txn = undefined;
      }
      await driverAfterCommit(em, client);
    } finally {
      await client.close();
    }
    return result;
  }
}

/** Records immutable raw rows, leaving all value construction to field access. */
export class PostgreJsRowDecoder extends native.RowDecoder {
  readonly rows = new WireRowData(0);
  #chunk: Buffer | undefined;

  /**
   * Records a row when PostgreJS supplies its payload as a Buffer slice.
   *
   * PostgreJS calls this on paths that collect raw DataRow messages before decoding them.
   * For example, if a query needs the server's money format, it buffers the rows, finishes
   * the SQL response, obtains that format, and then calls decode for each buffered row
   * before resolving the query. These paths call decode even when decodeAt is implemented.
   *
   * `data` is a view of one row's payload within a larger backing ArrayBuffer, not a copy.
   * We reuse one Buffer spanning that backing allocation and forward the row's offset and
   * length to decodeAt. Neither method parses field values; WireRowData does that later
   * when Joist accesses an entity field.
   */
  decode(parsers: AnyParseFunction[], data: Buffer, count: number, options: DataMappingOptions, fields: FieldInfo[]) {
    if (this.#chunk?.buffer !== data.buffer) this.#chunk = Buffer.from(data.buffer);
    return this.decodeAt(parsers, this.#chunk!, data.byteOffset, data.byteLength, count, options, fields);
  }

  /**
   * Records a row directly from PostgreJS's incoming socket buffer.
   *
   * On the streaming query path, PostgreJS first receives RowDescription and resolves the
   * column metadata and parsers. As each subsequent DataRow arrives, it prefers decodeAt
   * over decode when this method exists, passing the socket buffer plus the row payload's
   * offset and length. This avoids allocating a separate Buffer slice for every row.
   *
   * The first row installs column decoders; every call retains the raw row bytes. PostgreJS
   * stores our undefined return value in its ordinary result.rows, which Joist ignores.
   * Once the query completes, executeFindRowData returns this decoder's WireRowData for
   * entity hydration. Actual field parsing remains deferred until a field is accessed.
   */
  override decodeAt(
    parsers: AnyParseFunction[],
    buffer: Buffer,
    offset: number,
    length: number,
    _count: number,
    options: DataMappingOptions,
    fields: FieldInfo[],
  ) {
    if (this.rows.rowCount === 0) {
      // Use separate function scopes and copy only decoding options so the stored closures cannot
      // capture decodeAt's socket buffer or the original query options, which also hold params.
      this.rows.setColumnDecoders(columnDecoders(parsers, fields, decodingOptions(options)));
    }
    this.rows.addRow(buffer, offset, length);
    return undefined;
  }
}

/** Selects the options used to decode field values. */
function decodingOptions(options: DataMappingOptions): DataMappingOptions {
  return {
    decimalAsString: options.decimalAsString,
    temporalTypes: options.temporalTypes,
    timeZone: options.timeZone,
    dateStyle: options.dateStyle,
    moneyFormat: options.moneyFormat,
    utcDates: options.utcDates,
    fetchAsString: options.fetchAsString,
    unknownTypesAsString: options.unknownTypesAsString,
  };
}

/** Adapts native parsers to Joist's column decoders without changing their values. */
function columnDecoders(parsers: AnyParseFunction[], fields: FieldInfo[], options: DataMappingOptions) {
  return fields.map((field, index) => ({
    name: field.fieldName,
    decode: (chunk: Buffer, start: number, len: number) => parsers[index](chunk, start, len, options),
  }));
}

let lazyMappingOptions: QueryOptions | undefined;
let eagerMappingOptions: QueryOptions | undefined;

/** Lazily captures application-wide mapping settings after generated metadata initializes them. */
function mappingOptions(lazy = false): QueryOptions {
  if (!lazyMappingOptions || !eagerMappingOptions) {
    const temporal = getRuntimeConfig().temporal;
    if (temporal) requireTemporal();
    lazyMappingOptions = {
      rowDecoder: "object",
      fetchCount: 0,
      rollbackOnError: false,
      unknownTypesAsString: true,
      temporalTypes: temporal ? [1082, 1083, 1114, 1184] : false,
      // PostgreJS decodes `int8` (OID 20) as a number or bigint by default. Both lazy and eager
      // queries fetch OID 20 as a string to satisfy the `Driver` `DbId` contract (see `Driver.executeFind`).
      fetchAsString: temporal ? [20] : [20, 1083],
    };
    // Both lazy and eager queries accept Temporal parameters, while eager queries fetch date/time columns
    // as strings to match node-pg. If PostgreJS parsed them into `Date`, it would lose microseconds.
    // If it returned Temporal objects, callers switching from node-pg would get different types.
    eagerMappingOptions = {
      ...lazyMappingOptions,
      fetchAsString: temporal ? [20, 1082, 1083, 1114, 1184] : [20, 1083],
    };
  }
  return lazy ? lazyMappingOptions : eagerMappingOptions;
}

/** Executes with Joist's value representations without changing the caller's pool configuration. */
async function executeNativeQuery(
  client: Pool | Connection,
  sql: string,
  params: readonly unknown[],
): Promise<DriverQueryResult> {
  return client
    .query(sql, {
      ...mappingOptions(),
      params: params as unknown[],
    })
    .then(toDriverResult);
}

/**
 * Sends all of the `statements` right away, and returns their results.
 *
 * PostgreJS encodes every value before it sends any of the statements. It sends one `Sync` message, at the end, so if a
 * statement fails, Postgres skips the ones after it. Outside of a transaction, Postgres saves all of them or none.
 */
async function sendPipeline(
  client: Connection,
  statements: { sql: string; bindings?: unknown[] }[],
  options?: QueryOptions,
): Promise<DriverQueryResult[]> {
  const requests = statements.map(({ sql, bindings }) => ({
    sql,
    params: bindings,
    // PostgreJS writes parameters without a type as text, which works for everything except an array of `Buffer`s
    paramTypes: bindings?.some(isBufferArray)
      ? bindings.map((value) => (isBufferArray(value) ? native.DataTypeOIDs._bytea : undefined))
      : undefined,
  }));
  return (await client.pipeline(requests, { ...mappingOptions(), ...options })).map(toDriverResult);
}

/** Returns whether `value` is an array of `Buffer`s, i.e. the values of a `bytea` column. */
function isBufferArray(value: unknown): boolean {
  // Only check the first value that isn't null, because all of a column's values have the same type
  return Array.isArray(value) && ArrayBuffer.isView(value.find((v) => v !== null && v !== undefined));
}

/** Has no decoders, so PostgreJS returns every value as the text that Postgres sent. */
const noTypes = new native.DataTypeMap();

/** Returns whether PostgreJS can always encode `value`. Others may throw, i.e. an object whose `toJSON` throws. */
function alwaysEncodes(value: unknown): boolean {
  return value === null || value === undefined || ["string", "number", "bigint", "boolean"].includes(typeof value);
}

/** Uses rowsAffected for writes and rows.length for SELECTs, which PostgreJS does not count in rowsAffected. */
function toDriverResult(result: QueryResult): DriverQueryResult {
  const rows = result.rows ?? [];
  return {
    rowCount: result.rowsAffected ?? (result.command === "SELECT" ? rows.length : null),
    rows,
  };
}
