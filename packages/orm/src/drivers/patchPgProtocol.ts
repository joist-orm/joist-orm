import { createRequire } from "node:module";
import { dirname, join } from "node:path";

import { decodeUtf8 } from "./binaryParsers.ts";

const runtimeRequire = createRequire(import.meta.url);

/**
 * Patches pg-protocol at runtime so that DataRow messages are lazy *and* their bytes are
 * immutable, i.e. so `WireRowData` can retain raw row payloads by reference — no per-cell
 * strings, no per-row copies, no arena.
 *
 * We patch at runtime (instead of shipping a patched pg-protocol) so that installing joist-orm
 * requires no package-manager patch steps; see JS-ROW-STORE-DESIGN.md "Distribution". Two
 * prototype methods are replaced, porting brianc/node-postgres#3719 (which may or may not ever
 * land upstream — this patch is how we run its design in production regardless):
 *
 * - `handlePacket` (stable across pg-protocol 1.10-1.15) returns a {@link LazyDataRowMessage}
 *   for DataRow packets and delegates every other message type to the original.
 * - `parse` replaces the recycled-scratch buffer management: each socket chunk is parsed *in
 *   place*, and only the one message per chunk that straddles a read boundary is reassembled
 *   into a buffer of its own, which is handed to that message and never touched again. Every
 *   row's bytes therefore stay valid for as long as they are held (holding them pins the ~64 KiB
 *   chunk they came from) — versus stock pg-protocol, which copies whole chunks into a scratch
 *   buffer and compacts it in place over the bytes earlier messages point into.
 *
 * The patch verifies itself by round-tripping synthetic DataRows through a fresh `Parser` —
 * including the bytes of a row that straddles chunks, retained across later reads that would clobber them
 * under the stock buffer management. On any mismatch (i.e. a future pg-protocol internals
 * rewrite), it un-patches and reports failure so the driver can fall back to classic rows.
 *
 * The lazy message's `fields` getter decodes identically to the original for classic
 * consumers, i.e. pg's own `Result.parseRow(msg.fields)`.
 */
export function ensureLazyDataRows(): boolean {
  patched ??= tryPatch() ? "applied" : "failed";
  return patched === "applied";
}

/**
 * A drop-in `DataRowMessage` that defers cell decoding; lazy consumers read `bytes`/`offset`.
 *
 * Read the message before `handleDataRow` returns, and don't hold on to it, because the parser reuses one message for
 * all of the rows in a chunk. I.e. `connection.on("dataRow", (m) => messages.push(m))` would collect the same row many
 * times. Holding on to `bytes` and `offset` is fine, and is what `WireRowData` does.
 *
 * Reusing the message creates less garbage, and we haven't found any code that it breaks. pg calls `handleDataRow`
 * synchronously for each row, and in December 2026 we checked these callers:
 *
 * - `pg`, `pg-cursor`, and `pg-query-stream` read `fields` immediately, and don't keep the message.
 * - `pg-copy-streams`, `pg-promise`, `pg-boss`, `slonik`, `pg-logical-replication`, and OpenTelemetry's pg
 *   instrumentation don't use row messages.
 * - Seven apps on GitHub with their own `handleDataRow`, i.e. the Supabase CLI and SAP's `cds-dbs`, read the message
 *   immediately, pass it straight to pg, or ignore it.
 */
export class LazyDataRowMessage {
  public readonly name = "dataRow";

  constructor(
    public length: number,
    /** The row's payload bytes; immutable under our `parse` patch, so safe to retain. */
    public bytes: Buffer,
    public offset: number,
  ) {}

  /** Reads the count on demand, because `WireRowData` never needs it. */
  get fieldCount(): number {
    return this.bytes.readInt16BE(this.offset);
  }

  /** Decodes the per-cell strings for classic consumers, i.e. pg's `Result.parseRow`, which read this once per row. */
  get fields(): (string | null)[] {
    const { bytes, fieldCount } = this;
    const fields = new Array(fieldCount);
    let pos = this.offset + 2;
    for (let i = 0; i < fieldCount; i++) {
      // Inline big-endian `readInt32BE` so classic row decoding skips `Buffer.readInt32BE`'s bounds check on every cell.
      const len = (bytes[pos] << 24) | (bytes[pos + 1] << 16) | (bytes[pos + 2] << 8) | bytes[pos + 3];
      pos += 4;
      if (len === -1) {
        fields[i] = null;
      } else {
        fields[i] = decodeUtf8(bytes, pos, len);
        pos += len;
      }
    }
    return fields;
  }
}

