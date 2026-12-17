---
name: joist-em-query
description: Write Joist em.query SELECTs that need aggregates, projections, GROUP BY/HAVING, subqueries, EXISTS, CTEs, unions, or SQL expressions beyond em.find. Covers typed table aliases, joins, select result shapes, populate for entity selects, condition/join pruning, sql.* templates, and the fact that every em.query is its own database call.
---

<!-- Managed by joist-codegen. Do not edit by hand; re-run codegen to update. -->

# SQL SELECTs with `em.query`

Use `em.find` for ordinary entity reads (it's batched); use `em.query` for SQL-shaped SELECTs. **Each
`em.query` makes its own database call** — never call it per-entity in a loop.

Authoritative documentation: <https://joist-orm.io/features/queries-raw/>

```ts
import { query, sql, tables } from "joist-orm";

const [a, b] = tables(Author, Book);
const rows = await em.query({
  from: a,
  join: [a.books.as(b)],
  select: { name: a.firstName, bookCount: b.id.count() },
  groupBy: [a.firstName],
  having: b.id.count().gt(1),
  orderBy: { bookCount: "DESC" },
  limit: 50,
}); // { name: string; bookCount: number }[]
```

## Tables and joins

- `table(Book)` / `tables(Author, Book)` give typed columns; `table(Book, "b2")` picks an explicit alias.
- Filter a many-to-one reference with `b.author.eq(author)` or `b.author.in(authors)`. Both accept entities or IDs without a join.
- Join along relations with `a.books.as(b)` (LEFT JOIN) or `b.author.inner(a)` (INNER JOIN), or
  explicitly with `{ inner: b, on: b.authorId.eq(a.id) }` / `{ left: b, on: ... }`.
- Joins to collections fan out rows; for "has a matching child" without duplicates use `exists`/`in`.

## Select shapes

| `select`                         | Result                                                    |
|----------------------------------|-----------------------------------------------------------|
| `{ name: a.firstName, n: ... }`  | typed POJO rows                                           |
| `[a.firstName, a.lastName]`      | `{ firstName, lastName }[]`                               |
| `a.id`                           | scalar values, i.e. `AuthorId[]`                          |
| `a`                              | identity-mapped `Author` entities                         |

For entity selects, `populate` is the **second argument**:

```ts
const authors = await em.query({ from: a, select: a, where: a.age.gte(18) }, { populate: "books" });
```

Values are decoded like entity fields: ids are tagged, enums are enum values, timestamps use your
configured Date/Temporal types, and nullable or LEFT-joined columns are typed `| undefined`.

## Conditions

```ts
where: a.age.gte(18)                                   // single condition
where: [a.age.gte(18), a.isPopular.eq(true)]           // array = AND
where: { or: [a.firstName.eq("a1"), a.lastName.eq(null)] }
where: { exists: query({ from: b, where: b.authorId.eq(a.id), select: b.id }) } // also notExists
where: a.id.in({ from: b, where: b.title.like("x%"), select: b.authorId })
```

Column methods include `eq ne in nin gt gte lt lte like ilike between contains overlaps`, plus
aggregates (`count`, `countDistinct`, `sum`, `max`, ...) and `coalesce`. `orderBy` also accepts
expressions: `orderBy: [b.id.count().desc()]`.

## Filter groups without losing rows

Use `having: { boolOr: condition }` to keep groups with any match. `where` would discard nonmatching
rows before `arrayAgg` collects them. Use `boolAnd` to check whether all non-NULL inputs match.

```ts
import { tables } from "joist-orm";

const [a, b] = tables(Author, Book);
const matches = b.title.in(["Dawn", "Midnight"]);
const rows = await em.query({
  from: a,
  join: [a.books.inner(b)],
  groupBy: [a.id],
  having: { boolOr: matches },
  select: { id: a.id, titles: b.title.arrayAgg(), allMatch: { boolAnd: matches } },
});
```

Use `having: { boolOr: { and: [p, q] } }` when at least one row must satisfy both tests.
Use `having: { and: [{ boolOr: p }, { boolOr: q }] }` when different rows can satisfy `p` and `q`.
For empty or all-NULL inputs, `boolOr` and `boolAnd` return SQL NULL (`undefined` in query results).
Use `expr({ boolOr: matches }).coalesce(false)` for a fallback.

## Pruning: `undefined` drops conditions — and can widen results

A condition whose value is `undefined` is removed, and joins left unused are dropped. Great for optional
filters, dangerous for required ones: `where: a.id.eq(maybeUndefined)` returns **every** author.

- Use explicit `null` for `IS NULL`.
- `inNonEmpty(list)` skips the condition for an empty/undefined list; `in([])` matches nothing.
- `queryMaybe(...)` returns `undefined` when all its filters were pruned, so an enclosing
  `exists`/`notExists` is pruned too.
- `keep: true` on a join, or `pruneJoins: false` on the query, keeps a join that only filters rows.
- Soft-deleted rows are excluded by default from the `from` table and relation collection joins
  (`a.books.as(b)`), but not from m2o joins or explicit `{ inner/left, on }` joins (add
  `x.deletedAt.eq(null)` yourself). Pass `softDeletes: "include"` to keep them everywhere.

## Reusable subqueries, CTEs, unions

```ts
const bookStats = query({
  from: b,
  groupBy: [b.authorId],
  select: { authorId: b.authorId, bookCount: b.id.count() },
  as: "book_stats",                     // name it to use as a join target or CTE
});

await em.query({
  with: bookStats,                      // emits WITH book_stats AS (...); omit `with` for a derived table
  from: a,
  join: [{ left: bookStats, on: bookStats.authorId.eq(a.id) }],
  select: { name: a.firstName, bookCount: bookStats.bookCount.coalesce(0) },
});
```

- `recursiveQuery(name, base, (self) => step)` builds `WITH RECURSIVE`.
- `{ union: [q1, q2] }` (also `unionAll`, `intersect`, `except`, and their `All` forms) combines queries
  with matching named POJO selects.

## Custom SQL with `sql.*`

```ts
select: { n: sql.number`count(*) FILTER (WHERE ${b.order.gt(1)})::int` }
where: sql.condition`${a.column("ts_search")} @@ plainto_tsquery(${words})`
```

`sql.*` templates only set the TypeScript type; they don't cast or decode. Postgres returns `count(*)`
as a bigint **string**, so add `::int` (the built-in `.count()` already does). Interpolated values are
bound parameters. Use `a.column("name")` for columns Joist doesn't model, and `declareTable` for tables
it doesn't model. There's no window-function DSL; use `` sql.number`row_number() OVER (...)::int` ``.

## Gotchas

- `em.query` doesn't flush: pending entity changes aren't visible. `await em.flush()` first if needed.
- Inside `em.transaction`, queries run on the transaction's connection automatically.
- Don't use `em.query` in `config.addRule` validation rules (it throws); use `config.addCommitRule`.

For immediate INSERT/UPDATE/DELETE, use `joist-em-execute`.
