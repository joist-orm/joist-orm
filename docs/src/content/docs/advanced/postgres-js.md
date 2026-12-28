---
title: postgres.js
description: Using postgres.js instead of node-pg
---

Joist supports [postgres.js](https://github.com/porsager/postgres) (`postgres` v4) as an alternative to `node-pg`.

Using `postgres.js` involves swapping in `PostgresJsDriver` when booting up your application, and everything else stays the same—no changes to entities or application code.

## Setup

Install `postgres@^4.3.0`, then pass its driver to your `EntityManager`:

```typescript
import { PostgresJsDriver } from "joist-orm/postgres.js";
import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL);
const driver = new PostgresJsDriver(sql);

// Reuse the sql pool and driver; create an EntityManager per request.
const em = new EntityManager(ctx, driver);

// On application shutdown:
await sql.end();
```

## Driver Behavior

- **Transactions:** `em.transaction` reserves a dedicated connection (`ReservedSql`) and passes it to your callback, so you can run raw queries directly with tagged templates (`` await txn`select 1` ``) or `txn.unsafe(...)`.
- **Pipelining:** `em.flush` pipelines `BEGIN`, `afterBeginSql`, writes, and early `COMMIT` on the reserved connection, matching `PostgresDriver`'s round-trip count (1 RTT for updates/deletes, 2 RTTs when assigning new sequence IDs).
- **Prepared Statements:** Enabled by default for reads and flush writes (disabled inside transactions for `SELECT *` safety across migrations). Pass `{ preparedStatements: false }` to `PostgresJsDriver`, or `{ prepare: false }` to `postgres(...)` (i.e. for PgBouncer transaction pooling), to turn them off. See [Prepared Statements](/getting-started/configuration/#prepared-statements).
- **Pool Transforms & Types:** Joist disables pool transforms (i.e. `transform: postgres.camel`) and preserves `int8` as strings on its own queries, so you can safely keep custom transforms or `postgres.BigInt` on the pool for non-Joist queries.
- **Timeouts:** Like `PostgresDriver`, `PostgresJsDriver` rejects postgres.js's client-side `query_timeout` because a flush that times out could still commit. Set Postgres's server-side `statement_timeout` instead. See [Timeouts and Lost Connections](/features/entity-manager/#timeouts-and-lost-connections).
- **Row Decoding:** Unlike `PostgresDriver` and [`PostgreJsDriver`](/advanced/postgrejs/), `PostgresJsDriver` does not use lazy `WireRowData` rows and instead relies on `postgres.js` v4's eager JIT row decoding. This is very fast on typical workloads and wide full-row reads, while `PostgresDriver` and `PostgreJsDriver` keep less V8 heap on very large sparse loads.

## Codegen Disclaimer

Currently Joist's migrations and `joist-codegen` step still use `node-pg`, which only affects build and migration steps.
