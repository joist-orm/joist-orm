import { EntityManager, newPgConnectionConfig, table } from "joist-orm";
import { PostgresJsDriver } from "joist-orm/postgres.js";
import postgres, { type Sql } from "postgres";
import { Author, Tag, newTag } from "src/entities";
import { insertAuthor, insertTag, select } from "src/entities/inserts";
import { knex, newEntityManager } from "src/testEm";

describe("PostgresJsDriver", () => {
  let sql: Sql;

  beforeAll(() => {
    sql = newPostgres();
  });

  afterAll(async () => {
    await sql.end();
  });

  it("shares uncommitted native writes with ORM reads", async () => {
    // Given an author and a driver backed by a postgres.js pool
    await insertAuthor({ first_name: "Before" });
    const driver = new PostgresJsDriver(sql);
    const em = new EntityManager({}, { driver });
    // When a native transaction query renames the author before an ORM load
    const name = await driver.transaction(em, async (txn) => {
      await txn`update authors set first_name = ${"Native transaction"} where id = 1`;
      return (await em.load(Author, "a:1")).firstName;
    });
    // Then the ORM reads the uncommitted value on that same connection
    expect(name).toEqual("Native transaction");
  });

  it("rolls back native writes when the transaction callback fails", async () => {
    // Given an author and a native transaction
    await insertAuthor({ first_name: "Before" });
    const driver = new PostgresJsDriver(sql);
    const em = new EntityManager({}, { driver });
    const failure = new Error("abort rename");
    // When the callback renames the author and then throws
    await driver
      .transaction(em, async (txn) => {
        await txn`update authors set first_name = ${"Rolled back"} where id = 1`;
        throw failure;
      })
      .catch((error) => {
        if (error !== failure) throw error;
      });
    // Then the committed author remains unchanged
    expect(await knex.select("first_name").from("authors")).toEqual([{ first_name: "Before" }]);
  });

  it("runs concurrent writes in call order inside one transaction", async () => {
    // Given an author and an open transaction that already ran the second rename once
    await insertAuthor({ first_name: "Before" });
    const driver = new PostgresJsDriver(sql);
    const em = new EntityManager({}, { driver });
    const secondRename = "update authors set first_name = ? where id = 1 /* second rename */";
    const name = await driver.transaction(em, async () => {
      await driver.executeQuery(em, secondRename, ["Warm"]);
      // When we send two concurrent renames on that transaction
      await Promise.all([
        driver.executeQuery(em, "update authors set first_name = ? where id = 1 /* first rename */", ["First"]),
        driver.executeQuery(em, secondRename, ["Last"]),
      ]);
      return (await em.load(Author, "a:1")).firstName;
    });
    // Then the second rename wins and sets the author's final name
    expect(name).toEqual("Last");
  });

  it("persists only the view's slice when a certificate is a subarray", async () => {
    // Given a certificate backed by a larger byte array
    const bytes = new Uint8Array([42, 0, 128, 255, 43]).subarray(1, 4);
    const ctx = { ...newEntityManager().ctx };
    const em = new EntityManager(ctx, { driver: new PostgresJsDriver(sql) });
    Object.assign(ctx, { em });
    const author = em.create(Author, { firstName: "Certificate", certificate: bytes });
    // When we flush the author and reload it in a new EntityManager
    await em.flush();
    const reloaded = await new EntityManager({}, { driver: new PostgresJsDriver(sql) }).load(Author, author.id);
    // Then the reloaded certificate contains only the view's bytes
    expect(Array.from(reloaded.certificate!)).toEqual([0, 128, 255]);
  });

  it("flushes new entities when the pool has a single connection", async () => {
    // Given a pool with one connection, so a query outside the flush's transaction waits forever for a connection
    const singleSql = newPostgres({ max: 1 });
    // And a new tag that needs an id inside the transaction
    const ctx = { ...newEntityManager().ctx };
    const em = new EntityManager(ctx, { driver: new PostgresJsDriver(singleSql) });
    Object.assign(ctx, { em });
    em.create(Tag, { name: "t1" });
    // When we flush
    await em.flush().finally(() => singleSql.end());
    // Then the flush saves the tag
    expect(await knex.select("id", "name").from("tags")).toEqual([{ id: 1, name: "t1" }]);
  });

  it("passes explicit sql.typed bytea subarrays through executeQuery", async () => {
    // Given a Uint8Array subarray with a nonzero offset
    const bytes = new Uint8Array([42, 0, 128, 255, 43]).subarray(1, 4);
    const driver = new PostgresJsDriver(sql);
    const em = new EntityManager({}, { driver });
    // When we send it as an explicit sql.typed bytea parameter through executeQuery
    const result = await driver.executeQuery(em, "select encode(?::bytea, 'hex') as value", [sql.typed(bytes, 17)]);
    // Then the binding preserves exactly the selected bytes
    expect(result.rows).toEqual([{ value: "0080ff" }]);
  });

  it("returns int8 values as strings even when the pool enables BigInt", async () => {
    // Given a pool configured to parse int8 columns as BigInt
    const bigIntSql = newPostgres({ types: { bigint: postgres.BigInt } });
    const query = `select 42::int8 as small, 9007199254740993::int8 as large,
      array[42, 9007199254740993]::int8[] as integers,
      array[array[1, 2], array[3, 4]]::int8[][] as matrix,
      12.340::numeric as decimal, 42::int4 as int_id`;
    const driver = new PostgresJsDriver(bigIntSql);
    const em = new EntityManager({}, { driver });
    // When we query int8 scalars, int8 arrays, numeric, and int4 through executeQuery
    const result = await driver.executeQuery(em, query, []).finally(() => bigIntSql.end());
    // Then int8 values still match Joist's string DbId contract and int4 stays a number
    expect(result.rows).toEqual([
      {
        small: "42",
        large: "9007199254740993",
        integers: ["42", "9007199254740993"],
        matrix: [
          ["1", "2"],
          ["3", "4"],
        ],
        decimal: "12.340",
        int_id: 42,
      },
    ]);
  });

  it("ignores a pool's camelCase column transform", async () => {
    // Given an author and a pool configured with postgres.js's camelCase transform
    await insertAuthor({ first_name: "Camel" });
    const camelSql = newPostgres({ transform: postgres.camel });
    const driver = new PostgresJsDriver(camelSql);
    const em = new EntityManager({}, { driver });
    // When Joist loads the author through that pool
    const author = await em.load(Author, "a:1").finally(() => camelSql.end());
    // Then Joist receives the raw snake_case columns and hydrates the entity
    expect(author.firstName).toBe("Camel");
  });

  it("rejects a pool that sets query_timeout", async () => {
    // Given a pool configured with postgres.js's client-side `query_timeout`
    const timeoutSql = newPostgres({ query_timeout: 5 });
    try {
      // When we create a driver, then it rejects `query_timeout` and suggests `statement_timeout`
      expect(() => new PostgresJsDriver(timeoutSql)).toThrow("Use `statement_timeout` instead");
    } finally {
      await timeoutSql.end();
    }
  });

  it("returns command counts for mutations and null counts for DDL", async () => {
    // Given two tags in the database
    await insertTag({ name: "t1" });
    await insertTag({ name: "t2" });
    const driver = new PostgresJsDriver(sql);
    const em = new EntityManager({}, { driver });
    // When we run an UPDATE without RETURNING and a DDL command
    const updated = await driver.executeQuery(em, "UPDATE tags SET name = ? WHERE name = ?", ["t1b", "t1"]);
    const ddl = await driver.executeQuery(em, "SET CONSTRAINTS ALL DEFERRED", []);
    // Then the UPDATE reports its affected row count and DDL reports a null count
    expect(updated).toEqual({ rowCount: 1, rows: [] });
    expect(ddl).toEqual({ rowCount: null, rows: [] });
  });

  it("returns the last result for multi-statement SQL without bindings", async () => {
    // Given a multi-statement SQL string (Postgres cannot prepare multiple statements)
    const driver = new PostgresJsDriver(sql);
    const em = new EntityManager({}, { driver });
    // When we run it through executeQuery
    const result = await driver.executeQuery(em, "SELECT 1 AS a; SELECT 2 AS b", []);
    // Then it returns the last statement's result
    expect(result).toEqual({ rowCount: 1, rows: [{ b: 2 }] });
  });

  it("prepares queries and recovers after a migration adds a column", async () => {
    // Given a single-connection pool that has prepared a find and a flush
    const singleSql = newPostgres({ max: 1 });
    const driver = new PostgresJsDriver(singleSql);
    await insertTag({ name: "t1" });
    try {
      const em = new EntityManager(newEntityManager().ctx, { driver });
      const t = table(Tag);
      await em.find(Tag, { name: "t1" });
      await em.query({ from: t, select: { name: t.name }, where: t.name.eq("t1") });
      const tag = newTag(em, { name: "t2" });
      await em.flush();
      tag.name = "t2 updated";
      await em.flush();
      const prepared = await singleSql`SELECT name FROM pg_prepared_statements`;
      expect(prepared.length).toBeGreaterThan(0);

      // When a migration adds a column to the tags table
      await singleSql`ALTER TABLE tags ADD COLUMN temp_column int`;
      try {
        const afterOutside = await new EntityManager(newEntityManager().ctx, { driver }).find(Tag, { name: "t1" });
        const txnEm = new EntityManager(newEntityManager().ctx, { driver });
        const afterInTxn = await txnEm.transaction(() => txnEm.find(Tag, { name: "t1" }));
        // Then finds still succeed both outside and inside a transaction
        expect(afterOutside).toMatchObject([{ name: "t1" }]);
        expect(afterInTxn).toMatchObject([{ name: "t1" }]);
      } finally {
        await singleSql`ALTER TABLE tags DROP COLUMN temp_column`;
      }
      expect(await select("tags")).toHaveLength(2);
    } finally {
      await singleSql.end();
    }
  });

  it("does not prepare queries when the pool disables prepare", async () => {
    // Given a single-connection pool with `prepare: false` (i.e. for PgBouncer transaction pooling)
    const noPrepareSql = newPostgres({ max: 1, prepare: false });
    const driver = new PostgresJsDriver(noPrepareSql);
    await insertTag({ name: "t1" });
    try {
      const em = new EntityManager(newEntityManager().ctx, { driver });
      // When we run a find with and without bindings
      await em.find(Tag, {});
      await em.find(Tag, { name: "t1" });
      // Then the connection has no prepared statements
      const prepared = await noPrepareSql`SELECT name FROM pg_prepared_statements`;
      expect(prepared).toHaveLength(0);
    } finally {
      await noPrepareSql.end();
    }
  });
});

/** Creates a postgres.js pool pointing at the test database. */
function newPostgres(opts?: postgres.Options<any>): Sql<any> {
  const { ssl, ...config } = newPgConnectionConfig();
  return postgres({
    ...config,
    ssl: ssl ? "require" : false,
    onnotice: false,
    ...opts,
  });
}
