import { newPgConnectionConfig, table } from "joist-orm";
import { PostgresDriver } from "joist-orm/pg";
import pg from "pg";
import { EntityManager, Tag, newTag } from "src/entities";
import { insertTag, select } from "src/entities/inserts";
import { newEntityManager } from "src/testEm";

describe("PostgresDriver.preparedStatements", () => {
  let pool: pg.Pool;
  let driver: PostgresDriver;

  // Use one connection, because `pg_prepared_statements` only lists the current connection's statements
  beforeEach(() => {
    pool = new pg.Pool({ ...newPgConnectionConfig(), max: 1 });
    driver = new PostgresDriver(pool);
  });

  afterEach(async () => {
    await pool.end();
  });

  it.each([false, true])("prepares a common find once (lazyRows %p)", async (lazyRows) => {
    // Given a tag
    await insertTag({ name: "t1" });
    driver = new PostgresDriver(pool, { lazyRows });
    // When six EntityManagers find it
    for (let i = 0; i < 6; i++) {
      const tags = await newEm().find(Tag, { name: "t1" });
      // Then each find returns the tag
      expect(tags).toMatchObject([{ name: "t1" }]);
    }
    // And the connection prepared one statement
    expect(await preparedNames()).toHaveLength(1);
  });

  it("does not prepare a find until its fifth run", async () => {
    // Given a find that has run four times
    for (let i = 0; i < 4; i++) await newEm().find(Tag, { name: "t1" });
    // And the connection has no prepared statements
    expect(await preparedNames()).toHaveLength(0);
    // When we run it again
    await newEm().find(Tag, { name: "t1" });
    // Then the connection prepared it
    expect(await preparedNames()).toHaveLength(1);
  });

  it("prepares the SQL of repeated flushes once", async () => {
    // When six EntityManagers each insert and then update a tag
    for (const name of ["t1", "t2", "t3", "t4", "t5", "t6"]) {
      const em = newEm();
      const tag = newTag(em, { name });
      await em.flush();
      tag.name = `${name} updated`;
      await em.flush();
    }
    // Then the tags are saved
    const names = (await select("tags")).map((row) => row.name).sort();
    expect(names).toEqual(["t1 updated", "t2 updated", "t3 updated", "t4 updated", "t5 updated", "t6 updated"]);
    // And the connection prepared one INSERT and one UPDATE
    expect(await preparedNames()).toHaveLength(2);
  });

  it("does not prepare finds when the option is off", async () => {
    // Given a driver with `preparedStatements` off
    driver = new PostgresDriver(pool, { preparedStatements: false });
    // When we find tags often enough to prepare the find
    for (let i = 0; i < 5; i++) await newEm().find(Tag, { name: "t1" });
    // Then the connection has no prepared statements
    expect(await preparedNames()).toHaveLength(0);
  });

  it("uses the same name for the same SQL in every process", async () => {
    // Given one driver that prepares a find by name
    for (let i = 0; i < 5; i++) await newEm().find(Tag, { name: "t1" });
    const [name] = await preparedNames();
    // And another driver, like in another process, that prepares a different find first
    await pool.end();
    pool = new pg.Pool({ ...newPgConnectionConfig(), max: 1 });
    driver = new PostgresDriver(pool);
    for (let i = 0; i < 5; i++) await newEm().find(Tag, { id: "t:1" });
    const [otherName] = await preparedNames();
    // When it also prepares the find by name
    for (let i = 0; i < 5; i++) await newEm().find(Tag, { name: "t1" });
    // Then the find has the same name in both drivers
    expect(await preparedNames()).toEqual([name, otherName].sort());
    expect(name).not.toBe(otherName);
  });

  it("prepares common em.query and em.execute statements", async () => {
    // Given an EntityManager with prepared statements
    const em = newEm();
    // When we insert and then query a tag five times
    for (let i = 0; i < 5; i++) {
      await em.execute({ insert: table(Tag), values: [{ name: `t${i}` }] });
      const t = table(Tag);
      const rows = await em.query({ from: t, select: { name: t.name }, where: t.name.eq(`t${i}`) });
      // Then each query returns its own tag
      expect(rows).toEqual([{ name: `t${i}` }]);
    }
    // And the connection prepared one INSERT and one SELECT
    expect(await preparedNames()).toHaveLength(2);
  });

  it("can repeat SQL that has several statements", async () => {
    // Given SQL with two statements, which Postgres cannot prepare
    const em = newEm();
    // When we run it often enough to prepare it
    for (let i = 0; i < 5; i++) await em.driver.executeQuery(em, "SELECT 1; SELECT 2", []);
    // Then the connection has no prepared statements
    expect(await preparedNames()).toHaveLength(0);
  });

  it.each([false, true])("still finds entities after a migration adds a column (lazyRows %p)", async (lazyRows) => {
    // Given a connection has prepared a find
    driver = new PostgresDriver(pool, { lazyRows });
    await insertTag({ name: "t1" });
    for (let i = 0; i < 5; i++) await newEm().find(Tag, { name: "t1" });
    expect(await preparedNames()).toHaveLength(1);
    await withNewColumn(async () => {
      // When we run the find again after a migration
      const tags = await newEm().find(Tag, { name: "t1" });
      // Then it still finds the tag
      expect(tags).toMatchObject([{ name: "t1" }]);
    });
  });

  it.each([false, true])("still finds entities in a transaction after a migration (lazyRows %p)", async (lazyRows) => {
    // Given a connection has prepared a find
    driver = new PostgresDriver(pool, { lazyRows });
    await insertTag({ name: "t1" });
    for (let i = 0; i < 5; i++) await newEm().find(Tag, { name: "t1" });
    expect(await preparedNames()).toHaveLength(1);
    await withNewColumn(async () => {
      // When we run the find in a transaction after a migration
      const em = newEm();
      const tags = await em.transaction(() => em.find(Tag, { name: "t1" }));
      // Then it still finds the tag
      expect(tags).toMatchObject([{ name: "t1" }]);
    });
  });

  it("still flushes with its prepared statements after a migration adds a column", async () => {
    // Given a connection has prepared the INSERT and UPDATE for tags
    for (let i = 0; i < 5; i++) await insertAndUpdateTag("t1");
    const names = await preparedNames();
    expect(names).toHaveLength(2);
    await withNewColumn(async () => {
      // When we insert and update another tag after a migration
      await insertAndUpdateTag("t2");
      // Then the tag is saved
      expect(await select("tags")).toHaveLength(6);
      // And the connection still uses the same statements
      expect(await preparedNames()).toEqual(names);
    });
  });

  /** Creates an EntityManager that uses the test's current `driver`. */
  function newEm(): EntityManager {
    return new EntityManager(newEntityManager().ctx, { driver });
  }

  /** Inserts a tag and then updates it, with one flush for each. */
  async function insertAndUpdateTag(name: string): Promise<void> {
    const em = newEm();
    const tag = newTag(em, { name });
    await em.flush();
    tag.name = `${name} updated`;
    await em.flush();
  }

  /** Returns the names of the prepared statements on the pool's connection. */
  async function preparedNames(): Promise<string[]> {
    return (await pool.query("SELECT name FROM pg_prepared_statements ORDER BY name")).rows.map((row) => row.name);
  }

  /** Runs `fn` while the `tags` table has another column. */
  async function withNewColumn(fn: () => Promise<void>): Promise<void> {
    await pool.query("ALTER TABLE tags ADD COLUMN temp_column int");
    try {
      await fn();
    } finally {
      await pool.query("ALTER TABLE tags DROP COLUMN temp_column");
    }
  }
});
