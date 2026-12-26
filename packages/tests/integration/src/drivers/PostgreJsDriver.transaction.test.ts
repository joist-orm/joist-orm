import type { Socket } from "node:net";

import { fail, newPgConnectionConfig, sql } from "joist-orm";
import { PostgreJsDriver } from "joist-orm/postgrejs";
import { Connection, DataTypeOIDs, GlobalTypeMap, Pool } from "postgrejs";
import { countWaits } from "src/drivers/countWaits";
import { Child, EntityManager, SmallPublisher, SmallPublisherGroup } from "src/entities";
import { insertChild, select, update } from "src/entities/inserts";
import { newEntityManager } from "src/testEm";

describe("PostgreJsDriver.transaction", () => {
  let pool: Pool;

  // Use a new pool for each test, because PostgreJS treats SQL differently the first time that a connection runs it
  beforeEach(() => {
    const { ssl, ...config } = newPgConnectionConfig();
    pool = new Pool({ ...config, ssl: ssl ? {} : undefined, requireSSL: !!ssl, max: 1 });
  });

  afterEach(async () => {
    await pool.close();
  });

  it("runs a script inside the transaction on a new connection", async () => {
    // Given a connection that hasn't run any SQL yet
    const driver = new PostgreJsDriver(pool);
    // When we insert a tag with PostgreJS's own `execute`, and then fail
    const result = driver.transaction(newEntityManager(), async (txn) => {
      await txn.execute("insert into tags (name, created_at, updated_at) values ('t1', now(), now())");
      throw new Error("callback failed");
    });
    await expect(result).rejects.toThrow("callback failed");
    // Then the tag isn't saved
    expect(await select("tags")).toEqual([]);
  });

  it("sends the whole transaction without waiting for replies when a flush has no new entities", async () => {
    // Given a child that we've renamed
    await insertChild({ name: "c1" });
    const em = newSingleConnectionEm();
    const child = await em.load(Child, "child:1");
    child.name = "c2";
    // And SQL to run when the transaction begins, whose values are simple enough that they always encode
    em.afterBeginSql(() => [sql`select set_config('joist.test', ${123}, true), ${null}::text, ${true}::boolean`]);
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

  it("ignores the rows that afterBeginSql returns", async () => {
    // Given a new child
    const em = newSingleConnectionEm();
    em.create(Child, { name: "c1" });
    // And a decoder that throws for numeric values
    const numeric = GlobalTypeMap.get(DataTypeOIDs.numeric)!;
    const decode = jest.spyOn(numeric, "decodeText").mockImplementation(() => fail("decoder failed"));
    const decodeBuffer = jest
      .spyOn(numeric, "decodeTextBuffer" as any)
      .mockImplementation(() => fail("decoder failed"));
    // And SQL that returns a numeric value, which nobody reads
    em.afterBeginSql(() => [sql`select 1.5::numeric`]);
    // When we flush
    await em.flush();
    decode.mockRestore();
    decodeBuffer.mockRestore();
    // Then the child is saved
    expect(await select("children")).toMatchObject([{ name: "c1" }]);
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
    // Given a connection that has already saved a child, because PostgreJS waits to prepare the SQL for new ids once
    const em = newSingleConnectionEm();
    em.create(Child, { name: "c1" });
    await em.flush();
    // And a new child
    em.create(Child, { name: "c2" });
    // When we flush
    const waits = await countWaits(await getSocket(), () => em.flush());
    // Then we waited for the new id, and for the COMMIT
    expect(waits).toBe(2);
  });

  it("saves nothing when afterBeginSql fails", async () => {
    // Given a child that we've renamed
    await insertChild({ name: "c1" });
    const em = newSingleConnectionEm();
    const child = await em.load(Child, "child:1");
    child.name = "c2";
    // And SQL with a value that can't be encoded, so PostgreJS never sends it
    em.afterBeginSql(() => [sql`select ${{ toJSON: () => failToEncode() }}::jsonb`]);
    // When we flush
    await expect(em.flush()).rejects.toThrow("cannot encode");
    // Then the child isn't renamed
    expect(await select("children")).toMatchObject([{ name: "c1" }]);
  });

  it("creates a child before its parent without a transaction", async () => {
    // Given a new publisher, and then a new publisher group for it
    const em = newSingleConnectionEm();
    const publisher = em.create(SmallPublisher, { name: "p1", city: "c1" });
    publisher.group.set(em.create(SmallPublisherGroup, { name: "pg1" }));
    // When we flush them without a transaction
    await em.flush({ transaction: false });
    // Then both are saved, because Postgres checks the foreign key after all of the writes
    expect(await select("publishers")).toMatchObject([{ name: "p1", group_id: 1 }]);
    expect(await select("publisher_groups")).toMatchObject([{ id: 1, name: "pg1" }]);
  });

  it("throws the original error, and still ends the transaction, when the first ROLLBACK fails", async () => {
    // Given a connection whose first ROLLBACK fails. The driver's ROLLBACK uses `queryCached`, and the one from
    // `client.close` uses `execute`, so that one still works.
    const client = await pool.acquire();
    const { _intlCon } = client as any;
    const queryCached = _intlCon.queryCached.bind(_intlCon);
    const spy = jest.spyOn(_intlCon, "queryCached").mockImplementation(async (...args: any[]) => {
      if (args[0] === "ROLLBACK") throw new Error("rollback failed");
      return queryCached(...args);
    });
    await client.close();
    // When a transaction fails
    const result = new PostgreJsDriver(pool).transaction(newEntityManager(), async () => {
      throw new Error("callback failed");
    });
    // Then we get the error that caused it
    await expect(result).rejects.toThrow("callback failed");
    spy.mockRestore();
    // And the transaction is over, because PostgreJS rolled it back when the driver closed the connection
    const next = await pool.acquire();
    expect(next.inTransaction).toBe(false);
    await next.close();
  });

  it("saves all or none of a flush's writes without a transaction", async () => {
    // Given a child that we've renamed
    await insertChild({ name: "c1" });
    const em = newSingleConnectionEm();
    const child = await em.load(Child, "child:1");
    child.name = "c1 renamed";
    // And another request has updated the child since we loaded it
    await update("children", { id: 1, updated_at: "2050-01-01" });
    // And a new child, whose insert is sent before the update
    em.create(Child, { name: "c2" });
    // When we flush them without a transaction
    await expect(em.flush({ transaction: false })).rejects.toThrow("Oplock failure for children rows 1");
    // Then the new child isn't saved either
    expect(await select("children")).toMatchObject([{ name: "c1" }]);
  });

  /** Runs `fn`, and returns a log of its statements and Postgres's replies, i.e. `["send BEGIN", "reply BEGIN"]`. */
  async function logStatements(fn: () => Promise<unknown>): Promise<string[]> {
    const log: string[] = [];
    const { query, pipeline } = Connection.prototype;
    /** Logs the `statements` that one `query` or `pipeline` call sends, and then their replies. */
    async function logCall<T>(statements: (string | { sql: string })[], call: () => Promise<T>): Promise<T> {
      const names = statements.map((statement) => {
        const text = typeof statement === "string" ? statement : statement.sql;
        return /BEGIN|set_config|nextval|INSERT|UPDATE|DELETE|COMMIT/.exec(text)?.[0] ?? text;
      });
      log.push(...names.map((name) => `send ${name}`));
      const result = await call();
      log.push(...names.map((name) => `reply ${name}`));
      return result;
    }
    const querySpy = jest.spyOn(Connection.prototype, "query").mockImplementation(function (this: Connection, ...args) {
      return logCall([args[0]], () => query.apply(this, args));
    });
    const pipelineSpy = jest.spyOn(Connection.prototype, "pipeline").mockImplementation(function (
      this: Connection,
      ...args
    ) {
      return logCall(args[0], () => pipeline.apply(this, args));
    });
    try {
      await fn();
    } finally {
      querySpy.mockRestore();
      pipelineSpy.mockRestore();
    }
    return log;
  }

  /** Returns the socket of the pool's only connection. */
  async function getSocket(): Promise<Socket> {
    const client = await pool.acquire();
    await client.close();
    return (client as any)._intlCon.socket._socket;
  }

  /** Creates an `EntityManager` that shares the single-connection `pool`. */
  function newSingleConnectionEm(): EntityManager {
    const ctx = { ...newEntityManager().ctx };
    const em = new EntityManager(ctx as any, { driver: new PostgreJsDriver(pool) as any });
    Object.assign(ctx, { em });
    return em;
  }
});

/** Throws, i.e. so that a driver can't convert a value to JSON. */
function failToEncode(): never {
  throw new Error("cannot encode");
}
