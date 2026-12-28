import { Driver, JsonAggregatePreloader } from "joist-orm";
import { createKnex } from "joist-orm/knex";
import { PostgresDriver } from "joist-orm/pg";
import { PostgreJsDriver } from "joist-orm/postgrejs";
import { PostgresJsDriver } from "joist-orm/postgres.js";
import { newPgConnectionConfig } from "joist-utils";
import { Knex } from "knex";
import pg from "pg";
import { Pool } from "postgrejs";
import postgres, { type Sql } from "postgres";
import { recordQuery } from "src/testEm";

/**
 * Small abstraction to create a given driver for testing.
 *
 * Note this abstraction only exists for testing Joist itself; downstream applications
 * should not copy this approach / it should not be necessary, as they can rely on the
 * Joist factories directly.
 */
export interface TestDriver {
  driver: Driver;
  isInMemory: boolean;
  pool: pg.Pool;
  // Knex is kept for test helper methods (select, insert, etc.)
  knex: Knex;
  beforeEach(): Promise<void>;
  destroy(): Promise<void>;
  select(tableName: string): Promise<readonly any[]>;
  insert(tableName: string, row: Record<string, any>, subclassTable?: boolean): Promise<void>;
  update(tableName: string, row: Record<string, any>): Promise<void>;
  delete(tableName: string, id: number): Promise<void>;
  count(tableName: string): Promise<number>;
}

export class PostgresTestDriver implements TestDriver {
  public driver: Driver;
  public knex: Knex;
  public pool: pg.Pool;
  public isInMemory = false;
  readonly postgreJsPool: Pool | undefined;
  readonly postgresSql: Sql | undefined;

  constructor(isPreloadingEnabled: boolean) {
    // Fixture helpers and explicit pg-protocol tests keep their own pg connection.
    // All entity operations use the selected driver below.
    this.pool = new pg.Pool(newPgConnectionConfig());
    this.knex = createKnex(this.pool).on("query", (e: any) => recordQuery(e.sql));
    const preloadPlugin = isPreloadingEnabled ? new JsonAggregatePreloader() : undefined;
    const opts = {
      preloadPlugin,
      onQuery: (sql: string) => recordQuery(sql),
    };
    if (process.env.JOIST_DRIVER === "postgrejs") {
      const { ssl, ...config } = newPgConnectionConfig();
      this.postgreJsPool = new Pool({
        ...config,
        ssl: ssl ? {} : undefined,
        requireSSL: !!ssl,
        timezone: "UTC",
        asyncErrorHandling: false,
      });
      this.driver = new PostgreJsDriver(this.postgreJsPool, opts);
    } else if (process.env.JOIST_DRIVER === "postgres") {
      const { ssl, ...config } = newPgConnectionConfig();
      // Capture `performance.now` before tests run so postgres.js's internal timer calls don't advance mocked
      // clocks (i.e. in `EntityMetrics.test.ts`).
      const now = performance.now.bind(performance);
      this.postgresSql = postgres({
        ...config,
        ssl: ssl ? "require" : false,
        onnotice: false,
        timers: { setTimeout, clearTimeout, setImmediate, clearImmediate, now },
      } as any);
      this.driver = new PostgresJsDriver(this.postgresSql, opts);
    } else {
      this.driver = new PostgresDriver(this.pool, {
        ...opts,
        // Leave `lazyRows` undefined when unset so tests exercise the driver's default (`true`).
        // `JOIST_ROW_DATA=0` forces classic rows for the `test-classic` variant.
        lazyRows: process.env.JOIST_ROW_DATA === undefined ? undefined : process.env.JOIST_ROW_DATA === "1",
      });
    }
  }

  async beforeEach() {
    await this.knex.select(this.knex.raw("flush_database()"));
  }

  async destroy() {
    await this.pool.end();
    await this.postgreJsPool?.close();
    await this.postgresSql?.end();
  }

  select(tableName: string): Promise<readonly any[]> {
    return this.knex.select("*").from(tableName).orderBy("id");
  }

  async insert(tableName: string, row: Record<string, any>, subclassTable = false): Promise<void> {
    if (row.id && !subclassTable) {
      // Manually specifying ids can help test readability, but ensure the sequence is updated,
      // particularly if we're using the "only delete from touched sequences" flush_database.
      await this.knex.raw(`SELECT setval('${tableName}_id_seq', ${row.id}, true)`);
    }
    await this.knex.insert(row).into(tableName);
  }

  async update(tableName: string, row: Record<string, any>): Promise<void> {
    await this.knex(tableName).update(row).where({ id: row.id });
  }

  async delete(tableName: string, id: number): Promise<void> {
    await this.knex(tableName).where("id", id).del();
  }

  async count(tableName: string): Promise<number> {
    return (await this.knex.select("*").from(tableName)).length;
  }
}