/**
 * A drop-in `RowDescriptionMessage` that keeps the raw packet bytes for binary `RowDataQuery`.
 *
 * Binary queries look up a cached column layout from `bytes` without decoding column names or allocating
 * `Field` objects. Classic consumers that read `.fields` materialize `pg-protocol` `Field` objects once
 * and release the socket chunk reference.
 */
export class LazyRowDescriptionMessage {
  public readonly name = "rowDescription";
  private _fields: any[] | undefined = undefined;

  constructor(
    public length: number,
    /** The RowDescription payload bytes; immutable under our `parse` patch. */
    public bytes: Buffer,
    public offset: number,
    private readonly FieldCtor: new (
      name: string,
      tableID: number,
      columnID: number,
      dataTypeID: number,
      dataTypeSize: number,
      dataTypeModifier: number,
      format: string,
    ) => any,
  ) {}

  get fieldCount(): number {
    if (this._fields !== undefined) return this._fields.length;
    const { bytes, offset } = this;
    return (((bytes[offset] << 8) | bytes[offset + 1]) << 16) >> 16;
  }

  get fields(): any[] {
    if (this._fields !== undefined) return this._fields;
    const { bytes, FieldCtor } = this;
    const payloadLength = this.length - 4;
    const end = this.offset + payloadLength;
    if (payloadLength < 2 || end > bytes.length) {
      throw new Error(`Truncated RowDescription payload (length ${payloadLength})`);
    }
    let pos = this.offset;
    const count = (((bytes[pos] << 8) | bytes[pos + 1]) << 16) >> 16;
    if (count < 0) {
      throw new Error(`Malformed RowDescription field count (${count})`);
    }
    pos += 2;
    const fields = new Array(count);
    for (let i = 0; i < count; i++) {
      const nameStart = pos;
      // Bound the cstring scan to `end` so a truncated packet without a null terminator throws instead of looping forever.
      while (pos < end && bytes[pos] !== 0) pos++;
      if (pos + 19 > end) {
        throw new Error(`Truncated RowDescription payload at column ${i}`);
      }
      const name = decodeUtf8(bytes, nameStart, pos - nameStart);
      pos++;
      const tableID = ((bytes[pos] << 24) | (bytes[pos + 1] << 16) | (bytes[pos + 2] << 8) | bytes[pos + 3]) >>> 0;
      const columnID = (((bytes[pos + 4] << 8) | bytes[pos + 5]) << 16) >> 16;
      const dataTypeID =
        ((bytes[pos + 6] << 24) | (bytes[pos + 7] << 16) | (bytes[pos + 8] << 8) | bytes[pos + 9]) >>> 0;
      const dataTypeSize = (((bytes[pos + 10] << 8) | bytes[pos + 11]) << 16) >> 16;
      const dataTypeModifier =
        (bytes[pos + 12] << 24) | (bytes[pos + 13] << 16) | (bytes[pos + 14] << 8) | bytes[pos + 15];
      const formatCode = (((bytes[pos + 16] << 8) | bytes[pos + 17]) << 16) >> 16;
      pos += 18;
      fields[i] = new FieldCtor(
        name,
        tableID,
        columnID,
        dataTypeID,
        dataTypeSize,
        dataTypeModifier,
        formatCode === 0 ? "text" : "binary",
      );
    }
    this._fields = fields;
    // Drop the socket chunk reference once materialized so retaining the message never pins a ~64 KiB read buffer.
    this.bytes = emptyBuffer;
    return fields;
  }
}

let patched: "applied" | "failed" | undefined;

/** The 'D' message-type byte identifying a DataRow packet. */
const DATA_ROW_CODE = 68;
/** The 'T' message-type byte identifying a RowDescription packet. */
const ROW_DESCRIPTION_CODE = 84;
const CODE_LENGTH = 1;
const HEADER_LENGTH = 5;
/** Cap on up-front allocation for a straddling message's claimed length, i.e. corrupt streams. */
const MAX_EAGER_MESSAGE_LENGTH = 1024 * 1024;
/** Above this character length, compute exact `Buffer.byteLength` before writing so large blobs don't over-allocate 3x. */
const WRITER_MAX_OPTIMISTIC_CHARS = 65_536;
/** At or below this character length, a pure-JS ASCII loop beats Node's native `utf8Write` crossing. */
const WRITER_ASCII_LOOP_MAX = 12;
const hasUtf8Write = typeof (Buffer.prototype as any).utf8Write === "function";
const emptyBuffer = Buffer.allocUnsafe(0);

