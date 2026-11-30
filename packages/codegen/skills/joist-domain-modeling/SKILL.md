---
name: joist-domain-modeling
description: Model entities in a Joist ORM app — the generated entity files and migration → codegen workflow, validation rules (config.addRule, addCommitRule, cannotBeUpdated), lifecycle hooks (beforeFlush, beforeCreate, beforeCommit, afterCommit), defaults (config.setDefault), cascade and soft deletes, derived values (getters, hasProperty, hasAsyncProperty, ReactiveFields), custom relations (hasManyThrough, hasManyDerived), and joist-config.json field options. Use when adding or changing an entity, a business rule, a hook, a default, a derived field, or a relation in `src/entities/<Entity>.ts`.
---

<!-- Managed by joist-codegen. Do not edit by hand; re-run codegen to update. -->

# Joist domain modeling

Joist generates the boilerplate for each table, and you put business logic in the hand-written entity
file: rules, hooks, defaults, derived values, and custom relations, all registered through the entity's
`config` at module load.

Authoritative documentation: <https://joist-orm.io/modeling/why-entities/>, and the other pages under
<https://joist-orm.io/modeling/>

Related skills: `joist-reactive-hints` (hints for reactive rules/fields), `joist-status-transitions`
(enum state machines), `joist-docs` (per-entity `.md` docs), `joist-test-factories` (testing).

## Files and workflow

| File (in the `entitiesDirectory`)  | Written by codegen  | Edit?                              |
|------------------------------------|---------------------|------------------------------------|
| `codegen/AuthorCodegen.ts`, `codegen/metadata.ts` | every run | **No**                     |
| `entities.ts` (barrel), `enums/*.ts` | every run          | **No**                             |
| `Author.ts`                        | once (a stub)       | **Yes** — all business logic       |
| `factories/newAuthor.ts`, `Author.test.ts` | once        | Yes                                |

Schema changes go: write a migration → apply it → run `joist-codegen` (i.e. `npm run joist-codegen`;
check `package.json`). Re-run codegen after **every** migration and every `joist-config.json` change;
it reads the live database. Joist works with any migration tool.

A new entity file looks like this:

```ts
import { AuthorCodegen, authorConfig as config } from "./entities";

export class Author extends AuthorCodegen {}

// remove once you have actual rules/hooks
config.placeholder();
```

- **Import other entities, `XxxCodegen`, and `xxxConfig` from `"./entities"`**, never from `"./Book"`:
  the barrel orders exports so base classes load before subclasses; direct imports cause
  `undefined` class errors at startup.
