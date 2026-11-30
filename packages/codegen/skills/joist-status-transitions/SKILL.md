---
name: joist-status-transitions
description: Model enum status/state-machine fields in Joist with config.setTransitions, config.addTransitionRule, and config.addTransitionReaction. Use when an entity has a status-style enum (i.e. Pending -> Signed -> Paid) whose allowed changes, per-transition validation, or per-transition side effects (enqueueing jobs, creating children) need to be declared, reviewed, debugged, or tested, or when choosing between transition config and plain addRule/addReaction.
---

<!-- Managed by joist-codegen. Do not edit by hand; re-run codegen to update. -->

# Joist status transitions

Status-style enum fields (i.e. `BookAdvance.status` moving `Pending` → `Signed` → `Paid`) are state
machines. Joist has three entity `config` methods for them:

| Method                         | Answers                            | Runs                                            |
|--------------------------------|------------------------------------|-------------------------------------------------|
| `config.setTransitions`        | Which changes are possible?        | Synchronously, in the field's setter            |
| `config.addTransitionRule`     | When is a possible change allowed? | During `em.flush`/`em.recalc` reactions         |
| `config.addTransitionReaction` | What happens after a change?       | During reactions, or at commit with `phase`     |

Authoritative documentation: <https://joist-orm.io/modeling/status-transitions/>

## Quick Example

```ts
import { bookAdvanceConfig as config } from "./entities";

// Paid is terminal; Signed may go back to Pending when a signature is revoked
config.setTransitions("status", {
  Pending: ["Signed"],
  Signed: ["Paid", "Pending"],
  Paid: [],
});

// Only pay advances for published books
config.addTransitionRule("status", { to: "Paid" }, "book", (ba) => {
  if (ba.book.get.title === "Unpublished") return "Cannot pay an advance for an unpublished book";
});

// Enqueue the payment job once the change is about to commit
config.addTransitionReaction("status", { to: "Paid", phase: "commit" }, (ba, ctx) => {
  return addPaymentJob(ctx, ba);
});
```

## Codegen Wiring (do this first)

Joist codegen scans each entity file for these calls, and only then generates the types they need:

- States are the enum's **accessor names as strings** (`"Paid"`), not `AdvanceStatus.Paid` or the
  `"PAID"` code. Until codegen runs, the accepted state type is `never`, so a brand-new
  `setTransitions` call will not type-check — **re-run `joist-codegen` after adding the first call**.
- Codegen also adds a `with<Field>` test factory opt (i.e. `withStatus`), see Testing below.
- The scan is a regex: write the call literally as `config.setTransitions("status", ...)` /
  `config.addTransition...("status", ...)` in `src/entities/<Entity>.ts`, with the entity config
  imported `as config` and the field name as a string literal. Aliases, helper wrappers, or a
  variable field name hide the field from codegen.
- The field must be a (non-array) enum-table enum field.

## `setTransitions`: which changes are possible

```ts
config.setTransitions("status", { Pending: ["Signed"], Signed: ["Paid", "Pending"], Paid: [] });
```

- A state missing from the table, or mapped to `[]`, is terminal.
- Checked **synchronously in the setter**: `ba.status = AdvanceStatus.Pending` on a `Paid` advance
  throws `Cannot change status from Paid to Pending` immediately, not at `em.flush`.
- Creating an entity is not a transition, so a new entity may start in **any** state. Use a plain
  `config.addRule` if new entities must start in specific states.
- One table per field per config; calling it twice for the same field throws.

## `addTransitionRule`: when a possible change is allowed

`config.addTransitionRule(field, match, hint?, rule)` — returns an error message to reject, like `addRule`.

- Runs once **per recorded transition** that matches, during the reactions phase of `em.flush` (or
  `em.recalc`), before that transition's reactions. Each step of `Pending → Signed → Paid` in one
  flush is checked, unlike `addRule`, which only sees the final state.
- **Never runs on creation** (no `from` state). Use `addRule` for rules about the starting state.
- The `hint` is a **load hint only**: changing hinted data (i.e. `book.title`) does not re-run it;
  only a change to `field` does. Rules are not rechecked during final validation either.
- A rejection fails `em.flush` with a validation error, and that transition's reactions don't fire.
- Use it for "this change requires other data to be X" checks. Keep invariants that must always hold
  in `addRule`.

## `addTransitionReaction`: what happens after a change

`config.addTransitionReaction(name?, field, match, hint?, fn)` — `fn(entity, ctx, transition)`.

- Runs once **per matching transition**, in order, even if several happen in one flush. Plain
  `addReaction` would run once per batch of changes.
- **Fires on creation by default** when `to` matches (entering a state usually needs the same side
  effects either way). Opt out with `onCreate: false`, or by setting `from` (which never matches creation).
- Default `phase: "flush"` runs alongside reactions, so `fn` can change entities, including setting
  the same status again to chain more transitions in the same flush. Avoid ping-pong: callbacks that
  keep changing the state back and forth hit the `recalc looped too many times` limit.
