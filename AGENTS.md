# Architecture

- Keep visibility and trusted/untrusted checks at the boundary between user code and Joist internals (i.e. public field getters, `Plugin*` relation subclasses, and `EntityManager` entry points like `em.populate`). Do not check `isInTrustedContext()` or `canViewEntity` inside internal helpers or hot traversal paths (such as `loadHints.ts` or batchloaders); internal code operates on canonical state directly.

# Performance & Memory

- Do not add JS private `#` methods or getters to high-instantiation classes (relations, properties, `InstanceData`, entities), especially classes already using `private _...` helpers. Any `#` method or getter makes V8 add an 8-byte private-brand slot to every instance.
- JS private `#` fields do not add a brand slot and are fine on high-instantiation classes.
- In hot per-entity or per-row paths (batchloaders, flush, relations), avoid `for (const [k, v] of map)` and tuple-destructuring `for...of` loops when the loop doesn't need `await` or `break`. In V8, `for (const [k, v] of map)` allocates a `[k, v]` entry tuple even under TurboFan (64 B/entry) and allocates ~232 B/entry inside `async` functions; prefer `map.forEach(...)` or indexed `for (let i = 0; ...)` loops instead.

# Testing

- Use integration tests as the primary coverage: real PostgreSQL schema -> real introspection -> real codegen -> public ORM behavior.
- Do not add isolated-layer generator tests built from mocked metadata, fake tables, or manually hand-built descriptors. Mock metadata is not a replacement for real domain coverage.
  - The one exception is asserting that codegen *rejects* an invalid `joist-config.json`, which no integration test can reach, since the fixture would have to be broken for the whole package. Keep those beside the validation they cover, limited to the rejection itself and its boundary; anything the validation accepts belongs in the fixture.
- Reuse existing domain models and migrations. Add only the minimal real fields needed for the behavior under test.
- Assert runtime behavior and types through generated entities.
- Use inline snapshots only. Do not create `__snapshots__` files or directories.
- Structure every new or modified test with domain-specific `// Given`, `// When`, and `// Then` comments: setup, action under test, and expected behavior.
- Use `// And` before each additional distinct setup condition or mutation. For tests with multiple action/assertion phases, repeat `// When` and `// Then` for each phase.
- Comments must describe domain behavior, not mechanics such as "run the query" or "check the result".
