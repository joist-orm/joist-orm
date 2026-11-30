---
name: joist-reactive-hints
description: Write and debug Joist reactive hints for config.addRule, addReaction, hasReactiveField, hasAsyncReactiveField, hasReactiveReference, and hasReactiveProperty — the hint syntax, Reacted<T, H> types, `:ro`/`_ro` read-only suffixes, and their performance. Use when writing a rule/field that depends on other entities, when a lambda can't see a field ("Property does not exist on type Reacted"), or when diagnosing unexpected loads during validation or bulk mutations. A hint is both a reverse-reactivity trigger and a forward load hint, so a child rule reacting to a parent field can reload every sibling, and a parent rule hinting into children loads the whole collection even if the lambda never reads it.
---

<!-- Managed by joist-codegen. Do not edit by hand; re-run codegen to update. -->

# Joist reactive hints

Reactive rules, fields, and reactions declare the data they depend on with a **reactive hint**. A hint
does **double duty**:

1. **Reverse (trigger):** when a hinted field changes, Joist walks the hint backwards to find which root
   entities must re-run.
2. **Forward (load):** before running each root's lambda, Joist populates the hint on that root, so the
   lambda can read it synchronously with `.get`.

Most hints are cheap. Either direction can pull a whole child collection into memory, and the forward
load is the one that surprises people. Both are covered below.

Authoritative documentation: <https://joist-orm.io/modeling/validation-rules/>,
<https://joist-orm.io/modeling/reactive-fields/>, <https://joist-orm.io/modeling/reactions/>

## Writing hints

```ts
"title"                                   // one field
["title", "author"]                       // several fields (an m2o leaf is loaded and reacted to)
{ author: "firstName" }                   // through a relation
{ books: ["title", "status"], firstName: {} } // mix leaves and relations: use an object, `{}` for leaves
{ author: ["favoriteBook", "currentDraftBook:ro"] } // `:ro` = load and read, but don't react
{ author_ro: "firstName:ro" }             // suffix every level to make a whole path read-only
```

Arrays may only contain strings; `["title", { author: "firstName" }]` doesn't type-check, so write
`{ title: {}, author: "firstName" }`. A `:ro`/`_ro` suffix (both spellings work) applies only to the key it's
on: `{ author_ro: "firstName" }` ignores the book changing authors, but still reacts to `firstName`.

The rule/field lambda gets a `Reacted<T, H>` view that exposes **only the hinted keys** (plus `idDb`,
`changes`, `transientFields`, and `fullNonReactiveAccess`). Reading an unhinted field is a type error —
add it to the hint, with `:ro` if it shouldn't trigger re-runs. `fullNonReactiveAccess` is an escape
hatch that silently opts out of reactivity; avoid it for data the result depends on.

Generated `isX` enum getters aren't on `Reacted`; compare with the enum: `b.status === BookStatus.Draft`.

## Which API

| API                                                    | Persisted? | Lambda gets     | Notes                                                       |
|--------------------------------------------------------|------------|-----------------|-------------------------------------------------------------|
| `config.addRule(hint, fn)`                             | —          | `Reacted<T, H>` | Validation; return `string`/`string[]`/`{ message, field? }`/`undefined` |
| `config.addRule(fn)` (no hint)                         | —          | entity          | Runs whenever the entity itself is created/updated          |
| `config.addCommitRule(hint, fn)`                       | —          | `Reacted<T, H>` | Runs after the SQL is written, so `em.find`/`em.query` work |
| `config.addReaction(hint, fn)`                         | —          | `Loaded<T, H>`  | Side effects on hint changes; must be idempotent            |
| `hasReactiveField(hint, fn)`                           | column     | `Reacted<T, H>` | Needs a DB column + `"derived": "async"` in `joist-config.json` |
| `hasAsyncReactiveField(loadHint, reactiveHint, fn)`    | column     | `Reacted` of `loadHint` | Async/SQL-computed; `reactiveHint` triggers but isn't loaded |
| `hasReactiveReference(...)`                            | FK column  | `Reacted<T, H>` | A derived m2o                                               |
| `hasReactiveProperty(hint, fn)`                        | no         | `Reacted<T, H>` | Computed on read; can itself be used in other hints         |

- Reactive fields are declared with an explicit type: `readonly numberOfBooks: ReactiveField<Author, number> = hasReactiveField("books", (a) => a.books.get.length);`
  then re-run `joist-codegen` after adding the column/config.
- Plain `hasProperty`/`hasAsyncProperty` can't be referenced from a reactive hint (Joist throws and asks
  for `hasReactiveProperty`), unless referenced with `:ro`.
- `em.find`/`em.query` throw inside `addRule` (in-flight data isn't flushed yet); use `addCommitRule`.
- After changing a reactive field's logic, backfill with `await em.recalc(entities)` and flush.
- Transition rules/reactions (`config.addTransitionRule`/`addTransitionReaction`) and `beforeFlush` take
  plain **load** hints, not reactive ones; see `joist-status-transitions`.

## The two cost shapes

**Shape #1 — rule on the child, hint reaches _up_ to the parent** (i.e. a rule on `Book` with
`{ author: ["currentDraftBook"] }`). When `Author.currentDraftBook` changes, Joist reverses the
`Book.author` m2o into the `Author.books` o2m and **loads the whole collection** to find the roots, then
re-runs every book's rule. This is intuitive: "change the author, and all its books re-check."

