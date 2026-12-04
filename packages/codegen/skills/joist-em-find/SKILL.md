---
name: joist-em-find
description: Write or debug Joist em.find, findOne, findOneOrFail, findCount, findWithNewOrChanged, and scope queries, including relation filters, operators, OR conditions, aliases, optional (pruned) filters, orderBy/limit/offset, populate, soft deletes, and N+1 batching. For aggregates or custom SELECTs, use joist-em-query instead.
---

<!-- Managed by joist-codegen. Do not edit by hand; re-run codegen to update. -->

# Finding entities with `em.find`

`em.find` is the default way to query entities. Its "join literal" filter mirrors the entity graph:
nested relation keys become joins, and conditions are AND-ed:

```ts
const books = await em.find(Book, {
  author: { firstName: "Alice", publisher: { name: "p1" } },
  order: { gte: 2 },
});
```

Authoritative documentation: <https://joist-orm.io/features/queries-find/>,
<https://joist-orm.io/features/scope-queries/>

## Operators

```ts
{ title: "b1" }                       // =
{ title: ["b1", "b2"] }               // IN (same as { in: [...] })
{ title: { ne: "b1" } }               // also eq, in, nin, gt, gte, lt, lte
{ title: { like: "b%" } }             // also nlike, ilike, nilike, regex, iregex, nregex, niregex
{ age: { gte: 18, lte: 65 } }         // or { between: [18, 65] }
{ nickNames: { contains: ["a"] } }    // array columns: contains, overlaps, containedBy
{ title: { search: "joist orm" } }    // ILIKE '%joist%orm%'
{ author: a }                         // m2o by entity, id ("a:1"), or an array of entities (or of ids)
{ author: { ne: a } }
{ publisher: true }                   // IS NOT NULL (false = IS NULL)
{ books: { title: "b1" } }            // collection filter: "has a book titled b1"
```

## `undefined` vs `null`

- `undefined` **prunes** the condition (and any join it no longer needs), so optional filters compose:
  `{ firstName: input.firstName, publisher: { name: input.publisherName } }`.
- Explicit `null` means `IS NULL` (only allowed on nullable fields).
- Pruning means an all-`undefined` filter returns **every row** — guard required inputs before querying.

## OR conditions

OR (and AND) can be written inline, including nested relation filters in each branch:

```ts
await em.find(Author, { or: [{ firstName: "a1" }, { age: { gte: 65 } }] });
```

For OR across columns of different joined tables, or comparisons between columns, bind aliases with `as` and pass
`conditions` in the 3rd argument. Alias conditions use methods (`.eq(...)`) instead of `{ eq: ... }`:

```ts
import { aliases } from "joist-orm";

const [b, a] = aliases(Book, Author);
await em.find(Book, { as: b, author: a }, { conditions: { or: [b.title.eq("b1"), a.firstName.eq("a1")] } });
```

## Options

```ts
await em.find(Author, { publisher: p }, {
  orderBy: { lastName: "ASC" },        // nested: { publisher: { name: "DESC" } }; or an array
  limit: 20,
  offset: 40,
  populate: { books: "reviews" },      // returns Loaded<Author, ...>
  softDeletes: "include",              // default excludes soft-deleted roots and collection matches
});
```

Directions are `"ASC"` or `"DESC"`, optionally with `NULLS FIRST`/`NULLS LAST`, i.e. `"DESC NULLS LAST"`.
Results always end with `ORDER BY id` for stable ordering. `findOne`/`findOneOrFail` take the same
`populate` option; `em.load`/`em.loadAll` take the hint directly as their 3rd argument.

## Other finders

```ts
await em.findOne(Book, { title: "b1" });           // undefined if none; throws if >1
await em.findOneOrFail(Book, { title: "b1" });     // throws if none or >1
await em.findCount(Book, { author: a });           // batched like find
await em.findIds(Book, { author: a });
await em.findByUnique(Author, { ssn: "123" });     // by a unique column
await em.findOrCreate(...);                        // see joist-em-basics
```

## Batching and N+1s

Concurrent finds with the same shape (i.e. inside `Promise.all` or a `.map(async ...)`) are batched into
one SQL query, even with `limit`/`offset`. Sequential `await`s in a `for` loop are not.

```ts
// ✅ one query
await Promise.all(authors.map((a) => em.find(Book, { author: a, title: { like: "a%" } })));
```

Prefer walking relations (`author.books.load()`, `em.populate`) over `em.find` when you already have
the parent entity.

## Collection filters and joins

Filtering through a collection (`{ books: { title: "b1" } }`) becomes an `EXISTS` subquery, so roots
aren't duplicated. Some alias `conditions` (OR-ing a collection alias with an outer alias) force
`LEFT JOIN`s instead; Joist rejects multiple fanout collection left joins unless you pass
`allowMultipleLeftJoins: true` in the options.

## Unflushed changes

`em.find` reads the database, so it doesn't see entities created or changed in the `em` since the last
flush. Either `await em.flush()` first, or use `em.findWithNewOrChanged(Book, { author: a, title: "b1" })`,
which also matches in-memory entities — but only for flat, equality-only filters on primitive, enum, and
m2o fields (no operators or nested joins). `em.findOrCreate` already checks in-memory entities.

## Scopes

Name reusable filters on the entity class with the generated per-entity scope builder, then compose them:

```ts
import { authorScope as scope } from "./entities";

export class Author extends AuthorCodegen {
  static adult = scope({ age: { gte: 18 } });
  static popular = scope((a) => a.isPopular.eq(true));
}

await Author.adult.popular.find(em);
await em.find(Book, { author: Author.adult });
```

## Gotchas

- Don't call `em.find*` from `config.addRule` validation rules (it throws); use `config.addCommitRule`.
- Soft-deleted entities are excluded from `find` roots and collection filters, but **not** from
  `em.load` or m2o joins.
- For aggregates, projections, `GROUP BY`, or subqueries, use `em.query` (see `joist-em-query`) — each
  `em.query` is a separate database call, unlike batched finds.
