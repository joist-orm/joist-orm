import type { Socket } from "node:net";

import { fail, newPgConnectionConfig, sql } from "joist-orm";
import { PostgresDriver } from "joist-orm/pg";
import pg from "pg";
import { countWaits } from "src/drivers/countWaits";
import {
  Author,
  Child,
  EntityManager,
  SmallPublisher,
  SmallPublisherGroup,
  Tag,
  User,
  newAuthorStat,
} from "src/entities";
import { insertAuthor, insertChild, insertComment, insertTag, insertUser, select, update } from "src/entities/inserts";
import { knex, newEntityManager } from "src/testEm";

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

  it.each([
    ["an option", { query_timeout: 5_000 }],
    ["a connection string", { connectionString: "postgres://localhost/joist?query_timeout=5000" }],
  ])("accepts a pool that sets query_timeout with %s", (_, config) => {
    // Given a pool that sets `query_timeout`
    const pool = new pg.Pool(config);
    // When we create a driver, then it supports the pool's `query_timeout`
    expect(() => new PostgresDriver(pool)).not.toThrow();
  });

  it("waits for the writes before COMMIT when the pool sets query_timeout", async () => {
    // Given a pool that sets `query_timeout`
    const queryTimeoutPool = new pg.Pool({ ...newPgConnectionConfig(), max: 1, query_timeout: 5_000 });
    try {
      // And a child that we've renamed
      await insertChild({ name: "c1" });
      const em = newSingleConnectionEm(new PostgresDriver(queryTimeoutPool));
      const child = await em.load(Child, "child:1");
      child.name = "c2";
      // When we flush
      const log = await logStatements(() => em.flush(), queryTimeoutPool);
      // Then we waited for the UPDATE before sending the COMMIT
      expect(log).toEqual(["send BEGIN", "send UPDATE", "reply BEGIN", "reply UPDATE", "send COMMIT", "reply COMMIT"]);
      // And then the child is saved
      expect(await select("children")).toMatchObject([{ name: "c2" }]);
    } finally {
      await queryTimeoutPool.end();
    }
  });

  it("does not save a write that times out with query_timeout", async () => {
    // Given a pool that sets `query_timeout`
    const queryTimeoutPool = new pg.Pool({ ...newPgConnectionConfig(), max: 1, query_timeout: 1_000 });
    // And a child that we've renamed
    await insertChild({ name: "c1" });
    const em = newSingleConnectionEm(new PostgresDriver(queryTimeoutPool));
    const child = await em.load(Child, "child:1");
    child.name = "c2";
    // And another transaction holds the child's row lock, so the UPDATE has to wait
    const locker = await pool.connect();
    let rolledBack = false;
    try {
      await locker.query("BEGIN");
      await locker.query("SELECT id FROM children WHERE id = 1 FOR UPDATE");
      // When we flush
      await expect(em.flush()).rejects.toThrow("Query read timeout");
      // Then the write wasn't saved
      await locker.query("ROLLBACK");
      rolledBack = true;
      expect(await select("children")).toMatchObject([{ name: "c1" }]);
    } finally {
      try {
        if (!rolledBack) await locker.query("ROLLBACK");
      } finally {
        locker.release();
        await queryTimeoutPool.end();
      }
    }
  });

  it("sends the whole transaction without waiting for replies when a flush has no new entities", async () => {
    // Given a child that we've renamed
    await insertChild({ name: "c1" });
    const em = newSingleConnectionEm();
    const child = await em.load(Child, "child:1");
    child.name = "c2";
    // And SQL to run when the transaction begins
    em.afterBeginSql(() => [sql`select set_config('joist.test', ${"1"}, true)`]);
    // When we flush
    const log = await logStatements(() => em.flush());
    // Then we sent every statement before the first reply
    expect(log).toEqual([
      "send BEGIN",
      "send set_config",
      "send UPDATE",
      "send COMMIT",
      "reply BEGIN",
      "reply set_config",
      "reply UPDATE",
      "reply COMMIT",
    ]);
  });

  it("only waits for the new ids before it sends an insert", async () => {
    // Given a new child
    const em = newSingleConnectionEm();
    em.create(Child, { name: "c1" });
    // When we flush
    const log = await logStatements(() => em.flush());
    // Then we sent the INSERT as soon as we had the child's id
    expect(log).toEqual([
      "send BEGIN",
      "send nextval",
      "reply BEGIN",
      "reply nextval",
      "send INSERT",
      "send COMMIT",
      "reply INSERT",
      "reply COMMIT",
    ]);
  });

  it("waits for one round trip when a flush has no new entities", async () => {
    // Given a child that we've renamed
    await insertChild({ name: "c1" });
    const em = newSingleConnectionEm();
    const child = await em.load(Child, "child:1");
    child.name = "c2";
    // And SQL to run when the transaction begins
    em.afterBeginSql(() => [sql`select set_config('joist.test', ${"1"}, true)`]);
    // When we flush
    const waits = await countWaits(await getSocket(), () => em.flush());
    // Then we only waited for the COMMIT
    expect(waits).toBe(1);
  });

  it("waits for two round trips when a flush has a new entity", async () => {
    // Given a new child
    const em = newSingleConnectionEm();
    em.create(Child, { name: "c1" });
    // When we flush
    const waits = await countWaits(await getSocket(), () => em.flush());
    // Then we waited for the new id, and for the COMMIT
    expect(waits).toBe(2);
  });

  it("saves nothing when onQuery throws for one of the writes", async () => {
    // Given a driver whose `onQuery` throws for one table's INSERT
    function onQuery(query: string): void {
      if (query.includes("INSERT INTO author_stats")) throw new Error("onQuery failed");
    }
    const em = newSingleConnectionEm(new PostgresDriver(pool, { onQuery }));
    // And a new entity in that table, and another in a different table
    em.create(Child, { name: "c1" });
    newAuthorStat(em);
    // When we flush
    await expect(em.flush()).rejects.toThrow("onQuery failed");
    // Then the other entity isn't saved
    expect(await select("children")).toEqual([]);
  });

  it("does not leave pending writes unhandled when onQuery throws on COMMIT", async () => {
    // Given a child we loaded and renamed, with an oplock conflict on its next UPDATE
    await insertChild({ name: "c1" });
    function onQuery(query: string) {
      if (query === "COMMIT;") throw new Error("onQuery failed");
    }
    const em = newSingleConnectionEm(new PostgresDriver(pool, { onQuery }));
    const child = await em.load(Child, "child:1");
    child.name = "c2";
    await update("children", { id: 1, updated_at: new Date("2050-01-01T00:00:00Z") });
    // And a spy on the pool's only connection, to see which SQL was submitted
    const queried: string[] = [];
    const client = await pool.connect();
    const query = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
    const spy = jest.spyOn(client, "query").mockImplementation((async (...args: unknown[]) => {
      const text = typeof args[0] === "string" ? args[0] : (args[0] as { text: string }).text;
      queried.push(text);
      return query(...args);
    }) as any);
    client.release();
    try {
      // When we flush, the COMMIT observer throws before the writes are submitted
      await expect(em.flush()).rejects.toThrow("onQuery failed");
    } finally {
      spy.mockRestore();
    }
    // Then the UPDATE wasn't submitted or left unhandled, and the child is unchanged
    expect(queried.filter((sql) => /UPDATE/.test(sql))).toEqual([]);
    expect(await select("children")).toMatchObject([{ name: "c1" }]);
  });

  it("ignores the rows that afterBeginSql returns", async () => {
    // Given a pool whose parser throws for numeric values
    const types = {
      getTypeParser(oid: number, format: any): any {
        if (oid === pg.types.builtins.NUMERIC) return () => fail("parser failed");
        return pg.types.getTypeParser(oid, format);
      },
    };
    const pool = new pg.Pool({ ...newPgConnectionConfig(), max: 1, types });
    const em = newSingleConnectionEm(new PostgresDriver(pool));
    em.create(Child, { name: "c1" });
    // And SQL that returns a numeric value, which nobody reads
    em.afterBeginSql(() => [sql`select 1.5::numeric`]);
    // When we flush
    await em.flush();
    await pool.end();
    // Then the child is saved
    expect(await select("children")).toMatchObject([{ name: "c1" }]);
  });

  it("sends every many-to-many delete before the COMMIT", async () => {
    // Given two users that like the same comment
    await insertAuthor({ first_name: "a1" });
    await insertUser({ name: "u1" });
    await insertUser({ name: "u2" });
    await insertComment({ text: "c1", parent_author_id: 1 });
    await knex("users_to_comments").insert([
      { liked_by_user_id: 1, comment_id: 1 },
      { liked_by_user_id: 2, comment_id: 1 },
    ]);
    const em = newSingleConnectionEm();
    const [u1, u2] = await em.loadAll(User, ["u:1", "u:2"]);
    const [c1] = await u1.likedComments.load();
    // And the first user unlikes it. We've loaded their likes, so we delete the row by its id.
    u1.likedComments.remove(c1);
    // And the second user unlikes it. We haven't loaded their likes, so we delete the row by its user and comment.
    u2.likedComments.remove(c1);
    // When we flush
    const log = await logStatements(() => em.flush());
    // Then we sent both deletes before the COMMIT
    expect(log.filter((line) => /^send (DELETE|COMMIT)$/.test(line))).toEqual([
      "send DELETE",
      "send DELETE",
      "send COMMIT",
    ]);
  });

  it("fails without a transaction when a child is created before its parent", async () => {
    // Given a new publisher, and then a new publisher group for it
    const em = newSingleConnectionEm();
    const publisher = em.create(SmallPublisher, { name: "p1", city: "c1" });
    publisher.group.set(em.create(SmallPublisherGroup, { name: "pg1" }));
    // When we flush them without a transaction
    const result = em.flush({ transaction: false });
    // Then Postgres rejects the publisher, because its group isn't saved yet
    await expect(result).rejects.toThrow("publishers_group_id_fkey");
  });

  it("keeps the new entities without a transaction when a later UPDATE fails", async () => {
    // Given an author that we loaded and renamed
    await insertAuthor({ first_name: "a1" });
    const em = newSingleConnectionEm();
    const author = await em.load(Author, "a:1");
    author.firstName = "a2";
    // And another request updated the author since then
    await update("authors", { id: 1, updated_at: new Date("2050-01-01T00:00:00Z") });
    // And a new tag
    em.create(Tag, { name: "t1" });
    // When we flush them without a transaction
    await expect(em.flush({ transaction: false })).rejects.toThrow("Oplock failure");
    // Then the tag is saved
    expect(await select("tags")).toMatchObject([{ name: "t1" }]);
  });

  /** Runs `fn`, and returns a log of its statements and Postgres's replies, i.e. `["send BEGIN", "reply BEGIN"]`. */
  async function logStatements(fn: () => Promise<unknown>, fromPool: pg.Pool = pool): Promise<string[]> {
    const log: string[] = [];
    const client = await fromPool.connect();
    const query = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
    const spy = jest.spyOn(client, "query").mockImplementation((async (...args: unknown[]) => {
      // Prepared statements pass an object, i.e. `{ name, text, values }`
      const text = typeof args[0] === "string" ? args[0] : (args[0] as { text: string }).text;
      const name = /BEGIN|set_config|nextval|INSERT|UPDATE|DELETE|COMMIT/.exec(text)?.[0] ?? text;
      log.push(`send ${name}`);
      const result = await query(...args);
      log.push(`reply ${name}`);
      return result;
    }) as any);
    // Release the client before we call `fn`. The pool only has one connection, so `fn` gets this same spied-on client.
    client.release();
    try {
      await fn();
    } finally {
      spy.mockRestore();
    }
    return log;
  }

  /** Returns the socket of the pool's only connection. */
  async function getSocket(): Promise<Socket> {
    const client = await pool.connect();
    client.release();
    return (client as any).connection.stream;
  }

  /** Creates an `EntityManager` that shares the single-connection `pool`. */
  function newSingleConnectionEm(driver: PostgresDriver = new PostgresDriver(pool)): EntityManager {
    const ctx = { ...newEntityManager().ctx };
    const em = new EntityManager(ctx, { driver });
    // Point the context's `em` at our new `EntityManager`, because hooks read it, i.e. Author's `beforeFlush`
    Object.assign(ctx, { em });
    return em;
  }
});