/** Resolves pg's own pg-protocol Parser and Writer classes and swaps in lazy/fast wire handling. */
function tryPatch(): boolean {
  try {
    const { Parser, Field, Writer, version } = resolvePgProtocol();
    // Only patch the protocol major we've verified `handlePacket`'s shape against (1.10-1.15);
    // anything else fails closed (the driver then uses classic rows) until explicitly vetted
    if (!version.startsWith("1.")) return false;
    const originalHandlePacket = Parser.prototype.handlePacket;
    const originalParse = Parser.prototype.parse;
    if (typeof originalHandlePacket !== "function" || typeof originalParse !== "function") return false;
    let parserOk = false;
    Parser.prototype.handlePacket = function (offset: number, code: number, length: number, bytes: Buffer) {
      if (code === DATA_ROW_CODE) {
        const row: LazyDataRowMessage | undefined = this._joistRow;
        if (!row) return (this._joistRow = new LazyDataRowMessage(length, bytes, offset));
        // Reuse the previous row's message (see `LazyDataRowMessage`)
        row.length = length;
        row.bytes = bytes;
        row.offset = offset;
        return row;
      }
      if (code === ROW_DESCRIPTION_CODE) {
        return new LazyRowDescriptionMessage(length, bytes, offset, Field);
      }
      return originalHandlePacket.call(this, offset, code, length, bytes);
    };
    Parser.prototype.parse = patchedParse;
    try {
      parserOk = verifyLazyDataRows(Parser) && verifyLazyRowDescription(Parser, Field) && verifyImmutableBytes(Parser);
    } finally {
      if (!parserOk) {
        Parser.prototype.handlePacket = originalHandlePacket;
        Parser.prototype.parse = originalParse;
      }
    }
    if (!parserOk) return false;
    // Writer patching is independent: if it fails or throws, restore Writer without disabling lazy rows.
    try {
      patchWriter(Writer);
    } catch {
      // Leave the verified parser patch active even if Writer verification threw.
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * The ported #3719 `parse`: chunks are parsed in place, and only the message that straddles a
 * read boundary is reassembled into its own buffer (see `completePartial`). Partial state lives
 * on the parser instance under `_joist`-prefixed keys, so the stock fields are simply unused.
 */
function patchedParse(this: any, chunk: Buffer, callback: (msg: any) => void): void {
  const chunkLength = chunk.byteLength;
  // finish the message the previous chunk cut in half, if any, before parsing this one
  let offset = this._joistPartialLength > 0 ? completePartial(this, chunk, callback) : 0;
  while (offset + HEADER_LENGTH <= chunkLength) {
    const code = chunk[offset];
    const length = chunk.readUInt32BE(offset + CODE_LENGTH);
    const fullMessageLength = CODE_LENGTH + length;
    if (fullMessageLength + offset <= chunkLength) {
      const message = this.handlePacket(offset + HEADER_LENGTH, code, length, chunk);
      callback(message);
      offset += fullMessageLength;
    } else {
      break;
    }
  }
  if (offset < chunkLength) {
    startPartial(this, chunk, offset);
  }
  // Release the message we reuse for each row, because it would keep the chunk in memory while the connection is idle
  this._joistRow = undefined;
}

/** Copies the trailing bytes of `chunk` that do not yet form a whole message into their own buffer. */
function startPartial(parser: any, chunk: Buffer, offset: number): void {
  const remaining = chunk.byteLength - offset;
  parser._joistPartial = emptyBuffer;
  parser._joistPartialLength = 0;
  // the length is only known once the header is complete
  parser._joistPartialTotal = remaining >= HEADER_LENGTH ? CODE_LENGTH + chunk.readUInt32BE(offset + CODE_LENGTH) : -1;
  growPartial(parser, remaining);
  chunk.copy(parser._joistPartial, 0, offset);
  parser._joistPartialLength = remaining;
}

/**
 * Fills the straddling message from the head of `chunk` and emits it once whole, returning the
 * offset in `chunk` where parsing continues. The buffer is handed to the message and forgotten,
 * so nothing is ever parsed twice out of the same bytes and the message stays valid when held.
 */
function completePartial(parser: any, chunk: Buffer, callback: (msg: any) => void): number {
  let consumed = 0;
  if (parser._joistPartialTotal === -1) {
    // the header itself was split, so complete it before its length can be read
    consumed = Math.min(HEADER_LENGTH - parser._joistPartialLength, chunk.byteLength);
    chunk.copy(parser._joistPartial, parser._joistPartialLength, 0, consumed);
    parser._joistPartialLength += consumed;
    if (parser._joistPartialLength < HEADER_LENGTH) return consumed;
    parser._joistPartialTotal = CODE_LENGTH + parser._joistPartial.readUInt32BE(CODE_LENGTH);
  }
  if (parser._joistPartialLength < parser._joistPartialTotal) {
    const available = Math.min(parser._joistPartialTotal - parser._joistPartialLength, chunk.byteLength - consumed);
    growPartial(parser, parser._joistPartialLength + available);
    chunk.copy(parser._joistPartial, parser._joistPartialLength, consumed, consumed + available);
    parser._joistPartialLength += available;
    consumed += available;
    if (parser._joistPartialLength < parser._joistPartialTotal) return consumed;
  }
  const partial = parser._joistPartial;
  parser._joistPartial = emptyBuffer;
  parser._joistPartialLength = 0;
  parser._joistPartialTotal = -1;
  const message = parser.handlePacket(HEADER_LENGTH, partial[0], partial.readUInt32BE(CODE_LENGTH), partial);
  callback(message);
  return consumed;
}

/** Sizes the partial buffer to hold at least `needed` bytes, i.e. the whole message when known. */
function growPartial(parser: any, needed: number): void {
  if (needed <= parser._joistPartial.byteLength) return;
  const total = parser._joistPartialTotal;
  // grow geometrically, jumping straight to the message's full length when known and modest
  const whole = total === -1 ? HEADER_LENGTH : Math.min(total, MAX_EAGER_MESSAGE_LENGTH);
  let capacity = Math.max(needed, whole, parser._joistPartial.byteLength * 2);
  if (total !== -1 && capacity > total) capacity = total;
  const grown = Buffer.allocUnsafe(capacity);
  parser._joistPartial.copy(grown, 0, 0, parser._joistPartialLength);
  parser._joistPartial = grown;
}

/** Loads the `Parser`, `Field`, and `Writer` classes and package version from `pg`'s own `pg-protocol` copy. */
function resolvePgProtocol(): { Parser: any; Field: any; Writer: any; version: string } {
  // Resolve pg-protocol relative to pg, so that we patch the copy pg's Connections actually
  // use, even if the dependency tree has multiple pg-protocol installs
  const pgPath = runtimeRequire.resolve("pg");
  const parserPath = runtimeRequire.resolve("pg-protocol/dist/parser.js", { paths: [dirname(pgPath)] });
  const distDir = dirname(parserPath);
  // An absolute-path require bypasses the package's exports map, so this is always readable
  const { version } = runtimeRequire(join(distDir, "..", "package.json"));
  const { Field } = runtimeRequire(join(distDir, "messages.js"));
  const { Writer } = runtimeRequire(join(distDir, "buffer-writer.js"));
  return { Parser: runtimeRequire(parserPath).Parser, Field, Writer, version };
}

/**
 * Patches `pg-protocol`'s `Writer` string methods to skip `Buffer.byteLength` and keep short ASCII writes in JS.
 *
 * Restores the original methods if self-verification fails or throws, leaving the parser patch unaffected.
 */
function patchWriter(Writer: any): void {
  if (typeof Writer !== "function") return;
  const proto = Writer.prototype;
  const origAddCString = proto.addCString;
  const origAddString = proto.addString;
  const origAddInt32PrefixedString = proto.addInt32PrefixedString;
  if (
    typeof origAddCString !== "function" ||
    typeof origAddString !== "function" ||
    typeof origAddInt32PrefixedString !== "function"
  ) {
    return;
  }

  // Capture expected bytes from the stock Writer before mutating the prototype.
  const expected = buildWriterVerificationBytes(new Writer());
  let writerOk = false;

  proto.addCString = function addCString(string?: string) {
    if (!string) {
      this.ensure(1);
      this.buffer[this.offset++] = 0;
      return this;
    }
    const start: number = this.offset;
    const len = writeWriterString(this, string, 0, 1);
    this.buffer[start + len] = 0;
    this.offset = start + len + 1;
    return this;
  };

  proto.addString = function addString(string: string = "") {
    if (string.length === 0) return this;
    this.offset += writeWriterString(this, string, 0, 0);
    return this;
  };

  proto.addInt32PrefixedString = function addInt32PrefixedString(string: string) {
    const start: number = this.offset;
    // Postgres Bind prefixes are always 4 bytes, so write UTF-8 once and backfill the exact byte length.
    const len = writeWriterString(this, string, 4, 0);
    const buffer: Buffer = this.buffer;
    buffer[start] = (len >>> 24) & 0xff;
    buffer[start + 1] = (len >>> 16) & 0xff;
    buffer[start + 2] = (len >>> 8) & 0xff;
    buffer[start + 3] = len & 0xff;
    this.offset = start + 4 + len;
    return this;
  };

  try {
    writerOk = expected.equals(buildWriterVerificationBytes(new Writer()));
  } finally {
    if (!writerOk) {
      proto.addCString = origAddCString;
      proto.addString = origAddString;
      proto.addInt32PrefixedString = origAddInt32PrefixedString;
    }
  }
}

/**
 * Ensures capacity on `writer` and writes `string` as UTF-8 at `writer.offset + prefixBytes`, returning the byte length.
 *
 * Reserves `prefixBytes` ahead of the string and `suffixBytes` after it, without advancing `writer.offset`.
 */
function writeWriterString(writer: any, string: string, prefixBytes: number, suffixBytes: number): number {
  const strLen = string.length;
  if (strLen <= WRITER_ASCII_LOOP_MAX) {
    // Each UTF-16 code unit encodes to at most 3 UTF-8 bytes (a 2-unit surrogate pair encodes to 4 bytes).
    const maxBytes = strLen * 3;
    writer.ensure(prefixBytes + maxBytes + suffixBytes);
    const buffer: Buffer = writer.buffer;
    const textStart: number = writer.offset + prefixBytes;
    let p = textStart;
    for (let i = 0; i < strLen; i++) {
      const code = string.charCodeAt(i);
      if (code >= 0x80) return writeUtf8(buffer, string, textStart, maxBytes);
      buffer[p++] = code;
    }
    return strLen;
  }
  if (strLen <= WRITER_MAX_OPTIMISTIC_CHARS) {
    const maxBytes = strLen * 3;
    writer.ensure(prefixBytes + maxBytes + suffixBytes);
    return writeUtf8(writer.buffer, string, writer.offset + prefixBytes, maxBytes);
  }
  const len = Buffer.byteLength(string);
  writer.ensure(prefixBytes + len + suffixBytes);
  writeUtf8(writer.buffer, string, writer.offset + prefixBytes, len);
  return len;
}

/** Encodes `string` as UTF-8 into `buffer` at `offset` and returns the number of bytes written. */
function writeUtf8(buffer: Buffer, string: string, offset: number, maxBytes: number): number {
  return hasUtf8Write
    ? (buffer as any).utf8Write(string, offset, maxBytes)
    : buffer.write(string, offset, maxBytes, "utf-8");
}

/** Runs all three patched `Writer` methods across empty, ASCII, UTF-8, emoji, and buffer-growth inputs and returns the flushed bytes. */
function buildWriterVerificationBytes(writer: any): Buffer {
  writer
    .addCString()
    .addCString("")
    .addCString("id")
    .addCString("wörld")
    .addCString("joist_0_0123456789abcdef0123456789abcdef")
    .addString()
    .addString("abc")
    .addString("café 🚀")
    .addInt32PrefixedString("")
    .addInt32PrefixedString("short")
    .addInt32PrefixedString("wörld 🚀")
    .addInt32PrefixedString("x".repeat(400));
  return Buffer.from(writer.flush(66));
}

/** Round-trips a synthetic two-column RowDescription (ASCII binary + UTF-8 text) through a patched Parser. */
function verifyLazyRowDescription(Parser: any, Field: any): boolean {
  const col1 = Buffer.from("id\0", "utf8");
  const meta1 = Buffer.alloc(18);
  meta1.writeUInt32BE(16384, 0);
  meta1.writeInt16BE(1, 4);
  meta1.writeUInt32BE(23, 6);
  meta1.writeInt16BE(4, 10);
  meta1.writeInt32BE(-1, 12);
  meta1.writeInt16BE(1, 16); // binary
  const col2 = Buffer.from("wörld\0", "utf8");
  const meta2 = Buffer.alloc(18);
  meta2.writeUInt32BE(16384, 0);
  meta2.writeInt16BE(2, 4);
  meta2.writeUInt32BE(25, 6);
  meta2.writeInt16BE(-1, 10);
  meta2.writeInt32BE(-1, 12);
  meta2.writeInt16BE(0, 16); // text
  const payload = Buffer.concat([Buffer.from([0, 2]), col1, meta1, col2, meta2]);
  const frame = Buffer.concat([Buffer.from("T"), int32(payload.length + 4), payload]);
  let ok = false;
  new Parser().parse(frame, (msg: any) => {
    ok =
      msg.name === "rowDescription" &&
      msg.fieldCount === 2 &&
      msg.bytes !== undefined &&
      msg.offset === 5 &&
      msg.fields.length === 2 &&
      msg.fields[0] instanceof Field &&
      msg.fields[0].name === "id" &&
      msg.fields[0].dataTypeID === 23 &&
      msg.fields[0].format === "binary" &&
      msg.fields[1].name === "wörld" &&
      msg.fields[1].dataTypeID === 25 &&
      msg.fields[1].format === "text";
  });
  return ok;
}

/** Round-trips a synthetic two-cell DataRow (utf8 + NULL) through a fresh patched Parser. */
function verifyLazyDataRows(Parser: any): boolean {
  const cell = Buffer.from("wörld", "utf8");
  const payload = Buffer.concat([
    Buffer.from([0, 2]), // int16 fieldCount
    int32(cell.length),
    cell,
    int32(-1), // NULL cell
  ]);
  const frame = Buffer.concat([Buffer.from("D"), int32(payload.length + 4), payload]);
  let ok = false;
  new Parser().parse(frame, (msg: any) => {
    ok =
      msg.name === "dataRow" &&
      msg.fieldCount === 2 &&
      msg.bytes !== undefined &&
      typeof msg.offset === "number" &&
      msg.fields.length === 2 &&
      msg.fields[0] === "wörld" &&
      msg.fields[1] === null;
  });
  return ok;
}

/**
 * Verifies a straddling DataRow's bytes survive later parser reads.
 *
 * We retain the bytes of a row that straddles two chunks, drive a third read shaped to trigger the
 * stock parser's move-to-front compaction over them, and only then decode the row's cell. Under our
 * `parse` patch the straddler owns its buffer, so the cell decodes intact.
 */
function verifyImmutableBytes(Parser: any): boolean {
  const cellB = "b".repeat(85);
  const frameA = dataRowFrame("aaaa"); // 15 bytes, fully inside chunk1
  const frameB = dataRowFrame(cellB); // 96 bytes, straddles chunk1/chunk2
  const frameC = dataRowFrame("c".repeat(45)); // 56 bytes, straddles chunk2/chunk3
  const chunk1 = Buffer.concat([frameA, frameB.subarray(0, 50)]);
  const chunk2 = Buffer.concat([frameB.subarray(50), frameC.subarray(0, 30)]);
  const chunk3 = Buffer.from(frameC.subarray(30));
  const messages: LazyDataRowMessage[] = [];
  const parser = new Parser();
  function collect(msg: any): void {
    // Copy the message, because the parser reuses it for the next row, but share its bytes like `WireRowData` does
    messages.push(new LazyDataRowMessage(msg.length, msg.bytes, msg.offset));
  }
  parser.parse(chunk1, collect);
  parser.parse(chunk2, collect);
  parser.parse(chunk3, collect);
  try {
    return messages.length === 3 && messages[1].fields[0] === cellB;
  } catch {
    return false;
  }
}

/** Builds a complete one-cell DataRow frame (code + int32 length + payload) for `cell`. */
function dataRowFrame(cell: string): Buffer {
  const bytes = Buffer.from(cell, "utf8");
  const payload = Buffer.concat([Buffer.from([0, 1]), int32(bytes.length), bytes]);
  return Buffer.concat([Buffer.from("D"), int32(payload.length + 4), payload]);
}

/** Returns a 4-byte big-endian buffer for `value`. */
function int32(value: number): Buffer {
  const buffer = Buffer.alloc(4);
  buffer.writeInt32BE(value);
  return buffer;
}
