---
title: Configuration
description: Documentation for Configuration
sidebar:
  order: 4
---

Joist prefers convention over configuration, but it still has some knobs to control its behavior.

The configuration is split into two sections:

1. Codegen config, used by `npm run joist-codegen` during the code generation build step,
2. Runtime config, used by `EntityManager` at runtime to configure the database that Joist connects to.

You can get started without any codegen config, and only some minimal runtime config.

## Codegen Configuration

The codegen configuration is controlled by a `./joist-config.json` file, that `npm run joist-codegen` will look for and automatically run.

A short, minimalistic example is:

```json
{
  "entitiesDirectory": "./src/entities"
}
```

Each of the supported keys are described below. Note this is an exhaustive list, but all the keys are optional.

### `databaseUrl`

This is the _build-time_ connection information for your database, e.g. it is only used when running `npm run joist-codegen`, and won't be used for either your unit tests or production code, because it's assumed to have a hard-coded/local-only host/port/etc.

If this is not set, `npm run joist-codegen` will also look for a `DATABASE_URL` environment variable.

### `idType`

Controls the type of the domain model's `id` properties, i.e. `Author.id` or `author1.id`.

Available values: `tagged-string`, `untagged-string`, `number`.

Joist's default behavior is `tagged-string` which means the type of `Author.id` will be a `string`, and the value will be `"a:1"` where `a` is the "tag" established for all `Author` entities, and `1` is the numeric primary key value of that row.

The delimiter can be customized separately with `tagDelimiter`. For example, `"tagDelimiter": "_"` produces `"a_1"`, while an empty delimiter produces URL-friendly ids such as `"author123"`. Delimiterless ids require alphabetic tags and non-negative `int` or `bigint` primary keys.

