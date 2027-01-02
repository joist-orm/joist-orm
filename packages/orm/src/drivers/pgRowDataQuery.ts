import { createRequire } from "node:module";

import { type RowData } from "joist-core";
import pg from "pg";

import { decodeUtf8, getBinaryRegistryVersion, getBinaryTypeParser } from "./binaryParsers.ts";
import { type WireColumnLayout, WireRowData, buildWireColumnLayout } from "./WireRowData.ts";

const runtimeRequire = createRequire(import.meta.url);

// pg's internal-but-exported Query class; subclassing it reuses its extended-protocol
// submit/bind logic while letting us intercept row handling (the same seam pg-cursor uses).
// eslint-disable-next-line @typescript-eslint/no-require-imports
const PgQuery: any = runtimeRequire("pg/lib/query");

/** node-pg's own encoder, which turns a value into a string, a `Buffer`, or null before node-pg sends it. */
export const prepareValue: (value: unknown) => unknown = runtimeRequire("pg/lib/utils").prepareValue;

// The prototype escape hatch for binary results, i.e. for A/B benchmarking; read once at load.
const BINARY_BY_DEFAULT = process.env.JOIST_LAZY_BINARY !== "0";

/** A pg Query that diverts DataRows into a {@link WireRowData} instead of a `Result`. */
class RowDataQuery extends PgQuery {
  #wire = new WireRowData();
  /**
   * Holds the pg connection between `prepare` and `handleRowDescription` so a prepared binary query can cache its
   * layout on `connection._joistLayouts`. `handleReadyForQuery` and `handleError` clear it to `undefined`.
   */
  #connection: any = undefined;

