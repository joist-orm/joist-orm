import { getInstanceData } from "joist-orm";
import { PostgresDriver, getBinaryTypeParser, registerDatabaseBinaryParsers, setBinaryTypeParser } from "joist-orm/pg";
import pg from "pg";
import { Author } from "src/entities";
import { insertAuthor } from "src/entities/inserts";
import { newEntityManager } from "src/testEm";

// These are deliberately not part of joist-orm/pg's public API, so this focused test reaches
// into the build directly
import { ensureLazyDataRows } from "../../../orm/build/drivers/patchPgProtocol.cjs";
import { executeRowDataQuery, pgColumnDecoders } from "../../../orm/build/drivers/PostgresDriver.cjs";
import { WireRowData } from "../../../orm/build/drivers/WireRowData.cjs";

const connectionString = process.env.DATABASE_URL ?? "postgres://joist:local@localhost/joist";

/**
 * Focused tests for the lazy wire-row `RowData` (see JS-ROW-STORE-DESIGN.md), i.e. the
 * protocol/format/boundary behavior that the broad entity-level integration suite can't isolate.
 */
describe("WireRowData", () => {
  let pool: pg.Pool;

  beforeAll(() => {
    expect(ensureLazyDataRows()).toBe(true);
    pool = new pg.Pool({ connectionString, pipeline: true });
  });

  afterAll(async () => {
    await pool.end();
  });

  /** Runs `sql` through both the classic and lazy paths on the same pool. */
  async function classicAndLazy(sql: string, bindings: any[] = []): Promise<[any[], WireRowData]> {
    const classic = (await pool.query(sql, bindings)).rows;
    const client = await pool.connect();
    try {
      const lazy = await executeRowDataQuery(client, sql, bindings);
      return [classic, lazy as WireRowData];
    } finally {
      client.release();
    }
  }

  describe("type parity with classic rows", () => {
    it("decodes the scalar/json/array/temporal type zoo identically", async () => {
      const sql = `
        select
          1234 as int_col,
          9007199254740993::int8 as int8_col,
          12.34::numeric as numeric_col,
          2.5::float8 as float_col,
          true as bool_col,
          'plain' as text_col,
          '' as empty_col,
          'wörld 亜' as utf8_col,
          null::text as null_col,
          '{"a": ["b", 2]}'::jsonb as jsonb_col,
          array[1, 2, 3] as int_array_col,
          array['a', null, 'c']::text[] as text_array_col,
          '2020-01-02'::date as date_col,
          '2020-01-02T03:04:05.678Z'::timestamptz as tstz_col,
          '\\xdeadbeef'::bytea as bytea_col,
          'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'::uuid as uuid_col
      `;
      const [classic, lazy] = await classicAndLazy(sql);
      expect(lazy.rowCount).toBe(1);
      expect(lazy.toRows()).toEqual(classic);
      // And per-cell gets match the row-materialized values
      for (const key of Object.keys(classic[0])) {
        expect(lazy.get(0, key)).toEqual(classic[0][key]);
      }
    });

    it("uses joist's binary registry, not pg.types/TypeOverrides", async () => {
      // pg.types/pool TypeOverrides govern classic *text* results only; binary lazy results
      // decode exclusively through joist's own registry (see setBinaryTypeParser)
      const customPool = new pg.Pool({
        connectionString,
        pipeline: true,
        types: {
          getTypeParser: (oid: number, format?: any) =>
            oid === pg.types.builtins.INT4 ? (value: string) => `custom:${value}` : pg.types.getTypeParser(oid, format),
        } as any,
      });
      try {
        const classic = (await customPool.query("select 7::int4 as x")).rows[0].x;
        const client = await customPool.connect();
        try {
          const lazy = await executeRowDataQuery(client, "select 7::int4 as x", []);
          expect(classic).toBe("custom:7");
          expect(lazy.get(0, "x")).toBe(7);
        } finally {
          client.release();
        }
      } finally {
        await customPool.end();
      }
    });

    it("fails queries selecting oids with no registered binary parser", async () => {
      // Unknown binary layouts fail closed (before any rows arrive) instead of guessing
      const client = await pool.connect();
      try {
        await expect(executeRowDataQuery(client, "select 12.34::money as m", [])).rejects.toThrow(
          "no binary type parser registered for oid",
        );
        // The connection stays usable afterwards
        const lazy = await executeRowDataQuery(client, "select 2 as two", []);
        expect(lazy.get(0, "two")).toBe(2);
      } finally {
        client.release();
      }
    });

    it("auto-registers text-like domains via registerDatabaseBinaryParsers", async () => {
      await pool.query("drop domain if exists td_review cascade");
      await pool.query("create domain td_review as text");
      try {
        // The driver runs this automatically before its first lazy query; re-run it here since
        // the domain was created after that
        await registerDatabaseBinaryParsers(pool);
        const [classic, lazy] = await classicAndLazy("select 'x'::td_review as d, array['y', 'z']::td_review[] as ds");
        // For the domain-array column, classic pg-types has no parser and returns the raw
        // literal; the binary registry decodes a real array — a deliberate improvement
        expect(classic[0]).toEqual({ d: "x", ds: "{y,z}" });
        expect(lazy.toRow(0)).toEqual({ d: "x", ds: ["y", "z"] });
      } finally {
        await pool.query("drop domain td_review cascade");
      }
    });

    it("auto-registers pgvector's vector to decode as number[]s", async () => {
      await registerDatabaseBinaryParsers(pool);
      const [classic, lazy] = await classicAndLazy("select '[0.1,-2.5,3]'::vector as v");
      // Classic pg has no vector parser and returns the literal, which VectorSerde parses
      expect(classic[0]).toEqual({ v: "[0.1,-2.5,3]" });
      expect(lazy.toRow(0)).toEqual({ v: [0.1, -2.5, 3] });
    });

    it("decodes dynamic-oid arrays that classic pg leaves as raw literals", async () => {
      // pg-types has no parsers for tsvector[]/tstzrange[] (classic returns the `{...}` literal
      // string); the binary registry decodes real arrays of the same element values
      const [classic, lazy] = await classicAndLazy(`
        select
          array[to_tsvector('english', 'ab cd')] as tsvs,
          array[tstzrange('2020-01-02T03:04:05Z', '2020-01-03T00:00:00Z')] as ranges
      `);
      expect(typeof classic[0].tsvs).toBe("string");
      expect(typeof classic[0].ranges).toBe("string");
      expect(lazy.get(0, "tsvs")).toEqual(["'ab':1 'cd':2"]);
      expect(lazy.get(0, "ranges")).toEqual(['["2020-01-02 03:04:05+00","2020-01-03 00:00:00+00")']);
    });

    it("supports custom types via setBinaryTypeParser", async () => {
      // Users register binary parsers for their custom oids, i.e. interval's (µs, days, months)
      setBinaryTypeParser(1186, (chunk, start) => ({
        us: Number(chunk.readBigInt64BE(start)),
        days: chunk.readInt32BE(start + 8),
        months: chunk.readInt32BE(start + 12),
      }));
      const client = await pool.connect();
      try {
        const lazy = await executeRowDataQuery(client, "select '1 day 2 hours'::interval as i", []);
        expect(lazy.get(0, "i")).toEqual({ us: 2 * 3600 * 1_000_000, days: 1, months: 0 });
      } finally {
        client.release();
      }
    });

    it("decodes binary-format cells via the wire-bytes fast path", () => {
      // Given a binary integer result
      // Unit-level: an int4 cell with a default parser decodes readInt32BE, no strings involved
      const rowData = new WireRowData();
      rowData.setColumnDecoders(
        pgColumnDecoders([{ name: "x", dataTypeID: pg.types.builtins.INT4, format: "binary" }]),
      );
      rowData.addRow(dataRowPayload([Buffer.from([0, 0, 0, 7])]), 0, 4 + 4 + 2);
      // When the integer is accessed
      // Then its value is decoded directly from the wire bytes
      expect(rowData.get(0, "x")).toBe(7);
    });

    it("decodes binary values that classic pg's binary mode corrupts", async () => {
      // Cells with bytes >= 0x80 are destroyed by classic pg's utf8 round-trip (result.js
      // Buffer.from(string)); our binary path reads the exact wire bytes, so these must all
      // match the classic *text*-format values
      const sql = `
        select
          200::int4 as high_byte,
          (-1)::int4 as neg,
          (-32768)::int2 as neg2,
          9007199254740993::int8 as big,
          0.1::float4 as f4,
          '1.02424515e-36'::float4 as f4_nine_digits,
          '-0'::float4 as f4_neg_zero,
          -1.5::float8 as f8,
          'NaN'::numeric as nan,
          12.340::numeric as trailing_scale,
          0.0001::numeric as small_scale,
          '2020-01-02T03:04:05.678Z'::timestamptz as tstz,
          '2020-06-15T00:00:00Z'::timestamptz as tstz_whole,
          '2020-01-02T03:04:05.678901Z'::timestamptz as tstz_micros,
          '1969-06-01T12:30:45.5Z'::timestamptz as tstz_pre_epoch,
          '1955-11-05'::date as date_pre_epoch,
          '0080-02-29'::date as date_two_digit_year,
          'infinity'::date as date_inf,
          '-infinity'::date as date_neg_inf,
          '0001-01-01 BC'::date as date_bc,
          'infinity'::timestamptz as tstz_inf,
          '0001-01-01 00:00:00+00 BC'::timestamptz as tstz_bc,
          array[-1, null, 200]::int4[] as neg_array,
          to_tsvector('english', 'The Brand New Worlds') as tsv,
          $$a\\\\b qu'ote$$::tsvector as tsv_escapes,
          tstzrange('2020-01-02T03:04:05Z', '2020-01-03T00:00:00Z', '[)') as tsrange,
          tstzrange('2020-01-02T03:04:05Z', 'infinity', '[)') as tsrange_inf,
          '03:04:05.678'::time as time_col,
          array['03:04:05'::time, null] as time_array
      `;
      const [classic, lazy] = await classicAndLazy(sql);
      expect(lazy.toRow(0)).toEqual(classic[0]);
    });

    it("decodes empty, short, long, and multi-byte UTF-8 strings to match classic rows", async () => {
      // Given strings covering lengths 0..17 in ASCII plus multi-byte UTF-8 and emoji
      const sql = `
        select
          '' as len0,
          'a' as len1,
          'ab' as len2,
          'abcd' as len4,
          'abcdefgh' as len8,
          'abcdefghijkl' as len12,
          'abcdefghijklmnop' as len16,
          'abcdefghijklmnopq' as len17,
          'café' as accent_short,
          '🚀' as emoji,
          'héllo wörld 亜 🚀!' as utf8_long
      `;
      // When the query runs through classic and binary lazy paths
      const [classic, lazy] = await classicAndLazy(sql);
      // Then every string decodes identically to classic rows
      expect(lazy.toRow(0)).toEqual(classic[0]);
    });

    it("decodes extreme int8, timestamp, and multi-dimensional array values to match classic rows", async () => {
      // Given int8 values around 53-bit and 64-bit bounds, pre-1970 and year-2300 timestamps, and nested and empty arrays
      const sql = `
        select
          0::int8 as i_zero,
          (-1)::int8 as i_neg1,
          4294967296::int8 as i_pow32,
          (-4294967296)::int8 as i_neg_pow32,
          9007199254740991::int8 as i_max_safe,
          (-9007199254740991)::int8 as i_min_safe,
          9007199254740993::int8 as i_over_safe,
          (-9007199254740993)::int8 as i_under_safe,
          9223372036854775807::int8 as i_max_i64,
          (-9223372036854775808)::int8 as i_min_i64,
          '1969-12-31T23:59:59.999999Z'::timestamptz as ts_pre_epoch_999,
          '1969-12-31T23:59:59.000001Z'::timestamptz as ts_pre_epoch_001,
          '1970-01-01T00:00:00Z'::timestamptz as ts_epoch,
          '2300-01-01T00:00:00.123456Z'::timestamptz as ts_far_future,
          '1969-12-31 23:59:59.999999'::timestamp as local_pre_epoch,
          '2300-01-01 00:00:00.123456'::timestamp as local_far_future,
          array[[1, 2], [3, null]]::int4[][] as nested_array,
          array[]::text[] as empty_array
      `;
      // When we run the query through the classic and binary lazy paths
      const [classic, lazy] = await classicAndLazy(sql);
      // Then every value matches classic text parsing
      expect(lazy.toRow(0)).toEqual(classic[0]);
    });

    it("decodes repeated ASCII and non-ASCII Postgres enum values to match classic rows", async () => {
      // Given a temporary Postgres enum with both ASCII and non-ASCII labels
      await pool.query("drop type if exists wire_row_test_enum");
      await pool.query("create type wire_row_test_enum as enum ('DRAFT', 'PUBLISHED', 'café')");
      const client = await pool.connect();
      try {
        // And we register database binary parsers for that enum OID
        await registerDatabaseBinaryParsers(client);
        const sql = `
          select (array['DRAFT', 'PUBLISHED', 'café'])[1 + (i % 3)]::wire_row_test_enum as status
          from generate_series(1, 12) i
        `;
        // When we decode repeated rows through classic and binary lazy paths
        const classic = (await client.query(sql)).rows;
        const lazy = await executeRowDataQuery(client, sql, []);
        // Then every row matches classic decoding
        expect(lazy.toRows()).toEqual(classic);
      } finally {
        client.release();
        await pool.query("drop type if exists wire_row_test_enum");
      }
    });

    it("round-trips empty, short, long, and multi-byte string bindings intact", async () => {
      // Given bindings spanning empty, short ASCII, longer ASCII, multi-byte UTF-8, emoji, and strings over 64 KiB
      const bindings = ["", "a", "abcdefghijkl", "abcdefghijklm", "café wörld 🚀", "x".repeat(65_537)];
      const sql =
        "select $1::text as b0, $2::text as b1, $3::text as b2, $4::text as b3, $5::text as b4, $6::text as b5";
      // When we send the bindings through classic and lazy queries
      const [classic, lazy] = await classicAndLazy(sql, bindings);
      // Then Postgres receives and returns every binding intact
      const expected = {
        b0: bindings[0],
        b1: bindings[1],
        b2: bindings[2],
        b3: bindings[3],
        b4: bindings[4],
        b5: bindings[5],
      };
      expect(classic[0]).toEqual(expected);
      expect(lazy.toRow(0)).toEqual(expected);
    });

    it("skips Describe when reusing a prepared binary query and invalidates cached layouts on setBinaryTypeParser", async () => {
      // Given a single connection that runs a named prepared query in binary mode
      const client = await pool.connect();
      const int4 = pg.types.builtins.INT4;
      const original = getBinaryTypeParser(int4)!;
      const describeSpy = jest.spyOn((client as any).connection, "describe");
      try {
        const sql = "select $1::int4 as n, 'ok'::text as label";
        const name = "wire_row_skip_describe_test";
        // When the prepared query runs twice on the same connection
        const first = await executeRowDataQuery(client, sql, [1], name);
        const second = await executeRowDataQuery(client, sql, [2], name);
        // Then the first run describes the statement, the second skips Describe, and both return the expected rows
        expect(first.toRow(0)).toEqual({ n: 1, label: "ok" });
        expect(second.toRow(0)).toEqual({ n: 2, label: "ok" });
        expect(describeSpy).toHaveBeenCalledTimes(1);
        // When we register a binary parser override for INT4 and run the query again
        setBinaryTypeParser(int4, (chunk, start) => chunk.readInt32BE(start) * 10);
        const third = await executeRowDataQuery(client, sql, [3], name);
        // Then the next run re-describes the statement and decodes with the new parser
        expect(third.toRow(0)).toEqual({ n: 30, label: "ok" });
        expect(describeSpy).toHaveBeenCalledTimes(2);
      } finally {
        describeSpy.mockRestore();
        setBinaryTypeParser(int4, original);
        client.release();
      }
    });
  });

  describe("boundaries and validation", () => {
    it("handles zero-row results with minimal retention", async () => {
      const [, lazy] = await classicAndLazy("select 1 as x where false");
      lazy.finalize();
      expect(lazy.rowCount).toBe(0);
      expect(lazy.payloadBytes).toBe(0);
      expect(lazy.memoryBytes).toBe(0);
    });

    it("retains roughly one response chunk for a one-row result after finalize", async () => {
      const [, lazy] = await classicAndLazy("select 'hello' as x");
      lazy.retain?.(0);
      lazy.finalize();
      expect(lazy.payloadBytes).toBeLessThan(64);
      // Adoption pins the response's whole socket chunk (protocol frames included) — small for
      // a small query — plus tiny index tables; nothing like the old fixed 256 KiB arena
      expect(lazy.memoryBytes).toBeLessThan(1024);
      expect(lazy.get(0, "x")).toBe("hello");
    });

    it("dedupes consecutive rows sharing an adopted chunk", () => {
      // Given rows sharing one response buffer
      const rowData = new WireRowData();
      rowData.setColumnDecoders(pgColumnDecoders([{ name: "x", dataTypeID: pg.types.builtins.TEXT }]));
      // Three rows inside one buffer (like one socket chunk), plus one from a second buffer
      const payloads = [textPayload("row0"), textPayload("row1"), textPayload("row2")];
      const shared = Buffer.concat(payloads);
      let offset = 0;
      for (const payload of payloads) {
        rowData.addRow(shared, offset, payload.length);
        offset += payload.length;
      }
      const other = textPayload("row3");
      // And a row arriving in a separate response buffer
      rowData.addRow(other, 0, other.length);
      // When the received rows are accessed
      // Then all four retain their original values
      expect(rowData.rowCount).toBe(4);
      expect(rowData.get(0, "x")).toBe("row0");
      expect(rowData.get(2, "x")).toBe("row2");
      expect(rowData.get(3, "x")).toBe("row3");
      // All retained -> trim only; the shared buffer is counted (pinned) once, not per row
      // When all four rows are retained after hydration
      for (let i = 0; i < 4; i++) rowData.retain?.(i);
      rowData.finalize();
      // Then the shared response buffer is counted once
      expect(rowData.memoryBytes).toBe(shared.length + other.length + 4 * 4 * 3);
      expect(rowData.get(1, "x")).toBe("row1");
    });

    it("reassembles rows larger than a socket read into their own buffer", async () => {
      // A ~200 KiB cell spans several 64 KiB socket chunks, exercising the patched parser's
      // partial-message growth; the row adopts the reassembled buffer
      const big = "x".repeat(200 * 1024);
      const [classic, lazy] = await classicAndLazy("select repeat('x', 200 * 1024) as x, 'tail' as y");
      expect(classic[0].x).toBe(big);
      expect(lazy.get(0, "x")).toBe(big);
      expect(lazy.get(0, "y")).toBe("tail");
      lazy.retain?.(0);
      lazy.finalize();
      expect(lazy.get(0, "x")).toBe(big);
    });

    it("compacts unretained rows away and errors on their later access", () => {
      // Given three result rows of which only the first and last are retained
      const rowData = new WireRowData();
      rowData.setColumnDecoders(pgColumnDecoders([{ name: "x", dataTypeID: pg.types.builtins.TEXT }]));
      addTextRow(rowData, "keep0");
      addTextRow(rowData, "drop1");
      addTextRow(rowData, "keep2");
      rowData.retain?.(0);
      rowData.retain?.(2);
      const before = rowData.payloadBytes;
      // When hydration completes
      rowData.finalize();
      // Then only retained rows remain readable and their payload is smaller
      expect(rowData.payloadBytes).toBeLessThan(before);
      expect(rowData.get(0, "x")).toBe("keep0");
      expect(rowData.get(2, "x")).toBe("keep2");
      expect(() => rowData.get(1, "x")).toThrow("compacted away");
    });

    it("skips compaction when dropped rows are under the 20% byte threshold", () => {
      // Given ten equal-sized rows with only one unretained row
      const rowData = new WireRowData();
      rowData.setColumnDecoders(pgColumnDecoders([{ name: "x", dataTypeID: pg.types.builtins.TEXT }]));
      // 10 equal rows, 1 dropped = 10% of payload bytes: not worth re-copying the other 9
      for (let i = 0; i < 10; i++) addTextRow(rowData, `row${i}`);
      for (let i = 0; i < 10; i++) {
        if (i !== 5) rowData.retain?.(i);
      }
      const before = rowData.payloadBytes;
      // When hydration completes
      rowData.finalize();
      // Then copying the retained rows is avoided and the payload remains readable
      expect(rowData.payloadBytes).toBe(before);
      // The unretained row keeps its bytes and simply remains readable-but-unused
      expect(rowData.get(5, "x")).toBe("row5");
      expect(rowData.get(9, "x")).toBe("row9");
    });

    it("reads cells correctly in any order through the adaptive scan cursor", () => {
      // Given two wide rows including a null column
      // 20 columns forces the cursor to allocate (ordinal >= 8 faults); read ascending with
      // gaps, then descending (from-start fallback), then re-read (values are never cached)
      const names = Array.from({ length: 20 }, (_, i) => `c${i}`);
      const rowData = new WireRowData();
      rowData.setColumnDecoders(pgColumnDecoders(names.map((name) => ({ name, dataTypeID: pg.types.builtins.TEXT }))));
      const cells = names.map((name, i) => (i === 10 ? null : Buffer.from(`v${i}`, "utf8")));
      const payload = dataRowPayload(cells);
      rowData.addRow(payload, 0, payload.length);
      rowData.addRow(payload, 0, payload.length);
      // When fields are accessed in ascending and descending order
      // Then every field retains its original value
      for (const i of [2, 9, 15, 19, 3, 12, 10, 0, 19]) {
        expect(rowData.get(0, `c${i}`)).toBe(i === 10 ? null : `v${i}`);
      }
      expect(rowData.get(1, "c19")).toBe("v19");
      // The cursor's row-relative offsets stay valid across compaction's payload rewrite
      // When only the second row is retained after hydration
      rowData.retain?.(1);
      rowData.finalize?.();
      // Then its fields remain readable after compaction
      expect(rowData.get(1, "c19")).toBe("v19");
      expect(rowData.get(1, "c4")).toBe("v4");
    });

    it("validates row indexes and malformed payloads", () => {
      // Given one valid row
      const rowData = new WireRowData();
      rowData.setColumnDecoders(pgColumnDecoders([{ name: "x", dataTypeID: pg.types.builtins.TEXT }]));
      addTextRow(rowData, "ok");
      // When absent rows and an unselected column are accessed
      // Then absent rows are rejected while the unselected column is undefined
      expect(() => rowData.get(1, "x")).toThrow("Invalid rowIndex");
      expect(() => rowData.get(-1, "x")).toThrow("Invalid rowIndex");
      expect(rowData.get(0, "not_selected")).toBe(undefined);
      // A truncated payload: claims a 100-byte cell but only carries 2 bytes
      // Given a second result with a truncated cell
      const bad = Buffer.alloc(2 + 4 + 2);
      bad.writeInt16BE(1, 0);
      bad.writeInt32BE(100, 2);
      const malformed = new WireRowData();
      malformed.setColumnDecoders(pgColumnDecoders([{ name: "x", dataTypeID: pg.types.builtins.TEXT }]));
      malformed.addRow(bad, 0, bad.length);
      // When the truncated cell is accessed
      // Then the invalid cell length is rejected
      expect(() => malformed.get(0, "x")).toThrow("Malformed cell length");
    });
  });

  describe("error handling", () => {
    it("rejects the query promise on SQL errors and leaves the connection reusable", async () => {
      const client = await pool.connect();
      try {
        await expect(executeRowDataQuery(client, "select * from does_not_exist", [])).rejects.toThrow("does_not_exist");
        // Same client keeps working, classic and lazy
        expect((await client.query("select 1 as one")).rows).toEqual([{ one: 1 }]);
        const lazy = await executeRowDataQuery(client, "select 2 as two", []);
        expect(lazy.get(0, "two")).toBe(2);
      } finally {
        client.release();
      }
    });

    it("rejects loudly when the connection's pg-protocol emits classic DataRows", async () => {
      // Simulate a connection whose pg-protocol is unpatched (i.e. a duplicate pg install) by
      // driving the query lifecycle with a classic decoded DataRow message (no `bytes`)
      let query: any;
      const fakeClient = { query: (q: any) => (query = q) };
      const promise = executeRowDataQuery(fakeClient as any, "select 1 as one", []);
      query.handleRowDescription({ fields: [{ name: "one", dataTypeID: 23, format: "text" }] });
      query.handleDataRow({ fields: ["1"] });
      query.handleReadyForQuery();
      await expect(promise).rejects.toThrow("emits classic DataRows");
    });

    it("defers parser errors to first access, not query await", async () => {
      // Lazy mode resolves the query and throws on field access (classic pg would have thrown
      // while awaiting); use a throwing binary parser, restored afterwards
      const int4 = pg.types.builtins.INT4;
      const original = getBinaryTypeParser(int4)!;
      setBinaryTypeParser(int4, () => {
        throw new Error("boom parser");
      });
      try {
        const client = await pool.connect();
        try {
          const lazy = await executeRowDataQuery(client, "select 7::int4 as x", []);
          expect(() => lazy.get(0, "x")).toThrow("boom parser");
        } finally {
          client.release();
        }
      } finally {
        setBinaryTypeParser(int4, original);
      }
    });
  });

  it("returns every row of a large result to both classic and lazy queries", async () => {
    // Given a result that is too large for one socket read
    const sql = "select i, 'row ' || i as name from generate_series(1, 20000) i";
    // When we run it as a classic query and as a lazy query
    const [classic, lazy] = await classicAndLazy(sql);
    // Then neither one repeats or skips a row, even though the parser reuses its row message
    const expected = Array.from({ length: 20_000 }, (_, i) => ({ i: i + 1, name: `row ${i + 1}` }));
    expect(classic).toEqual(expected);
    expect(lazy.toRows()).toEqual(expected);
  });

  it("toRow/toRows rematerialize consistently (values are not cached)", async () => {
    const [classic, lazy] = await classicAndLazy("select 1 as a, 'x' as b, null::text as c");
    expect(lazy.toRow(0)).toEqual(classic[0]);
    expect(lazy.toRow(0)).toEqual(lazy.toRow(0));
    expect(lazy.toRows()).toEqual(classic);
  });

  describe("adopted (zero-copy) rows", () => {
    it("retains message bytes by reference and compacts them into owned memory", async () => {
      // The patched parser guarantees message bytes are immutable, so WireRowData retains rows
      // as views instead of copying; drive the query lifecycle with parser-shaped messages
      let query: any;
      const fakeClient = { query: (q: any) => (query = q) };
      const promise = executeRowDataQuery(fakeClient as any, "select fake", [], undefined, false);
      query.handleRowDescription({ fields: [{ name: "x", dataTypeID: 25, format: "text" }] });
      // Two one-cell rows sharing one buffer, like two DataRows inside one socket chunk;
      // `length` is the frame's int32 value (payload + the int32 itself)
      const frame1 = nativeDataRowFrame("hello");
      const chunk = Buffer.concat([frame1, nativeDataRowFrame("world")]);
      query.handleDataRow({ name: "dataRow", bytes: chunk, offset: 5, length: frame1.length - 1 });
      query.handleDataRow({ name: "dataRow", bytes: chunk, offset: frame1.length + 5, length: frame1.length - 1 });
      query.handleReadyForQuery();
      const rowData = (await promise) as WireRowData;
      expect(rowData.rowCount).toBe(2);
      expect(rowData.get(0, "x")).toBe("hello");
      expect(rowData.get(1, "x")).toBe("world");
      // Zero-copy: rows are views over `chunk` (values are not cached), so mutations show through
      chunk[11] = "H".charCodeAt(0);
      expect(rowData.get(0, "x")).toBe("Hello");
      // Retaining only row 1 drops >20% of the payload bytes, so finalize compacts it into
      // owned memory: later source mutations no longer show, and dropped rows error
      rowData.retain?.(1);
      rowData.finalize?.();
      chunk[frame1.length + 11] = "W".charCodeAt(0);
      expect(rowData.get(1, "x")).toBe("world");
      expect(() => rowData.get(0, "x")).toThrow("compacted away");
    });
  });

  describe("entity loader lifecycle", () => {
    // These tests go through `em.load` and `em.find`, so skip them when `lazyRows` is off or on `PostgresJsDriver`
    // (which does not use `WireRowData`).
    const itLazy = process.env.JOIST_ROW_DATA !== "0" && process.env.JOIST_DRIVER !== "postgres" ? it : it.skip;

    it("enables lazyRows by default and allows opting out", () => {
      // Given a pg connection pool
      // When we construct a default PostgresDriver and one with lazyRows disabled
      const defaultDriver = new PostgresDriver(pool);
      const classicDriver = new PostgresDriver(pool, { lazyRows: false });
      // Then lazyRows is enabled by default and disabled when explicitly turned off
      expect(defaultDriver.lazyRows).toBe(true);
      expect(defaultDriver.executeFindRowData).toBeDefined();
      expect(classicDriver.lazyRows).toBe(false);
      expect(classicDriver.executeFindRowData).toBeUndefined();
    });

    itLazy("compacts unretained duplicate rows after em.find", async () => {
      // Given twenty authors, with half already loaded into the identity map
      for (let i = 1; i <= 20; i++) await insertAuthor({ first_name: `a${i}` });
      const em = newEntityManager();
      // Pre-load half the authors, so the later find sees their rows as already-loaded duplicates
      const preloaded = await em.loadAll(
        Author,
        Array.from({ length: 10 }, (_, i) => `a:${i + 1}`),
      );
      expect(getInstanceData(preloaded[0]).rowData).toBeInstanceOf(WireRowData);
      // When a find encounters those same authors alongside fresh entities
      const authors = await em.find(Author, {});
      // Then both lazy transports retain only the rows needed by the fresh entities
      expect(authors).toHaveLength(20);
      // The 10 fresh entities share the find's result; the pre-loaded 10 keep their em.load result
      const fresh = authors.filter((a) => Number(a.id.split(":")[1]) > 10);
      const wire = getInstanceData(fresh[0]).rowData as WireRowData;
      expect(wire).toBeInstanceOf(WireRowData);
      expect(wire).not.toBe(getInstanceData(preloaded[0]).rowData);
      expect(wire.rowCount).toBe(20);
      // With 10 of 20 rows unretained (>20% of payload bytes), finalize compacted the duplicates
      // away: dropped rows now error, while retained rows still lazily fault fields
      const freshIndexes = new Set(fresh.map((a) => getInstanceData(a).rowIndex));
      const dropped = Array.from({ length: 20 }, (_, i) => i).filter((i) => !freshIndexes.has(i));
      expect(dropped).toHaveLength(10);
      expect(() => wire.get(dropped[0], "first_name")).toThrow("compacted away");
      expect(fresh.map((a) => a.firstName).sort()).toEqual(Array.from({ length: 10 }, (_, i) => `a${i + 11}`).sort());
      expect(preloaded.map((a) => a.firstName).sort()).toEqual(
        Array.from({ length: 10 }, (_, i) => `a${i + 1}`).sort(),
      );
    });

    itLazy("keeps paginated find results lazy", async () => {
      // Given three authors ordered by name
      for (const name of ["a1", "a2", "a3"]) await insertAuthor({ first_name: name });
      const em = newEntityManager();
      // When finding the second author
      const authors = await em.find(Author, {}, { limit: 1, offset: 1, orderBy: { firstName: "ASC" } });
      // Then the page retains wire rows and can lazily read the selected author
      expect(getInstanceData(authors[0]).rowData).toBeInstanceOf(WireRowData);
      expect(authors).toMatchEntity([{ firstName: "a2" }]);
    });

    itLazy("returns shared authors in both pages and compacts duplicate rows", async () => {
      // Given three authors with overlapping age filters
      for (let i = 1; i <= 3; i++) await insertAuthor({ first_name: `a${i}`, age: i });
      const em = newEntityManager();
      // And the first author is already loaded
      const existing = await em.load(Author, "a:1");
      // When batching two overlapping pages
      const pages = await Promise.all([
        em.find(Author, { age: { gte: 1 } }, { limit: 2, orderBy: { firstName: "ASC" } }),
        em.find(Author, { age: { gte: 2 } }, { limit: 2, orderBy: { firstName: "ASC" } }),
      ]);
      // Then both pages retain their authors even when duplicate wire rows are compacted
      expect(pages[0]).toMatchEntity([existing, { firstName: "a2" }]);
      expect(pages[1]).toMatchEntity([pages[0][1], { firstName: "a3" }]);
      // And the newly-loaded author is backed by our WireRowData
      const wire = getInstanceData(pages[0][1]).rowData as WireRowData;
      expect(wire).toBeInstanceOf(WireRowData);
      expect(wire.rowCount).toBe(4);
      // But because a) already-loaded author was skipped by hydrate, and b) em.find called finalize
      // which saw >20% of bytes were not claimed by hydrate, then compaction was triggered,
      // which means the already-loaded-entities row 0 is gone from memory.
      expect(() => wire.get(0, "first_name")).toThrow("compacted away");
    });
  });
});

