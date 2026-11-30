---
name: joist-partial-updates
description: Implement, review, or debug Joist partial-update / save endpoints (GraphQL, REST, RPC) with em.upsert, setDeepPartial, setPartial, createPartial, and incremental collection `op`s. Use when input is loosely typed (`T | null | undefined`), null means "unset", or a parent is saved with a mix of new, updated, removed, and deleted children — especially when debugging duplicate children, accidental collection clearing, or "<child> <parent> is required" errors.
---

<!-- Managed by joist-codegen. Do not edit by hand; re-run codegen to update. -->

# Joist partial updates & upsert

Joist's normal `em.create` / `entity.set` are strict and reject `string | null | undefined` input. The
partial APIs accept transport-shaped input (i.e. GraphQL-generated input types) and follow the usual
partial-update conventions: omitted fields are unchanged, `null` means "unset", and collections can be
updated incrementally.

Pass the transport input straight through to these APIs. Do not load the existing graph and write your
own reconciliation (diffing child arrays, matching rows by position) — ids and `op`s already express it.

Authoritative documentation: <https://joist-orm.io/features/partial-update-apis/>

## Which API

| API                                 | Sync? | Nested children / `op`? | Use for                                       |
|-------------------------------------|-------|-------------------------|-----------------------------------------------|
| `await em.upsert(Author, input)`    | async | yes                     | Create-or-update by `id`; the usual resolver  |
| `await author.setDeepPartial(input)`| async | yes                     | Same as `upsert`, on an already-loaded entity |
| `author.setPartial(input)`          | sync  | no (flat fields only)   | Flat scalar/reference updates                 |
| `em.createPartial(Author, input)`   | sync  | no (flat fields only)   | Always creates, from flat nullable input      |

`setPartial` and `createPartial` don't understand nested child objects or `op`/`delete`/`remove` keys —
use `upsert` or `setDeepPartial` for those. `upsert` returns the entity; it's async because it loads
entities by `id`, loads current relations, and may look up soft-deleted rows to resurrect (see below).

```ts
import { type DeepPartialOrNull } from "joist-orm";

async function saveAuthor(ctx: Context, input: SaveAuthorInput): Promise<Author> {
  const author = await ctx.em.upsert(Author, input as DeepPartialOrNull<Author>);
  await ctx.em.flush();
  return author;
}
```

The cast is fine only after checking that the input's field names, ids, and nested shapes match the
entity graph; it doesn't make an incompatible payload safe.

## Field semantics

| Input                    | Scalar / reference                                        | Collection                        |
|--------------------------|-----------------------------------------------------------|-----------------------------------|
| omitted or `undefined`   | unchanged                                                 | unchanged                         |
| `null`                   | optional: unset; required: **validation error at flush**  | cleared (`upsert`/`setDeepPartial`)|
| a value / array          | set                                                       | exhaustive replace, unless `op`s  |

- Don't globally normalize `null` to `undefined`: that removes the caller's ability to unset a field.
- Don't use `??` in mappers where `null` and omission mean different things.
- `id` may be a tagged id (`"a:1"`) or omitted/`null` to create. A nested o2o/m2o object *without* an
  `id` updates the currently-related entity if there is one, instead of creating a new one.

## Collections: exhaustive vs incremental

**Exhaustive (default).** The array is the complete desired membership:

```ts
await em.upsert(Author, {
  id: "a:1",
  books: [{ id: "b:1", title: "Updated" }, { title: "New book" }],
});
```

Every existing child **not listed** is removed from the collection. For most o2ms that unsets the
child's FK, so a required parent fails validation (`Book author is required`). If the o2m is
`cascadeDelete` and the child's FK can't change, omitted children are **hard-deleted** instead. Only
use exhaustive arrays when the caller really knows and sends every child.

**Incremental.** Any child with an `op` switches the whole collection to incremental mode:

```ts
await em.upsert(Author, {
  id: "a:1",
  books: [
    { id: "b:1", op: "include", title: "Updated" }, // update (and ensure membership)
    { op: "include", title: "New book" },           // create and add
    { id: "b:2", op: "remove" },                    // detach, don't delete
    { id: "b:3", op: "delete" },                    // delete
  ],
});
```

| `op`          | Behavior                                                                                    |
|---------------|---------------------------------------------------------------------------------------------|
| `include`     | Create or update the child and add it. For an o2m, this sets the child's parent, so an `id` from **another parent reparents it**. |
| `remove`      | Detach without deleting. Usually invalid when the child's parent relation is required.     |
| `delete`      | `em.delete` the child; if the child has a `deletedAt` field, **soft-delete** it instead.    |
| `incremental` | No-op placeholder that only turns on incremental mode.                                      |

Rules:

- If any child has an `op`, **every** child must have one (including bare ids/entities), or `upsert`
  throws `` If any child sets the `op` key, then all children must have the `op` key. `` — after the
  other children's ops were already applied, so treat the EntityManager as dirty.
