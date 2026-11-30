---
title: Test Utils
description: Documentation for Test Utils
---


## `run` Helper Method

While the `DeepNew` provided by Joist's [test factories](./test-factories.md) allows ergonomically asserting against entities without `await`s, it assumes that no other code (i.e. a separate `EntityManager`) has mutated the entities in the underlying database.

However, often it's desirable for your code-under-test to have a "clean slate" `EntityManager` that starts out completely empty, and isn't affected by your test's own setup code / own `EntityManager`, to avoid missing production bugs that only passed the tests b/c of a side effect in the test's `EntityManager`.

To support this, Joist provides a `run` function that will, given a context with your test's `em`, create a new context & `EntityManager` and run the code-under-test against it:

```typescript
import { run } from "joist-test-utils";

it("creates a book", async () => {
  const em = newEntityManager();
  // Given an author
  const a = newAuthor(em);
  // When we perform the business logic
  await run({ em }, (ctx) => performPostBook(ctx, { authorId: a.id, title: "t1" }));
  // Then we have a new book
  expect(a.books.get.length).toEqual(1);
  // And it has the right title
  expect(a.books.get[0].title).toEqual("t1");
});
```

Specifically, `run`:

1. Flushes the test's `em`, so the code-under-test sees the test's setup data in the database,
2. Creates a new context, with a new `EntityManager`, and passes it to the lambda,
3. Mirrors every write that the lambda's `EntityManager` **flushes** back into the entities of your test's `EntityManager`, and
4. Maps any entities returned by the lambda to the same entities in your test's `EntityManager`.

`run` does not flush the lambda's `EntityManager`, because the code-under-test should own its own unit of work (i.e. call `em.flush()` itself), just like it would in production. Changes that are never flushed, or are made with raw SQL, are not mirrored.

Because the writes are mirrored, we can immediately assert against `a.books.get` without needing to load "a 2nd `Author`" instance for the same row, which can be really common in tests that interact with a stateful database:

```typescript
const a1 = newAuthor(em);
await run({ em }, (ctx) => performPostBook(ctx, { authorId: a1.id, title: "t1" }));
// Example of what we _don't_ need to do: reload a1
const a1_2 = await em.load(Author, a1.id, "books");
expect(a1_2.books.get.length).toEqual(1);
```

`run` accomplishes this with a `RunPlugin` that it installs on the new `EntityManager`, which copies each flush's inserts, updates, and deletes into the test's `EntityManager`, without re-querying the database.

### Custom Contexts

The `ctx` passed to `run` only needs an `em` field, and by default the new context is a shallow copy of `ctx` with a new `EntityManager`.

If your application's context has other request-scoped values (i.e. the current user, or loaders), use `makeRun` to create a project-specific `run` that builds a context the same way production does:

```typescript
import { makeRun } from "joist-test-utils";

export const runMutation = makeRun<Context>((ctx) => newContext({ user: ctx.user }));
```

`runEach` (and `makeRunEach`) run a lambda once per value, each in its own new `EntityManager`, i.e. to test concurrent requests.