**Shape #2 — rule on the parent, hint reaches _down_ into a collection** (i.e. a rule on `Author` with
`{ books: "title" }`). When one `Book.title` changes, the reverse walk is cheap (one `book.author` hop).
But the hint is **also a load hint**: before the author's lambda runs, Joist populates `author.books`,
the **entire** collection — _even if the lambda only reads the author's own fields_.

> Shape #2 is the surprising one. `{ books: ["title"] }` reads like "react to book titles", but it also
> means "load all of this author's books before running this rule." The **hint, not the lambda body,
> decides what is loaded.**

Neither shows up as a test failure; they cost throughput and memory, and bite bulk jobs and hot paths.

### What it actually costs

- A collection is loaded **once per EntityManager** (later walks/populates reuse it), and loads for
  many roots are batched. The cost is memory for the whole collection, plus re-running the rule for
  every root found.
- Rules are triggered **per flush**, from the fields changed since the last flush — not per assignment.
  A job that sets `author.currentDraftBook` 100 times and flushes once walks once; a job that flushes
  (or creates a new `em`) per child pays `O(children × siblings)`.
- Creating or deleting an entity fires every hinted rule that reaches its type, regardless of fields.
  Deleting an `Author` reverse-walks `author.books` for every Book-rooted Shape #1 rule.

### Which reverse steps load collections

The reverse walk reverses each **traversed relation** in the hint:

- Reversing an **m2o** (`Book.author`) gives an **o2m** (`Author.books`): **loads the full sibling
  collection**.
- Reversing an **m2m** loads the full other-side collection (plus removed join rows).
- Reversing an **o2m** (`Author.books`) gives an **m2o** (`Book.author`): one entity per changed child.
- Reversing an **o2o** loads one entity.
- When the changed field is itself an m2o/poly being **reparented** (`book.author` moved), Joist also
  walks the **old** value(s), so both the old and new parent re-validate.

A **leaf** in the hint (`["title"]`, `["currentDraftBook"]`) is only a trigger for the reverse walk.
Forward, an m2o leaf is loaded (one entity) and an **o2m leaf like `"books"` loads the whole
collection** (and reacts to membership changes).

## How to avoid surprise loads

1. **Use `:ro` / `_ro` for data you read but don't need to react to.** It is still loaded (so `.get`
   works) but isn't reverse-indexed, so changes to it don't trigger the rule. Suffix each level of a
   path you don't want to react to.
2. **Hint only what the lambda needs.** If the rule doesn't read the collection, don't hint it.
3. **Root the rule where the frequently-changing field lives.** A check about the parent's own fields
   belongs on the parent.
4. **React only to fields that change rarely**; read the rest with `:ro`.
5. **For counts/aggregates over big collections, use SQL instead of loading:** `hasAsyncReactiveField`
   for fields (its `reactiveHint` triggers recalculation without loading), or `addCommitRule` with
   `em.findCount` for rules. Note the reverse walk through the `reactiveHint` still happens.
6. **Watch bulk jobs** that change a parent field once per child and flush per child.

To see which walks and loads actually happen, enable reaction logging
(<https://joist-orm.io/logging/reaction-logging/>).

## Worked examples

### Shape #2: a parent rule hinting into a child collection

```ts
// ❌ Every change to any book's title loads the author's ENTIRE `books` collection to run this rule,
// even though the lambda only reads the author's own status.
authorConfig.addRule({ status: {}, books: "title" }, (a) => {
  if (a.status !== AuthorStatus.Active) return "Inactive authors need review";
});

// ✅ The rule depends only on the author's status, so hint only that; no books are loaded.
authorConfig.addRule("status", (a) => {
  if (a.status !== AuthorStatus.Active) return "Inactive authors need review";
});
```

If the rule really needs a child field, keep the hint, but know each fire holds the whole collection in
memory; reserve it for collections the lambda reads and child fields that change rarely.

### Shape #1: a child rule reacting to a parent field

Invariant: "an unpublished book must be its author's `favoriteBook` or `currentDraftBook`."

```ts
// ❌ A bulk job that sets author.currentDraftBook per book (and flushes per book) reloads and
// re-validates all of the author's books each time.
bookConfig.addRule({ publishedAt: {}, author: ["favoriteBook", "currentDraftBook"] }, (b) => { ... });

// ✅ React to favoriteBook (which changes rarely); read currentDraftBook with `:ro`, so changing it
// doesn't re-run this rule for every sibling.
bookConfig.addRule({ publishedAt: {}, author: ["favoriteBook", "currentDraftBook:ro"] }, (b) => {
  if (b.publishedAt) return;
  const author = b.author.get;
  if (b !== author.favoriteBook.get && b !== author.currentDraftBook.get) {
    return `${b} is unpublished but neither the favorite nor the current draft`;
  }
});
```

The trade-off: with `:ro`, changing `currentDraftBook` alone no longer re-validates the books. Only use it
when that's acceptable, i.e. the field that matters is validated elsewhere or changes with a reacted one.

## Review checklist

- Every hinted collection is one the lambda reads; unneeded ones are removed.
- Data that's read but shouldn't trigger re-runs uses `:ro`/`_ro`.
- Child-rooted rules don't react to parent fields that change often (especially in bulk jobs).
- Aggregates over large collections use `hasAsyncReactiveField` / `addCommitRule` + SQL.
- No `em.find`/`em.query` inside `addRule`; no `fullNonReactiveAccess` for data the result depends on.
- New `ReactiveField`s have a column, `"derived": "async"` config, codegen re-run, and a backfill plan.
