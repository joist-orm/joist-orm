import { type Loaded, setDefaultEntityLimit } from "joist-orm";

import { Author, AuthorSchedule, Book, BookAdvance, BookReview, Image } from "./src/entities";
import { newEntityManager, testDriver } from "./src/testEm";

type LoadedBook = Loaded<Book, "author">;

/**
 * Repeats the first `book.title + book.author.get.firstName` read on fresh entities, for `--cpu-prof`.
 *
 * Each round hydrates a new EntityManager, like a server handling a new request with warm code.
 * The three read functions run one after another so the profile attributes time to each step.
 */
async function main(): Promise<void> {
  const size = Number(process.env.BENCH_SIZE ?? 20_000);
  const rounds = Number(process.env.BENCH_ROUNDS ?? 100);
  setDefaultEntityLimit(size * 3);
  if (process.env.BENCH_POLLUTE === "1") pollute();
  const totals = { hydrate: 0, title: 0, relation: 0, get: 0, firstName: 0, second: 0 };
  let n = 0;

  for (let round = 0; round < rounds; round++) {
    let start = performance.now();
    const em = newEntityManager();
    const authors = em.hydrate(Author, makeAuthorRows(size));
    const books = em.hydrate(Book, makeBookRows(size)) as LoadedBook[];
    totals.hydrate += performance.now() - start;

    start = performance.now();
    n += firstTitles(books);
    totals.title += performance.now() - start;

    start = performance.now();
    n += firstRelations(books);
    totals.relation += performance.now() - start;

    start = performance.now();
    n += firstGets(books);
    totals.get += performance.now() - start;

    start = performance.now();
    n += firstFirstNames(authors);
    totals.firstName += performance.now() - start;

    start = performance.now();
    n += secondRead(books);
    totals.second += performance.now() - start;
  }

  // Skip nothing: the early rounds are a small share of a hundred rounds
  const reads = size * rounds;
  for (const [step, ms] of Object.entries(totals)) console.log(`${step}: ${((ms * 1e6) / reads).toFixed(1)} ns/entity`);
  console.log(`checksum ${n}`);
  await testDriver.destroy();
}

function firstTitles(books: readonly LoadedBook[]): number {
  let n = 0;
  for (let i = 0; i < books.length; i++) n += books[i].title.length;
  return n;
}

function firstRelations(books: readonly LoadedBook[]): number {
  let n = 0;
  for (let i = 0; i < books.length; i++) n += books[i].author === undefined ? 0 : 1;
  return n;
}

function firstGets(books: readonly LoadedBook[]): number {
  let n = 0;
  for (let i = 0; i < books.length; i++) n += books[i].author.get === undefined ? 0 : 1;
  return n;
}

function firstFirstNames(authors: readonly Author[]): number {
  let n = 0;
  for (let i = 0; i < authors.length; i++) n += authors[i].firstName.length;
  return n;
}

function secondRead(books: readonly LoadedBook[]): number {
  let n = 0;
  for (let i = 0; i < books.length; i++) n += books[i].title.length + books[i].author.get.firstName.length;
  return n;
}

/** Runs the ORM's shared read code against six entity types first, like an application with many entity types. */
function pollute(): void {
  const size = 2_000;
  for (let round = 0; round < 10; round++) {
    const em = newEntityManager();
    em.hydrate(Author, makeAuthorRows(size));
    em.hydrate(Book, makeBookRows(size));
    const children = [
      ...em.hydrate(BookReview, makeChildRows(size, "book_id")),
      ...em.hydrate(BookAdvance, makeChildRows(size, "book_id")),
      ...em.hydrate(Image, makeChildRows(size, "book_id")),
      ...em.hydrate(AuthorSchedule, makeChildRows(size, "author_id")),
    ] as any[];
    let n = 0;
    for (let pass = 0; pass < 3; pass++) {
      for (const child of children) {
        const parent = (child.book ?? child.author).get;
        n += child.idTagged.length + parent.idTagged.length + (child.isDeletedEntity ? 1 : 0);
        if (parent instanceof Book) n += parent.author.get.idTagged.length;
      }
    }
    if (n === 0) throw new Error("Expected the children to have parents");
  }
}

/**
 * Returns `id` as the driver would return it: a number for an `int` column.
 *
 * Set `BENCH_BIGINT=1` to get a string instead, as for a `bigint` column.
 */
function dbId(id: number): number | string {
  return process.env.BENCH_BIGINT === "1" ? String(id) : id;
}

function makeChildRows(size: number, parentColumn: string): Record<string, unknown>[] {
  return Array.from({ length: size }, (_, i) => ({
    id: dbId(i + 1),
    [parentColumn]: dbId(i + 1),
    created_at: new Date("2020-01-01T00:00:00.000Z"),
    updated_at: new Date("2020-01-02T00:00:00.000Z"),
  }));
}

function makeAuthorRows(size: number): Record<string, unknown>[] {
  return Array.from({ length: size }, (_, i) => ({
    id: dbId(i + 1),
    first_name: `a${i}`,
    created_at: new Date("2020-01-01T00:00:00.000Z"),
    updated_at: new Date("2020-01-02T00:00:00.000Z"),
  }));
}

function makeBookRows(size: number): Record<string, unknown>[] {
  return Array.from({ length: size }, (_, i) => ({
    id: dbId(i + 1),
    title: `b${i}`,
    author_id: dbId(i + 1),
    created_at: new Date("2020-01-01T00:00:00.000Z"),
    updated_at: new Date("2020-01-02T00:00:00.000Z"),
  }));
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
