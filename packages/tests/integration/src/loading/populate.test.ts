import { promiseHooks } from "node:v8";

import { expectTypeOf } from "expect-type";
import {
  type LoadHint,
  type Loaded,
  Plugin,
  RecursiveCycleError,
  type ValidLoadHint,
  setDefaultEntityLimit,
} from "joist-orm";
import {
  Author,
  Book,
  BookReview,
  Publisher,
  SmallPublisher,
  Tag,
  newAuthor,
  newBook,
  newPublisher,
} from "src/entities";
import {
  insertAuthor,
  insertBook,
  insertBookReview,
  insertBookToTag,
  insertComment,
  insertCritic,
  insertLargePublisher,
  insertPublisher,
  insertSmallPublisher,
  insertTag,
  update,
} from "src/entities/inserts";
import { knex, newEntityManager, numberOfQueries, queries, resetQueryCount } from "src/testEm";

describe("em.populate", () => {
  it("can populate many-to-one", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const booka = await em.load(Book, "1");
    const bookb = await em.populate(booka, "author");
    expect(bookb.author.get.firstName).toEqual("a1");
  });

  it("deduplicates shared many-to-one ids in the load query", async () => {
    // Given three books that all belong to the same author
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 1 });
    await insertBook({ title: "b3", author_id: 1 });
    const em = newEntityManager();
    const books = await em.loadAll(Book, ["b:1", "b:2", "b:3"]);
    const queriedConditions: unknown[] = [];
    em.addPlugin(
      new (class extends Plugin {
        beforeFind(_meta: any, _op: any, query: any) {
          if (query.tables[0].table === "authors") {
            queriedConditions.push(query.condition);
          }
        }
      })(),
    );
    // When the caller loads every book's author in one batch
    const authors = await Promise.all(books.map((b) => b.author.load()));
    // Then each load returns Ann and the author query passes her id once
    expect(authors.map((a) => a.firstName)).toEqual(["Ann", "Ann", "Ann"]);
    expect(queriedConditions).toEqual([
      {
        kind: "exp",
        op: "and",
        conditions: [
          {
            kind: "column",
            alias: "a",
            column: "id",
            dbType: "int",
            cond: { kind: "in", value: [1] },
          },
        ],
      },
    ]);
  });

  it("can populate many-to-one with multiple keys", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const booka = await em.load(Book, "1");
    const bookb = await em.populate(booka, ["author", "tags"]);
    expect(bookb.author.get.firstName).toEqual("a1");
    expect(bookb.tags.get.length).toEqual(0);
  });

  it("can populate many-to-one with nested keys", async () => {
    await insertPublisher({ name: "p1" });
    await insertAuthor({ first_name: "a1", publisher_id: 1 });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const booka = await em.load(Book, "1");
    const bookb = await em.populate(booka, { author: "publisher" });
    expect(bookb.author.get.firstName).toEqual("a1");
    expect(bookb.author.get.publisher.get!.name).toEqual("p1");
  });

  it("can populate one-to-many with nested keys", async () => {
    await insertPublisher({ name: "p1" });
    await insertAuthor({ first_name: "a1", publisher_id: 1 });
    await insertAuthor({ first_name: "a1", publisher_id: 1 });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 1 });
    await insertBook({ title: "b3", author_id: 2 });
    await insertBook({ title: "b4", author_id: 2 });
    const em = newEntityManager();

    const asyncPub = await em.load(Publisher, "1");
    resetQueryCount();
    const pub = await em.populate(asyncPub, { authors: "books" });
    expect(numberOfQueries).toEqual(2);
    expect(pub.authors.get.length).toEqual(2);
    expect(pub.authors.get[0].books.get.length).toEqual(2);
    expect(pub.authors.get[1].books.get.length).toEqual(2);
  });

  it("populates through an ordered one-to-many without sorting or instantiating sort-key fields", async () => {
    // Given a publisher with two authors whose numberOfBooks values are in reverse order
    await insertPublisher({ name: "p1" });
    await insertAuthor({ first_name: "a1", publisher_id: 1, number_of_books: 2 });
    await insertAuthor({ first_name: "a2", publisher_id: 1, number_of_books: 1 });
    await insertBook({ title: "b1a", author_id: 1 });
    await insertBook({ title: "b1b", author_id: 1 });
    await insertBook({ title: "b2", author_id: 2 });
    const em = newEntityManager();
    const pub = await em.load(Publisher, "p:1");
    // When the caller populates the publisher's authors and their books
    const loadedPub = await em.populate(pub, { authors: "books" });
    // Then em.populate leaves pub.authors unsorted, unfrozen, and without instantiating author.numberOfBooks
    const loadedAuthors = (loadedPub.authors as any).loadedMembers as any[];
    expect(Object.isFrozen(loadedAuthors)).toBe(false);
    expect(loadedAuthors.map((a) => a.__relations?.numberOfBooks)).toEqual([undefined, undefined]);
    // When the caller populates the already-loaded hint a second time
    await em.populate(pub, { authors: "books" });
    // Then `areAllLoadedForPopulate` also skips building a view or instantiating author.numberOfBooks
    expect(Object.isFrozen((loadedPub.authors as any).loadedMembers)).toBe(false);
    expect(loadedAuthors.map((a) => a.__relations?.numberOfBooks)).toEqual([undefined, undefined]);
    // When the caller adds a third author (switching backing storage to a Set) and populates again
    newAuthor(em, { firstName: "a3", publisher: loadedPub });
    await em.populate(pub, { authors: "books" });
    // Then pub.authors.get still returns all three authors in numberOfBooks order
    expect(loadedPub.authors.get.map((a) => a.firstName)).toEqual(["a3", "a2", "a1"]);
  });

  it("can populate one-to-many with nested keys as an array", async () => {
    await insertPublisher({ name: "p1" });
    await insertAuthor({ first_name: "a1", publisher_id: 1 });
    await insertAuthor({ first_name: "a1", publisher_id: 1 });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 1 });
    await insertBook({ title: "b3", author_id: 2 });
    await insertBook({ title: "b4", author_id: 2 });
    const em = newEntityManager();

    const asyncPub = await em.load(Publisher, "1");
    resetQueryCount();
    const pub = await em.populate(asyncPub, { authors: ["books", "publisher"] });
    expect(numberOfQueries).toEqual(2);
    expect(pub.authors.get.length).toEqual(2);
    expect(pub.authors.get[0].books.get.length).toEqual(2);
    expect(pub.authors.get[0].publisher.get!.id).toEqual("p:1");
  });

  it("can populate via load", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const book = await em.load(Book, "1", ["author", "tags"]);
    expect(book.author.get.firstName).toEqual("a1");
    expect(book.tags.get.length).toEqual(0);
  });

  it("can populate a list", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 1 });

    const em = newEntityManager();
    const _b1 = await em.load(Book, "1");
    const _b2 = await em.load(Book, "1");
    const [b1, b2] = await em.populate([_b1, _b2], "author");
    expect(b1.author.get.firstName).toEqual("a1");
    expect(b2.author.get.firstName).toEqual("a1");
  });

  it("rejects entities from a different EntityManager", async () => {
    // Given Ann loaded in one EntityManager and Bob loaded in another at the same type index
    await insertAuthor({ first_name: "Ann" });
    await insertAuthor({ first_name: "Bob" });
    await insertBook({ title: "Bob's book", author_id: 2 });
    const em1 = newEntityManager();
    const em2 = newEntityManager();
    const ann = await em1.load(Author, "a:1");
    const bob = await em2.load(Author, "a:2");
    // When the caller populates Bob through Ann's EntityManager
    // Then em1 rejects the foreign entity and leaves Ann's books unloaded
    await expect(em1.populate(bob, "books")).rejects.toThrow("Author:2 belongs to a different EntityManager");
    expect(ann.books.isLoaded).toBe(false);
  });

  it("batches across separate populate calls", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 1 });

    const em = newEntityManager();
    const _b1 = await em.load(Book, "1");
    const _b2 = await em.load(Book, "1");
    resetQueryCount();
    const [b1, b2] = await Promise.all([
      //
      em.populate(_b1, "author"),
      em.populate(_b2, "author"),
    ]);
    expect(b1.author.get.firstName).toEqual("a1");
    expect(b2.author.get.firstName).toEqual("a1");
    expect(numberOfQueries).toEqual(1);
  });

  it("does not over-fetch when concurrent populate calls use overlapping hints", async () => {
    // Given two authors who each have a book, review, and review comment
    await insertAuthor({ first_name: "a1" });
    await insertBook({ author_id: 1, title: "b1" });
    await insertBookReview({ book_id: 1, rating: 1 });
    await insertComment({ text: "c1", parent_book_review_id: 1 });
    await insertAuthor({ first_name: "a2" });
    await insertBook({ author_id: 2, title: "b2" });
    await insertBookReview({ book_id: 2, rating: 1 });
    await insertComment({ text: "c2", parent_book_review_id: 2 });
    const em = newEntityManager();
    const [a1, a2] = await em.find(Author, {});
    resetQueryCount();
    // When one caller populates through review comments and a concurrent caller stops at reviews
    const [l1, l2] = await Promise.all([
      em.populate(a1, { books: { reviews: "comment" } }),
      em.populate(a2, { books: { reviews: {} } }),
    ]);
    // Then the shared hops batch together (3 queries total) and only a1 loads its review comment
    expect(numberOfQueries).toEqual(3);
    expect(l1.books.get[0].reviews.get[0].comment.isLoaded).toBe(true);
    expect(l1.books.get[0].reviews.get[0].comment.get?.text).toBe("c1");
    expect(l2.books.get[0].reviews.get[0].comment.isLoaded).toBe(false);
  });

  it("can populate from a find call", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertAuthor({ first_name: "a2" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 2 });
    const em = newEntityManager();
    resetQueryCount();
    const books = await em.find(Book, {}, { populate: "author" });
    expect(books[0].author.get.firstName).toEqual("a1");
    expect(books[1].author.get.firstName).toEqual("a2");
    expect(numberOfQueries).toEqual(2);
  });

  it("does not break when populating through null relations  ", async () => {
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    const a1 = await em.load(Author, "1", { publisher: "authors" });
    expect(a1.publisher.get).toBeUndefined();
  });

  it("populate assumes ids are loaded", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const book = await em.load(Book, "1", "author");
    const authorId: string = book.author.id;
    expect(authorId).toEqual("a:1");
  });

  it("can populate two literals", async () => {
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    const a1 = await em.load(Author, "1", { publisher: {}, books: { reviews: "book" } });
    expect(a1.publisher.get).toEqual(undefined);
    expect(a1.books.get.flatMap((b) => b.reviews.get)).toEqual([]);
  });

  it("can take a function when calling Entity.populate", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const book = await em.load(Book, "1");
    const result = await book.populate(["author", "tags"], (book) => [book.author.get.firstName, book.tags.get.length]);
    expect(result).toEqual(["a1", 0]);
  });

  it("can take a function when calling EntityManager.populate", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const book = await em.load(Book, "1");
    const result = await em.populate(book, ["author", "tags"], (book) => [
      book.author.get.firstName,
      book.tags.get.length,
    ]);
    expect(result).toEqual(["a1", 0]);
  });

  it.skip("can be huge", async () => {
    jest.setTimeout(1_000_000);
    setDefaultEntityLimit(100_000);
    const em1 = newEntityManager();
    // Create 10,000 entities
    for (let i = 0; i < 10; i++) {
      const p = newPublisher(em1);
      for (let j = 0; j < 10; j++) {
        const a = newAuthor(em1, { publisher: p });
        for (let k = 0; k < 100; k++) {
          newBook(em1, { author: a });
        }
      }
    }
    await em1.flush();
    // console.log({ em1: em1.populates });
    // Now call a single populate
    const em2 = newEntityManager();
    const publishers = await em2.find(Publisher, {});
    // Count promises created during populate
    let promiseCount = 0;
    // This is a v8-specific hook that is supposedly very lightweight, i.e. better than async_hooks
    const handle = promiseHooks.onInit(() => {
      promiseCount++;
    });
    const start = performance.now();
    await em2.populate(publishers, { authors: { books: { author: "publisher" } } });
    const elapsed = performance.now() - start;
    handle();
    console.log(`populate: ${promiseCount} promises, ${elapsed.toFixed(0)}ms`);
  });

  it("can re-populate nested keys after changes", async () => {
    await insertPublisher({ name: "p1" });
    await insertAuthor({ first_name: "a1", publisher_id: 1 });
    await insertAuthor({ first_name: "a2" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 2 });

    const em = newEntityManager();
    // Given we populate w/one author+book
    const p1 = await em.load(Publisher, "p:1");
    const loaded = await p1.populate({ authors: "books" });
    expect(loaded.authors.get[0].books.get.length).toBe(1);
    // When we also add author2 to the same publisher
    const a2 = await em.load(Author, "a:2");
    p1.authors.add(a2);
    // And we call populate again
    await p1.populate({ authors: "books" });
    // Then a2.books was loaded
    expect(loaded.authors.get[1].books.get.length).toBe(1);
  });

  it("gives a helpful error for invalid hints", async () => {
    await insertPublisher({ name: "p1" });
    await insertAuthor({ first_name: "a1", publisher_id: 1 });
    const em = newEntityManager();
    // @ts-expect-error
    const p = em.load(Author, "a:1", { publisher: "size" });
    await expect(p).rejects.toThrow("Invalid load hint 'size' on SmallPublisher:1");
  });

  it("rejects a misspelled key when the hint also has a valid key", async () => {
    // Given an author
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    const a = await em.load(Author, "a:1");
    // When we misspell `publisher`, next to the valid `books` key
    // @ts-expect-error `publsher` isn't a loadable key
    const p = em.populate(a, { books: {}, publsher: {} });
    // Then `em.populate` also rejects the key at runtime
    await expect(p).rejects.toThrow("Invalid load hint 'publsher' on Author:1");
  });

  it("rejects a misspelled key in a nested hint", async () => {
    // Given an author with a book
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const a = await em.load(Author, "a:1");
    // When we misspell the book's `tags`, next to the valid `reviews` key
    // @ts-expect-error `tgs` isn't a loadable key
    const p = a.populate({ books: { reviews: {}, tgs: {} } });
    // Then `a.populate` also rejects the key at runtime
    await expect(p).rejects.toThrow("Invalid load hint 'tgs' on Book:1");
  });

  it("rejects a misspelled key in the populate option of a find", async () => {
    // Given an author
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    // When we misspell `publisher`, next to the valid `books` key
    // @ts-expect-error `publsher` isn't a loadable key
    const p = em.find(Author, {}, { populate: { books: {}, publsher: {} } });
    // Then `em.find` also rejects the key at runtime
    await expect(p).rejects.toThrow("Invalid load hint 'publsher' on Author:1");
  });

  it("names the misspelled key in the compile error", () => {
    // Given a hint that misspells `publisher`
    type Hint = { books: {}; publsher: {} };
    // When TypeScript checks the misspelled key
    type Expected = ValidLoadHint<Author, Hint>["publsher"];
    // Then the expected type, which TypeScript prints in its error, names the key
    expectTypeOf<Expected>().toEqualTypeOf<["publsher is not a valid load hint"]>();
  });

  it("suggests a cast in the compile error for a computed key", () => {
    // Given a hint like `{ [key]: {} }`, whose computed key TypeScript turns into a `string`
    type Hint = { [key: string]: {} };
    // When TypeScript checks the computed key
    type Expected = ValidLoadHint<Author, Hint>[string];
    // Then the expected type, which TypeScript prints in its error, suggests the cast
    expectTypeOf<Expected>().toEqualTypeOf<
      ["cast hints with a computed key, i.e. { [key]: {} } as Record<typeof key, {}>"]
    >();
  });

  it("accepts a computed key when a cast names the possible keys", async () => {
    // Given an author with a book
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const a = await em.load(Author, "a:1");
    // And a function that populates either of two collections
    async function countOf(key: "books" | "comments"): Promise<number> {
      const loaded = await em.populate(a, { [key]: {} } as Record<typeof key, {}>);
      return loaded[key].get.length;
    }
    // When we call it with one of the keys
    const count = await countOf("books");
    // Then it loaded that collection
    expect(count).toBe(1);
  });

  it("rejects a misspelled computed key when a cast names the possible keys", async () => {
    // Given an author
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    const a = await em.load(Author, "a:1");
    // And a key that may be misspelled
    const key = "boks" as "books" | "boks";
    // When we populate the key
    // @ts-expect-error `boks` isn't a loadable key
    const p = em.populate(a, { [key]: {} } as Record<typeof key, {}>);
    // Then `em.populate` also rejects the key at runtime
    await expect(p).rejects.toThrow("Invalid load hint 'boks' on Author:1");
  });

  it("accepts a value that may be an entity or a list", async () => {
    // Given an author with a book
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const a = await em.load(Author, "a:1");
    // And a function that doesn't know whether it has one author or several
    async function populateBooks(authors: Author | Author[]): Promise<void> {
      await em.populate(authors, { books: {} });
    }
    // When we call it with a list
    await populateBooks([a]);
    // Then the books are loaded
    expect(a.books.isLoaded).toBe(true);
  });

  it("rejects a misspelled string hint when a field is named after a string method", async () => {
    // Given an author, whose `search` field has the same name as a method on strings
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    const a = await em.load(Author, "a:1");
    // When we misspell `books`
    // @ts-expect-error `boks` isn't a loadable key
    const p = em.populate(a, "boks");
    // Then `em.populate` also rejects the key at runtime
    await expect(p).rejects.toThrow("Invalid load hint 'boks' on Author:1");
  });

  it("accepts a nested hint for a property that returns an optional entity", async () => {
    // Given an author with a comment
    await insertAuthor({ first_name: "a1" });
    await insertComment({ text: "c1", parent_author_id: 1 });
    const em = newEntityManager();
    const a = await em.load(Author, "a:1");
    // When we populate the parent of the author's latest comment
    const loaded = await em.populate(a, { latestComment2: { parent: {} } });
    // Then we can read the parent without another load
    expect(loaded.latestComment2.get?.parent.get).toBe(a);
  });

  it("rejects a misspelled key in the nested hint of a property that returns an optional entity", async () => {
    // Given an author with a comment
    await insertAuthor({ first_name: "a1" });
    await insertComment({ text: "c1", parent_author_id: 1 });
    const em = newEntityManager();
    const a = await em.load(Author, "a:1");
    // When we misspell the comment's `user`, next to the valid `parent` key
    // @ts-expect-error `usr` isn't a loadable key
    const p = em.populate(a, { latestComment2: { parent: {}, usr: {} } });
    // Then `em.populate` also rejects the key at runtime
    await expect(p).rejects.toThrow("Invalid load hint 'usr' on Comment:1");
  });

  it("rejects a misspelled key in the nested hint of a property that returns a list of entities", async () => {
    // Given an author with a comment
    await insertAuthor({ first_name: "a1" });
    await insertComment({ text: "c1", parent_author_id: 1 });
    const em = newEntityManager();
    const a = await em.load(Author, "a:1");
    // When we misspell the comment's `parent`, next to the valid `user` key
    // @ts-expect-error `parnt` isn't a loadable key
    const p = em.populate(a, { latestComments: { user: {}, parnt: {} } });
    // Then `em.populate` also rejects the key at runtime
    await expect(p).rejects.toThrow("Invalid load hint 'parnt' on Comment:1");
  });

  it("accepts a variable typed as LoadHint", async () => {
    // Given an author with a book
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const a = await em.load(Author, "a:1");
    // And a function whose parameter allows any load hint for an author, instead of one specific hint
    async function populateAuthor(hint: LoadHint<Author>): Promise<void> {
      await em.populate(a, hint);
    }
    // When we call it with a hint for the author's books
    await populateAuthor({ books: {} });
    // Then the books are loaded
    expect(a.books.isLoaded).toBe(true);
  });

  it("accepts a hint from a generic function", async () => {
    // Given an author with a book
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const a = await em.load(Author, "a:1");
    // And a function that takes any hint, and passes it to `em.populate` (see `ValidLoadHint` for its type arguments)
    function populateAuthor<const H extends LoadHint<Author>>(
      hint: H & ValidLoadHint<Author, H>,
    ): Promise<Loaded<Author, H>> {
      return em.populate<Author, H>(a, hint);
    }
    // When we call it with a hint for the author's books
    const loaded = await populateAuthor({ books: {} });
    // Then we can read the books without another load
    expect(loaded.books.get.length).toBe(1);
  });

  it("can preload m2o from base type", async () => {
    // Given an entity using CTI
    await insertPublisher({ name: "p1" });
    await insertAuthor({ first_name: "a1", publisher_id: 1 });
    await update("publishers", { id: 1, spotlight_author_id: 1 });
    // And we want to populate a m2o key that exists in the base `publishers` table
    const em = newEntityManager();
    const p = await em.load(SmallPublisher, "p:1");
    // Then it does not blow up
    await em.populate(p, "spotlightAuthor");
  });

  it("skips queries for loaded shared hints and rejects subtype-only hints on mixed subtypes", async () => {
    // Given a small publisher and a large publisher in the same list
    await insertSmallPublisher({ id: 1, name: "small", city: "Austin" });
    await insertLargePublisher({ id: 2, name: "large", country: "US" });
    const em = newEntityManager();
    const publishers = await em.find(Publisher, {});
    const sharedHint = { authors: {} } as const;
    // When the caller populates a shared hint twice on the mixed list
    await em.populate(publishers, sharedHint);
    resetQueryCount();
    await em.populate(publishers, sharedHint);
    // Then the second populate skips querying because every subtype already has authors loaded
    expect(numberOfQueries).toEqual(0);
    // And `em.populate` rejects a `SmallPublisher`-only hint on `LargePublisher` instead of treating it as loaded
    await expect(em.populate(publishers, { selfReferential: {} } as any)).rejects.toThrow(
      "Invalid load hint 'selfReferential' on LargePublisher:2",
    );
  });

  it("rejects an entity-specific m2o hint when an unrelated entity follows a loaded owner", async () => {
    // Given an author whose publisher is loaded and a book (which has no publisher relation)
    await insertPublisher({ name: "p1" });
    await insertAuthor({ first_name: "Ann", publisher_id: 1 });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const ann = await em.load(Author, "a:1", "publisher");
    const book = await em.load(Book, "b:1");
    // When the caller populates "publisher" on the mixed [ann, book] list
    // Then `em.populate` rejects the invalid hint on Book instead of treating it as already loaded
    await expect(em.populate([ann, book] as any, "publisher")).rejects.toThrow(
      "Invalid load hint 'publisher' on Book:1",
    );
  });

  it("populates a same-named relation across unrelated entity types in one list", async () => {
    // Given an author and a book that each have their own comment
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertComment({ text: "on author", parent_author_id: 1 });
    await insertComment({ text: "on book", parent_book_id: 1 });
    const em = newEntityManager();
    const ann = await em.load(Author, "a:1");
    const book = await em.load(Book, "b:1");
    // When the caller populates "comments" on the mixed [ann, book] list
    const [loadedAnn, loadedBook] = (await em.populate([ann, book] as any, "comments")) as [any, any];
    // Then each entity receives only its own comment
    expect(loadedAnn.comments.get.map((c: any) => c.text)).toEqual(["on author"]);
    expect(loadedBook.comments.get.map((c: any) => c.text)).toEqual(["on book"]);
  });

  it("queries duplicate root entities once while preserving every slot in the result", async () => {
    // Given an author with one book
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const ann = await em.load(Author, "a:1");
    const bookIdsQueried: unknown[] = [];
    em.addPlugin(
      new (class extends Plugin {
        beforeFind(_meta: any, _op: any, query: any) {
          if (query.tables[0].table === "books") {
            bookIdsQueried.push(query.condition.conditions[0].cond.value);
          }
        }
      })(),
    );
    // When the caller populates a list containing Ann twice
    const [first, second] = await em.populate([ann, ann], { books: "comments" });
    // Then the result keeps Ann in both slots with her book loaded, and the books query passes her id once
    expect(first).toBe(ann);
    expect(second).toBe(ann);
    expect(first.books.get.map((b) => b.title)).toEqual(["b1"]);
    expect(bookIdsQueried).toEqual([[1]]);
  });

  it("loads o2m, o2o, and m2m relations without instantiating wrappers and keeps them loaded after flush", async () => {
    // Given an author with a book, a tag, a book review, and a review comment
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertTag({ name: "t1" });
    await insertBookToTag({ book_id: 1, tag_id: 1 });
    await insertBookReview({ book_id: 1, rating: 5 });
    await insertComment({ text: "c1", parent_book_review_id: 1 });
    const em = newEntityManager();
    const ann = await em.load(Author, "a:1");
    const hint = { books: { tags: {}, reviews: "comment" } } as const;
    // When the caller populates the graph twice without touching the relation properties
    await em.populate(ann, hint);
    resetQueryCount();
    await em.populate(ann, hint);
    // Then the second em.populate call runs zero queries and leaves Ann's __relations undefined
    expect(numberOfQueries).toEqual(0);
    expect((ann as any).__relations).toBeUndefined();
    // When the caller flushes an unrelated field change and populates Ann again
    ann.firstName = "Ann2";
    await em.flush();
    resetQueryCount();
    const loadedAnn = await em.populate(ann, hint);
    // Then em.populate runs zero queries and the wrappers adopt the previously loaded children
    expect(numberOfQueries).toEqual(0);
    expect(loadedAnn.books.get[0].tags.get.map((t) => t.name)).toEqual(["t1"]);
    expect(loadedAnn.books.get[0].reviews.get[0].comment.get?.text).toEqual("c1");
  });

  it("reuses uninstantiated loaded relations after em.fork without querying", async () => {
    // Given the caller populated Ann's books and tags without accessing those relations
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertTag({ name: "t1" });
    await insertBookToTag({ book_id: 1, tag_id: 1 });
    const em = newEntityManager();
    const ann = await em.load(Author, "a:1");
    await em.populate(ann, { books: "tags" });
    // When the caller forks the EntityManager
    const forkedEm = em.fork();
    const forkedAnn = forkedEm.getEntity("a:1") as Author;
    // Then both EntityManagers leave Ann's __relations undefined
    expect((ann as any).__relations).toBeUndefined();
    expect((forkedAnn as any).__relations).toBeUndefined();
    // When the caller populates the forked author's books and tags
    resetQueryCount();
    const loadedForked = await forkedEm.populate(forkedAnn, { books: "tags" });
    // Then forkedEm runs zero queries and returns its own book and tag instances
    expect(numberOfQueries).toEqual(0);
    expect(loadedForked.books.get[0].em).toBe(forkedEm);
    expect(loadedForked.books.get[0].tags.get.map((t) => t.name)).toEqual(["t1"]);
  });

  it("reloads uninstantiated relations when em.refresh runs", async () => {
    // Given the caller populated Ann's books without accessing ann.books
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const ann = await em.load(Author, "a:1");
    await em.populate(ann, "books");
    // And another process inserts a second book for Ann
    await insertBook({ title: "b2", author_id: 1 });
    // When the caller refreshes the EntityManager
    await em.refresh();
    // Then Ann's books reflect both the original and newly inserted books
    expect((ann.books as any).get.map((b: Book) => b.title)).toEqual(["b1", "b2"]);
  });

  it("includes uncommitted m2o edits when populating an uninstantiated o2m", async () => {
    // Given the caller reassigns Ann's book to Bob before loading Bob
    await insertAuthor({ first_name: "Ann" });
    await insertAuthor({ first_name: "Bob" });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const book = await em.load(Book, "b:1");
    book.author.id = "a:2";
    const bob = await em.load(Author, "a:2");
    // When the caller populates Bob's books before accessing bob.books
    const loadedBob = await em.populate(bob, { books: "comments" });
    // Then Bob's books include the reassigned book
    expect(loadedBob.books.get.map((b) => b.title)).toEqual(["b1"]);
  });

  it("reloads an uninstantiated collection when populate runs with forceReload", async () => {
    // Given the caller populated Ann's books without accessing ann.books
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const ann = await em.load(Author, "a:1");
    await em.populate(ann, "books");
    // And another process inserts a second book for Ann
    await insertBook({ title: "b2", author_id: 1 });
    // When the caller populates Ann's books with forceReload
    const loadedAnn = await em.populate(ann, { hint: "books", forceReload: true });
    // Then Ann's books include the newly inserted book
    expect(loadedAnn.books.get.map((b) => b.title)).toEqual(["b1", "b2"]);
  });

  it("skips querying a flushed new entity's uninstantiated relation, and reloads it with forceReload", async () => {
    // Given the caller creates and flushes Ann without accessing ann.books
    const em = newEntityManager();
    const ann = newAuthor(em, { firstName: "Ann" });
    await em.flush();
    // When the caller populates Ann's books normally
    resetQueryCount();
    await em.populate(ann, { books: "comments" });
    // Then em.populate runs zero queries because the flushed new entity starts with empty loaded collections
    expect(numberOfQueries).toEqual(0);
    // When another process inserts a book for Ann and the caller populates with forceReload
    await insertBook({ title: "b1", author_id: 1 });
    const loadedAnn = await em.populate(ann, { hint: { books: "comments" }, forceReload: true });
    // Then Ann's books adopt the reloaded book instead of resetting to empty
    expect(loadedAnn.books.get.map((b) => b.title)).toEqual(["b1"]);
  });
  it("doesn't deadlock on recursive properties", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertAuthor({ first_name: "a2", mentor_id: 1 });
    const em = newEntityManager();
    const authors = await em.find(Author, {});
    const [a1Loaded, a2Loaded] = await em.populate(authors, "reputationScore");
    expect(a1Loaded.reputationScore.get).toBe(0);
    expect(a2Loaded.reputationScore.get).toBe(0);
  });

  it("doesn't stack overflow on cyclic recursive properties", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertAuthor({ first_name: "a2", mentor_id: 1 });
    await update("authors", { id: 1, mentor_id: 2 });
    const em = newEntityManager();
    const authors = await em.find(Author, {});
    await expect(em.populate(authors, "reputationScore")).rejects.toThrow(RecursiveCycleError);
  });

  it("loads multi-hop SQL subtrees in one SQL-join batch without instantiating relation wrappers", async () => {
    // Given an author with a publisher, a book, a review, a critic, and a review comment
    await insertPublisher({ name: "p1" });
    await insertAuthor({ first_name: "Ann", publisher_id: 1 });
    await insertBook({ title: "b1", author_id: 1 });
    await insertCritic({ name: "c1" });
    await insertBookReview({ book_id: 1, rating: 5, critic_id: 1 });
    await insertComment({ text: "great", parent_book_review_id: 1 });
    const em = newEntityManager();
    const ann = await em.load(Author, "a:1");
    resetQueryCount();
    // When the caller populates the multi-hop graph in one call
    const loaded = await em.populate(ann, {
      publisher: {},
      books: {
        author: {},
        comments: {},
        tags: {},
        advances: {},
        reviews: ["book", "critic", "comment"],
      },
    });
    // Then populate fetches the 2 root relations and 7 nested queries via SQL joins without creating wrappers
    expect(queries).toMatchInlineSnapshot(`
     [
       "SELECT "p".*, p_s0.*, p_s1.*, p.id as id, COALESCE(p_s0.shared_column, p_s1.shared_column) as shared_column, CASE WHEN p_s0.id IS NOT NULL THEN 'LargePublisher' WHEN p_s1.id IS NOT NULL THEN 'SmallPublisher' ELSE '_' END as __class FROM publishers AS p LEFT OUTER JOIN large_publishers AS p_s0 ON p.id = p_s0.id LEFT OUTER JOIN small_publishers AS p_s1 ON p.id = p_s1.id WHERE p.id = ANY($1) ORDER BY p.id ASC LIMIT $2",
       "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
       "SELECT "c".* FROM comments AS c JOIN books AS _sj0 ON c.parent_book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY c.id ASC LIMIT $2",
       "SELECT "btt".* FROM books_to_tags AS btt JOIN books AS _sj0 ON btt.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY btt.id ASC",
       "SELECT "t".* FROM tags AS t WHERE EXISTS (SELECT 1 FROM books_to_tags AS _sj0 JOIN books AS _sj1 ON _sj0.book_id = _sj1.id WHERE _sj0.tag_id = t.id AND _sj1.author_id = ANY($1)) ORDER BY t.id ASC LIMIT $2",
       "SELECT "ba".* FROM book_advances AS ba JOIN books AS _sj0 ON ba.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY ba.id ASC LIMIT $2",
       "SELECT "br".* FROM book_reviews AS br JOIN books AS _sj0 ON br.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY br.id ASC LIMIT $2",
       "SELECT "c".* FROM critics AS c WHERE EXISTS (SELECT 1 FROM book_reviews AS _sj0 JOIN books AS _sj1 ON _sj0.book_id = _sj1.id WHERE _sj0.critic_id = c.id AND _sj1.author_id = ANY($1)) ORDER BY c.id ASC LIMIT $2",
       "SELECT "c".* FROM comments AS c JOIN book_reviews AS _sj0 ON c.parent_book_review_id = _sj0.id JOIN books AS _sj1 ON _sj0.book_id = _sj1.id WHERE _sj1.author_id = ANY($1) LIMIT $2",
     ]
    `);
    expect((ann as any).__relations).toBeUndefined();
    expect(loaded.publisher.get?.name).toEqual("p1");
    const book = loaded.books.get[0];
    expect(book.title).toEqual("b1");
    expect(book.author.get).toBe(ann);
    expect(book.comments.get).toEqual([]);
    expect(book.tags.get).toEqual([]);
    expect(book.advances.get).toEqual([]);
    const review = book.reviews.get[0];
    expect(review.book.get).toBe(book);
    expect(review.critic.get?.name).toEqual("c1");
    expect(review.comment.get?.text).toEqual("great");
  });

  it("pre-hydrates m2m targets in the SQL-join batch and populates their nested hints", async () => {
    // Given Ann and Bob both have books sharing the same tag
    await insertAuthor({ first_name: "Ann" });
    await insertAuthor({ first_name: "Bob" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 2 });
    await insertTag({ name: "t1" });
    await insertBookToTag({ book_id: 1, tag_id: 1 });
    await insertBookToTag({ book_id: 2, tag_id: 1 });
    const em = newEntityManager();
    const ann = await em.load(Author, "a:1");
    resetQueryCount();
    // When the caller populates Ann's books through tags and back to each tag's books
    const loaded = await em.populate(ann, { books: { tags: "books" } });
    // Then the SQL-join batch pre-hydrates the tag with EXISTS and the follow-up pass loads both books
    expect(queries).toMatchInlineSnapshot(`
     [
       "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
       "SELECT "btt".* FROM books_to_tags AS btt JOIN books AS _sj0 ON btt.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY btt.id ASC",
       "SELECT "t".* FROM tags AS t WHERE EXISTS (SELECT 1 FROM books_to_tags AS _sj0 JOIN books AS _sj1 ON _sj0.book_id = _sj1.id WHERE _sj0.tag_id = t.id AND _sj1.author_id = ANY($1)) ORDER BY t.id ASC LIMIT $2",
       "SELECT "btt".* FROM books_to_tags AS btt WHERE btt.tag_id = ANY($1) ORDER BY btt.id ASC",
       "SELECT "b".* FROM books AS b WHERE b.id = ANY($1) ORDER BY b.id ASC LIMIT $2",
     ]
    `);
    expect((ann as any).__relations).toBeUndefined();
    expect(loaded.books.get[0].tags.get[0].name).toEqual("t1");
    expect(loaded.books.get[0].tags.get[0].books.get.map((b) => b.title)).toEqual(["b1", "b2"]);
  });

  it("loads derived properties and deeper hints after a SQL-join batch", async () => {
    // Given Ann has a book with a review whose critic has a favorite large publisher
    await insertLargePublisher({ name: "lp1" });
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertCritic({ name: "c1", favorite_large_publisher_id: 1 });
    await insertBookReview({ book_id: 1, rating: 5, critic_id: 1 });
    const em = newEntityManager();
    const ann = await em.load(Author, "a:1");
    resetQueryCount();
    // When we populate Ann's books with a derived property (commentParentInfo) and a hint past an m2o (critic -> favoriteLargePublisher)
    const loaded = await em.populate(ann, {
      books: {
        commentParentInfo: {},
        reviews: { critic: "favoriteLargePublisher" },
      },
    });
    // Then the SQL-join batch loads books, reviews, and critics, and a follow-up query loads favoriteLargePublisher.
    // `commentParentInfo` is derived from `reviews`, so it reuses the loaded rows with zero extra queries.
    expect(queries).toMatchInlineSnapshot(`
     [
       "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
       "SELECT "br".* FROM book_reviews AS br JOIN books AS _sj0 ON br.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY br.id ASC LIMIT $2",
       "SELECT "c".* FROM critics AS c WHERE EXISTS (SELECT 1 FROM book_reviews AS _sj0 JOIN books AS _sj1 ON _sj0.book_id = _sj1.id WHERE _sj0.critic_id = c.id AND _sj1.author_id = ANY($1)) ORDER BY c.id ASC LIMIT $2",
       "SELECT "lp".*, lp_b0.*, lp.id as id FROM large_publishers AS lp LEFT OUTER JOIN publishers AS lp_b0 ON lp.id = lp_b0.id WHERE lp.id = ANY($1) ORDER BY lp.id ASC LIMIT $2",
     ]
    `);
    expect(loaded.books.get[0].commentParentInfo.get).toEqual("reviews=1");
    expect(loaded.books.get[0].reviews.get[0].critic.get?.favoriteLargePublisher.get?.name).toEqual("lp1");
  });

  it("delivers SQL-join results into an existing unloaded collection on an intermediate entity", async () => {
    // Given Ann has a book with a review by critic c1
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertCritic({ name: "c1" });
    await insertBookReview({ book_id: 1, rating: 5, critic_id: 1 });
    const em = newEntityManager();
    const ann = await em.load(Author, "a:1");
    // And book b:1 is already in memory with an unloaded reviews wrapper
    const book = await em.load(Book, "b:1");
    const reviewsRel = book.reviews;
    expect(reviewsRel.isLoaded).toBe(false);
    resetQueryCount();
    // When the caller populates Ann through books and review critics
    await em.populate(ann, { books: { reviews: "critic" } });
    // Then populate runs the SQL-join batch, delivers into the existing wrapper, and loads its critic
    expect(queries).toMatchInlineSnapshot(`
     [
       "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
       "SELECT "br".* FROM book_reviews AS br JOIN books AS _sj0 ON br.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY br.id ASC LIMIT $2",
       "SELECT "c".* FROM critics AS c WHERE EXISTS (SELECT 1 FROM book_reviews AS _sj0 JOIN books AS _sj1 ON _sj0.book_id = _sj1.id WHERE _sj0.critic_id = c.id AND _sj1.author_id = ANY($1)) ORDER BY c.id ASC LIMIT $2",
     ]
    `);
    expect(reviewsRel.isLoaded).toBe(true);
    expect((reviewsRel as any).get[0].critic.get?.name).toEqual("c1");
  });

  it("falls back to per-hop queries when the EntityManager has a beforeFind plugin", async () => {
    // Given an author with a reviewed book
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBookReview({ book_id: 1, rating: 5 });
    // And an EntityManager with a beforeFind plugin
    const seenTables: string[] = [];
    class RecordTablesPlugin extends Plugin {
      beforeFind(meta: { tableName: string }): void {
        seenTables.push(meta.tableName);
      }
    }
    const em = newEntityManager();
    em.addPlugin(new RecordTablesPlugin());
    const ann = await em.load(Author, "a:1");
    seenTables.length = 0;
    resetQueryCount();
    // When the caller populates Ann's books and their reviews
    const loaded = await em.populate(ann, { books: "reviews" });
    // Then populate runs separate per-hop queries without SQL-join tables so beforeFind sees each table
    expect(queries).toMatchInlineSnapshot(`
     [
       "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
       "SELECT "br".* FROM book_reviews AS br WHERE br.book_id = ANY($1) ORDER BY br.id ASC LIMIT $2",
     ]
    `);
    expect(seenTables).toEqual(["books", "book_reviews"]);
    expect(loaded.books.get[0].reviews.get[0].rating).toEqual(5);
  });

  it("falls back to per-hop loading when a caller mutates a relation while a SQL-join batch is in flight", async () => {
    // Given Ann has b1 and Bob has b2 with a review
    await insertAuthor({ first_name: "Ann" });
    await insertAuthor({ first_name: "Bob" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 2 });
    await insertBookReview({ book_id: 2, rating: 4 });
    const em = newEntityManager();
    const ann = await em.load(Author, "a:1");
    const b2 = await em.load(Book, "b:2");
    resetQueryCount();
    // When the caller starts populating Ann's books and reviews and moves b2 to Ann while the SQL-join batch is in flight
    const pending = em.populate(ann, { books: "reviews" });
    await new Promise((resolve) => process.nextTick(resolve));
    b2.author.set(ann);
    const loaded = await pending;
    // Then populate runs the SQL-join batch and falls back to load b2's persisted review instead of marking it empty
    expect(queries).toMatchInlineSnapshot(`
     [
       "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
       "SELECT "br".* FROM book_reviews AS br JOIN books AS _sj0 ON br.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY br.id ASC LIMIT $2",
       "SELECT "br".* FROM book_reviews AS br WHERE br.book_id = ANY($1) ORDER BY br.id ASC LIMIT $2",
     ]
    `);
    const loadedB2 = loaded.books.get.find((b) => b.title === "b2")!;
    expect(loadedB2.reviews.get.map((r) => r.rating)).toEqual([4]);
  });

  it("loads the in-memory m2o target when another transaction changes the FK before a SQL-join batch", async () => {
    // Given Ann has a book with a review by critic c1 (and another critic c2 exists)
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertCritic({ name: "c1" });
    await insertCritic({ name: "c2" });
    await insertBookReview({ book_id: 1, rating: 5, critic_id: 1 });
    const em = newEntityManager();
    const ann = await em.load(Author, "a:1");
    // And br:1 is already in memory pointing to c1 while neither critic is loaded
    await em.load(BookReview, "br:1");
    // And another transaction changes the review's critic in Postgres to c2
    await update("book_reviews", { id: 1, critic_id: 2 });
    resetQueryCount();
    // When the caller populates Ann's books, reviews, and critics
    const loaded = await em.populate(ann, { books: { reviews: "critic" } });
    // Then the SQL-join batch runs and the review still falls back to its canonical in-memory critic c1
    expect(queries).toMatchInlineSnapshot(`
     [
       "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
       "SELECT "br".* FROM book_reviews AS br JOIN books AS _sj0 ON br.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY br.id ASC LIMIT $2",
       "SELECT "c".* FROM critics AS c WHERE EXISTS (SELECT 1 FROM book_reviews AS _sj0 JOIN books AS _sj1 ON _sj0.book_id = _sj1.id WHERE _sj0.critic_id = c.id AND _sj1.author_id = ANY($1)) ORDER BY c.id ASC LIMIT $2",
       "SELECT "c".* FROM critics AS c WHERE c.id = ANY($1) ORDER BY c.id ASC LIMIT $2",
     ]
    `);
    expect(loaded.books.get[0].reviews.get[0].critic.get?.name).toEqual("c1");
  });

  it("loads nested relations when another transaction moves an already-loaded child in Postgres", async () => {
    // Given Ann has b1 with review r1 (which has a comment), and Bob has b2
    await insertAuthor({ first_name: "Ann" });
    await insertAuthor({ first_name: "Bob" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 2 });
    await insertBookReview({ book_id: 1, rating: 5 });
    await insertComment({ text: "kept", parent_book_review_id: 1 });
    const em = newEntityManager();
    const ann = await em.load(Author, "a:1");
    // And b:1 already has its reviews loaded in memory
    await em.load(Book, "b:1", "reviews");
    // And another transaction moves r1 to Bob's book b2
    await update("book_reviews", { id: 1, book_id: 2 });
    resetQueryCount();
    // When the caller populates Ann through books, reviews, and review comments
    const loaded = await em.populate(ann, { books: { reviews: "comment" } });
    // Then populate runs the SQL-join batch and falls back to a direct lookup for r1's comment instead of marking it empty
    expect(queries).toMatchInlineSnapshot(`
     [
       "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
       "SELECT "br".* FROM book_reviews AS br JOIN books AS _sj0 ON br.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY br.id ASC LIMIT $2",
       "SELECT "c".* FROM comments AS c JOIN book_reviews AS _sj0 ON c.parent_book_review_id = _sj0.id JOIN books AS _sj1 ON _sj0.book_id = _sj1.id WHERE _sj1.author_id = ANY($1) LIMIT $2",
       "SELECT "c".* FROM comments AS c WHERE c.parent_book_review_id = ANY($1) LIMIT $2",
     ]
    `);
    expect(loaded.books.get[0].reviews.get[0].comment.get?.text).toEqual("kept");
  });

  it("reconciles removed join rows when the opposite side of an m2m loaded before a SQL-join batch", async () => {
    // Given Ann's book b1 is tagged with red (and a blue tag exists)
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertTag({ name: "red" });
    await insertTag({ name: "blue" });
    await insertBookToTag({ book_id: 1, tag_id: 1 });
    const em = newEntityManager();
    const ann = await em.load(Author, "a:1");
    // And red.books is already loaded in this EntityManager
    await em.load(Tag, "t:1", "books");
    // And another transaction replaces b1's red tag with blue in Postgres
    await knex("books_to_tags").where({ book_id: 1, tag_id: 1 }).delete();
    await insertBookToTag({ book_id: 1, tag_id: 2 });
    resetQueryCount();
    // When the caller populates Ann's books and their tags
    const loaded = await em.populate(ann, { books: "tags" });
    // Then the SQL-join batch runs and b1.tags reflects only blue instead of keeping the removed red join row
    expect(queries).toMatchInlineSnapshot(`
     [
       "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
       "SELECT "btt".* FROM books_to_tags AS btt JOIN books AS _sj0 ON btt.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY btt.id ASC",
       "SELECT "t".* FROM tags AS t WHERE EXISTS (SELECT 1 FROM books_to_tags AS _sj0 JOIN books AS _sj1 ON _sj0.book_id = _sj1.id WHERE _sj0.tag_id = t.id AND _sj1.author_id = ANY($1)) ORDER BY t.id ASC LIMIT $2",
     ]
    `);
    expect(loaded.books.get[0].tags.get.map((t) => t.name)).toEqual(["blue"]);
  });

  it("skips importing external join rows for an already-loaded m2m parent during a SQL-join batch", async () => {
    // Given Ann has untagged b1 and b2 tagged with blue (and a red tag exists)
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 1 });
    await insertTag({ name: "red" });
    await insertTag({ name: "blue" });
    await insertBookToTag({ book_id: 2, tag_id: 2 });
    const em = newEntityManager();
    const ann = await em.load(Author, "a:1");
    // And b1.tags is already loaded empty in memory
    const b1 = await em.load(Book, "b:1", "tags");
    expect(b1.tags.get).toEqual([]);
    // And another transaction tags b1 with red in Postgres
    await insertBookToTag({ book_id: 1, tag_id: 1 });
    resetQueryCount();
    // When the caller populates Ann's books and their tags
    const loaded = await em.populate(ann, { books: "tags" });
    // Then the SQL-join batch runs, b1 keeps its cached empty tags, b2 loads blue, and JoinRows holds only b2's row
    expect(queries).toMatchInlineSnapshot(`
     [
       "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
       "SELECT "btt".* FROM books_to_tags AS btt JOIN books AS _sj0 ON btt.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY btt.id ASC",
       "SELECT "t".* FROM tags AS t WHERE EXISTS (SELECT 1 FROM books_to_tags AS _sj0 JOIN books AS _sj1 ON _sj0.book_id = _sj1.id WHERE _sj0.tag_id = t.id AND _sj1.author_id = ANY($1)) ORDER BY t.id ASC LIMIT $2",
     ]
    `);
    expect(b1.tags.get).toEqual([]);
    const b2 = loaded.books.get.find((b) => b.title === "b2")!;
    expect(b2.tags.get.map((t) => t.name)).toEqual(["blue"]);
    expect((em as any).__api.joinRows({ joinTableName: "books_to_tags" }).size).toEqual(1);
  });

  it("preserves cached tags when concurrent populate calls share a query", async () => {
    // Given Ann and Bob each have a book
    await insertAuthor({ first_name: "Ann" });
    await insertAuthor({ first_name: "Bob" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 2 });
    const em = newEntityManager();
    const [ann, bob] = await em.find(Author, {});
    // And only Ann's book has its empty tags loaded
    const b1 = await em.load(Book, "b:1", "tags");
    // And another transaction tags both books
    await insertTag({ name: "red" });
    await insertBookToTag({ book_id: 1, tag_id: 1 });
    await insertBookToTag({ book_id: 2, tag_id: 1 });
    resetQueryCount();
    // When two different hints share the books_to_tags query
    const [, loadedBob] = await Promise.all([
      em.populate(ann, { books: "tags" }),
      em.populate(bob, { books: ["tags", "reviews"] }),
    ]);
    // Then Ann's book keeps its cached empty tags, and Joist records the red tag only for Bob's book in JoinRows
    expect(queries).toMatchInlineSnapshot(`
     [
       "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
       "SELECT "btt".* FROM books_to_tags AS btt JOIN books AS _sj0 ON btt.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY btt.id ASC",
       "SELECT "t".* FROM tags AS t WHERE EXISTS (SELECT 1 FROM books_to_tags AS _sj0 JOIN books AS _sj1 ON _sj0.book_id = _sj1.id WHERE _sj0.tag_id = t.id AND _sj1.author_id = ANY($1)) ORDER BY t.id ASC LIMIT $2",
       "SELECT "br".* FROM book_reviews AS br JOIN books AS _sj0 ON br.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY br.id ASC LIMIT $2",
     ]
    `);
    expect(b1.tags.get).toEqual([]);
    expect(loadedBob.books.get[0].tags.get.map((t) => t.name)).toEqual(["red"]);
    expect((em as any).__api.joinRows({ joinTableName: "books_to_tags" }).size).toEqual(1);
  });

  it("reuses SQL-join results across overlapping sibling hints regardless of key order", async () => {
    // Given Ann has a current draft book already in memory (with reviews unloaded) and a review in Postgres
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ title: "Draft", author_id: 1 });
    await update("authors", { id: 1, current_draft_book_id: 1 });
    await insertBookReview({ book_id: 1, rating: 5 });
    const em = newEntityManager();
    const ann = await em.load(Author, "a:1");
    await em.load(Book, "b:1");
    resetQueryCount();
    // When the caller populates currentDraftBook before books, both requesting reviews
    const loaded = await em.populate(ann, { currentDraftBook: "reviews", books: "reviews" });
    // Then populate queries book_reviews only once via books' SQL join instead of re-querying for currentDraftBook
    expect(queries).toMatchInlineSnapshot(`
     [
       "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
       "SELECT "br".* FROM book_reviews AS br JOIN books AS _sj0 ON br.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY br.id ASC LIMIT $2",
     ]
    `);
    expect(loaded.currentDraftBook.get?.reviews.get.map((r) => r.rating)).toEqual([5]);
    expect(loaded.books.get[0].reviews.get.map((r) => r.rating)).toEqual([5]);
  });

  it("runs SQL joins for unloaded roots when another root already loaded the first-hop relation", async () => {
    // Given Ann and Bob each have a book with a review
    await insertAuthor({ first_name: "Ann" });
    await insertAuthor({ first_name: "Bob" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 2 });
    await insertBookReview({ book_id: 1, rating: 4 });
    await insertBookReview({ book_id: 2, rating: 5 });
    const em = newEntityManager();
    // And Ann already has her books loaded (with reviews unloaded) while Bob's books are unloaded
    const ann = await em.load(Author, "a:1", "books");
    const bob = await em.load(Author, "a:2");
    resetQueryCount();
    // When the caller populates both authors through books and reviews
    const [loadedAnn, loadedBob] = await em.populate([ann, bob], { books: "reviews" });
    // Then Bob loads books and reviews via SQL join in parallel, while Ann's cached book loads reviews per hop
    expect(queries).toMatchInlineSnapshot(`
     [
       "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
       "SELECT "br".* FROM book_reviews AS br JOIN books AS _sj0 ON br.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY br.id ASC LIMIT $2",
       "SELECT "br".* FROM book_reviews AS br WHERE br.book_id = ANY($1) ORDER BY br.id ASC LIMIT $2",
     ]
    `);
    expect(loadedAnn.books.get[0].reviews.get.map((r) => r.rating)).toEqual([4]);
    expect(loadedBob.books.get[0].reviews.get.map((r) => r.rating)).toEqual([5]);
  });

  it("loads nested relations in parallel from a root m2o step without instantiating wrappers", async () => {
    // Given Ann has publisher p1 and books b1 and b2, and critic c1 wrote a review for b2
    await insertPublisher({ name: "p1" });
    await insertAuthor({ first_name: "Ann", publisher_id: 1 });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 1 });
    await insertCritic({ name: "c1" });
    await insertBookReview({ book_id: 2, rating: 5, critic_id: 1 });
    const em = newEntityManager();
    const b1 = await em.load(Book, "b:1");
    resetQueryCount();
    // When the caller populates from b1 through its unloaded author to publisher, books, reviews, and critic
    const loaded = await em.populate(b1, { author: { publisher: {}, books: { reviews: "critic" } } });
    // Then populate loads author, books, reviews, publisher, and critic in parallel, instantiating no wrappers on b1
    expect(queries).toMatchInlineSnapshot(`
     [
       "SELECT "a".* FROM authors AS a WHERE a.id = ANY($1) ORDER BY a.id ASC LIMIT $2",
       "SELECT "p".*, p_s0.*, p_s1.*, p.id as id, COALESCE(p_s0.shared_column, p_s1.shared_column) as shared_column, CASE WHEN p_s0.id IS NOT NULL THEN 'LargePublisher' WHEN p_s1.id IS NOT NULL THEN 'SmallPublisher' ELSE '_' END as __class FROM publishers AS p LEFT OUTER JOIN large_publishers AS p_s0 ON p.id = p_s0.id LEFT OUTER JOIN small_publishers AS p_s1 ON p.id = p_s1.id WHERE EXISTS (SELECT 1 FROM authors AS _sj0 WHERE _sj0.publisher_id = p.id AND _sj0.id = ANY($1)) ORDER BY p.id ASC LIMIT $2",
       "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
       "SELECT "br".* FROM book_reviews AS br JOIN books AS _sj0 ON br.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY br.id ASC LIMIT $2",
       "SELECT "c".* FROM critics AS c WHERE EXISTS (SELECT 1 FROM book_reviews AS _sj0 JOIN books AS _sj1 ON _sj0.book_id = _sj1.id WHERE _sj0.critic_id = c.id AND _sj1.author_id = ANY($1)) ORDER BY c.id ASC LIMIT $2",
     ]
    `);
    expect((b1 as any).__relations).toBeUndefined();
    expect(loaded.author.get.publisher.get?.name).toEqual("p1");
    expect(loaded.author.get.books.get.map((b) => b.title)).toEqual(["b1", "b2"]);
    expect(loaded.author.get.books.get[1].reviews.get[0].critic.get?.name).toEqual("c1");
  });

  it("pre-hydrates non-leaf m2m targets in parallel from a root m2o step", async () => {
    // Given a review whose book shares a tag with another book
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 1 });
    await insertBookReview({ book_id: 1, rating: 5 });
    await insertTag({ name: "t1" });
    await insertBookToTag({ book_id: 1, tag_id: 1 });
    await insertBookToTag({ book_id: 2, tag_id: 1 });
    const em = newEntityManager();
    const review = await em.load(BookReview, "br:1");
    resetQueryCount();
    // When the caller populates from review through its unloaded book and tag to all books on that tag
    const loaded = await em.populate(review, { book: { tags: "books" } });
    // Then populate queries books, books_to_tags, and tags with EXISTS in parallel by book_id before loading tag.books
    expect(queries).toMatchInlineSnapshot(`
     [
       "SELECT "b".* FROM books AS b WHERE b.id = ANY($1) ORDER BY b.id ASC LIMIT $2",
       "SELECT "btt".* FROM books_to_tags AS btt WHERE btt.book_id = ANY($1) ORDER BY btt.id ASC",
       "SELECT "t".* FROM tags AS t WHERE EXISTS (SELECT 1 FROM books_to_tags AS _sj0 WHERE _sj0.tag_id = t.id AND _sj0.book_id = ANY($1)) ORDER BY t.id ASC LIMIT $2",
       "SELECT "btt".* FROM books_to_tags AS btt WHERE btt.tag_id = ANY($1) ORDER BY btt.id ASC",
       "SELECT "b".* FROM books AS b WHERE b.id = ANY($1) ORDER BY b.id ASC LIMIT $2",
     ]
    `);
    expect(loaded.book.get.tags.get[0].name).toEqual("t1");
    expect(loaded.book.get.tags.get[0].books.get.map((b) => b.title)).toEqual(["b1", "b2"]);
  });

  it("runs SQL joins for unloaded targets from a root m2o step when another target is already in memory", async () => {
    // Given Ann is in memory (with books unloaded), Bob is unloaded, and both of their books are in memory
    await insertAuthor({ first_name: "Ann" });
    await insertAuthor({ first_name: "Bob" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 2 });
    await insertBookReview({ book_id: 1, rating: 4 });
    await insertBookReview({ book_id: 2, rating: 5 });
    const em = newEntityManager();
    await em.load(Author, "a:1");
    const [b1, b2] = await em.loadAll(Book, ["b:1", "b:2"]);
    resetQueryCount();
    // When the caller populates both books through their authors to books and reviews
    const [loadedB1, loadedB2] = await em.populate([b1, b2], { author: { books: "reviews" } });
    // Then populate loads Bob, his books, and his reviews in parallel via SQL joins, then loads Ann's books and reviews
    expect(queries).toMatchInlineSnapshot(`
     [
       "SELECT "a".* FROM authors AS a WHERE a.id = ANY($1) ORDER BY a.id ASC LIMIT $2",
       "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
       "SELECT "br".* FROM book_reviews AS br JOIN books AS _sj0 ON br.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY br.id ASC LIMIT $2",
       "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
       "SELECT "br".* FROM book_reviews AS br JOIN books AS _sj0 ON br.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY br.id ASC LIMIT $2",
     ]
    `);
    expect(loadedB1.author.get.books.get[0].reviews.get.map((r) => r.rating)).toEqual([4]);
    expect(loadedB2.author.get.books.get[0].reviews.get.map((r) => r.rating)).toEqual([5]);
  });
});
