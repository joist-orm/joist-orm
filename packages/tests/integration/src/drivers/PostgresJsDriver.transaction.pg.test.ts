import net, { type Socket } from "node:net";

import { fail, sql as joistSql, newPgConnectionConfig } from "joist-orm";
import { PostgresJsDriver } from "joist-orm/postgres.js";
import postgres, { type Sql } from "postgres";
import { countWaits } from "src/drivers/countWaits";
import { Child, EntityManager, SmallPublisher, SmallPublisherGroup, newAuthorStat } from "src/entities";
import { insertChild, select, update } from "src/entities/inserts";
import { newEntityManager } from "src/testEm";

describe("PostgresJsDriver.transaction", () => {
  let pgSql: Sql;
  let openSockets: Set<Socket>;

  // Create a fresh single-connection pool per test so prepared statements start clean and the `socket` hook
  // captures the connection's TCP socket.
  beforeEach(() => {
    openSockets = new Set();
    const { ssl, ...config } = newPgConnectionConfig();
    pgSql = postgres({
      ...config,
      ssl: ssl ? "require" : false,
      max: 1,
      onnotice: false,
      socket: (_options, host, port) =>
        new Promise((resolve, reject) => {
          const sock = net.connect({ host, port });
          sock.once("error", reject);
          sock.once("connect", () => {
            sock.off("error", reject);
            sock.setNoDelay(true);
            // Track all open sockets in a set so closing a short-lived `fetch_types` connection
            // cannot clear the pool's persistent connection socket.
            openSockets.add(sock);
            sock.once("close", () => openSockets.delete(sock));
            resolve(sock as unknown as postgres.SocketLike);
          });
        }),
    });
  });

  afterEach(async () => {
    await pgSql.end();
  });

  it("waits for one round trip when a flush has no new entities", async () => {
    // Given an open pool connection and a renamed child
    const socket = await getSocket();
    await insertChild({ name: "c1" });
    const em = newSingleConnectionEm();
    const child = await em.load(Child, "child:1");
    child.name = "c2";
    // And SQL to run when the transaction begins
    em.afterBeginSql(() => [joistSql`select set_config('joist.test', ${"1"}, true)`]);
    // When we flush
    const waits = await countWaits(socket, () => em.flush());
    // Then BEGIN, afterBeginSql, UPDATE, and COMMIT all ran in a single round trip
    expect(waits).toBe(1);
    expect(await select("children")).toMatchObject([{ id: 1, name: "c2" }]);
  });

  it("waits for two round trips when a flush has a new entity", async () => {
    // Given an open pool connection
    const socket = await getSocket();
    // And a new child
    const em = newSingleConnectionEm();
    em.create(Child, { name: "c1" });
    // When we flush
    const waits = await countWaits(socket, () => em.flush());
    // Then we waited once for the sequence id and once for the INSERT + COMMIT
    expect(waits).toBe(2);
    expect(await select("children")).toMatchObject([{ id: 1, name: "c1" }]);
  });

  it("ignores rows from afterBeginSql", async () => {
    // Given a pool whose custom parser throws for numeric values
    const { ssl, ...config } = newPgConnectionConfig();
    const throwingSql = postgres({
      ...config,
      ssl: ssl ? "require" : false,
      max: 1,
      onnotice: false,
      types: {
        numeric: {
          to: 1700,
          from: [1700],
          parse: () => fail("parser failed"),
        },
      },
    });
    const em = newSingleConnectionEm(new PostgresJsDriver(throwingSql));
    em.create(Child, { name: "c1" });
    // And an afterBeginSql query that returns an unread numeric value
    em.afterBeginSql(() => [joistSql`select 1.5::numeric`]);
    // When we flush
    await em.flush().finally(() => throwingSql.end());
    // Then the flush saves the child
    expect(await select("children")).toMatchObject([{ name: "c1" }]);
  });

  it("saves nothing when afterBeginSql fails to encode", async () => {
    // Given a renamed child
    await insertChild({ name: "c1" });
    const em = newSingleConnectionEm();
    const child = await em.load(Child, "child:1");
    child.name = "c2";
    // And SQL with a value whose `toJSON` throws
    em.afterBeginSql(() => [joistSql`select ${{ toJSON: () => failToEncode() }}::jsonb`]);
    // When we flush
    await expect(em.flush()).rejects.toThrow("cannot encode");
    // Then the child keeps its original name
    expect(await select("children")).toMatchObject([{ name: "c1" }]);
  });

  it("saves nothing when onQuery throws for one of the writes", async () => {
    // Given a driver whose `onQuery` throws for one table's INSERT
    function onQuery(query: string): void {
      if (query.includes("INSERT INTO author_stats")) throw new Error("onQuery failed");
    }
    const em = newSingleConnectionEm(new PostgresJsDriver(pgSql, { onQuery }));
    // And a new entity in that table, and another in a different table
    em.create(Child, { name: "c1" });
    newAuthorStat(em);
    // When we flush
    await expect(em.flush()).rejects.toThrow("onQuery failed");
    // Then the flush does not save the other entity
    expect(await select("children")).toEqual([]);
  });

  it("creates a child before its parent without a transaction", async () => {
    // Given a new publisher, and then a new publisher group for it
    const em = newSingleConnectionEm();
    const publisher = em.create(SmallPublisher, { name: "p1", city: "c1" });
    publisher.group.set(em.create(SmallPublisherGroup, { name: "pg1" }));
    // When we flush them without a transaction
    await em.flush({ transaction: false });
    // Then the flush saves both, because Postgres checks deferred foreign keys at the batch's trailing Sync
    expect(await select("publishers")).toMatchObject([{ name: "p1", group_id: 1 }]);
    expect(await select("publisher_groups")).toMatchObject([{ id: 1, name: "pg1" }]);
  });

  it("saves all or none of a flush's writes without a transaction", async () => {
    // Given a renamed child
    await insertChild({ name: "c1" });
    const em = newSingleConnectionEm();
    const child = await em.load(Child, "child:1");
    child.name = "c1 renamed";
    // And another request has updated the child since we loaded it
    await update("children", { id: 1, updated_at: "2050-01-01" });
    // And a new child (Joist sends inserts before updates)
    em.create(Child, { name: "c2" });
    // When we flush them without a transaction
    await expect(em.flush({ transaction: false })).rejects.toThrow("Oplock failure for children rows 1");
    // Then the flush does not save the new child either
    expect(await select("children")).toMatchObject([{ name: "c1" }]);
  });

  /** Opens the pool's single connection if needed and returns its underlying socket. */
  async function getSocket(): Promise<Socket> {
    if (openSockets.size === 0) await pgSql`select 1`;
    const [socket] = openSockets;
    if (!socket) fail("Expected an open postgres.js socket");
    return socket;
  }

  /** Creates an `EntityManager` using `driver`, defaulting to the single-connection `pgSql` pool. */
  function newSingleConnectionEm(driver: PostgresJsDriver = new PostgresJsDriver(pgSql)): EntityManager {
    const ctx = { ...newEntityManager().ctx };
    const em = new EntityManager(ctx, { driver: driver as any });
    // Point the context's `em` at our new `EntityManager`, because hooks read it, i.e. Author's `beforeFlush`
    Object.assign(ctx, { em });
    return em;
  }
});

/** Throws, i.e. so that a driver can't convert a value to JSON. */
function failToEncode(): never {
  throw new Error("cannot encode");
}
