---
name: joist-docs
description: Read and write a Joist project's per-entity Markdown docs (`<Entity>.md` next to `<Entity>.ts`) when working on an entity, its API layer, background jobs, or tests. Add only durable, non-obvious domain knowledge that helps readers understand a business rule or avoid a likely mistake; prioritize succinctness and clarity. Also covers how `## Overview` and `## Fields`/`### fieldName` sections sync into JSDocs on joist-codegen runs when `docs` is enabled in joist-config.json.
---

<!-- Managed by joist-codegen. Do not edit by hand; re-run codegen to update. -->

# Entity docs (`<Entity>.md`)

Joist projects can keep domain docs in Markdown files next to their entities: `src/entities/Author.ts` ↔
`src/entities/Author.md` (same basename, in the configured `entitiesDirectory`). They hold the **why**
that code can't: business rationale, worked scenarios, gotchas, domain vocabulary, and cross-entity
workflows. They're written for both humans and agents — you are a primary audience.

Read routinely; write selectively:

1. **Read** the sibling `.md` before working on an entity, for domain context.
2. **Write** only when a concise addition gives future readers important context they can't easily get
   from the code or existing docs. Leaving the docs unchanged is often the right outcome.

Authoritative documentation: <https://joist-orm.io/modeling/documentation/>

## 1. Read it first

Before editing an entity, its API layer (resolvers/endpoints), a job that touches it, or its tests, open
`<Entity>.md` if one exists. It often explains things you'd otherwise reverse-engineer or get subtly wrong:

- **Business rationale** — why an entity or field exists and what real-world thing it models.
- **Worked scenarios** — concrete walkthroughs with real values ("when a book is withdrawn, its
  advances are ...").
- **Gotchas** — values that look stale but aren't, ordering requirements, special cases.
- **Domain vocabulary** — statuses, flags, and other terms that are esoteric unless you know them.

Follow relative links (`[Book](Book.md)`, sometimes with anchors like `Book.md#definitions`) into related
docs. A missing or thin doc is not by itself a reason to add content.

## 2. How the file maps to code

When `joist-config.json` has `"docs": true`, every `joist-codegen` run syncs these files into JSDocs.
(If it's not enabled, the `.md` files are plain documentation.)

**Only two heading shapes are parsed; everything else is free-form narrative:**

| `.md` section                           | Syncs to                                            |
|-----------------------------------------|-----------------------------------------------------|
| `## Overview` (body)                    | the entity class JSDoc in `<Entity>.ts`             |
| `## Fields` → `### <fieldName>` (body)  | that member's JSDoc (see below for which file)      |
| any other `## Section`                  | nothing; lives only in the `.md`, preserved verbatim |

- Schema fields (primitives, enums, relations) get their JSDoc in the generated
  `codegen/<Entity>Codegen.ts`; hand-written members (getters, properties, reactive fields) get it in
  `<Entity>.ts`.
- Synced JSDocs are tagged `@generated <Entity>.md`: edit the `.md`, not the JSDoc.
- **The `.md` wins.** Codegen first backfills the `.md` with hand-written JSDocs from `<Entity>.ts` for
  members (or an overview) the `.md` doesn't have yet, then writes the `.md` back over the JSDocs. So a
  JSDoc you write in `<Entity>.ts` is migrated into the `.md`, but editing an already-synced JSDoc gets
  overwritten.
- Only entities are synced; enum files are not.

### Field-heading rules (easy to get wrong)

- `### <fieldName>` must be the bare member name: the parser matches `### \w+` only.
  `` ### `numberOfBooks` `` or `### numberOfBooks (derived)` is not a field heading — worse, its line is
  appended to the **previous** field's body, so it leaks into that field's JSDoc.
- It must be the exact name of a field, relation, or property, and sit under `## Fields`. Any other `##`
  heading ends the fields section, so keep all field entries together in one `## Fields` section
  (conventionally last).
- Methods don't sync; only fields, getters, properties, and relations do.

## 3. Choose what is worth documenting

Add a note only when the knowledge is durable, non-obvious, and useful for a future domain decision or
for avoiding a likely mistake. Candidates (not a checklist to fill):

- **Why** an entity or field exists, or what it really models.
- A non-obvious business rule, invariant, or exemption.
- A gotcha: a value that looks stale but isn't, an ordering requirement, a special-cased type.
- A cross-entity interaction or workflow that isn't visible from one file.
- Domain vocabulary a newcomer wouldn't know.
- A worked scenario that resolves an ambiguity a short explanation can't.

**Omit** what the code already says, transient implementation details, exhaustive edge-case lists, and
recaps of the work you just did. Don't repeat knowledge documented elsewhere; link to it. Correct
outdated guidance instead of appending a competing explanation.

**Where to put it:**

- About one field → a `### <fieldName>` block under `## Fields` (shows on hover in the IDE).
- The entity's purpose → a short `## Overview`.
- Longer explanations or cross-entity workflows → a free-form `##` section, linked from field docs if
  needed. Keep synced JSDocs short enough to read on hover.

**Style:**

- Lead with business meaning and why. Plain language; state each fact once.
- Default to one sentence per field and one short paragraph for an overview.
- Use a single `I.e. ...` example with concrete values only when it clarifies a difficult rule.
- Cross-link entities with relative links (`[Book](Book.md)`); put field/entity names in backticks.
- Before finishing, delete any sentence that doesn't add necessary meaning.

## 4. Workflow to add or update a doc

1. Edit `<Entity>.md` (create it only if needed; the basename must equal the entity, i.e. `Author.md`).
   Use the exact member name as a `### ` heading under `## Fields`.
2. Run the project's codegen script (usually `npm run joist-codegen` / `yarn joist-codegen`; check
   `package.json`).
3. Check that the `@generated <Entity>.md` JSDoc appears on the class (`<Entity>.ts`) or field
   (`codegen/<Entity>Codegen.ts`, or `<Entity>.ts` for hand-written members).
4. Commit the `.md` together with the regenerated `.ts` files.

Never hand-edit `@generated <Entity>.md` JSDocs or anything under `codegen/`; edit the `.md` and re-run
codegen.

## Skeleton for a new doc

Include only the sections and fields that need explanation. Keep `## Fields` alone on its line (no trailing
comments), or the field headings under it won't be parsed.

```markdown
# Author

## Overview

<What this entity models and why it exists, in business terms. One short paragraph.>

## <Some Business Concept>

<Only if needed: free-form rationale, scenarios, or gotchas. Not synced.>

## Fields

### numberOfBooks

<Usually one sentence: why it exists or the important non-obvious rule.>
```
