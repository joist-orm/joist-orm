# Joist ORM - Claude Development Notes

## Running Tests

To run tests in this project:

1. First navigate to the integration tests directory:
   ```bash
   cd packages/tests/integration/
   ```

2. Then run all tests using yarn:
   ```bash
   yarn test-stock
   ```

3. To run a specific test file:
   ```bash
   yarn test-stock [test-file-pattern]
   ```

   Each working copy runs its own `db` container, which Docker publishes on a random host port. The `test-*`, `migrate`, and `codegen` scripts look up that port via the root `run.sh`, so run tests through them. If you call `jest` directly, `PGPORT` stays unset, and the tests try the default port 5432 instead of this working copy's port. Run any other command that connects to the database through `run.sh` too, i.e. `../../../run.sh node --import tsx benchmark.ts`.

4. Each `test-*` variant has a dedicated database and the variants can run in parallel. Keep tests within each variant in one `jest --runInBand` process because its test files share that variant's database.

## Project Structure

- `/packages/orm/` - Core ORM implementation
- `/packages/tests/integration/` - Integration tests
- `/packages/graphql-codegen/` - GraphQL code generation
- `/docs/` - Documentation site

## Debugging

- `packages/tests/integration/src/testEm.ts` has a `console.log(sql)` in `recordQuery` that can be uncommented to log all SQL queries during tests
- Use `PLUGINS=` (empty) to disable the join-preloading plugin when running tests

## Important Notes

- Always use `yarn test` instead of `npm test`
- Tests should be run from the `packages/tests/integration/` directory
- The project uses Jest for testing
- Do not use extraneous local variables
- Avoid unnecessary allocations, particularly in hot spots or common code paths
- Do not use boilerplate comments that describe "what" the code is doing, only use comments to explain "why" or rationale
- Test assertions should use `toMatchEntity` as much as possible
- Never use `expect.objectContaining`, `toContain`, or `not.toContain`; use `toMatchObject` instead
- For DB row assertions, use `toMatchObject` on the whole array instead of per-row `length` checks, e.g. `expect(rows).toMatchObject([{ publisher_id: null }, { publisher_id: 1 }])`
- When asserting on emitted SQL, assert the full query string(s) via `expect(queries).toMatchInlineSnapshot(...)` (reset with `resetQueryCount()` and isolate the queries you care about); never partial-match with `toMatch`/regex fragments or `queries.find(...)`
- Use tagged ids for `em.load`/`em.loadAll` calls, e.g. `em.load(Author, "a:1")` not `em.load(Author, "1")`
- Put helper/private functions at the bottom of the file, exported/public functions at the top
