import { EntityManager, newPgConnectionConfig } from "joist-orm";
import { PostgreJsDriver } from "joist-orm/postgrejs";
import { BindParam, Numeric, Pool } from "postgrejs";
import { Author, Tag } from "src/entities";
import { insertAuthor } from "src/entities/inserts";
import { knex, newEntityManager } from "src/testEm";

describe("PostgreJsDriver", () => {
  let pool: Pool;

  beforeAll(() => {
    const { ssl, ...config } = newPgConnectionConfig();
    pool = new Pool({ ...config, ssl: ssl ? {} : undefined, requireSSL: !!ssl, timezone: "UTC" });
  });

  afterAll(async () => {
    await pool.close();
  });

  it("shares uncommitted native writes with ORM reads", async () => {
    // Given an author and a driver with its own native pool
    await insertAuthor({ first_name: "Before" });
    const driver = new PostgreJsDriver(pool);
    const em = new EntityManager({}, { driver });

    // When a native transaction query renames the author before an ORM load
    const name = await driver.transaction(em, async (txn) => {
      await txn.query("update authors set first_name = $1 where id = 1", { params: ["Native transaction"] });
      return (await em.load(Author, "a:1")).firstName;
    });

    // Then the ORM reads the uncommitted value on that same connection
    expect(name).toEqual("Native transaction");
  });

  it("rolls back native writes when the transaction callback fails", async () => {
    // Given an author and a native transaction
    await insertAuthor({ first_name: "Before" });
    const driver = new PostgreJsDriver(pool);
    const em = new EntityManager({}, { driver });
    const failure = new Error("abort rename");

    // When a rename is followed by an application failure
    await driver
      .transaction(em, async (txn) => {
        await txn.query("update authors set first_name = $1 where id = 1", { params: ["Rolled back"] });
        throw failure;
      })
      .catch((error) => {
        if (error !== failure) throw error;
      });

    // Then the committed author remains unchanged
    expect(await knex.select("first_name").from("authors")).toEqual([{ first_name: "Before" }]);
  });

  it("keeps an uncached rename ahead of a cached rename in one transaction", async () => {
    // Given an author and a transaction with the second rename already prepared
    await insertAuthor({ first_name: "Before" });
    const driver = new PostgreJsDriver(pool);
    const em = new EntityManager({}, { driver });
    const cached = "update authors set first_name = ? where id = 1 /* cached rename */";
    const name = await driver.transaction(em, async () => {
      await driver.executeQuery(em, cached, ["Warm"]);
      // When an uncached rename and the cached rename are submitted concurrently
      await Promise.all([
        driver.executeQuery(em, "update authors set first_name = ? where id = 1 /* cold rename */", ["First"]),
        driver.executeQuery(em, cached, ["Last"]),
      ]);
      return (await em.load(Author, "a:1")).firstName;
    });
    // Then the final name belongs to the last submitted rename
    expect(name).toEqual("Last");
  });

  it("persists only the selected bytes of an author's certificate", async () => {
    // Given a certificate backed by a larger byte array
    const bytes = new Uint8Array([42, 0, 128, 255, 43]).subarray(1, 4);
    const ctx = { ...newEntityManager().ctx };
    const em = new EntityManager(ctx, { driver: new PostgreJsDriver(pool) });
    Object.assign(ctx, { em });
    const author = em.create(Author, { firstName: "Certificate", certificate: bytes });
    // When the certificate is flushed and loaded through a new identity map
    await em.flush();
    const reloaded = await new EntityManager({}, { driver: new PostgreJsDriver(pool) }).load(Author, author.id);
    // Then bytes outside the certificate view were not persisted
    expect(Array.from(reloaded.certificate!)).toEqual([0, 128, 255]);
  });

  it("flushes new entities when the pool has a single connection", async () => {
    // Given a pool with one connection, so a query outside the flush's transaction waits forever for a connection
    const { ssl, ...config } = newPgConnectionConfig();
    const singlePool = new Pool({ ...config, ssl: ssl ? {} : undefined, requireSSL: !!ssl, timezone: "UTC", max: 1 });
    // And a new tag. The flush assigns its id inside the transaction, because the tag has no reactive field that needs
    // the id earlier.
    const ctx = { ...newEntityManager().ctx };
    const em = new EntityManager(ctx, { driver: new PostgreJsDriver(singlePool) });
    // Point the context's `em` at our new `EntityManager`, because hooks read it, i.e. Author's `beforeFlush`
    Object.assign(ctx, { em });
    em.create(Tag, { name: "t1" });
    // When we flush
    await em.flush().finally(() => singlePool.close());
    // Then the tag is saved
    expect(await knex.select("id", "name").from("tags")).toEqual([{ id: 1, name: "t1" }]);
  });

  it("accepts explicit bytea parameters without Buffer methods", async () => {
    // Given a typed byte view with a nonzero offset
    const bytes = new Uint8Array([42, 0, 128, 255, 43]).subarray(1, 4);
    const driver = new PostgreJsDriver(pool);
    const em = new EntityManager({}, { driver });
    // When an explicit bytea binding is sent through the public query boundary
    const result = await driver.executeQuery(em, "select encode(?::bytea, 'hex') as value", [new BindParam(17, bytes)]);
    // Then the binding preserves exactly the selected bytes
    expect(result.rows).toEqual([{ value: "0080ff" }]);
  });

  it("returns int8 values as strings and preserves native numeric values", async () => {
    // Given scalar int8 values, an int8 array, and exact decimals returned by PostgreJS
    const sql = `select 42::int8 as small, 9007199254740993::int8 as large,
      array[42, 9007199254740993]::int8[] as integers,
      12.340::numeric as decimal, 12345678901234567890.123456789::numeric as precise`;
    const driver = new PostgreJsDriver(pool);
    const em = new EntityManager({}, { driver });
    // When the query goes through Joist's driver boundary
    const result = await driver.executeQuery(em, sql, []);
    // Then int8 values match Joist's string DbId contract while numeric columns keep PostgreJS's values
    expect(result.rows).toEqual([
      {
        small: "42",
        large: "9007199254740993",
        integers: ["42", "9007199254740993"],
        decimal: 12.34,
        precise: new Numeric("12345678901234567890.123456789"),
      },
    ]);
  });

  it("returns int4 values as numbers and int8 values as strings in ORM find queries", async () => {
    // Given an author row and a parsed find query selecting an int4 id and an int8 expression
    await insertAuthor({ first_name: "a1" });
    const driver = new PostgreJsDriver(pool);
    const em = new EntityManager({}, { driver });
    const query = {
      selects: ["a.id", "42::int8 as big_id"],
      tables: [{ alias: "a", table: "authors", join: "primary" as const }],
      orderBys: [],
    };
    // When we run the query through both the eager and lazy find methods
    const [eagerRow] = await driver.executeFind(em, query, {});
    const lazyRows = await driver.executeFindRowData(em, query, {});
    // Then both methods return the int4 value as a number and the int8 value as a string
    expect(eagerRow).toEqual({ id: 1, big_id: "42" });
    expect(lazyRows.get(0, "id")).toBe(1);
    expect(lazyRows.get(0, "big_id")).toBe("42");
  });
});
