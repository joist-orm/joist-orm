---
title: Read Locking
description: Protect read-only dependencies with PostgreSQL FOR SHARE locks
sidebar:
  order: 9.5
---

## Why Read Locking?

Oplocks protect rows being updated, not rows your business logic only reads.

For example, a business invariant might allow editing a child only while its parent's `status` is `draft`. After we read `status=draft`, another transaction could change it to `status=published`. Our decision to allow the edit is now based on stale data, even though we never write the parent ourselves.

Because Joist normally reads entities outside the flush transaction, a stricter (and more expensive) SQL isolation level on that transaction does not protect those earlier reads.

Joist can help prevent these race conditions by opting into PostgreSQL's `FOR SHARE` row locks with `assertUnchanged`. We still read the parent's `status=draft` outside the transaction as usual. During flush, **inside the transaction that commits our writes**, Joist reads the parent's version again to check whether anyone has changed or version-bumped the row since we loaded it.

If the version has changed, Joist fails the transaction. Otherwise, `FOR SHARE` holds a read lock on the row, preventing other transactions from updating or deleting it until our transaction commits. This closes the gap between checking the version and committing our decision.

There are three ways to opt into `FOR SHARE` locks:

1. Call `em.assertUnchanged(entity)` or `em.assertUnchanged(entity, fields)` explicitly.
2. Add `{ assertUnchanged: true }` to a reactive rule or reaction.
3. Configure `{ assertUnchanged: true }` or `{ assertUnchanged: "field" }` on a field in `joist-config.json`.

## Explicit Assertions

```typescript
const book = await em.load(Book, bookId, "author");
em.assertUnchanged(book.author.get);
book.notes = "Decision based on the author's current state";
await em.flush();
```

### Field Assertions

A row assertion fails the flush if anyone changes any column on the row. On busy rows, that can fail a long-running unit of work many times over, even when the fields it depends on haven't changed.

If a decision only depends on specific fields, pass their names:

```typescript
const plan = await em.load(Plan, planId);
// We only care that the draft we're writing into is still the plan's draft
em.assertUnchanged(plan, ["draftVersion"]);
// ...minutes of work that writes children into plan.draftVersion...
await em.flush();
```

During the flush, Joist still locks the plan's row `FOR SHARE`. It sends Postgres its last known `draft_version_id`, from the load or from an earlier flush, and Postgres compares it with the stored column. If another request publishes the draft and clears `plan.draftVersion`, the flush fails. If another request only renames the plan, the flush succeeds.

You can assert any field stored in a column, including:

- Primitives, enums, and arrays.
- Many-to-one references, which compare the foreign key.
- Polymorphic references, which compare whichever of their columns is set.
- `jsonb` fields, which compare the JSON value, so Postgres reordering the keys is not a change.
- Stored ReactiveFields and ReactiveReferences, which compare the column's stored value.
- Lazy fields. Until this `EntityManager` loads a lazy field, code can't have read it, so Joist skips it. A flush after the load checks it.

Asserting different fields of one entity in separate calls checks all of them. A row assertion on the same entity covers them all.

## Reactive Rules and Reactions

Reactive rules and reactions can request `FOR SHARE` read locks for all entities in their reactive hints by using the `assertUnchanged` option, but only when they actually run:

```typescript
config.addRule({ assertUnchanged: true }, { notes: {}, author: ["status", "maxBooks"] }, (book) => {
  // Validate using book.author.get.status and book.author.get.maxBooks
});
config.addReaction({ assertUnchanged: true }, { notes: {}, author: "status:ro" }, (book) => {
  // React using the author's current status
});
```

Note, be aware that this approach can overuse `FOR SHARE` locks: a broad reactive hint may lock many entities even if only a few reads are invariant-critical. Use explicit assertions or field-level configuration for narrower protection.

The options-first form matches reaction options such as `runOnce`. Reactive `addCommitRule` also supports this option.

## Field-Level Configuration

For fields that are always invariant-critical, like status fields, we can configure read-lock protection for the field just once in `joist-config.json`:

```json
{
  "entities": {
    "Publisher": {
      "tag": "p",
      "fields": { "status": { "assertUnchanged": true } }
    }
  }
}
```

Now any business logic that reads `publisher.status`, `publisher.statusDetails`, or `publisher.isDraft` automatically calls `em.assertUnchanged(publisher)`. This works in ordinary business logic, rules, reactions, and hooks without rule-level opt-in.

To protect only the field's value, instead of the whole row, use `"field"`:

```json
{
  "entities": {
    "Publisher": {
      "tag": "p",
      "fields": { "status": { "assertUnchanged": "field" } }
    }
  }
}
```

Now reading `publisher.status` calls `em.assertUnchanged(publisher, ["status"])`, so a concurrent change to `publisher.name` no longer fails the flush.

`"field"` also works on a ReactiveField (`"derived": "async"`). Reading its `.get` asserts the stored column when `.get` returns the stored value. When `.get` recomputes the value, the value comes from the entities in the field's hint, not from the column, so Joist doesn't assert the column.

## Scope and Limitations

Read dependencies remain protected for the lifetime of the EntityManager, including after successful flushes.

A row assertion is **row-level** protection: a version-bumping change to any field on the row can invalidate a read of `status`.

For example, if we read `publisher.status` as `draft` and another transaction changes only `publisher.name`, our flush still fails because the publisher's row version changed—even though its status is still `draft`.

A field assertion still **locks the whole row**, but **checks only the asserted columns**. The flush locks the row `FOR SHARE`, so other transactions can't update it until our transaction commits. The flush fails only if an asserted column differs from our loaded or saved value. (A `FOR KEY SHARE` lock wouldn't block ordinary updates, so another transaction could change the column between our check and our commit.)

Field assertions compare values rather than versions, using Postgres's equality for the column's type, i.e. `jsonb` ignores key order, and `citext` ignores case. Only a drift flag per column comes back, so large columns aren't read on every flush. Joist doesn't detect a value that changes and then changes back, i.e. `draft` to `published` to `draft`. Postgres may also store a saved value differently from what we sent, i.e. it rounds a `numeric(10, 2)` from `1.234` to `1.23`. The next check then reports drift, and the unit of work has to retry.

For [class table inheritance](../modeling/class-table-inheritance.md), Joist checks each asserted column in the table that stores it, i.e. it locks and reads a subtype's column in the subtype's table.

This protects **row drift**, not predicates or collection membership. For `{ author: "books" }`, the reached author and book rows are protected, but a newly inserted book is not detected. Membership invariants require a parent-row locking protocol followed by all writers, or a database constraint. Row assertions don't detect writes that bypass version bumps. Field assertions do, because they compare values.