/** Builds a complete one-cell DataRow frame (code + int32 length + payload), i.e. a native message's `bytes`. */
function nativeDataRowFrame(cell: string): Buffer {
  const payload = dataRowPayload([Buffer.from(cell, "utf8")]);
  const header = Buffer.alloc(5);
  header[0] = "D".charCodeAt(0);
  header.writeInt32BE(payload.length + 4, 1);
  return Buffer.concat([header, payload]);
}

/** Adopts a one-text-cell DataRow payload into `rowData` (each call brings its own buffer/chunk). */
function addTextRow(rowData: WireRowData, text: string): void {
  const cell = Buffer.from(text, "utf8");
  rowData.addRow(dataRowPayload([cell]), 0, 2 + 4 + cell.length);
}

/** Builds a one-text-cell DataRow payload buffer. */
function textPayload(text: string): Buffer {
  return dataRowPayload([Buffer.from(text, "utf8")]);
}

/** Builds a DataRow payload (int16 fieldCount + length-prefixed cells; null = SQL NULL). */
function dataRowPayload(cells: Array<Buffer | null>): Buffer<ArrayBuffer> {
  const parts: Buffer[] = [Buffer.alloc(2)];
  parts[0].writeInt16BE(cells.length, 0);
  for (const cell of cells) {
    const len = Buffer.alloc(4);
    len.writeInt32BE(cell === null ? -1 : cell.length, 0);
    parts.push(len);
    if (cell !== null) parts.push(cell);
  }
  return Buffer.concat(parts) as Buffer<ArrayBuffer>;
}
