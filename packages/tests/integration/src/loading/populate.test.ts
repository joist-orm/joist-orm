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
import { Author, Book, Publisher, SmallPublisher, newAuthor, newBook, newPublisher } from "src/entities";
import {
  insertAuthor,
  insertBook,
  insertBookReview,
  insertBookToTag,
  insertComment,
  insertLargePublisher,
  insertPublisher,
  insertSmallPublisher,
  insertTag,
  update,
} from "src/entities/inserts";
import { newEntityManager, numberOfQueries, resetQueryCount } from "src/testEm";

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
});
