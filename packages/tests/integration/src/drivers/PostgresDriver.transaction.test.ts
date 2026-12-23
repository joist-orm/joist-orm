import { EntityManager, newPgConnectionConfig } from "joist-orm";
import { PostgresDriver } from "joist-orm/pg";
import pg from "pg";
import { Author, Tag } from "src/entities";
import { select } from "src/entities/inserts";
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

  /** Creates an `EntityManager` that shares the single-connection `pool`. */
  function newSingleConnectionEm(): EntityManager {
    const ctx = { ...newEntityManager().ctx };
    const em = new EntityManager(ctx, { driver: new PostgresDriver(pool) });
    // Point the context's `em` at our new `EntityManager`, because hooks read it, i.e. Author's `beforeFlush`
    Object.assign(ctx, { em });
    return em;
  }
});
