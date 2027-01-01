# joist-driver-sqlite

Runs Joist on SQLite, using [better-sqlite3](https://github.com/WiseLibs/better-sqlite3).

```ts
import Database from "better-sqlite3";
import { SqliteDriver } from "joist-driver-sqlite";

const db = new Database("./app.db");
// Without WAL, a large open transaction blocks other reads, and they fail with SQLITE_BUSY
db.pragma("journal_mode = WAL");
// Use a second connection for reads, so that EntityManagers don't see each other's uncommitted rows
const readDb = new Database("./app.db", { readonly: true });

// Create one driver per database, and share it between your EntityManagers
const driver = new SqliteDriver(db, { readDb });
const em = new EntityManager(ctx, { driver });
```

To generate entities, set `DATABASE_URL=sqlite:./app.db`, or `databaseUrl` in `joist-config.json`, and run
`joist-codegen`. Create the tables first, with any migration tool.

## Schema

- Numeric ids must be `INTEGER PRIMARY KEY AUTOINCREMENT`. For other ids, pass an `idAssigner` to the driver.
- Declare foreign keys as `DEFERRABLE INITIALLY DEFERRED`, the same as in Postgres.
- Declare columns with the same types as in Postgres, i.e. `created_at TIMESTAMPTZ`, `is_popular BOOLEAN`, or `address JSONB`.
  SQLite stores these as text or numbers, and the driver converts them by their declared type.
- Store timestamps as ISO text in UTC, i.e. `2018-01-01T10:00:00.000Z`. SQLite's own `CURRENT_TIMESTAMP` also works.

## Transactions

SQLite allows one write transaction at a time, even with several connections, so flushes take turns:

- Flushes from several EntityManagers can overlap. Each one waits for the one before it.
- Inside an open transaction, you can't write with another EntityManager, and the driver throws an error if you try. Write
  with the transaction's own EntityManager, or after it commits, i.e. in an `afterCommit` hook.
- Reads don't wait. Outside of a transaction, an EntityManager only reads committed rows, the same as in Postgres.
- `:memory:` databases only support one connection, so don't pass a `readDb`. While a transaction is open, other
  EntityManagers can read its uncommitted rows. To avoid this in tests, use a temporary file.

If you add custom functions or attach databases, do it on both connections.

## Limitations

- `em.query` and `em.execute` only work when their SQL is valid in both databases. I.e. set operations, `arrayAgg`,
  and `returning` fail with a SQL error.
- SQL expressions keep SQLite's stored type. I.e. a `CASE` that returns `true` in Postgres returns `1`, and
  `max(created_at)` returns a string.
- If a hook catches a SQL error, the flush still commits. In Postgres, the error fails the whole transaction.
- In `em.find`, the regex, array, and jsonb operators fail with a SQL error.
- `like` ignores the case of ASCII letters, the same as `ilike`.
- `orderBy` puts nulls first when ascending. Postgres puts them last.
- SQLite checks unique constraints after each row. I.e. swapping two authors' unique `ssn`s fails, even in one flush.
- `addConstraintMessage` has no effect, because SQLite's errors don't include the constraint's name.
- Array columns work in the driver, but codegen doesn't create them.
