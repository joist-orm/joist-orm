import { Author, Book, Tag } from "./src/entities";
import { newEntityManager, testDriver } from "./src/testEm";

/**
 * Measures a setter and the next read in the same EM. All relations start loaded, so this excludes SQL.
 * After building, run from packages/tests/integration:
 * DATABASE_URL=postgres://joist:local@localhost/joist_stock PLUGINS= node --import tsx -r tsconfig-paths/register benchmark-cache.ts
 */
async function main(): Promise<void> {
  const em = newEntityManager();
  const author = em.create(Author, { firstName: "Ann" });
  const tags = Array.from({ length: 10 }, (_, i) => em.create(Tag, { name: `t${i}` }));
  const books = Array.from({ length: 20 }, (_, i) => em.create(Book, { title: `b${i}`, author, tags }));
  const book = books[0];

  measure("setter only", (i) => {
    book.title = i % 2 ? "A" : "B";
    return book.title.length;
  });
  const other = em.create(Author, { firstName: "Sue" });
  const only = em.create(Book, { title: "C", author: other });
  measure("watched method (one book)", (i) => {
    only.title = i % 2 ? "C" : "D";
    return Number(other.taggedBooksWithTitle.isLoaded);
  });
  measure("watched method (20 books)", (i) => {
    book.title = i % 2 ? "A" : "B";
    return Number(author.taggedBooksWithTitle.isLoaded);
  });
  measure("unrelated collections", (i) => {
    author.firstName = i % 2 ? "Ann" : "Bob";
    return author.books.get.length + book.tags.get.length;
  });
  await testDriver.destroy();
}

/** Report the median and interquartile range in ns per write/read pair after V8 warms up. */
function measure(name: string, run: (i: number) => number): void {
  const samples: number[] = [];
  let checksum = 0;
  const count = 20_000;
  for (let round = -5; round < 21; round++) {
    const start = performance.now();
    for (let i = 0; i < count; i++) checksum += run(i);
    if (round >= 0) samples.push(Math.round(((performance.now() - start) * 1e6) / count));
  }
  // After five warm-ups the 21 sorted samples have quartiles at indexes 5, 10, and 15.
  samples.sort((a, b) => a - b);
  console.log(`${name}: ${samples[10]} ns (${samples[5]}–${samples[15]}), checksum ${checksum}`);
}

void main();
