import { knex } from "src/setupDbTests";

// Note this test infrastructure exist solely to test Joist itself, i.e. to use
// the low-level driver infra to setup/assert against data. Downstream applications
// should not copy this approach, and instead just use the factories and entities to
// setup and assert against test data.

let _nextId = 0;

/**
 * Re-create stable-ish test ids, but for our Joist internal-testing fixtures.
 *
 * (I.e. in tests for real applications, you'd just use the factories, which would
 * use the PostgresDriver's TestUuidAssigner).
 */
function nextId(): string {
  return `20000000-0000-0000-0000-${String(_nextId++).padStart(12, "0")}`;
}

beforeEach(() => (_nextId = 0));

// Only meant for testing Joist's internals; in real apps use factories instead.
export async function insertAuthor(row: { first_name: string; last_name?: string | null }): Promise<string> {
  const id = nextId();
  await knex
    .insert({
      id,
      created_at: new Date(),
      updated_at: new Date(),
      ...row,
    })
    .into("authors");
  return id;
}

export async function insertBookReview(row: { id: string; rating: number; book_id: string }): Promise<void> {
  await knex.insert(row).into("book_reviews");
}
