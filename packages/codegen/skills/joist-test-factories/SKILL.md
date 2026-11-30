---
name: joist-test-factories
description: Write or refactor Joist entity and API-layer tests with generated newX test factories (newTestInstance), DeepNew graphs, toMatchEntity, and Given/When/Then structure; decide when run/makeRun EntityManager isolation is needed; test validation errors, reactive fields, and status transitions (withX factory opts). Use for any test that creates Joist entities.
---

<!-- Managed by joist-codegen. Do not edit by hand; re-run codegen to update. -->

# Joist test factories

Write focused tests that build their Given state with Joist's factories, keep typed references to those
entities through the action, and assert the same entities with `toMatchEntity`.

Authoritative documentation: <https://joist-orm.io/testing/test-factories/>,
<https://joist-orm.io/testing/entity-matcher/>, <https://joist-orm.io/testing/test-utils/>,
<https://joist-orm.io/goals/great-tests/>

## Rules

1. Create Given state with test factories. Never use the code under test (or the API being tested) to
   arrange its own preconditions.
2. Set only the fields and relations that define the scenario; let factories fill everything else.
3. Keep direct `const` references to the entities used in the action or assertions.
4. Keep using the factory-created `DeepNew` graph afterward; don't reload rows just to assert on them.
5. Entity tests use one `EntityManager` throughout. Use `run`/`makeRun` only for API-layer tests and
   other boundaries that need a separate production unit of work.
6. Assert entity state and relations with `toMatchEntity`, through the retained graph.
7. One behavior per test.

## Setup

Joist projects usually have a test setup file like this (names vary by project):

```ts
import { areEntitiesEqual, toMatchEntity } from "joist-orm/tests"; // or "joist-test-utils"

expect.extend({ toMatchEntity });
expect.addEqualityTesters([areEntitiesEqual]); // makes toEqual compare entities by identity

beforeEach(async () => {
  // Reset the database with the codegen-generated `flush_database()` stored procedure
  await knex.select(knex.raw("flush_database()"));
});
```