- All `config.*` calls run at module top level. Calling most of them later (i.e. inside a hook or
  function) throws, because config is locked once metadata boots (`config.afterMetadata(fn)` is the escape hatch
  for config that needs other entities' metadata).

## Validation rules

```ts
// Runs whenever this entity is created or updated
config.addRule((a) => {
  if (a.firstName === a.lastName) return "firstName and lastName must differ";
});

// Reactive: also runs when hinted data changes, even on other entities (see joist-reactive-hints)
config.addRule({ books: "title" }, (a) => {
  if (a.books.get.length > 10) return { field: "books", code: "too-many", message: "Too many books" };
});

// Built-in rules
config.addRule(cannotBeUpdated("ssn"));
```

- Return `undefined` to pass, or a message, list of messages, or `{ message, field?, code? }`.
- Failed rules make `em.flush()` throw `ValidationErrors` before any SQL is written.
- **Required fields are already validated**: codegen adds `newRequiredRule` for every NOT NULL column.
- Rules must not mutate entities (it throws); put changes in hooks, defaults, or reactions.
- `em.find`/`em.query` throw inside `addRule`, because the in-flight changes aren't written yet. For
  invariants that need a query (i.e. "only one active schedule per author"), use
  `config.addCommitRule`: same signature, but it runs after the SQL is written, before `COMMIT`, so
  queries see this flush's changes.
- Built-ins (from `joist-orm`): `cannotBeUpdated(field)` (immutable after create; optional
  `unless`/`if` condition), `cannotBeChanged(field)` (first set allowed, then immutable),
  `minValueRule`, `maxValueRule`, `rangeValueRule`, `mustBeSubType`.
- `config.addConstraintMessage("authors_ssn_unique", "SSN is already used")` turns a DB constraint
  violation into a friendly validation message.

## Lifecycle hooks

```ts
// Load hint is optional; the entity is typed as Loaded<T, H>
config.beforeFlush("books", (a) => {
  a.lastBookTitle = a.books.get.at(-1)?.title;
});

config.beforeCommit(async (a, ctx) => {
  // Same transaction as the writes, and ids are assigned: a good place to enqueue jobs
  await enqueueJob(ctx, "author-changed", a.id);
});

config.afterCommit((a, ctx) => {
  // After COMMIT: the only safe place for external API calls
  ctx.analytics.track("author-saved", a.id);
});
```

| Hook                                               | Runs                                       | May mutate? |
|----------------------------------------------------|--------------------------------------------|-------------|
| `beforeCreate` / `beforeUpdate` / `beforeFlush`    | early in `em.flush`, for new/changed/any dirty entities | yes; can create/update/delete others |
| `beforeDelete`                                     | early in `em.flush`, for deleted entities (not when `em.delete` is called) | yes |
| `afterValidation`                                  | after rules pass, before SQL               | no          |
| `beforeCommit`                                     | after SQL and commit rules, before `COMMIT`| no (enqueue jobs) |
| `afterCommit`                                      | after `COMMIT`                             | no (external calls) |

- The 2nd argument is your app's request context (the `contextType` in `joist-config.json`), passed
  through as-is. Use `entity.em` to reach the `EntityManager`.
- Hooks run at most once per entity per flush; entities created by hooks get their own hook pass.
- Hooks only run when the entity itself is dirty. To react to changes on other entities, use
  `config.addReaction(hint, fn)` (see `joist-reactive-hints`); reactions must be idempotent.
- `config.runHooksBefore(OtherEntity)` orders hooks when both are in the same flush.
- Prefer `setDefault` over `beforeCreate` for initial values.

## Defaults

```ts
config.setDefault("isPopular", false);                                      // fixed value
config.setDefault("notes", (b) => `Notes for ${b.title}`);                  // sync, applied in em.create
config.setDefault("order", { author: "books" }, (b) => b.author.get.books.get.indexOf(b) + 1); // at flush
config.setDefault("reviewer", "title", async (b) => b.em.findOne(Author, { lastName: b.title })); // async
```

- A default never overwrites a value the caller set, and a default returning `undefined` leaves the
  field unset.
- Defaults with a hint (or async ones) apply at `em.flush` (or `await em.setDefaults([b])`), so the
  value isn't there right after `em.create`.
- Column defaults from the database are generated as sync `setDefault`s, so they appear immediately.
- Test factories leave fields with defaults to those defaults.

## Derived values: which to use

| Need                                                     | Use                                                        |
|----------------------------------------------------------|------------------------------------------------------------|
| Computed from the entity's own fields                    | a plain `get fullName()` getter                            |
| Own fields, and used inside reactive hints               | `hasReactiveGetter`                                        |
| Computed from loaded relations                           | `hasProperty(loadHint, fn)` → `.load()`, or `.get` when populated |
| Same, but other reactive rules/fields depend on it       | `hasReactiveProperty(hint, fn)`                            |
| From a SQL query (counts, aggregates)                    | `hasAsyncProperty(async (a) => a.em.findCount(...))`       |
| Takes arguments                                          | `hasAsyncMethod(loadHint, (a, arg) => ...)`                |
| **Persisted** in a column (filterable/sortable in SQL), from own fields | column + `"derived": "sync"` + an `abstract`-implementing getter |
| **Persisted**, from other entities                       | column + `"derived": "async"` + `hasReactiveField(hint, fn)` |

```ts
export class Author extends AuthorCodegen {
  // Property types must be declared explicitly, or TypeScript hits circular inference errors
  readonly numberOfBooks: ReactiveField<Author, number> = hasReactiveField("books", (a) => a.books.get.length);
  readonly latestBook: Property<Author, Book | undefined> = hasProperty("books", (a) => a.books.get.at(-1));

  get fullName(): string {
    return `${this.firstName} ${this.lastName ?? ""}`.trim();
  }
}
```

- Use the lambda's entity parameter, never `this`, inside `hasProperty`/`hasReactiveField`/etc. callbacks
  (it throws).
- Properties and relations below can be named in populate hints (`em.load(Author, id, "latestBook")`)
  and are typed as loaded by `Loaded<Author, "latestBook">`.

## Custom relations

```ts
readonly reviews: Collection<Author, BookReview> = hasManyThrough((a) => a.books.reviews);
readonly author: Reference<BookReview, Author, never> = hasOneThrough((r) => r.book.author); // on BookReview
readonly reviewedBooks: Collection<Author, Book> = hasManyDerived(
  { books: "reviews" },
  { get: (a) => a.books.get.filter((b) => b.reviews.get.length > 0) }, // an object, not a bare lambda
);
readonly latestComment: Reference<Author, Comment, undefined> = hasOneDerived(
  { comments: {} },
  (a) => a.comments.get[0],
);
```

Self-referencing FKs (i.e. `authors.mentor_id`) also get generated recursive relations, i.e.
`mentorsRecursive` for the parents and `<o2m name>Recursive` for the children (`menteesRecursive` when
the o2m is named `mentees`).

## Deletes

- `config.cascadeDelete("books")`: `em.delete(author)` also deletes its books, running their hooks and
  rules. A database `ON DELETE CASCADE` does **not** run Joist hooks; prefer `cascadeDelete`.
- With `cascadeDelete("books")` on the parent and `cannotBeUpdated("author")` on the child, removing a
  book from `author.books` deletes it (orphan removal).
- A `deleted_at` column enables soft deletes: `entity.softDelete()`; collections' `.get` hides
  soft-deleted rows (`.getWithDeleted` shows them) and `em.find` excludes them.

## `joist-config.json`

Codegen validates the file strictly; unknown keys under `entities` fail. Common options:

```json
{
  "entities": {
    "Author": {
      "tag": "a",
      "fields": {
        "numberOfBooks": { "derived": "async" },
        "initials": { "derived": "sync" },
        "ssn": { "protected": true },
        "address": { "zodSchema": "AddressSchema@src/entities/types" }
      },
      "relations": {
        "books": { "orderBy": "order" },
        "comments": { "large": true }
      }
    }
  }
}
```

- `derived`: `"sync"`/`"async"` for persisted derived columns (see above).
- `protected`: generates a protected `setXxx()` method instead of a public setter, so only the entity's
  own methods can change it after creation.
- `zodSchema` / `superstruct`: types and validates a jsonb column.
- `orderBy` on a collection sets its default order; `large: true` for collections too big to load.
- `uniqueBy` on an entity is used by `em.upsert` to resurrect soft-deleted rows.
- Enums are modeled as enum tables (`id`, `code`, `name`) and generated as TypeScript enums.

## Common mistakes

- Editing `codegen/*` or `entities.ts` (overwritten), or forgetting to re-run codegen after a migration.
- Importing entities from their own files instead of `"./entities"`.
- Hand-writing required-field rules (codegen adds them).
- Querying in `addRule` (use `addCommitRule`), or mutating in rules, `afterValidation`, or commit hooks.
- External API calls in `before*` hooks or `beforeCommit` (the transaction may still roll back).
- Using `this` in property/field callbacks, or omitting the explicit property type.
- Expecting a hinted/async `setDefault` value right after `em.create`.
- Relying on DB `ON DELETE CASCADE` to run Joist logic.
- Non-idempotent reactions (they can run more than once per flush).
