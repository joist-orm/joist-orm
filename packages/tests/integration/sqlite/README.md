# Shared integration tests on SQLite

The integration package selects its test driver with `TEST_DRIVER=postgres|sqlite`.
PostgreSQL is the default. Both backends use the same test files, handwritten entities,
factories, and existing PostgreSQL-generated entity API.

```sh
yarn workspace joist-tests-integration test-stock
yarn workspace joist-tests-integration test-sqlite
```

Jest arguments work with either command. For example, the driver-neutral regression
tests cover multiple-row inserts and updates, binary certificates, and bigint bindings:

```sh
yarn workspace joist-tests-integration test-sqlite --runTestsByPath src/drivers/Driver.shared.test.ts
```

## Database setup

Each Jest environment creates its own temporary SQLite database from `schema.sql`.
The ORM and Knex fixture helpers access that same database file. Before each test,
`beforeEach` clears the entity rows and resets the id counters, but keeps the enum rows. After
the suite, `destroy` closes the connections and deletes the temporary directory.

The fixture turns off SQLite's disk syncs. With them, a test file took about 20 seconds instead of one.

## Updating the schema

The exporter creates `schema.sql` from the real PostgreSQL catalog, after the integration
migrations have run.
Run `yarn db` first, and then export the schema again after any migration. CI doesn't check that it's up to date:

```sh
yarn workspace joist-tests-integration sqlite:export-schema
```

The exporter preserves physical columns, primary keys, unique indexes, foreign keys,
and enum lookup rows. It translates the defaults used by these migrations and rejects
unknown defaults. SQLite timestamp defaults take the place of PostgreSQL's insert
triggers, so that tests can insert rows directly.

PostgreSQL-specific storage is deliberately limited:

- Arrays are JSON text with the original declared array type, so the shared codecs can
  read their values. PostgreSQL array operators still need a SQLite implementation.
- Non-id serial fields have an initial default of `1`, not a separate PostgreSQL sequence.
- The exporter skips PostgreSQL's generated expressions, including full-text search.
- SQLite unique indexes do not have PostgreSQL's deferred-constraint behavior.

## Current scope

This is a shared **runtime** suite. Independently generating the full integration entity
API from SQLite remains follow-up work. PostgreSQL column comments currently supply
relation names, and SQLite codegen doesn't support arrays or native enums yet.
The separate `packages/tests/sqlite` fixture continues to exercise SQLite codegen.

Ordinary `.test.ts` / `.test.tsx` files run against both drivers. SQLite runs skip `.pg.test.ts`
files, and PostgreSQL runs skip `.sqlite.test.ts` files. Mixed files use visibly skipped PostgreSQL-only groups for
native response counts and pool/client routing. These native checks do not count as SQLite coverage.

Shared tests keep entity results, domain types, validation, caching, and rollback assertions
unconditional. They only check PostgreSQL's SQL snapshots inside of `if (!isSqlite)`, but
always check for zero queries. Where batching changes the query count, the test states
both expected counts explicitly and separately verifies that cached reads issue no further query.
`find.concurrent.test.ts` also checks SQLite's ordinary single-filter SQL with its own inline snapshot.
Flush-lock tests pause at a `beforeBegin` hook instead of assuming a timer overlaps database I/O.

`yarn test-sqlite` doesn't pass yet, and CI doesn't run it. As of January 2027, 3,367 tests pass and 330 fail:

- SQLite rejects the SQL in about 200 tests, mostly from `em.query` and `em.execute`. See the limitations in
  `packages/drivers/sqlite/README.md`.
- About 60 tests have inline snapshots of PostgreSQL's SQL.
- About 20 tests use `rejects.toThrow`. Jest doesn't recognize better-sqlite3's `SqliteError` as an `Error`, so it
  reports that the function didn't throw. Use `rejects.toMatchObject({ code: "..." })` instead.
- The rest check PostgreSQL's query counts, null ordering, or error messages.

Use `select`, `insert`, `update`, `delete`, and `count` on `TestDriver` for portable direct
row access. Tests that need PostgreSQL's native pool use `getPostgresPool()`, which fails
explicitly when the selected test driver is SQLite.