Use `legacyTagDelimiter` to keep accepting old links when [migrating to slugs](../advanced/tagged-ids.md#migrating-existing-links-to-slugs).

If you do not want the `a:` tagged prefix, you can use `untagged-string` or `number`:

```json
{
  "idType": "untagged-string"
}
```

This is currently a project-wide setting and cannot be changed on an entity-by-entity basis.

Also note that this `idType` setting controls the _codegen output_, but Joist will still look at the database type of each individual entity's `id` column to determine if the SQL values are actually numbers (i.e. auto increment integers) or other types like UUIDs.

:::tip[Info]

Even if you use `untagged-string`s, currently Joist still manages ids internally as tagged, and so you'll still see a per-entity `tag` established in the `joist-config.json` file, but the tag will be stripped by the `id` getters.

:::

### `contextType`

This optional key specifies your application specific `Context` type, if you're using that pattern.

The expectation is that this will be a request-level `Context`, i.e. it might hold user auth information or other application-specific information.

If you pass your request-level `Context` to each `EntityManager`:

```ts
import { Context } from "src/context";
import { EntityManager } from "src/entities";

const em = new EntityManager(ctx, driver);
```

Then in `EntityManager`-managed hooks, you'll be able to access the context:

```ts
config.beforeDelete((book, ctx) => {
  if (!ctx.user.isAdmin) {
    return "Only admins can delete a book";
  }
});
```

And the `ctx` param will be correctly typed to your application's specific `Context` type.

### `transactionType`

This optional key specifies your application-specific `Transaction` type, which is usually based on which database client library you're using.

I.e. for Knex this would be `Knex.Transaction@knex`, for Bun it would be `TransactionSQL@bun`.

Setting this value will ensure the correct typing for `EntityManager.transaction`, `afterTransaction`, and `beforeTransaction` methods.

### `entitiesDirectory`

This controls whether Joist outputs the entity, codegen, and metadata files.

The default is `./src/entities`.

### `createFlushFunction`

Joist's preferred approach to testing is to let tests `COMMIT` their code, and then use a `flush_database` stored procedure to very quickly `TRUNCATE` all tables between each test.

This `flush_database` stored procedure if created during `npm run codegen`.

If you'd prefer to not use, you can set this to false:

```json
{
  "createFlushFunction": false
}
```

If you have multiple test databases (i.e. one per Jest work), you can set the parameter to an array of database names:

```json
{
  "createFlushFunction": ["db_test_1", "db_test_2"]
}
```

### `scaffoldTests`

By default, `joist-codegen` creates a starter `<Entity>.test.ts` alongside each new entity file. If you use another test runner, such as Node's built-in test runner, set this option to `false` to skip the Jest-style starter tests:

```json
{
  "scaffoldTests": false
}
```

Omitting this option or setting it to `true` keeps starter tests enabled. Codegen never overwrites or deletes existing tests as part of scaffolding. This option does not affect entity class, factory, or metadata generation, and is independent of [`createFlushFunction`](#createflushfunction).

### `temporal`

Joist supports the [Temporal](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Temporal) standard through the runtime's native implementation or `temporal-polyfill`. When native Temporal is unavailable, install `temporal-polyfill`; Joist loads its `/global` entry point on demand so Joist and database clients share `globalThis.Temporal`.

When enabled, all `timestamptz`, `date`, etc., columns will use their respective `Temporal.ZonedDateTime` and `Temporal.PlainDate` types.

You can enable by setting the `temporal` option to `true`:

```json
{
  "temporal": true
}
```

Instead of just a boolean, you can also use an object to specify the time zone you'd like to use for conversion between `Temporal.Instant` and `Date`:

```json
{
  "temporal": {
    "timeZone": "America/New_York"
  }
}
```

### `ignoredTables`

Allows ignoring tables, i.e. not generating TypeScript entities for them.

```json
{
  "ignoredTables": ["some_old_thing"]
}
```

### `nonDeferredForeignKeys`

This setting controls how `joist-codegen` handles non-deferred foreign keys:

- `"error"` will have Joist error out & require the key to be made deferred
  - This is recommended but not required
- `"warn"` will have Joist report any non-deferred keys, but still generate the output
  - This is the default, to encourage users to convert their FKs to deferred
- `"ignore"` will have Joist ignore any non-deferred keys
  - If you don't want to use deferred FKs, this setting will have Joist just ignore them

Note that, without deferred FKs, Joist will still behave correctly, i.e. if calling `em.flush` with both a new `Author` and a new `Book`, both with FKs that point to the other not-yet-inserted entity, then Joist will:

- Insert the `authors` row with `book_id=NULL` to let the `INSERT` succeed
- Insert the `books` rows with `author_id=1` for the book `INSERT`
- Update the `authors` row to set `book_id=1` now that the `books` rows is available

This approach works, but requires the extra "fixup" `UPDATE` after the two `INSERT`s, which is why we recommend using deferred FKs.

:::tip[Info]

Note that if you have a cycle of `NOT NULL` foreign keys in your schema (which is rare), Joist will report this as a fatal error, and require you to either make one/all of them nullable, or deferred, or both.

:::

### `timestampColumns`

Joist will automatically manage columns like `Author.created_at` and `Author.updated_at`.

The `timestampColumns` key lets you configure your schema's conventions for column names.

For example the following config looks for _only_ `updated_at` and `created_at` and requires both column to be present for Joist to consider a database table and entity table:

```json
{
  "timestampColumns": {
    "updatedAt": {
      "names": ["updated_at"],
      "required": true
    },
    "createdAt": {
      "names": ["created_at"],
      "required": true
    },
    "deletedAt": {
      "names": ["deleted_at"],
      "required": true
    }
  }
}
```

The default configuration is basically:

```json
{
  "timestampColumns": {
    "updatedAt": {
      "names": ["updated_at", "updatedAt"],
      "required": false
    },
    "createdAt": {
      "names": ["created_at", "createdAt"],
      "required": false
    }
  }
}
```

I.e. Joist will look for either `updated_at` or `updatedAt` naming conventions, and will not require the `updatedAt` column be present to consider a table an entity table.

### `codegenPlugins`

Allows other functionality to be inserted into the `npm run joist-codegen` pipeline.

The current example is an extra GraphQL-specific plugin that creates GraphQL-specific scaffolding/output based on your domain model:

```json
{
  "codegenPlugins": ["joist-graphql-codegen"]
}
```

### `entities`

This is a big section that allows per-entity configuration.

There are several sub-keys:

```typescript
export interface EntityConfig {
  tag: string;
  tableName?: string;
  fields?: Record<string, FieldConfig>;
  relations?: Record<string, RelationConfig>;
  orderBy?: string;
}
```

#### `tag`

This controls the tag that Joist uses for each entity. By default, Joist will guess a tag by abbreviating a table name `books_reviews` as the tag `br` and automatically save it in `joist-config.json`. If you'd like a different value, you're free to change it.

```json
{
  "entities": {
    "Author": { "tag": "a" }
  }
}
```

Note that you should probably not change the tag name for an entity after it has been deployed to production, b/c the tagged id could exist in external systems, i.e. if you've sent `"a:1"` to a 3rd party system, and then change your tag to `"author"`, you might break an integration that tries to look up the entity by the old `"a:1"` value.

#### `tableName`

Allows defining specific entity names for tables, for example if you had a `tbl_publishers` table that you wanted to back the `Publisher` entity, then you could setup:

```json
{
  "entities": {
    "Publisher": { "tableName": "tbl_publishers" }
  }
}
```

By default, Joist assumes table names are plural (i.e. `publishers`) and will [`singular`](https://www.npmjs.com/package/pluralize) the name for the entity name (i.e. `Publisher`).

### `entities.orderBy`

Allows defining a default `orderBy` for the entity, i.e. if you want to always order `Publisher` entities by `name` by default, you could setup:

```json
{
  "entities": {
    "Publisher": { "orderBy": "name" }
  }
}
```

The `orderBy` value must be the field name of a primitive, synchronous value on the entity. Or a field name with an `ASC` / `DESC` suffix, i.e. `"orderBy": "name DESC"`.

If unset, Joist will order by `id` by default to ensure deterministic ordering.

### `entities.fields`

You can configure primitive fields by setting the camel-cased field name in the entity's `fields` key:

```json
{
  "entities": {
    "Author": { "fields": { "firstName": {} } }
  }
}
```

Within the field literal, these values are supported:

```ts
export interface FieldConfig {
  derived?: "sync" | "async";
  protected?: boolean;
  ignore?: true;
  superstruct?: string;
  zodSchema?: string;
  type?: string;
  assertUnchanged?: boolean;
}
```

Where:

- `derived` controls whether this field is derived from business logic (...link to docs...)
- `protected` controls whether this is field is `protected` and so can only be accessed internally by the domain model code
- `ignore` controls whether to ignore the field
- `superstruct` links to the superstruct type to use for [`jsonb` columns](../modeling/jsonb-fields.md), i.e. `commentStreamReads@src/entities/superstruct`
- `zodSchema` links to the Zod schema to use for [`jsonb` columns](../modeling/jsonb-fields.md), i.e. `CommentStreamReads@src/entities/schemas`
- `assertUnchanged` automatically protects reads of this field against [read drift](../advanced/read-locking.md#field-level-configuration).
- `type` links to an TypeScript type to use instead of the schema derived one

  Currently, the `type` must be a [branded type](https://typescript.tv/best-practices/improve-your-type-safety-with-branded-types/) of the runtime type, b/c Joist will still instantiate the value with whatever it's schema-derived value is.

  See [this discussion](https://github.com/joist-orm/joist-orm/discussions/674#discussioncomment-6092907) for a future `serde` feature that would allow you to instantiate custom runtime values.

### `entities.relations`

You can configure relations (references and collections to other entities) by setting the camel-cased relation name in the entity's `relations` key:

```typescript
export interface RelationConfig {
  polymorphic?: "notNull" | true;
  large?: true;
  orderBy?: string;
  softDeletes?: "include" | "exclude";
}
```

The supported values are:

- `polymorphic` creates this relation as a [polymorphic relation](/modeling/relations#polymorphic-references), which logical combines several physical foreign keys into a single field
- `large` indicates that a collection is too big to be fully loaded into memory and changes the generated type to `LargeCollection`
- `orderBy` allows setting an order specific to this collection, the value must be a primitive, synchronous field on the entities within the collection
- `softDeletes` controls whether this o2m/m2m collection's `.get`/`.load` hide soft-deleted entities; it defaults to `"exclude"` (soft-deleted entities are hidden), but can be set to `"include"` to have this specific collection always return soft-deleted entities

## Runtime Configuration

There are three main things to configure at runtime:

- Connection pool
- Driver
- EntityManager

### Connection Pool

Your application should have a single global connection pool; currently Joist recommends using [knex](http://knexjs.org/):

```typescript
import { newPgConnectionConfig } from "joist-utils";

const knex = createKnex({
  client: "pg",
  // This will read DATABASE_URL, but you can use whatever config you want, see the knex docs
  connection: newPgConnectionConfig(),
  // Setting this is true will `console.log` the SQL statements that Joist executes
  debug: false,
  asyncStackTraces: true,
});
```

### Driver

Joist has a `Driver` interface to support multiple different databases, like Postgres or MySQL or even an experimental in-memory driver. Currently only Postgres is supported, with `PostgresDriver` (`node-pg`, default), [`PostgresJsDriver`](/advanced/postgres-js/) (`postgres.js`), and [`PostgreJsDriver`](/advanced/postgrejs/) (`postgrejs`).

Similar to the knex connection pool, you can create a single global instance of this driver:

```typescript
const driver = new PostgresDriver(knex);
```

#### IdAssigner

When creating the `PostgresDriver`, you can pass an `IdAssigner` instance, which currently has three implementations:

- `SequenceIdAssigner` assigns numeric ids from each entity's `SEQUENCE`
- `RandomUuidAssigner` assigns random UUIDs if you're using UUID columns
- `TestUuidAssigner` assigns deterministic UUIDs for unit testing

#### Prepared Statements

Joist prepares common queries, so that Postgres parses their SQL once per database connection, instead of on every call.

This works well because Joist's SQL doesn't depend on the number of rows. I.e. loading 1 author or 100 authors both use `WHERE a.id = ANY($1)`, and inserting them both use one `INSERT` with an array per column, so they can share a prepared statement.

Joist prepares a query on its fifth run in the process, up to 1,000 different queries. Inside a transaction, it only prepares the writes from `em.flush`.

There are two cases to watch for:

- **Connection poolers.** In transaction mode, your pooler must support prepared statements, or common queries will start to fail. Supabase's shared pooler doesn't support them. PgBouncer does from version 1.21, with `max_prepared_statements` above zero. After a migration, run `RECONNECT` in PgBouncer's admin console, because it keeps using the old statements until then.
- **Uneven data.** After a prepared query has run five times on a connection, Postgres may reuse one plan for all parameter values. That plan can be slow if some values match many more rows than others, i.e. `status = 'done'`. Set Postgres's `plan_cache_mode` to `force_custom_plan` to always plan for the current values. Postgres still skips the parsing, so simple queries keep about half of the speedup.

To turn off prepared statements, pass `preparedStatements: false`:

```typescript
const driver = new PostgresDriver(pool, { preparedStatements: false });
```

#### Lazy Rows

`PostgresDriver` enables `lazyRows` by default, keeping query results as raw wire bytes and decoding each column only when an entity reads that field.

To turn off lazy rows and decode every column eagerly with classic node-pg rows, pass `lazyRows: false`:

```typescript
const driver = new PostgresDriver(pool, { lazyRows: false });
```

### EntityManager

With the global connection pool and `Driver` instance, you can create per-request `EntityManager` instances:

```typescript
// Your application's per-request Context, if applicable
const ctx = {};
const em = new EntityManager(ctx, driver);
```
