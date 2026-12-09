import { Plugin, getInstanceData, runInTrustedContext, setDefaultEntityLimit } from "joist-orm";
import { bench, do_not_optimize, run, summary } from "mitata";

import { Author, Book } from "./src/entities";
import { newEntityManager, testDriver } from "./src/testEm";

/**
 * Measures `book.author.get` against a caller-side Map cache of the same value.
 *
 * The entities are hydrated in memory, so no SQL runs, but `testEm` still needs a `DATABASE_URL`.
 * Set `BENCH_PLUGIN=1` to install a no-op visibility plugin and measure the plugin path.
 *
 * yarn exec tsdown && cd packages/tests/integration && \
 *   DATABASE_URL=postgres://joist:local@localhost:5435/joist_stock PLUGINS= \
 *   node --import tsx -r tsconfig-paths/register benchmark-m2o-get.ts
 */
async function main(): Promise<void> {
  const size = 10_000;
  setDefaultEntityLimit(size * 3);

  // Hydrate authors and books in memory, so `book.author.get` instant-loads from the EM's identity map
  const em = newEntityManager();
  if (process.env.BENCH_PLUGIN === "1") em.addPlugin(new NoopVisibility());
  const authors = em.hydrate(Author, makeAuthorRows(size));
  const books = em.hydrate(Book, makeBookRows(size));
  for (const book of books) void book.author.get;
  if (authors.length !== size) throw new Error("bad hydrate");

  // The caller-side cache from the application code
  const cache = new Map<Book, Author>();
  for (const book of books) cache.set(book, book.author.get);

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

  await run();
  await testDriver.destroy();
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
