import { expect } from "@jest/globals";
import { Temporal } from "joist-orm";
import { createKnex } from "joist-orm/knex";
import { PostgresDriver, type PostgresDriverOpts } from "joist-orm/pg";
import { toMatchEntity } from "joist-test-utils";
import { newPgConnectionConfig } from "joist-utils";
import { Knex } from "knex";
import pg from "pg";
import { Context } from "src/context";
import { EntityManager } from "src/entities";

// Create a shared test context that tests can use and also we'll use to auto-flush the db between tests.
export let knex: Knex;
export let pool: pg.Pool;

export function newEntityManager(opts?: PostgresDriverOpts) {
  const ctx = { knex };
  const em = new EntityManager(
    ctx as any,
    new PostgresDriver(pool, {
      // Leave `lazyRows` undefined when unset so tests exercise the driver's default (`true`).
      lazyRows: process.env.JOIST_ROW_DATA === undefined ? undefined : process.env.JOIST_ROW_DATA === "1",
      ...opts,
    }),
  );
  Object.assign(ctx, { em });
  return em;
}

export let numberOfQueries = 0;
export let queries: string[] = [];

expect.extend({ toMatchEntity });

beforeAll(async () => {
  pool = new pg.Pool(newPgConnectionConfig());
  knex = createKnex(pool).on("query", (e: any) => {
    numberOfQueries++;
    queries.push(e.sql);
  });
});

beforeEach(async () => {
  await knex.select(knex.raw("flush_database()"));
  resetQueryCount();
});

afterAll(async () => {
  await pool.end();
});

export function resetQueryCount() {
  numberOfQueries = 0;
  queries = [];
}

type itWithCtxFn = (ctx: Context) => Promise<void>;
it.withCtx = (name: string, fnOrOpts: itWithCtxFn | ContextOpts, maybeFn?: itWithCtxFn) => {
  const fn: itWithCtxFn = typeof fnOrOpts === "function" ? fnOrOpts : maybeFn!;
  it(name, async () => fn({ em: newEntityManager(), knex }));
};

export function areTemporalsEqual(a: unknown, b: unknown) {
  if (a instanceof Temporal.ZonedDateTime && b instanceof Temporal.ZonedDateTime) return a.equals(b);
  if (a instanceof Temporal.PlainDateTime && b instanceof Temporal.PlainDateTime) return a.equals(b);
  if (a instanceof Temporal.PlainDate && b instanceof Temporal.PlainDate) return a.equals(b);
  return undefined;
}

expect.addEqualityTesters([areTemporalsEqual]);
