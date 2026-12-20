import { type Loaded, type New, assertLoaded, setDefaultEntityLimit } from "joist-orm";
import { bench, do_not_optimize, run } from "mitata";

import { Author, Book, Color, Comment, Image, ImageType, SmallPublisher, Tag } from "./src/entities";
import { newEntityManager, testDriver } from "./src/testEm";

/**
 * Measures `.get` on each relation type, to find per-call overhead like allocated opts objects.
 *
 * Watch mitata's bytes-per-iteration column as well as the time. I.e. `{ withDeleted: false }`
 * opts showed up as ~32 bytes per `.get` on relations whose `doGet` is too large for V8 to inline.
 *
 * The entities are created in memory and never flushed, so every relation is already loaded and
 * no SQL runs, but `testEm` still needs a `DATABASE_URL`.
 *
 * yarn exec tsdown && cd packages/tests/integration && \
 *   DATABASE_URL=postgres://joist:local@localhost:5435/joist_stock PLUGINS= \
 *   node --import tsx -r tsconfig-paths/register benchmark-relation-get.ts
 */
async function main(): Promise<void> {
  const size = 5_000;
  setDefaultEntityLimit(size * 10);

  // Each author gets 5 tags, an image, a book, and a comment on that book
  const em = newEntityManager();
  const tags = [1, 2, 3, 4, 5].map((i) => em.create(Tag, { name: `t${i}` }));
  const authors: New<Author>[] = [];
  const books: Loaded<Book, "author">[] = [];
  const comments: Loaded<Comment, "parent">[] = [];
  const publishers: Loaded<SmallPublisher, "logoColors">[] = [];
  for (let i = 0; i < size; i++) {
    const author = em.create(Author, { firstName: `a${i}`, tags });
    em.create(Image, { fileName: `i${i}`, type: ImageType.AuthorImage, author });
    const book = em.create(Book, { title: `b${i}`, author });
    authors.push(author);
    books.push(book);
    comments.push(em.create(Comment, { parent: book }));
    const publisher = em.create(SmallPublisher, { name: `p${i}`, logoColors: [Color.Red, Color.Blue] });
    assertLoaded(publisher, "logoColors");
    publishers.push(publisher);
  }

  // References
  bench("m2o book.author.get", () => countSet(books, (b) => b.author.get));
  bench("o2o author.image.get", () => countSet(authors, (a) => a.image.get));
  bench("poly comment.parent.get", () => countSet(comments, (c) => c.parent.get));
  bench("reactive ref author.favoriteBook.get", () => countSet(authors, (a) => a.favoriteBook.get));
  bench("custom ref author.latestComment.get", () => countSet(authors, (a) => a.latestComment.get));

  // Collections
  bench("o2m author.books.get", () => sumLengths(authors, (a) => a.books.get));
  bench("m2m author.tags.get", () => sumLengths(authors, (a) => a.tags.get));
  bench("m2m author.tags.getWithDeleted", () => sumLengths(authors, (a) => a.tags.getWithDeleted));
  bench("m2m author.tags.get.includes(tag)", () => {
    let matches = 0;
    for (const author of authors) {
      for (const tag of tags) {
        if (author.tags.get.includes(tag)) matches++;
      }
    }
    return do_not_optimize(matches);
  });
  bench("reactive m2m author.bestReviews.get", () => sumLengths(authors, (a) => a.bestReviews.get));
  bench("custom collection author.reviews.get", () => sumLengths(authors, (a) => a.reviews.get));
  bench("recursive author.mentorsRecursive.get", () => sumLengths(authors, (a) => a.mentorsRecursive.get));
  bench("enum publisher.logoColors.get", () => sumLengths(publishers, (p) => p.logoColors.get));

  // Changing one author's first name invalidates every author's cached reviews.
  bench("author.reviews.get after a write", () => {
    const author = authors[0];
    author.firstName = author.firstName === "a0" ? "other" : "a0";
    return sumLengths(authors, (a) => a.reviews.get);
  });

  await run();
  await testDriver.destroy();
}

/** Counts how many of `entities` have `fn` set, so V8 can't drop the `.get` calls. */
function countSet<T>(entities: readonly T[], fn: (entity: T) => unknown): unknown {
  let n = 0;
  for (let i = 0; i < entities.length; i++) n += fn(entities[i]) === undefined ? 0 : 1;
  return do_not_optimize(n);
}

/** Sums the length of `fn` for each of `entities`, so V8 can't drop the `.get` calls. */
function sumLengths<T>(entities: readonly T[], fn: (entity: T) => readonly unknown[]): unknown {
  let n = 0;
  for (let i = 0; i < entities.length; i++) n += fn(entities[i]).length;
  return do_not_optimize(n);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