Each test gets an `EntityManager` from a project helper, conventionally `newEntityManager()` (some
projects wrap tests to provide a `ctx` with `ctx.em`; follow the project's existing tests). Factory ids,
`testIndex`, and factory relation reuse all assume the clean database from `flush_database`.

## Given, When, Then

```ts
it("updates a book's title", async () => {
  const em = newEntityManager();
  // Given a book with its original title
  const book = newBook(em, { title: "Before" });
  // When we change the book's title
  book.title = "After";
  // Then the book has the new title
  expect(book).toMatchEntity({ title: "After" });
});
```

An API-layer test uses `run` to give the code under test its own unit of work:

```ts
it("adds a book to an existing author", async () => {
  const em = newEntityManager();
  // Given an author with an existing book
  const author = newAuthor(em, { books: [{}] });
  const [existing] = author.books.get;
  // When the addBook endpoint adds another book
  await run({ em }, (ctx) => addBook(ctx, { authorId: author.id, title: "New book" }));
  // Then the author keeps the existing book and owns the new one
  expect(author).toMatchEntity({ books: [existing, { title: "New book" }] });
});
```

## Factories

Codegen writes one factory per entity (`src/entities/factories/newAuthor.ts` or similar), which you can
customize:

```ts
export function newAuthor(em: EntityManager, opts: FactoryOpts<Author> = {}): DeepNew<Author> {
  return newTestInstance(em, Author, opts, {});
}
```

Factories recursively fill required fields and relations, so pass only what the test is about:

```ts
// ❌ Most values are unrelated to the behavior under test
newAuthor(em, { firstName: "Ann", lastName: "Smith", age: 40, books: [{ title: "Before", order: 1 }] });
// ✅
newAuthor(em, { books: [{ title: "Before" }] });
```

Values worth passing: the value an assertion proves changed, two `{}` children for cardinality, a
specific relation whose identity matters, a value required by a unique key.

Build the graph in one call and destructure:

```ts
const author = newAuthor(em, { books: [{ title: "First", reviews: [{ rating: 5 }] }, { title: "Second" }] });
const [first, second] = author.books.get;
const [review] = first.reviews.get;
```

Controls:

- Pass an entity to use it for a relation; pass `{}` to force a new related entity.
- For m2o relations (**including optional ones**), factories reuse an obvious existing entity — the
  only one of that type in the `em`, or one created earlier in the same factory call — instead of
  creating a new one. Pass `{ use: entity }` to nominate one across the whole call, `{}` to force a
  new one, or `undefined`/`null` explicitly where it matters.
- Relations can reference entities by test id, i.e. `prequel: "b#1"` (the prefix is the entity's tag, the
  number its creation order in the `em`). `is: "b#1"` asserts an entity got that test id. Prefer plain
  destructured constants when the graph is small.
- Fields with an entity `config.setDefault` are left to that default, not filled by the factory.
- `useFactoryDefaults: false` skips the factory's custom defaults; `"none"` also skips required
  fields, only for tests of invalid/incomplete state.
- In factory defaults, use `testIndex` inside strings for unique values, i.e. `` name: `p${testIndex}` ``.
- `useExisting: (opts, existing) => existing.name === opts.name` in `newTestInstance`'s 4th argument
  makes "singleton" entities reuse a matching existing row.
- Debug surprising choices with `useLogging: true` on one call, or `setFactoryLogging(true)` globally.

Only add factory defaults that make entities valid across the whole suite. Factories are test-only;
never call them from production code.

## Derived and transition fields: `withX` opts

For async `ReactiveField`s and for enum fields with status transitions, codegen adds a `with<Field>`
factory opt that sets the value directly, without triggering the usual machinery:

```ts
newBookAdvance(em, { status: AdvanceStatus.Paid });     // created as Paid; `to: Paid` transition reactions fire
newBookAdvance(em, { withStatus: AdvanceStatus.Paid }); // created as Paid; no creation transition reactions
newAuthor(em, { withNumberOfBooks: 10 });               // pretend the derived value, without creating 10 books
```

Prefer real data when it's cheap (create the books); use `withX` when the real inputs are expensive or
irrelevant to the test. See `joist-status-transitions` for testing transitions.

## DeepNew: synchronous access to the Given graph

Factories return `DeepNew<T>`, so the factory-created graph is readable with `.get` and no `await`:

```ts
const author = newAuthor(em, { books: [{}] });
const [book] = author.books.get;
```

Avoid reload boilerplate like `await em.load(Author, author.id)` / `await author.books.load()`.
`DeepNew` only covers what the factory created; relations outside it need an intentional `populate`.

## `run` / `makeRun`: separate units of work

`run(ctx, fn)` (from `joist-orm/tests` or `joist-test-utils`):

1. Flushes the test `em` (so don't `await em.flush()` right before it).
2. Calls `fn` with a fresh context and `EntityManager`, like a production request.
3. Mirrors the writes that `fn` **flushes** back into the original test `em`'s entities.
4. Maps the result's entities back to the original `em`.

It doesn't flush `fn`'s `em`: the code under test must own its unit of work, as in production.
Unflushed changes, raw SQL, and writes outside Joist are not mirrored. `ctx` only needs an `em`; projects
with a richer context create a wrapper with `makeRun(contextFn)` (i.e. `runMutation`), and `runEach` runs
a callback once per value in parallel units of work.

Use `run` for resolvers, endpoints, jobs, and service entry points that create their own `em` in
production. Entity methods, hooks, rules, and helpers that take an existing entity/`em` don't need it.

## Flushing in entity tests

Flush only when the behavior needs it: validation rules, hooks, reactions, persisted reactive fields,
and DB constraints run on `em.flush()`. Needing a flush doesn't mean the test needs `run`.

```ts
it("rejects a book published before its author was born", async () => {
  const em = newEntityManager();
  // Given a book published before its author's birthday
  newBook(em, { publishedAt: jan1_1990, author: { birthday: jan1_2000 } });
  // When we flush, Then the book's validation rule fails
  await expect(em.flush()).rejects.toThrow("Book#1 cannot be published before its author was born");
});
```

Validation errors read like `Validation error: Book#1 ...`, where `#1` is the entity's creation order
in the `em`; match on the rule's message with `toThrow`.

To test a change to persisted state, flush the Given state first, then change and flush again.

## Assert with `toMatchEntity`

`toMatchEntity` is a `toMatchObject` for entities: it unwraps loaded relations, compares entity
identity, and prints concise ids in diffs. It reads relations with `.get` and **does not load** — the
graph must already be loaded (by the factory, a `populate`, or `run`'s mirroring).

```ts
expect(author).toMatchEntity({ firstName: "Ann", books: [book] }); // entity identity
expect(author).toMatchEntity({ books: [{ title: "First" }, { title: "Second" }] }); // nested values
expect(deleted).toMatchEntity({ isDeletedEntity: true });
```

- Don't map entities to POJOs to use `toEqual`.
- Unlike `.get`, `toMatchEntity` includes soft-deleted entities in collections.
- Assert side effects through the retained graph or the action's result, not by scanning
  `em.getEntities(Book)`: finding a new book in the `em` doesn't prove it's attached to the right author.

## Review checklist

- Given / When / Then, with the code under test as the single When.
- Given state uses minimal factory opts and doesn't call the code under test.
- Important entities have role-based `const` names (`existing`, `deleted`), not reloaded copies.
- Entity tests use one `em`; API-layer tests use `run`/`makeRun`; no flush right before `run`.
- Assertions use `toMatchEntity` on retained entities; no unnecessary `load()`/reloads.
- Each test covers one behavior.