  constructor(
    sql: string,
    bindings: readonly any[],
    name: string | undefined,
    binary: boolean,
    callback: (err: unknown) => void,
  ) {
    // Pass the SQL as a string and set the other options below. If we passed them all in a config object, node-pg would
    // clone it with `Object.getOwnPropertyDescriptors`, which takes over a microsecond.
    super(sql, bindings, callback);
    this.name = name;
    this.binary = binary;
    // Binary results require the extended protocol, and `queryMode` forces it for queries without bindings
    if (binary) this.queryMode = "extended";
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

  /**
   * Submits a prepared binary query without `Describe` once this connection caches its column layout.
   *
   * `node-pg` skips `Parse` for prepared statements, but still sends `Describe` on every run because it does
   * not cache `RowDescription` (handling binary/text formats, per-query type overrides, and plan invalidation).
   * Newer drivers like `postgres.js` and `pgx` cache statement descriptions to avoid returning `RowDescription`
   * bytes on every call; we do the same for binary `RowDataQuery` runs here.
   */
  prepare(connection: any): void {
    if (this.binary && this.name && this.hasBeenParsed(connection)) {
      const cached: CachedStatementLayout | undefined = connection._joistLayouts?.[this.name];
      if (cached !== undefined && cached.version === getBinaryRegistryVersion()) {
        // The connection already parsed and described this statement, so reuse its column layout and skip `Describe`.
        // If a migration later alters the table, Postgres rejects `Bind`/`Execute` with `RevalidateCachedQuery` before
        // sending any rows, and `StatementNames.forgetIfBroken` retries unprepared with a fresh `Describe`.
        this.#wire.setColumnLayout(cached.layout);
        // `super.prepare` unconditionally calls `connection.describe` between `bind` and `_getRows`.
        // We call `bind` and `_getRows` directly and return early so we never send `Describe`.
        try {
          connection.bind({
            portal: this.portal,
            statement: this.name,
            values: this.values,
            binary: true,
            valueMapper: prepareValue,
          });
        } catch (err) {
          connection.close({ type: "S", name: this.name });
          connection.sync();
          this.handleError(err, connection);
          return;
        }
        this._getRows(connection, this.rows);
        return;
      }
      this.#connection = connection;
    } else if (this.binary && this.name) {
      this.#connection = connection;
    }
    super.prepare(connection);
  }

  handleRowDescription(msg: any): void {
    if (this._canceledDueToError) return;
    try {
      // Don't call `super`, because it looks up a parser for each column to build classic rows, and we never do.
      // Binary queries only consult Joist's global binary registry, so look up a cached layout by the raw
      // `RowDescription` bytes. This avoids decoding column names and rebuilding a `Map` on every query.
      if (this.binary && msg.bytes !== undefined) {
        const layout = wireColumnLayoutForMessage(msg);
        if (layout !== undefined) {
          this.#wire.setColumnLayout(layout);
          if (this.name && this.#connection !== undefined) {
            (this.#connection._joistLayouts ??= Object.create(null))[this.name] = {
              layout,
              version: getBinaryRegistryVersion(),
            };
          }
          return;
        }
      }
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

  /** Ignores CommandComplete tags because `RowDataQuery` never reads `this._result.rowCount` or `command`. */
  handleCommandComplete(): void {}

  handleError(err: unknown, connection: any): void {
    this.#connection = undefined;
    if (this.name && connection?._joistLayouts) {
      delete connection._joistLayouts[this.name];
    }
    super.handleError(err, connection);
  }

  handleReadyForQuery(connection: any): void {
    this.#connection = undefined;
    super.handleReadyForQuery(connection);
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
 * Pass `binary` as false for classic text-format results, or set `JOIST_LAZY_BINARY=0`
 * for A/B benchmarking or as an escape hatch.
 *
 * Pass `name` to run `sql` as a prepared statement, which node-pg reuses for later queries with the same name.
 */
export function executeRowDataQuery(
  client: pg.PoolClient,
  sql: string,
  bindings: readonly any[],
  name?: string,
  binary: boolean = BINARY_BY_DEFAULT,
): Promise<RowData> {
  return new Promise((resolve, reject) => {
    const query = new RowDataQuery(sql, bindings, name, binary, (err: unknown) => {
      if (err) reject(err);
      else resolve(query.rowData);
    });
    client.query(query as any);
  });
}

/** Returns whether `client` supports the lazy row-data query path, before submitting anything. */
export function isRowDataCapableClient(client: unknown): client is pg.PoolClient {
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
): Array<{ name: string; decode: (chunk: Buffer, start: number, length: number) => any }> {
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

/**
 * A column layout cached per prepared statement on a pg `Connection` so repeated runs skip `Describe`.
 *
 * `version` matches `getBinaryRegistryVersion()` so parser updates invalidate the entry.
 */
type CachedStatementLayout = {
  readonly layout: WireColumnLayout;
  readonly version: number;
};

/** Builds a text-format cell decoder: utf8-slice the cell bytes into the active text parser. */
function textCellDecoder(parse: (value: any) => any): (chunk: Buffer, start: number, length: number) => any {
  return (chunk, start, length) => parse(decodeUtf8(chunk, start, length));
}

// A direct-mapped cache of binary `RowDescription` layouts indexed by raw wire bytes.
// A 300-500 table app produces ~400-800 distinct shapes (base tables plus sidecar/join variants), so 2,048 slots
// keep direct-mapped collisions low while costing only ~32 KB for the two pointer arrays (and ~1-2 KB per live entry).
// The size must stay a power of two for the bitmask.
const ROW_DESC_CACHE_SIZE = 2048;
const ROW_DESC_CACHE_MASK = ROW_DESC_CACHE_SIZE - 1;
const rowDescCacheBytes = new Array<Buffer | undefined>(ROW_DESC_CACHE_SIZE);
const rowDescCacheLayouts = new Array<WireColumnLayout | undefined>(ROW_DESC_CACHE_SIZE);
let rowDescCacheVersion = -1;

/**
 * Returns a cached (or newly parsed) immutable {@link WireColumnLayout} for a binary `RowDescription` message.
 *
 * Returns `undefined` if any column uses the text wire format (`format === 0`, i.e. `JOIST_LAZY_BINARY=0` — not
 * SQL `TEXT`/`VARCHAR` columns, which still use wire format `1` in binary queries) or if the payload is truncated.
 * Text-wire columns consult per-client `TypeOverrides`, so they cannot share this process-wide cache.
 */
function wireColumnLayoutForMessage(msg: {
  bytes: Buffer;
  offset: number;
  length: number;
  fields: Array<{ name: string; dataTypeID: number; format?: string }>;
}): WireColumnLayout | undefined {
  const version = getBinaryRegistryVersion();
  if (rowDescCacheVersion !== version) {
    rowDescCacheBytes.fill(undefined);
    rowDescCacheLayouts.fill(undefined);
    rowDescCacheVersion = version;
  }
  const { bytes, offset } = msg;
  const payloadLength = msg.length - 4;
  const end = offset + payloadLength;
  if (payloadLength < 2 || end > bytes.length) return undefined;

  // Hash 4-byte words with FNV-1a to pick a cache slot, then compare the exact bytes below before returning a hit.
  let hash = payloadLength;
  let p = offset;
  const end4 = end - 3;
  for (; p < end4; p += 4) {
    hash = Math.imul(hash ^ ((bytes[p] << 24) | (bytes[p + 1] << 16) | (bytes[p + 2] << 8) | bytes[p + 3]), 0x01000193);
  }
  for (; p < end; p++) {
    hash = Math.imul(hash ^ bytes[p], 0x01000193);
  }
  const slot = hash & ROW_DESC_CACHE_MASK;
  const cachedBytes = rowDescCacheBytes[slot];
  if (
    cachedBytes !== undefined &&
    cachedBytes.length === payloadLength &&
    cachedBytes.compare(bytes, offset, end) === 0
  ) {
    return rowDescCacheLayouts[slot];
  }

  // Copy the raw payload bytes before reading `msg.fields`, because `LazyRowDescriptionMessage.fields` clears `msg.bytes`.
  const copy = Buffer.allocUnsafe(payloadLength);
  bytes.copy(copy, 0, offset, end);
  const fields = msg.fields;
  // Text-format columns need the client's `TypeOverrides` chain, so let the caller decode them via `pgColumnDecoders`.
  for (let i = 0; i < fields.length; i++) {
    if (fields[i].format !== "binary") return undefined;
  }
  const layout = buildWireColumnLayout(pgColumnDecoders(fields));
  rowDescCacheBytes[slot] = copy;
  rowDescCacheLayouts[slot] = layout;
  return layout;
}
