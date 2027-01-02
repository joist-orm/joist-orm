/** Above this character length, compute exact `Buffer.byteLength` before writing so large blobs don't over-allocate 3x. */
const WRITER_MAX_OPTIMISTIC_CHARS = 65_536;
/** At or below this character length, a pure-JS ASCII loop beats Node's native `utf8Write` crossing. */
const WRITER_ASCII_LOOP_MAX = 12;
const hasUtf8Write = typeof (Buffer.prototype as any).utf8Write === "function";

/**
 * Patches `pg-protocol`'s `Writer` string methods to skip `Buffer.byteLength` and keep short ASCII writes in JS.
 *
 * Restores the original methods if self-verification fails or throws, leaving the parser patch unaffected.
 */
export function patchPgWriter(Writer: any): boolean {
  if (typeof Writer !== "function") return false;
  const proto = Writer.prototype;
  const origAddCString = proto.addCString;
  const origAddString = proto.addString;
  const origAddInt32PrefixedString = proto.addInt32PrefixedString;
  if (
    typeof origAddCString !== "function" ||
    typeof origAddString !== "function" ||
    typeof origAddInt32PrefixedString !== "function"
  ) {
    return false;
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
  return writerOk;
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