- `op: null`/`op: undefined` count as "no op", so an optional `op` field in the input type is fine.
- An **empty array always clears** the collection. For "no changes", omit the key; if a payload builder
  must emit it, send `[{ op: "incremental" }]`.
- `op` is an input-only hint, not an entity field. (If the entity really has an `op`, `delete`, or
  `remove` field, that marker is disabled.)
- Legacy `{ id, delete: true }` / `{ id, remove: true }` markers still work in exhaustive arrays, but
  prefer `op`. Legacy `delete: true` always hard-deletes, even for soft-deletable entities.

## Identity: always send ids

A nested object without an `id` is a request to create. Joist does **not** match active children by
content, sort order, or unique constraints: `uniqueBy` (configured in `joist-config.json`) is only used
to **resurrect soft-deleted rows**. An id-less child that duplicates an active row is inserted as a new
row (or fails, if a database unique constraint catches it). For o2m children the parent FK is added to
the resurrection lookup automatically.

So, end to end:

1. Query and return ids for the parent and every editable nested entity.
2. Keep them in client state; key UI rows by id, never by array index.
3. Send retained rows as `{ id, op: "include", ...changes }`, new rows as `{ op: "include", ... }`, and
   flip deleted rows to `op: "delete"` (or `"remove"`) in place.
4. Apply the same rules recursively to grandchildren.

React apps can use [form-state](https://github.com/homebound-team/form-state/), which knows Joist's `op`
semantics and produces only-what-changed payloads.

## Transport shape

Make inputs mirror the entity graph so the resolver stays thin:

```graphql
enum UpsertOp { include remove delete incremental }

input SaveAuthorInput { id: ID, firstName: String, books: [SaveBookInput!] }
input SaveBookInput { id: ID, op: UpsertOp, title: String }
```

- GraphQL: keep the difference between omitted and explicit `null` (`T | null | undefined`).
- REST/JSON: omission means unchanged; don't synthesize missing keys while decoding.
- gRPC/Protobuf and similar: a plain repeated field can't distinguish omitted from empty, so wrap it
  (i.e. a message in a `oneof`, or a field mask) so "unchanged" never decodes to `[]`.

**Authorize what you pass in.** Joist enforces persistence rules, not permissions: check every nested
`id` belongs to the caller's tenant/scope, and that each requested reparent (`include` of another
parent's child), `remove`, or `delete` is allowed.

If the API has convenience fields with no entity equivalent (i.e. a textarea expanding into rows), add a
small mapper that only changes representation — it must still preserve `null` vs omission.

## Failure signatures

- **`<Child> <parent> is required` after saving a parent** — an id-less or incomplete array was treated
  as exhaustive: new children were created and the omitted existing ones detached. Send ids, and send
  either the complete array or `op`s.
- **Duplicate children after each save** — ids were dropped somewhere (query, DTO, form state), so every
  row is created again. Fix the id round-trip; don't match on the server.
- **All children disappear on a no-change save** — the payload had `children: []`. Omit the key.
- **`If any child sets the op key...`** — mix of children with and without `op`; give all of them one.
- **A child moved to another parent** — `op: "include"` with an `id` owned by a different parent.
- **Input type doesn't match** — target `DeepPartialOrNull<Entity>` and add a narrow mapper; don't
  loosen unrelated types or build a reconciliation layer.

## Testing

- Create the existing graph with test factories (see `joist-test-factories`), not with `upsert` itself.
- Call the real resolver/endpoint through `run` (or the project's `makeRun` helper), then assert the
  retained factory entities with `toMatchEntity` — no manual flush-and-reload.
- Test what's yours: that ids and `op`s survive your transport and mapping. Don't re-test Joist's own
  collection semantics (`[]` vs omitted, `remove` vs `delete`, mixed-`op` errors).

```ts
it("updates one book and leaves the others alone", async () => {
  const em = newEntityManager();
  // Given an author with two books
  const author = newAuthor(em, { books: [{ title: "Before" }, { title: "Other" }] });
  const [updated, other] = author.books.get;
  // When the save endpoint updates one book incrementally
  await run({ em }, (ctx) => saveAuthor(ctx, { id: author.id, books: [{ id: updated.id, op: "include", title: "After" }] }));
  // Then the author still has both books, and only the first one changed
  expect(author).toMatchEntity({ books: [{ title: "After" }, other] });
});
```

When asserting an `op: "delete"`, remember soft-deletable children are only soft-deleted (assert their
`deletedAt`), and `toMatchEntity` still lists soft-deleted children in collections.

## Review checklist

- The resolver is a thin `upsert`/`setDeepPartial` call, not a reconciliation engine.
- Nested input uses `upsert`/`setDeepPartial`, not `setPartial`/`createPartial`.
- Every editable nested entity's id is queried, kept in client state, and sent back.
- Each collection is intentionally exhaustive or incremental; incremental ones give every child an `op`.
- No "no changes" path can emit `[]`; omitted fields stay omitted and `null` stays `null`.
- `remove` is only used where the child's parent relation is optional.
- Nested ids and `include`/`remove`/`delete` ops are authorized.
