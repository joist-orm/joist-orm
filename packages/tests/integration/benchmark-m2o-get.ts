import { strict as assert } from "node:assert";

import { type Loaded, Plugin, getInstanceData, runInTrustedContext, setDefaultEntityLimit } from "joist-orm";
import { bench, do_not_optimize, run, summary } from "mitata";

import { Author, Book } from "./src/entities";
import { newEntityManager, testDriver } from "./src/testEm";

/**
 * Measures `book.author.get` and a traversal that reads fields on both sides of the reference.
 *
 * The Map keeps Joist's entities, while the plain objects hold just the projected strings.
 * Run with `--expose-gc` to estimate how many extra heap bytes the first reference read retains per book.
 *
 * The entities are hydrated in memory, so no SQL runs, but `testEm` still needs a `DATABASE_URL`.
 * Set `BENCH_PLUGIN=1` to install a no-op visibility plugin and measure the plugin path.
 * Set `BENCH_OWN_RELATION=1` to try storing the reference directly on every book after first access.
 *
 * yarn exec tsdown && cd packages/tests/integration && \
 *   DATABASE_URL=postgres://joist:local@localhost:5435/joist_stock PLUGINS= \
 *   node --expose-gc --import tsx -r tsconfig-paths/register benchmark-m2o-get.ts
 */
async function main(): Promise<void> {
  const size = Number(process.env.BENCH_SIZE ?? 10_000);
  assert(Number.isSafeInteger(size) && size > 0);
  setDefaultEntityLimit(size * 3);

  // Hydrate authors and books in memory, so `book.author.get` instant-loads from the EM's identity map
  const em = newEntityManager();
  if (process.env.BENCH_PLUGIN === "1") em.addPlugin(new NoopVisibility());
  const authors = em.hydrate(Author, makeAuthorRows(size));
  const books = em.hydrate(Book, makeBookRows(size)) as Loaded<Book, "author">[];
  global.gc?.();
  const before = process.memoryUsage().heapUsed;
  const start = performance.now();
  if (process.env.BENCH_OWN_RELATION === "1") {
    // Store the same relation on the book to measure the cost of defining and reading an own property.
    for (const book of books) {
      Object.defineProperty(book, "author", { value: book.author });
      void book.author.get;
    }
  } else {
    for (const book of books) void book.author.get;
  }
  console.log(`First read of ${size} references: ${(performance.now() - start).toFixed(2)} ms`);
  if (global.gc) {
    global.gc();
    // Both readings follow garbage collection. Divide by the number of books because each has one author reference.
    console.log(`Retained bytes per book: ${Math.round((process.memoryUsage().heapUsed - before) / size)}`);
  }

  // The caller-side cache from the application code
  const cache = new Map<Book, Author>();
  for (let i = 0; i < size; i++) {
    assert.equal(books[i].author.get, authors[i]);
    cache.set(books[i], authors[i]);
  }
  const plain = books.map((book) => ({ title: book.title, author: { firstName: book.author.get.firstName } }));
  assert.equal(readEntities(), readPlainObjects());

  summary(() => {
    bench("book.author.get", () => {
      let n = 0;
      for (let i = 0; i < books.length; i++) n += getInstanceData(books[i].author.get).entityIndex;
      return do_not_optimize(n);
    });

    bench("book.author.get (trusted)", () => {
      return runInTrustedContext(() => {
        let n = 0;
        for (let i = 0; i < books.length; i++) n += getInstanceData(books[i].author.get).entityIndex;
        return do_not_optimize(n);
      });
    });

    bench("Map cache", () => {
      let n = 0;
      for (let i = 0; i < books.length; i++) n += getInstanceData(cache.get(books[i])!).entityIndex;
      return do_not_optimize(n);
    });

    bench("book.author (relation only)", () => {
      let n = 0;
      for (let i = 0; i < books.length; i++) n += books[i].author === undefined ? 0 : 1;
      return do_not_optimize(n);
    });
  });

  summary(() => {
    bench("book.title + book.author.get.firstName", () => do_not_optimize(readEntities()));
    bench("POJO title + author.firstName", () => do_not_optimize(readPlainObjects()));
  });

  await run();
  await testDriver.destroy();

  /** Sum both string lengths so the benchmark must follow every reference. */
  function readEntities(): number {
    let n = 0;
    for (const book of books) n += book.title.length + book.author.get.firstName.length;
    return n;
  }

  /** Sums the title and author name lengths for the plain objects. */
  function readPlainObjects(): number {
    // Separate loops let V8 specialize each loop for its own object shape.
    let n = 0;
    for (const book of plain) n += book.title.length + book.author.firstName.length;
    return n;
  }
}

/** A visibility plugin that allows everything, so we only measure the hook overhead. */
class NoopVisibility extends Plugin {
  override beforeGetField(): void {}

  override canViewEntity(): boolean {
    return true;
  }
}

function makeAuthorRows(size: number): Record<string, unknown>[] {
  return Array.from({ length: size }, (_, i) => ({
    id: i + 1,
    first_name: `a${i}`,
    created_at: new Date("2020-01-01T00:00:00.000Z"),
    updated_at: new Date("2020-01-02T00:00:00.000Z"),
  }));
}

function makeBookRows(size: number): Record<string, unknown>[] {
  return Array.from({ length: size }, (_, i) => ({
    id: i + 1,
    title: `b${i}`,
    author_id: i + 1,
    created_at: new Date("2020-01-01T00:00:00.000Z"),
    updated_at: new Date("2020-01-02T00:00:00.000Z"),
  }));
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