- `phase: "commit"` runs like `beforeCommit`, after the SQL is written. Use it for enqueueing jobs
  and for any callback that reads a new entity's `id` (flush-phase callbacks may run before ids are
  assigned and are not retried). Commit callbacks don't run during `em.recalc`; they stay queued
  until the flush, and still run even if the state was changed back before the flush.
- The `hint` is a **load hint only**, like `beforeFlush`; only `field` changes trigger `fn`.
- Rejected transitions (by the table or a rule) don't fire reactions.
- Pass a unique `name` first when registering from a shared helper or loop; duplicate names throw.

## Matching

```ts
{ from?: State | State[]; to?: State | State[] }        // addTransitionRule
{ from?, to?, onCreate?: boolean, phase?: "flush" | "commit" } // addTransitionReaction
```

Omitting `from` or `to` matches any state; `{}` matches every transition.

## Read `transition`, not the entity's current state

Rules and reactions run after the assignment, so the entity may have already moved on. A `to: "Signed"`
reaction can see `ba.status === Paid` if it was paid in the same flush. Use the `transition` argument
(`{ from, to }`, with `from: undefined` for creation) for the state at the time of the change:

```ts
config.addTransitionReaction("status", { to: ["Signed", "Paid"] }, (ba, ctx, transition) => {
  // ❌ `ba.status` may already be Paid when handling the Signed transition
  // ✅ `transition.to` is the state this call is handling
  if (transition.to === AdvanceStatus.Signed) return addReadyToPayJob(ctx, ba);
  return addPaymentJob(ctx, ba);
});
```

Only the transition field is snapshotted; other fields are current values. Use `changes`/
`originalValue` when a rule needs prior values of other fields.

## New entities: assignments before the first flush are creation

Joist starts recording transitions for a new entity at its first reaction pass (`em.flush` or `em.recalc`).
So `em.create(BookAdvance, { status: Pending, ... })` followed by `ba.status = Paid` before the flush
is **creation as `Paid`**, not `Pending → Paid`: no rules run, and creation-matching reactions
(`to: "Paid"` without `from`) fire. This keeps `em.findOrCreate` and factories that set a default and
then the real status from looking like transitions.

## Modeling Tip: give each step its own state

Joist does not order reactions and transition reactions relative to each other. If two pieces of
logic both react to entering the same state and one depends on the other, they race.

Split the state instead, so each step hands off to the next:

```ts
// `Pending` used to both create approvers and wait for them, and could approve with zero approvers
config.setTransitions("status", {
  Opening: ["PendingDecision"],
  PendingDecision: ["Approved", "Rejected"],
});

config.addTransitionReaction("status", { to: "Opening" }, (approval) => {
  createApprovers(approval);
  approval.status = ApprovalStatus.PendingDecision;
});

config.addReaction({ status: {}, approvers: "status" }, (approval) => {
  if (!approval.isPendingDecision) return;
  if (approval.approvers.get.every((a) => a.isApproved)) approval.status = ApprovalStatus.Approved;
});
```

## Choosing the right tool

- "This status change is never possible" → `setTransitions`.
- "This change is possible only if other data is X" → `addTransitionRule`.
- "This must always be true in state X, including on creation" → `addRule`.
- "Do this when entering/leaving state X" → `addTransitionReaction`.
- "Keep this derived from current data, whenever it changes" → `addReaction` or a `ReactiveField`.
- "Enqueue a job / need the new id" → `addTransitionReaction` with `phase: "commit"`.

## Inheritance

Transition config is inherited by subtypes. A subtype `setTransitions` table and rules **add
restrictions** (every table must allow a change), and both base and subtype reactions fire.

## Testing

Factories that set the status fire creation-matching reactions, like production:

```ts
// Created as Paid, and `to: "Paid"` reactions fire (i.e. the payment job is enqueued)
const paid = newBookAdvance(em, { status: AdvanceStatus.Paid });
// Created as Paid, "don't ask why": no creation transition is recorded, so no reactions fire
const alreadyPaid = newBookAdvance(em, { withStatus: AdvanceStatus.Paid });
```

Use `withStatus` for Given state that should already be in a state without its side effects. Later
changes still fire normally. To test a rule or reaction, create the entity in its `from` state, flush,
then change the status and flush:

```ts
it("rejects paying an advance for an unpublished book", async () => {
  // Given a signed advance for an unpublished book
  const ba = newBookAdvance(em, { withStatus: AdvanceStatus.Signed, book: { title: "Unpublished" } });
  await em.flush();
  // When the advance is paid
  ba.status = AdvanceStatus.Paid;
  // Then the payment rule rejects it
  await expect(em.flush()).rejects.toThrow("Cannot pay an advance for an unpublished book");
});
```

## Review Checklist

- `joist-codegen` was re-run after adding the first transition call for a field.
- States are accessor strings (`"Paid"`), and calls use `config.` with a literal field name.
- Starting-state rules use `addRule`; transition rules don't expect to run on creation.
- Reactions that shouldn't fire on creation use `onCreate: false` or a `from`.
- Jobs and `id` reads use `phase: "commit"`.
- Callbacks read `transition.to`/`from` rather than the entity's current status.
- No two reactions on the same state depend on each other; split the state instead.
- Tests use `withStatus` for Given state, and `status` when the creation side effects matter.
