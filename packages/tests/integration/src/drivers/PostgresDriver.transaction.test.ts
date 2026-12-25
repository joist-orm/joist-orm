import { EntityManager, newPgConnectionConfig } from "joist-orm";
import { PostgresDriver } from "joist-orm/pg";
import pg from "pg";
import { Author, Tag } from "src/entities";
import { insertTag, select } from "src/entities/inserts";
import { newEntityManager } from "src/testEm";

describe("PostgresDriver.transaction", () => {
  let pool: pg.Pool;

  // Use a single connection, so any query that skips the open transaction waits forever for a second connection
  beforeAll(() => {
    pool = new pg.Pool({ ...newPgConnectionConfig(), max: 1 });
  });

  afterAll(async () => {
    await pool.end();
  });

  it("flushes new entities when the pool has a single connection", async () => {
    // Given a new tag. The flush assigns its id inside the transaction, because the tag has no reactive field that needs
    // the id earlier.
    const em = newSingleConnectionEm();
    em.create(Tag, { name: "t1" });
    // When we flush
    await em.flush();
    // Then the tag is saved
    expect(await select("tags")).toMatchObject([{ id: 1, name: "t1" }]);
  });

  it("assigns new ids within an open transaction when the pool has a single connection", async () => {
    // Given a new author
    const em = newSingleConnectionEm();
    const a1 = em.create(Author, { firstName: "a1" });
    // When we ask for its id while our transaction holds the only connection
    await em.transaction(() => em.assignNewIds());
    // Then the author has an id
    expect(a1.id).toBe("a:1");
  });

  it("runs a driver's first lazy find in a transaction when the pool has a single connection", async () => {
    // Given a tag
    await insertTag({ name: "t1" });
    // And a driver that hasn't loaded the database's types yet
    const em = newSingleConnectionEm(new PostgresDriver(pool, { lazyRows: true }));
    // When we find the tag while our transaction holds the only connection
    const tags = await em.transaction(() => em.find(Tag, { name: "t1" }));
    // Then we found it
    expect(tags).toMatchObject([{ name: "t1" }]);
  });

  it("runs a lazy find in a transaction while another find waits for the single connection", async () => {
    // Given a tag
    await insertTag({ name: "t1" });
    // And a driver that hasn't loaded the database's types yet
    const driver = new PostgresDriver(pool, { lazyRows: true });
    const em = newSingleConnectionEm(driver);
    let otherFind: Promise<Tag[]> | undefined;
    const tags = await em.transaction(async () => {
      // And another EntityManager's find is already waiting for the connection that our transaction holds
      otherFind = newSingleConnectionEm(driver).find(Tag, { name: "t1" });
      await new Promise((resolve) => setImmediate(resolve));
      // When we find the tag in our transaction
      return em.find(Tag, { name: "t1" });
    });
    // Then both finds return the tag
    expect(tags).toMatchObject([{ name: "t1" }]);
    expect(await otherFind).toMatchObject([{ name: "t1" }]);
  });

  /** Creates an `EntityManager` that shares the single-connection `pool`. */
  function newSingleConnectionEm(driver: PostgresDriver = new PostgresDriver(pool)): EntityManager {
    const ctx = { ...newEntityManager().ctx };
    const em = new EntityManager(ctx, { driver });
    // Point the context's `em` at our new `EntityManager`, because hooks read it, i.e. Author's `beforeFlush`
    Object.assign(ctx, { em });
    return em;
  }
});
