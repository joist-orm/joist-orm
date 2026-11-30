---
name: joist-em-basics
description: Create, load, mutate, delete, and save entities with Joist's EntityManager, and read relations with .load()/.get, populate hints, and Loaded<T, H> types. Use when writing data-access or business logic in a Joist project — anything using em.create, em.load, em.populate, em.findOrCreate, em.delete, em.flush, em.transaction, or walking the entity graph — or when debugging "not loaded" errors, N+1 queries, or flush failures.
---

<!-- Managed by joist-codegen. Do not edit by hand; re-run codegen to update. -->

# Joist EntityManager basics

The `EntityManager` (`em`) is a Unit of Work: each request/job gets its own `em`, which tracks every
entity it loads or creates, and writes all changes in one transaction on `em.flush()`. Entities are
always created and loaded _through_ the `em` (Joist is not ActiveRecord). Ids are tagged strings like
`"a:1"` by default.

Authoritative documentation: <https://joist-orm.io/features/entity-manager/>,
<https://joist-orm.io/features/loading-entities/>

Related skills: `joist-em-find` (filtered queries), `joist-em-query` (aggregates / custom SELECTs),
`joist-em-execute` (bulk SQL writes), `joist-partial-updates` (save endpoints with nullable/nested input).

## Creating

`em.create` is synchronous. Relations take entities or ids, not nested objects:

```ts
const author = em.create(Author, { firstName: "a1" });
const book = em.create(Book, { title: "b1", author });         // or author: "a:1"
author.books.get; // new entities' collections are readable without loading
```

For nested input (create a parent and its children from one object), use `await em.upsert(...)`, see
`joist-partial-updates`.

## Loading by id

```ts
const a = await em.load(Author, "a:1");                       // throws NotFoundError if missing
const as = await em.loadAll(Author, ["a:1", "a:2"]);           // throws if any are missing
const some = await em.loadAllIfExists(Author, ["a:1", "a:2"]); // skips missing ids
```

## Reading relations: `.load()`, `.get`, and `Loaded` types

Relations are lazy. `await relation.load()` always works; `.get` is synchronous and only type-checks
(and only works at runtime) when the relation is known to be loaded:

```ts
const author = await book.author.load();

// A populate hint loads relations up front, and the returned type allows `.get`
const a = await em.load(Author, "a:1", { books: "reviews" });
a.books.get.flatMap((b) => b.reviews.get);

// Or populate an entity (or list) you already have
const loaded = await em.populate(author, { books: "reviews" });

// Lenses walk a path and flatten the result
const reviews = await publisher.load((p) => p.authors.books.reviews);
```

Hints are a string (`"books"`), an array (`["books", "publisher"]`), or nested objects
(`{ books: { reviews: "critic" } }`). Use `Loaded<T, Hint>` to require loaded data in a function signature,
and `isLoaded` to narrow at runtime:

```ts
import { type Loaded } from "joist-orm";

function describe(book: Loaded<Book, { author: "publisher" }>): string {
  return `${book.title} by ${book.author.get.firstName} (${book.author.get.publisher.get?.name})`;
}

if (book.isLoaded("author")) book.author.get;
```

Prefer a hint / `Loaded` parameter over sprinkling `await x.load()` through business logic.

## Avoiding N+1s

Joist batches loads and finds with dataloaders, but only those **pending at the same time**:

```ts
// ✅ one query for all books' reviews
await Promise.all(books.map((b) => b.reviews.load()));
// ✅ also one query
await em.populate(books, "reviews");
// ❌ N sequential queries
for (const b of books) await b.reviews.load();
```

## Mutating

```ts
author.firstName = "a2";
author.set({ firstName: "a2", lastName: "b2" });
book.author.set(otherAuthor);
author.books.add(book);
author.books.remove(book);
```

`set`/`create` are strictly typed (no `null` for required fields). For transport input with
`null`/`undefined` semantics, use `setPartial`/`em.upsert`, see `joist-partial-updates`.

## Finding or creating

```ts
// where: flat field values (no operators/joins); ifNew: required fields when creating;
// upsert (optional): fields to set whether found or created
const a = await em.findOrCreate(Author, { ssn: "123" }, { firstName: "a1" }, { isPopular: true });
```

It checks unflushed entities in the `em` first, restores a matching soft-deleted row, and throws if more
than one row matches. `ifNew` may be omitted only when `where` + `upsert` cover every required field.

## Deleting

```ts
em.delete(book);          // synchronous; also accepts an array
await em.flush();         // issues the DELETE
book.softDelete();        // for tables with `deleted_at`, instead of a hard delete
```

`em.delete` immediately removes the entity from loaded collections, and is a hard `DELETE` even on
soft-deletable tables. It only cascades to relations configured with `config.cascadeDelete("books")`;
otherwise deleting a parent with required children fails validation (or the FK constraint).

## Saving with `em.flush()`

`em.flush()` is where hooks, reactivity, and validation run, then the SQL is written:

1. Cascade deletes, async defaults, `beforeCreate`/`beforeUpdate`/`beforeFlush` hooks (re-run for
   entities the hooks create), reactive fields, and reactions.
2. Validation rules; any failure throws `ValidationErrors` and nothing is written.
3. `BEGIN`, batched `INSERT`/`UPDATE`/`DELETE` (one statement per table), commit rules,
   `beforeCommit` hooks, `COMMIT`, then `afterCommit` hooks.

Don't write per-entity SQL; let Joist batch. `flush` can be called repeatedly, and returns the entities
it wrote. **Any failed flush, including a `ValidationErrors` failure, leaves the `em` unusable**: the
next `flush` throws `FailedFlushError`, so fixing the data and flushing again doesn't work. Report the
error, or start over with a new `em`. (To check validity without that, use
`em.flush({ dryRun: "validate" })`.)

```ts
const author = em.create(Author, { firstName: "a1" });
await em.flush();
author.firstName = "a2";
await em.flush();
```

## Transactions

Each flush is its own transaction. To make reads and writes atomic together (i.e. check a count, then
insert), use `em.transaction`; it flushes automatically at the end:

```ts
await em.transaction(async () => {
  const count = await em.findCount(Book, { author });
  if (count >= 10) throw new Error("Too many books");
  em.create(Book, { title: "b11", author });
});
```

## Gotchas

- `em.find`/`em.query` read the database, so they don't see unflushed changes (see `joist-em-find`).
- Don't call `em.find`/`em.query` from `config.addRule` validation rules; it throws. Use
  `config.addCommitRule` for rules that need queries.
- Don't share an `em` across concurrent requests; create one per request/job.
- Comparing entities: use `===`; the `em` returns the same instance for the same row.
