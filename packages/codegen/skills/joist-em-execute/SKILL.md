---
name: joist-em-execute
description: Write bulk or immediate SQL INSERT, UPDATE, or DELETE statements with Joist em.execute, including typed table values, INSERT ... SELECT, set expressions, returning rows, soft-delete filtering, and the allowAll guard. Explains when to prefer entity mutations and em.flush, and which hooks, validation, defaults, and in-memory state immediate writes bypass.
---

<!-- Managed by joist-codegen. Do not edit by hand; re-run codegen to update. -->

# Immediate SQL writes with `em.execute`

**Prefer mutating entities and calling `em.flush()`**, so validation rules, hooks, defaults, reactive
fields, and reactions run. Reach for `em.execute` only for bulk writes where loading entities is too
expensive and bypassing the domain model is acceptable.

Authoritative documentation: <https://joist-orm.io/features/sql-mutations/>

```ts
import { sql, table } from "joist-orm";

const b = table(Book);

// INSERT ... VALUES: supply every NOT NULL column that has no SQL default
const { rows: ids } = await em.execute({
  insert: b,
  values: [{ title: "New book", authorId: "a:1", notes: "" }],
  returning: b.id,
}); // ids: BookId[]

// INSERT ... SELECT: `select` keys are the target's field names
const src = table(Book, "src");
await em.execute({
  insert: b,
  from: { from: src, where: src.authorId.eq("a:1"), select: { title: src.title, authorId: src.authorId, notes: src.notes } },
});

// UPDATE
const { rowCount } = await em.execute({
  update: b,
  set: { order: sql.number`${b.order} + ${1}` },
  where: b.id.in(ids),
});

// DELETE (a physical delete, even for soft-deletable tables)
await em.execute({ delete: b, where: b.id.eq("b:1") });
```

## Results

Every call returns `{ rowCount, rows }`. Without `returning`, `rows` is `[]` and `rowCount` is the
number of affected rows. `returning` takes a column (`rows` is its values) or a named projection
(`rows` is POJOs), decoded like entity fields (tagged ids, enums, dates).

## Values

- Use domain values, like entity fields: tagged ids, enum values, Date/Temporal values.
- `undefined` (or a missing key) means "use the SQL default" on insert, and "leave unchanged" in `set`.
- `null` writes SQL `NULL` (only for nullable columns); `` sql<string>`DEFAULT` `` (typed to the column) resets a column in `set`.
- **Entity config defaults (`config.setDefault`), factories, and derived/reactive fields are not
  applied**: a NOT NULL column with only a Joist-side default must be supplied, and persisted derived
  columns (i.e. a `ReactiveField`'s column) won't be recalculated — run `em.recalc` on the affected
  entities afterward if they matter.

## WHERE safety

- **Omitting `where` updates/deletes every row** in the table.
- A `where` that is present but entirely pruned (i.e. `b.id.eq(undefined)`) throws instead, unless you
  pass `allowAll: true`. Don't silence this — it usually means an input was missing.
- UPDATE and DELETE skip soft-deleted rows by default; pass `softDeletes: "include"` to touch them.

## What it bypasses

- No entity hooks, validation, config defaults, reactions, reactive fields, `updatedAt` maintenance, or
  optimistic locking. Database triggers still run.
- It doesn't flush pending entities first, and doesn't refresh entities already loaded in the `em`. A
  later `em.flush()` of a changed, already-loaded entity either fails its optimistic lock (when an
  `updated_at` trigger bumped the row) or overwrites the SQL change with stale values. Load (or
  `em.refresh`) afterward if you keep using the affected entities.
- Inside `em.transaction`, it runs on the transaction's connection.

## Limits

- Not supported for CTI/STI (inheritance) entity tables.
- No `ON CONFLICT` (upsert) or `UPDATE ... FROM`; use a `where` subquery or `with` CTE instead.
- Not allowed on a read-only `em`.

For SELECTs, use `em.query` (see `joist-em-query`).
