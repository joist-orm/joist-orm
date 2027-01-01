import { expect } from "@jest/globals";
import {
  insertAuthor,
  insertBook,
  insertBookReview,
  insertComment,
  insertPublisher,
  select,
} from "src/entities/inserts";
import { newEntityManager, numberOfQueries, resetQueryCount } from "src/testEm";

import {
  Author,
  Book,
  Comment,
  Publisher,
  newAuthor,
  newBook,
  newCritic,
  newPublisher,
  newSmallPublisher,
  newUser,
} from "../entities";
import { jan1 } from "../testDates";

describe("OneToManyCollection", () => {
  it("excludes books from find as soon as set removes them", async () => {
    // Given an author whose books are still unloaded
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ title: "Draft", author_id: 1 });
    const author = await newEntityManager().load(Author, "a:1");
    // When Ann clears her books before Joist loads them
    author.books.set([]);
    // Then find respects the new membership even though the database still lists the draft
    expect(await author.books.find("b:1")).toBeUndefined();
  });

  it("excludes books loaded separately after the author clears an unloaded collection", async () => {
    // Given an author with a draft
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ title: "Draft", author_id: 1 });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    // And Ann clears her books before loading them
    author.books.set([]);
    // When a reader loads the draft before Joist saves the change
    const book = await em.load(Book, "b:1");
    // Then the draft's stored author ID cannot put it back in Ann's collection
    expect(await author.books.includes(book)).toBe(false);
  });

  it("loads collections", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "t1", author_id: 1 });
    await insertBook({ title: "t2", author_id: 1 });

    const em = newEntityManager();
    const a1 = await em.load(Author, "1");
    const books = await a1.books.load();
    expect(books.length).toEqual(2);
  });

  describe("changes tracking", () => {
    it("tracks added/loaded entities", async () => {
      await insertAuthor({ first_name: "a1" });
      const em = newEntityManager();
      // Given an author with no (loaded) books
      const a1 = await em.load(Author, "1", "books");
      // When we add a new book
      const b1 = em.create(Book, { title: "b1", author: a1 });
      // Then it shows up as added/changed
      expect(a1.changes.books.added).toMatchEntity([b1]);
      expect(a1.changes.books.removed).toMatchEntity([]);
      expect(a1.changes.books.changed).toMatchEntity([b1]);
      expect(a1.changes.books.hasUpdated).toBe(true);
      expect(await a1.changes.books.originalEntities).toMatchEntity([]);
      expect(a1.changes.fields).toContain("books");
      // And when we flush
      await em.flush();
      // Then it's no longer changed
      expect(a1.changes.books.added).toMatchEntity([]);
      expect(a1.changes.books.removed).toMatchEntity([]);
      expect(a1.changes.books.changed).toMatchEntity([]);
      expect(a1.changes.books.hasUpdated).toBe(false);
      expect(await a1.changes.books.originalEntities).toMatchEntity([b1]);
      expect(a1.changes.fields).toEqual([]);
    });

    it("tracks added/unloaded entities", async () => {
      await insertAuthor({ first_name: "a1" });
      const em = newEntityManager();
      // Given an author with no (unloaded) books
      const a1 = await em.load(Author, "1");
      // Add a new book
      const b1 = em.create(Book, { title: "b1", author: a1 });
      // Check changes
      expect(a1.changes.books.added).toMatchEntity([b1]);
      expect(a1.changes.books.removed).toMatchEntity([]);
      expect(a1.changes.books.changed).toMatchEntity([b1]);
      expect(a1.changes.books.hasUpdated).toBe(true);
      expect(a1.changes.fields).toContain("books");
    });

    it("tracks removed/loaded entities", async () => {
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      const em = newEntityManager();
      // Given an author with one (loaded) books
      const a1 = await em.load(Author, "1", "books");
      const b1 = a1.books.get[0];
      // When we remove the book
      b1.author.set(newAuthor(em));
      // Then we see it removed
      expect(a1.changes.books.added).toMatchEntity([]);
      expect(a1.changes.books.removed).toMatchEntity([b1]);
      expect(a1.changes.books.changed).toMatchEntity([b1]);
      expect(a1.changes.books.hasUpdated).toBe(true);
      expect(await a1.changes.books.originalEntities).toMatchEntity([b1]);
      expect(a1.changes.fields).toContain("books");
    });

    it("tracks removed/unloaded entities", async () => {
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      const em = newEntityManager();
      // Given an author with one (unloaded) books
      const a1 = await em.load(Author, "a:1");
      const b1 = await em.load(Book, "b:1");
      // When we remove the book
      b1.author.set(newAuthor(em));
      // Then we see it removed
      expect(a1.changes.books.added).toMatchEntity([]);
      expect(a1.changes.books.removed).toMatchEntity([b1]);
      expect(a1.changes.books.changed).toMatchEntity([b1]);
      expect(a1.changes.books.hasUpdated).toBe(true);
      expect(a1.changes.fields).toContain("books");
    });

    it("tracks removed/earlier entities", async () => {
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      const em = newEntityManager();
      // Given we first load the book, w/o the author being in memory
      const b1 = await em.load(Book, "b:1");
      // And move it do a different author
      b1.author.set(newAuthor(em));
      // When we later load the author
      const a1 = await em.load(Author, "a:1");
      // Then we see it removed
      expect(a1.changes.books.added).toMatchEntity([]);
      expect(a1.changes.books.removed).toMatchEntity([b1]);
      expect(a1.changes.books.changed).toMatchEntity([b1]);
      expect(a1.changes.books.hasUpdated).toBe(true);
      expect(a1.changes.fields).toContain("books");
    });

    it("tracks both added and removed entities", async () => {
      // Given an author with one book
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      const em = newEntityManager();
      const a1 = await em.load(Author, "a:1");
      const b1 = await em.load(Book, "b:1");
      // Add a new book
      const b2 = em.create(Book, { title: "b2", author: a1 });
      // And remove an existing book
      b1.author.set(newAuthor(em));
      // Check changes
      expect(a1.changes.books.added).toMatchEntity([b2]);
      expect(a1.changes.books.removed).toMatchEntity([b1]);
      expect(a1.changes.books.changed).toMatchEntity([b1, b2]);
      expect(a1.changes.books.hasUpdated).toBe(true);
      expect(a1.changes.fields).toContain("books");
    });

    it("tracks when a collection is set", async () => {
      // Given an author with two books
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertBook({ title: "b2", author_id: 1 });

      const em = newEntityManager();
      const a1 = await em.load(Author, "1", "books");
      const [b1, b2] = a1.books.get;

      // Create a new book
      const b3 = em.create(Book, { title: "b3" });

      // Set the collection to a new set of books
      a1.books.set([b2, b3]);

      // Check changes
      expect(await a1.changes.books.added).toMatchEntity([b3]);
      expect(await a1.changes.books.removed).toMatchEntity([b1]);
      expect(await a1.changes.books.changed).toMatchEntity([b1, b3]);
      expect(a1.changes.books.hasUpdated).toBe(true);
      expect(a1.changes.fields).toContain("books");
    });

    it("reads changes without allocating relations, and reports later additions on a saved status", async () => {
      // Given a persisted author with untouched collections
      await insertAuthor({ first_name: "a1" });
      const em = newEntityManager();
      const a1 = await em.load(Author, "a:1");
      // When we capture a1.changes.books and read hasChanged, added, removed, and fields
      const status = a1.changes.books;
      expect(status.hasChanged).toBe(false);
      expect(status.added).toEqual([]);
      expect(status.removed).toEqual([]);
      expect(a1.changes.fields).toEqual([]);
      // Then Joist has not allocated `__relations` on the author
      expect((a1 as any).__relations).toBeUndefined();
      // When we create a book for the author
      const b1 = em.create(Book, { title: "b1", author: a1 });
      // Then the captured status and fields report the new book
      expect(status.hasChanged).toBe(true);
      expect(status.added).toMatchEntity([b1]);
      expect(a1.changes.fields).toEqual(["books"]);
    });

    it("reports a removed book without allocating relations when the book moves before its author loads", async () => {
      // Given we move a persisted book to a new author before the original author loads
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      const em = newEntityManager();
      const b1 = await em.load(Book, "b:1");
      b1.author.set(newAuthor(em));
      // When we load the original author and inspect its changes
      const a1 = await em.load(Author, "a:1");
      expect(a1.changes.books.hasChanged).toBe(true);
      expect(a1.changes.books.removed).toMatchEntity([b1]);
      expect(a1.changes.fields).toEqual(["books"]);
      // Then Joist has not allocated `__relations` on the author
      expect((a1 as any).__relations).toBeUndefined();
    });

    it("reports a change on an unloaded collection only when a caller sets at least one book", async () => {
      // Given a persisted author with unloaded books and a new book
      await insertAuthor({ first_name: "a1" });
      const em = newEntityManager();
      const a1 = await em.load(Author, "a:1");
      const b1 = em.create(Book, { title: "b1" });
      // When we set the unloaded books collection to include b1
      a1.books.set([b1]);
      // Then the author reports books as changed
      expect(a1.changes.books.hasChanged).toBe(true);
      expect(a1.changes.fields).toEqual(["books"]);
      // When we set the unloaded books collection to an empty list
      a1.books.set([]);
      // Then the author does not report books as changed before loading
      expect(a1.changes.books.hasChanged).toBe(false);
      expect(a1.changes.fields).toEqual([]);
    });
  });

  it("loads collections with instances already in the UoW", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 1 });

    const em = newEntityManager();
    const b1 = await em.load(Book, "1");
    const a1 = await em.load(Author, "1");
    const books = await a1.books.load();
    expect(books[0] === b1).toEqual(true);
  });

  it("loads collections with populated instances already in the UoW", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 1 });
    const em = newEntityManager();
    // Given b1.author is already populated with a1
    const b1 = await em.load(Book, "1", "author");
    const a1 = await em.load(Author, "1");
    expect(b1.author.get).toEqual(a1);
    // When we load a1.books
    const books = await a1.books.load();
    // Then we have both b1 and b2
    expect(books.length).toEqual(2);
    expect(books[0] === b1).toEqual(true);
  });

  it("references use collection-loaded instances from the UoW", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "t1", author_id: 1 });
    await insertBook({ title: "t2", author_id: 1 });

    const em = newEntityManager();
    const a1 = await em.load(Author, "1");
    const books = await a1.books.load();
    // Pretend this is a reference
    const t1 = await em.load(Book, "1");
    expect(books[0] === t1).toEqual(true);
  });

  it("can add to collection", async () => {
    const em = newEntityManager();
    const b1 = em.create(Book, { title: "b1", author: undefined as any as Author }); // as any b/c we're testing .add
    const a1 = em.create(Author, { firstName: "a1" });
    a1.books.add(b1);
    expect(b1.author.get).toEqual(a1);
    await em.flush();

    const rows = await select("books");
    expect(rows[0].author_id).toEqual(1);
  });

  it("can add to one collection and remove from other", async () => {
    // Given a book that has two potential authors as all new objects.
    const em = newEntityManager();
    const b1 = em.create(Book, { title: "b1", author: undefined as any as Author }); // as any b/c we're testing add
    const a1 = em.create(Author, { firstName: "a1" });
    const a2 = em.create(Author, { firstName: "a2" });

    // When we add it to the 1st
    a1.books.add(b1);
    expect(a1.books.get).toContain(b1);

    // But then add it to the 2nd author
    a2.books.add(b1);

    // Then the book is associated with only the 2nd author
    expect(b1.author.get).toEqual(a2);
    expect(a1.books.get.length).toEqual(0);
    expect(a2.books.get.length).toEqual(1);

    // And the book association to a2 is persisted to the database.
    await em.flush();
    const rows = await select("books");
    expect(`a:${rows[0].author_id}`).toEqual(a2.id);
  });

  it("can add to one collection and remove from other when already persisted", async () => {
    // Given a book that has two potential authors as already persisted entities
    {
      const em = newEntityManager();
      const [a1] = [newAuthor(em), newAuthor(em)];
      newBook(em, { author: a1 });
      await em.flush();
    }

    const em = newEntityManager();
    // TODO Use populate when we have it.
    const b1 = await em.load(Book, "1");
    const a1 = await em.load(Author, "1");
    const a2 = await em.load(Author, "2");

    // When we add the book to the 2nd author
    a2.books.add(b1);

    // Then the book is associated with only the 2nd author
    expect(await b1.author.load()).toEqual(a2);
    expect((await a1.books.load()).length).toEqual(0);
    expect((await a2.books.load()).length).toEqual(1);

    // And the book association to a2 is persisted to the database.
    await em.flush();
    const rows = await select("books");
    expect(`a:${rows[0].author_id}`).toEqual(a2.id);
  });

  it("can add to collection from the other side", async () => {
    const em = newEntityManager();
    const b1 = em.create(Book, { title: "b1" } as any); // as any b/c we're testing set
    const a1 = em.create(Author, { firstName: "a1" });
    b1.author.set(a1);
    expect(a1.books.get).toContain(b1);
  });

  it("can add with load in-flight", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const a = await em.load(Author, "1");
    // Given we load but don't await it
    const p1 = a.books.load();
    await new Promise((r) => process.nextTick(r));
    const p2 = a.books.load();
    await new Promise((r) => process.nextTick(r));
    const p3 = a.books.load();
    // And add a new book while in-flight
    const b2 = em.create(Book, { title: "b2" });
    a.books.add(b2);
    // When the promise resolves
    const [books1, books2, books3] = await Promise.all([p1, p2, p3]);
    // Then we see both books
    expect(books1).toMatchEntity([{ title: "b1" }, b2]);
    expect(books2).toMatchEntity([{ title: "b1" }, b2]);
    expect(books3).toMatchEntity([{ title: "b1" }, b2]);
  });

  it.skip("works with forceReload", async () => {
    // Given an author
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    // And we load the books collection
    const a1 = await em.load(Author, "a:1", "books");
    a1.firstName = "a2";
    // And we reset the dataloader cache
    await em.flush();
    // When we add a new book
    const b1 = newBook(em, { author: a1 });
    // Then it's added to a1.books
    expect(a1.books.get).toMatchEntity([b1]);
    // And when we forceReload the books collections it's still there
    expect(await a1.books.load({ forceReload: true } as any)).toMatchEntity([b1]);
  });

  it("combines both pre-loaded and post-loaded entities", async () => {
    // Given an author with one book
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    // And we load the author
    const em = newEntityManager();
    const a1 = await em.load(Author, "1");

    // When we give the author a new book
    em.create(Book, { title: "b2", author: a1 });
    // And load the books collection
    const books = await a1.books.load();

    // Then the collection has both books in it
    expect(books.length).toEqual(2);
    expect(books[0].id).toEqual("b:1");
    expect(books[1].idMaybe).toEqual(undefined);
  });

  it("combines both pre-added and persisted entities when not in memory yet", async () => {
    // Given an author with one book
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    // And we do _not_ load the author
    const em = newEntityManager();
    // When we give the author a new book (via their tag, such that they are not loaded in the EM)
    em.create(Book, { title: "b2", author: "a:1" });
    // And then later do load the author
    const a1 = await em.load(Author, "1", "books");
    // Then the collection has the new book in it
    expect(a1.books.get.length).toEqual(2);
  });

  it("combines both pre-removed and persisted entities when not in memory yet", async () => {
    // Given an author with one book
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    // And we do _not_ load the author
    const em = newEntityManager();
    // When we load the book and change its author
    const b1 = await em.load(Book, "b:1");
    b1.author.set(newAuthor(em));
    // And then later do load the author
    const a1 = await em.load(Author, "1", "books");
    // Then the collection doesn't have the moved book in it
    expect(a1.books.get.length).toEqual(0);
  });

  it("combines both pre-deleted and persisted entities when not in memory yet", async () => {
    // Given an author with two books
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 1 });
    const em = newEntityManager();
    // When we load the Book and delete it
    em.delete(await em.load(Book, "b:1"));
    // And then later do load the Author
    const a1 = await em.load(Author, "a:1", "books");
    // Then a1.books only has b2 in it
    expect(a1.books.get.length).toBe(1);
    // And toMatchEntity also ignores the hard-deleted book
    expect(a1).toMatchEntity({ books: [{ title: "b2" }] });
    // And getWithDeleted has both
    expect(a1.books.getWithDeleted.length).toBe(2);
  });

  it("combines both pre-loaded and post-loaded removed entities", async () => {
    // Given an author with one book
    await insertAuthor({ first_name: "a1" });
    await insertAuthor({ first_name: "a2" });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const [a1, a2] = await em.loadAll(Author, ["1", "2"]);
    const b1 = await em.load(Book, "1", "author");

    // When we assign a new author
    b1.author.set(a2);

    // Then when we later load the author's books, it is empty
    expect((await a1.books.load()).length).toEqual(0);
  });

  it("leaves out a child that moved to a different type of parent with the same untagged id", async () => {
    // Given a comment on a:1
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertComment({ text: "c1", parent_author_id: 1 });
    const em = newEntityManager();
    const c1 = await em.load(Comment, "comment:1");
    // And the comment moves to b:1 before we load a:1
    c1.parent.set(await em.load(Book, "b:1"));
    // When we load a:1's comments, and the query still returns the comment
    const a1 = await em.load(Author, "a:1");
    const comments = await a1.comments.load();
    // Then a:1 doesn't have the comment
    expect(comments).toMatchEntity([]);
  });

  it("ignores added-then-deleted entities when not in memory yet", async () => {
    // Given an author with two books
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 1 });
    const em = newEntityManager();
    // When we create a 3rd book
    const b3 = em.createPartial(Book, { author: "a:1" });
    // But then delete it
    em.delete(b3);
    // When we later do load the Author
    const a1 = await em.load(Author, "a:1", "books");
    // Then a1.books only has both books
    expect(a1.books.get.length).toBe(2);
    expect(a1).toMatchEntity({ books: [{ title: "b1" }, { title: "b2" }] });
    // And getWithDeleted has all three
    expect(a1.books.getWithDeleted.length).toBe(3);
    // And after we flush, the book will correctly complain when being used
    await em.flush();
    await expect(b3.author.load()).rejects.toThrow("marked as deleted");
  });

  it("removes deleted entities from other collections", async () => {
    // Given an author with a publisher
    await insertPublisher({ name: "p1" });
    await insertAuthor({ first_name: "a1", publisher_id: 1 });
    const em = newEntityManager();
    // And the a1.publishers collection is loaded
    const a1 = await em.load(Author, "1", { publisher: "authors" });
    const p1 = a1.publisher.get!;
    expect(p1.authors.get.length).toEqual(1);
    // When we delete the author
    em.delete(a1);
    await em.flush();
    // Then it's removed from the Publisher.authors collection
    expect(p1.authors.get.length).toEqual(0);
  });

  it("removes deleted entities from other foreign key", async () => {
    // Given a publisher with an author
    const em = newEntityManager();
    // And the publisher and authors are loaded
    const p1 = newPublisher(em, { authors: [{}] });
    const a1 = p1.authors.get[0];
    await em.flush();
    expect(p1.authors.get.length).toEqual(1);
    // When we delete the publisher
    em.delete(p1);
    await em.flush();
    // Then the author.publisher is cleared
    expect(a1.publisher.isSet).toEqual(false);
  });

  it("respects deleted entities before the collection loaded", async () => {
    // Given an author with a publisher
    await insertPublisher({ name: "p1" });
    await insertAuthor({ first_name: "a1", publisher_id: 1 });
    const em = newEntityManager();
    // And the a1.publishers collection is not loaded
    const a1 = await em.load(Author, "1");
    // And we delete the author
    em.delete(a1);
    await em.flush();
    // When we later load the p1.authors in the same Unit of Work
    const p1 = await em.load(Publisher, "1", "authors");
    // Then it's still removed from the Publisher.authors collection
    expect(p1.authors.get.length).toEqual(0);
  });

  it("can set to both add and remove", async () => {
    // Given the publisher already has a1 and a2
    await insertPublisher({ name: "p1" });
    await insertAuthor({ id: 1, first_name: "a1", publisher_id: 1 });
    await insertAuthor({ id: 2, first_name: "a2", publisher_id: 1 });
    await insertAuthor({ id: 3, first_name: "a3" });

    // When we set a2 and a3
    const em = newEntityManager();
    const p1 = await em.load(Publisher, "1", "authors");
    const [a2, a3] = await em.loadAll(Author, ["2", "3"]);
    p1.authors.set([a2, a3]);
    await em.flush();

    // Then we removed a1, left a2, and added a3
    expect(await select("authors")).toMatchObject([{ publisher_id: null }, { publisher_id: 1 }, { publisher_id: 1 }]);
  });

  it("can set and delete owned children", async () => {
    // Given a book with two reviews
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBookReview({ book_id: 1, rating: 5 });
    await insertBookReview({ book_id: 1, rating: 5 });
    const em = newEntityManager();
    const b1 = await em.load(Book, "b:1", "reviews");
    const [r1, r2] = b1.reviews.get;
    // When we set b1.reviews to be only r2
    b1.reviews.set([r2]);
    // Then get shows only r1
    expect(b1.reviews.get.length).toBe(1);
    // And getWithDeleted still shows both b1 and b2
    expect(b1.reviews.getWithDeleted.length).toBe(2);
    // And r1 is marked for deletion
    expect(r1.isDeletedEntity).toBe(true);
    await em.flush();
    const rows = await select("book_reviews");
    expect(rows.length).toEqual(1);
  });

  it("can set when unloaded and flush without loading", async () => {
    // Given the publisher already has a1 and a2
    await insertPublisher({ name: "p1" });
    await insertAuthor({ id: 1, first_name: "a1", publisher_id: 1 });
    await insertAuthor({ id: 2, first_name: "a2", publisher_id: 1 });
    await insertAuthor({ id: 3, first_name: "a3" });
    const em = newEntityManager();
    const p1 = await em.load(Publisher, "p:1");
    const [a2, a3] = await em.loadAll(Author, ["a:2", "a:3"]);
    // When we set authors without loading first
    p1.authors.set([a2, a3]);
    // And we immediately flush
    await em.flush();
    // Then a1 was removed and a3 was added (a2 stayed)
    expect(await select("authors")).toMatchObject([{ publisher_id: null }, { publisher_id: 1 }, { publisher_id: 1 }]);
  });

  it("can set when unloaded and load before flush", async () => {
    // Given the publisher already has a1 and a2
    await insertPublisher({ name: "p1" });
    await insertAuthor({ id: 1, first_name: "a1", publisher_id: 1 });
    await insertAuthor({ id: 2, first_name: "a2", publisher_id: 1 });
    await insertAuthor({ id: 3, first_name: "a3" });
    const em = newEntityManager();
    const p1 = await em.load(Publisher, "p:1");
    const [a2, a3] = await em.loadAll(Author, ["a:2", "a:3"]);
    // When we set authors without loading first
    p1.authors.set([a2, a3]);
    // And then load before flush
    expect(await p1.authors.load()).toMatchEntity([a2, a3]);
    expect(p1.changes.authors.added).toMatchEntity([a3]);
    expect(p1.changes.authors.removed).toMatchEntity([{ id: "a:1" }]);
    // And when we flush
    await em.flush();
    // Then a1 was removed and a3 was added
    expect(await select("authors")).toMatchObject([{ publisher_id: null }, { publisher_id: 1 }, { publisher_id: 1 }]);
  });

  it("can add/remove after unloaded set", async () => {
    // Given the publisher already has a1 and a2
    await insertPublisher({ name: "p1" });
    await insertAuthor({ id: 1, first_name: "a1", publisher_id: 1 });
    await insertAuthor({ id: 2, first_name: "a2", publisher_id: 1 });
    await insertAuthor({ id: 3, first_name: "a3" });
    await insertAuthor({ id: 4, first_name: "a4" });
    const em = newEntityManager();
    const p1 = await em.load(Publisher, "p:1");
    const [a2, a3, a4] = await em.loadAll(Author, ["a:2", "a:3", "a:4"]);
    // When we set authors without loading, to [a2,a3] (remove a1, add a3)
    p1.authors.set([a2, a3]);
    // And then an additional add a4, remove a2
    p1.authors.add(a4);
    p1.authors.remove(a2);
    await em.flush();
    // Then the final state is [a3, a4]
    expect(await select("authors")).toMatchObject([
      { publisher_id: null },
      { publisher_id: null },
      { publisher_id: 1 },
      { publisher_id: 1 },
    ]);
  });

  it("last unloaded set wins", async () => {
    // Given the publisher already has a1 and a2
    await insertPublisher({ name: "p1" });
    await insertAuthor({ id: 1, first_name: "a1", publisher_id: 1 });
    await insertAuthor({ id: 2, first_name: "a2", publisher_id: 1 });
    await insertAuthor({ id: 3, first_name: "a3" });
    const em = newEntityManager();
    const p1 = await em.load(Publisher, "p:1");
    const [a1, a3] = await em.loadAll(Author, ["a:1", "a:3"]);
    // When we set twice without loading
    p1.authors.set([a1]);
    p1.authors.set([a3]);
    await em.flush();
    // Then the last set wins
    expect(await select("authors")).toMatchObject([
      { publisher_id: null },
      { publisher_id: null },
      { publisher_id: 1 },
    ]);
  });

  it("unloaded set immediately percolates m2o on new values", async () => {
    // Given the publisher already has a1
    await insertPublisher({ name: "p1" });
    await insertAuthor({ id: 1, first_name: "a1", publisher_id: 1 });
    await insertAuthor({ id: 2, first_name: "a2" });
    const em = newEntityManager();
    const p1 = await em.load(Publisher, "p:1");
    const a2 = await em.load(Author, "a:2");
    // When we set authors without loading
    p1.authors.set([a2]);
    // Then a2's m2o is immediately updated
    expect(a2.publisher.id).toMatchEntity("p:1");
  });

  it("unloaded set immediately unsets loaded old children", async () => {
    // Given the publisher already has a1 and a2
    await insertPublisher({ name: "p1" });
    await insertAuthor({ id: 1, first_name: "a1", publisher_id: 1 });
    await insertAuthor({ id: 2, first_name: "a2", publisher_id: 1 });
    const em = newEntityManager();
    const p1 = await em.load(Publisher, "p:1");
    const [a1, a2] = await em.loadAll(Author, ["a:1", "a:2"]);
    // When we set authors to only a2 without loading
    p1.authors.set([a2]);
    // Then a1's m2o is immediately unset
    expect(a1.publisher.isSet).toBe(false);
    // And a2's m2o still points to p1
    expect(a2.publisher.id).toMatchEntity("p:1");
  });

  it("can get after unloaded set", async () => {
    // Given the publisher already has a1
    await insertPublisher({ name: "p1" });
    await insertAuthor({ id: 1, first_name: "a1", publisher_id: 1 });
    await insertAuthor({ id: 2, first_name: "a2" });
    const em = newEntityManager();
    const p1 = await em.load(Publisher, "p:1");
    const a2 = await em.load(Author, "a:2");
    // When we set authors without loading
    p1.authors.set([a2]);
    // Then get returns the pending values
    expect((p1.authors as any).get).toMatchEntity([a2]);
  });

  it("does not duplicate items", async () => {
    // Given the publisher p1 already has an author a1
    await insertPublisher({ name: "p1" });
    await insertAuthor({ id: 1, first_name: "a1", publisher_id: 1 });
    // And we re-add a1 to the unloaded publisher collection
    const em = newEntityManager();
    const p1 = await em.load(Publisher, "1");
    const a1 = await em.load(Author, "1");
    p1.authors.add(a1);
    // When we load authors
    const authors = await p1.authors.load();
    // Then we still only have one entry
    expect(authors.length).toEqual(1);
  });

  it("can include on a new entity", async () => {
    // Given an existing book
    const em = newEntityManager();
    await insertAuthor({ first_name: "a1" });
    await insertBook({ author_id: 1, title: "b1" });
    const book = await em.load(Book, "b:1");
    resetQueryCount();
    // And a new author
    const author = newAuthor(em);
    // When we ask the author if it has the book
    const includes = await author.books.includes(book);
    // Then it does not
    expect(includes).toEqual(false);
    // And we did not need to make a query
    expect(numberOfQueries).toEqual(0);
  });

  it("can include on an existing entity", async () => {
    const em = newEntityManager();
    // Given two existing authors
    await insertAuthor({ first_name: "a1" });
    await insertAuthor({ first_name: "a2" });
    // And one existing book
    await insertBook({ author_id: 1, title: "b1" });
    const [a1, a2] = await em.loadAll(Author, ["a:1", "a:2"]);
    const book = await em.load(Book, "b:1");
    resetQueryCount();
    // When we ask authors if they have the book
    const p1 = a1.books.includes(book);
    const p2 = a2.books.includes(book);
    const [i1, i2] = await Promise.all([p1, p2]);
    // Then the 1st does, the 2nd does not
    expect(i1).toEqual(true);
    expect(i2).toEqual(false);
    // And we didn't make any queries
    expect(numberOfQueries).toEqual(0);
  });

  it("can find on a new entity", async () => {
    // Given a book
    const em = newEntityManager();
    await insertAuthor({ first_name: "a1" });
    await insertBook({ author_id: 1, title: "b1" });
    resetQueryCount();
    // And a new author
    const author = newAuthor(em);
    // When we ask the author if it has the book
    const book = await author.books.find("b:1");
    // Then it does not
    expect(book).toBeUndefined();
    // And we did not need to make a query
    expect(numberOfQueries).toEqual(0);
  });

  it("can find on existing entities", async () => {
    // Given lots an author and many books
    const em = newEntityManager();
    await insertAuthor({ first_name: "a1" });
    await insertBook({ author_id: 1, title: "b1" });
    await insertBook({ author_id: 1, title: "b2" });
    await insertBook({ author_id: 1, title: "b3" });
    await insertAuthor({ first_name: "a2" });
    await insertBook({ author_id: 2, title: "b4" });
    const a1 = await em.load(Author, "a:1");
    const a2 = await em.load(Author, "a:2");
    resetQueryCount();
    // When we ask each author if it has a specific book
    const [p1, p2, p3] = [a1.books.find("b:1"), a1.books.find("b:4"), a2.books.find("b:4")];
    const [b1, bNone, b4] = await Promise.all([p1, p2, p3]);
    // Then they do
    expect(b1).toBeInstanceOf(Book);
    expect(bNone).toBeUndefined();
    expect(b4).toBeInstanceOf(Book);
    // And we used only a single query
    expect(numberOfQueries).toEqual(1);
    // And we did not load the other books
    expect(em.entities.length).toEqual(4);
    // And if we redo the find
    const b1_2 = await a1.books.find("b:1");
    // Then it was cached
    expect(b1_2).toEqual(b1);
    expect(numberOfQueries).toEqual(1);
  });

  it("can find just added entities on new entities", async () => {
    // Given an existing book
    const em = newEntityManager();
    const book = newBook(em);
    await em.flush();
    resetQueryCount();
    // When we make a new author
    const author = newAuthor(em);
    // And add the book to it
    author.books.add(book);
    // Then we can answer find
    const book_1 = await author.books.find(book.id);
    expect(book_1).toEqual(book);
    // And we did not make any db queries
    expect(numberOfQueries).toEqual(0);
  });

  it("excludes a book from find when a caller moves it out of an unloaded collection", async () => {
    // Given Ann has a draft and Bob is another author, with Ann's books unloaded
    await insertAuthor({ first_name: "Ann" });
    await insertAuthor({ first_name: "Bob" });
    await insertBook({ title: "Draft", author_id: 1 });
    const em = newEntityManager();
    const [ann, bob] = await em.loadAll(Author, ["a:1", "a:2"]);
    const book = await em.load(Book, "b:1");
    // When the caller moves the draft to Bob before loading Ann's books
    book.author.set(bob);
    // Then ann.books.find omits the draft without querying the database
    resetQueryCount();
    expect(await ann.books.find(book.id)).toBeUndefined();
    expect(numberOfQueries).toBe(0);
  });

  it("can forceReload a new one-to-many that is empty", async () => {
    const em = newEntityManager();
    const author = em.create(Author, { firstName: "a1" });
    const loaded = await author.populate({ hint: "books", forceReload: true });
    expect(loaded.books.get.length).toBe(0);
  });

  it("can forceReload a new one-to-many that is not empty", async () => {
    const em = newEntityManager();
    const author = newAuthor(em, { books: [{}] });
    const loaded = await author.populate({ hint: "books", forceReload: true });
    expect(loaded.books.get.length).toBe(1);
  });

  it("does not lose o2m entities when stale preload cache + forceReload after flush", async () => {
    const em = newEntityManager();
    // Given a new author flushed without books
    const a1 = newAuthor(em);
    await em.flush();
    // And a book is added (not yet flushed)
    const b1 = newBook(em, { author: a1 });
    expect(a1.books.get).toMatchEntity([b1]);
    // And a forceReload populate runs (caching [] for books since b1 isn't in the DB yet)
    await a1.populate({ hint: "books", forceReload: true });
    expect(a1.books.get).toMatchEntity([b1]);
    // And we flush (b1 is now in DB, #added is cleared by resetAddedRemoved)
    await em.flush();
    expect(a1.books.get).toMatchEntity([b1]);
    // When we forceReload again, the stale preload cache should not cause b1 to be dropped
    await a1.populate({ hint: "books", forceReload: true });
    // Then the books collection still has b1
    expect(a1.books.get).toMatchEntity([b1]);
  });

  it("does not lose o2m entities when recalc after flush with stale preload cache", async () => {
    const em = newEntityManager();
    // Given a new author flushed without books
    const a1 = newAuthor(em);
    await em.flush();
    // And a book is added (not yet flushed)
    const b1 = newBook(em, { author: a1 });
    // And recalc runs (populates books, caching [] since b1 isn't in the DB yet)
    await em.recalc(a1);
    expect(a1.books.get).toMatchEntity([b1]);
    // And we flush (b1 is now in DB, #added is cleared)
    await em.flush();
    expect(a1.books.get).toMatchEntity([b1]);
    // When recalc runs again, the stale preload cache should not cause b1 to be dropped
    await em.recalc(a1);
    // Then the books collection still has b1
    expect(a1.books.get).toMatchEntity([b1]);
  });

  it("can be renamed", () => {
    // see createTable("comments",...) in 1580658856631_author.ts for the actual rename
    const em = newEntityManager();
    const user = newUser(em);
    expect((user as any).comments).not.toBeDefined();
    expect(user.createdComments).toBeDefined();
  });

  it("can sort by an specific order", async () => {
    const em = newEntityManager();
    const a = newAuthor(em);
    const b1 = newBook(em, { author: a, order: 2 });
    const b2 = newBook(em, { author: a, order: 1 });
    await em.flush();
    expect(b1.id).toBe("b:1");
    expect(b2.id).toBe("b:2");
    expect(a.books.get).toMatchEntity([b2, b1]);
  });

  it("can sort by an reactive field", async () => {
    await insertPublisher({ name: "p1" });
    await insertAuthor({ first_name: "a1", publisher_id: 1, number_of_books: 2 });
    await insertAuthor({ first_name: "a2", publisher_id: 1, number_of_books: 1 });
    const em = newEntityManager();
    const p = await em.load(Publisher, "1", "authors");
    expect(p).toMatchEntity({ authors: [{ firstName: "a2" }, { firstName: "a1" }] });
  });

  it("can sort by unloaded reactive field", async () => {
    await insertPublisher({ name: "p1" });
    await insertAuthor({ first_name: "a1", publisher_id: 1, number_of_books: 2 });
    await insertAuthor({ first_name: "a2", publisher_id: 1, number_of_books: 1 });
    const em = newEntityManager();
    const p = await em.load(Publisher, "1", "authors");
    newAuthor(em, { firstName: "a3", books: [{}] });
    const authors = await p.authors.load();
    expect(authors).toMatchEntity([{ firstName: "a3" }, { firstName: "a2" }, { firstName: "a1" }]);
  });

  it("can sort by an m2o field", async () => {
    const em = newEntityManager();
    const [c1, c2] = [newCritic(em), newCritic(em)];
    await em.flush();
    const [c3, c4] = [newCritic(em), newCritic(em)];
    const b = newBook(em, {
      reviews: [
        { critic: c4 }, // Put the newest first
        { critic: c3 },
        { critic: c2 },
        { critic: c1 },
      ],
    });
    expect(b.reviews.get).toMatchEntity([
      { critic: c1 },
      { critic: c2 },
      { critic: c3 },
      { critic: c4 }, // Newest ends up last
    ]);
  });

  it("fails when o2m load hits the entityLimit", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 1 });
    await insertBook({ title: "b3", author_id: 1 });
    const em = newEntityManager();
    em.entityLimit = 3;
    const a1 = await em.load(Author, "a:1");
    await expect(a1.books.load()).rejects.toThrow("Query returned more than 3 entityLimit rows");
  });

  it("fails when o2m find hits the entityLimit", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 1 });
    await insertBook({ title: "b3", author_id: 1 });
    await insertBook({ title: "b4", author_id: 1 });
    const em = newEntityManager();
    // Pre-load all books so hydrate won't create new entities
    await em.loadAll(Book, ["b:1", "b:2", "b:3", "b:4"]);
    const a1 = await em.load(Author, "a:1");
    // Set limit so the batched find query (4 concurrent finds = 4 rows) hits it
    em.entityLimit = 4;
    const result = Promise.all([
      a1.books.find("b:1"),
      a1.books.find("b:2"),
      a1.books.find("b:3"),
      a1.books.find("b:4"),
    ]);
    await expect(result).rejects.toThrow("Query returned more than 4 entityLimit rows");
  });

  it("caches get access", async () => {
    await insertPublisher({ name: "p1" });
    await insertAuthor({ first_name: "a1", publisher_id: 1, number_of_books: 2 });
    const em = newEntityManager();
    const p = await em.load(Publisher, "1", "authors");
    const authors1 = p.authors.get;
    const authors2 = p.authors.get;
    expect(authors1 === authors2).toEqual(true);
  });

  // `Publisher.authors` is configured with `softDeletes: "include"` in joist-config.json
  describe("softDeletes: include", () => {
    it("o2m.get includes soft-deleted entities when configured", async () => {
      // Given a publisher with an active author a1 and a soft-deleted author a2
      await insertPublisher({ name: "p1" });
      await insertAuthor({ id: 1, first_name: "a1", publisher_id: 1 });
      await insertAuthor({ id: 2, first_name: "a2", publisher_id: 1, deleted_at: jan1 });
      const em = newEntityManager();
      const p1 = await em.load(Publisher, "p:1", "authors");
      // Then the soft-deleted author is still included in both get and load
      expect(p1.authors.get).toMatchEntity([{ firstName: "a1" }, { firstName: "a2" }]);
      expect(await p1.authors.load()).toMatchEntity([{ firstName: "a1" }, { firstName: "a2" }]);
    });

    it("o2m.get still hides pending-hard-deleted entities", async () => {
      // Given a publisher with an active author a1 and a soft-deleted author a2
      await insertPublisher({ name: "p1" });
      await insertAuthor({ id: 1, first_name: "a1", publisher_id: 1 });
      await insertAuthor({ id: 2, first_name: "a2", publisher_id: 1, deleted_at: jan1 });
      const em = newEntityManager();
      const p1 = await em.load(Publisher, "p:1", "authors");
      const a1 = await em.load(Author, "a:1");
      // When a1 is marked for a hard delete
      em.delete(a1);
      // Then get drops the hard-deleted a1 but keeps the soft-deleted a2
      expect(p1.authors.get).toMatchEntity([{ firstName: "a2" }]);
      // And getWithDeleted still shows both
      expect(p1.authors.getWithDeleted).toMatchEntity([{ firstName: "a1" }, { firstName: "a2" }]);
    });

    it("o2m.get without the flag still hides soft-deleted entities", async () => {
      // Given an author with a soft-deleted book (`Author.books` is not configured to include soft-deletes)
      await insertAuthor({ id: 1, first_name: "a1" });
      await insertBook({ id: 2, title: "b1", author_id: 1, deleted_at: jan1 });
      const em = newEntityManager();
      const a1 = await em.load(Author, "a:1", "books");
      // Then the soft-deleted book is hidden from get but present in getWithDeleted
      expect(a1.books.get).toEqual([]);
      expect(a1.books.getWithDeleted).toMatchEntity([{ title: "b1" }]);
    });
  });

  describe("caching", () => {
    it("reuses the ordered collection cache when a book's order is unchanged", async () => {
      // Given an author's books cached in order
      await insertAuthor({ first_name: "a1" });
      // And two books whose insertion order differs from their display order
      await insertBook({ title: "b1", author_id: 1, order: 2 });
      await insertBook({ title: "b2", author_id: 1, order: 1 });
      const em = newEntityManager();
      const a = await em.load(Author, "a:1", "books");
      const books = a.books.get;
      // When the first book is assigned its existing order
      books[0].order = 1;
      // Then the filtered and sorted array is reused
      expect(a.books.get === books).toBe(true);
    });

    it("reuses the with-deleted collection cache when a book's order is unchanged", async () => {
      // Given an author's cached books, including a soft-deleted book
      await insertAuthor({ first_name: "a1" });
      // And a soft-deleted book that is included in the cached array
      await insertBook({ title: "b1", author_id: 1, order: 1, deleted_at: jan1 });
      const em = newEntityManager();
      const a = await em.load(Author, "a:1", "books");
      const books = a.books.getWithDeleted;
      // When the book is assigned its existing order
      books[0].order = 1;
      // Then the with-deleted sorted array is reused
      expect(a.books.getWithDeleted === books).toBe(true);
    });

    it("re-sorts cached books when a book's order changes", async () => {
      // Given an author's books cached in order
      await insertAuthor({ first_name: "a1" });
      // And two books ordered b2 before b1
      await insertBook({ title: "b1", author_id: 1, order: 2 });
      await insertBook({ title: "b2", author_id: 1, order: 1 });
      const em = newEntityManager();
      const a = await em.load(Author, "a:1", "books");
      const [b2, b1] = a.books.get;
      // When b1 moves ahead of b2
      b1.order = 0;
      // Then the cached collection reflects the new order
      expect(a.books.get).toMatchEntity([b1, b2]);
    });

    it("re-sorts cached books when a dirty order reverts to its original value", async () => {
      // Given an author's books originally ordered b2 before b1
      await insertAuthor({ first_name: "a1" });
      // And two books with persisted orders
      await insertBook({ title: "b1", author_id: 1, order: 2 });
      await insertBook({ title: "b2", author_id: 1, order: 1 });
      const em = newEntityManager();
      const a = await em.load(Author, "a:1", "books");
      const [b2, b1] = a.books.get;
      // And b1 has moved to the front of the cached collection
      b1.order = 0;
      void a.books.get;
      // When b1's order reverts to its persisted value
      b1.order = 2;
      // Then the cached collection returns to its original order
      expect(a.books.get).toMatchEntity([b2, b1]);
    });

    it("reuses ordered books after a title change", () => {
      // Given an author whose books sort by Book.order
      const author = newAuthor(newEntityManager(), { books: [{ title: "A" }] });
      const books = author.books.get;
      // When the book changes title
      books[0].title = "B";
      // Then the author can reuse the sorted list
      expect(author.books.get).toBe(books);
    });

    it("reorders authors when a new book changes their derived book counts", async () => {
      // Given a publisher whose authors have one and two books
      const em = newEntityManager();
      const publisher = newSmallPublisher(em, { authors: [{ books: [{}] }, { books: [{}, {}] }] });
      await em.flush();
      const [first, second] = publisher.authors.get;
      // When the first author publishes two more books
      newBook(em, { author: first });
      newBook(em, { author: first });
      // Then the author with two books comes first
      expect(publisher.authors.get).toMatchEntity([second, first]);
    });

    it("updates getWithDeleted when we read get first after a book changes order", async () => {
      // Given an author with two books, with b2 before b1
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1, order: 2 });
      await insertBook({ title: "b2", author_id: 1, order: 1 });
      const em = newEntityManager();
      const author = await em.load(Author, "a:1", "books");
      // And we already read both the active and with-deleted lists
      const [b2, b1] = author.books.get;
      expect(author.books.getWithDeleted).toMatchEntity([b2, b1]);
      // When b1 moves ahead of b2 and we read get first
      b1.order = 0;
      expect(author.books.get).toMatchEntity([b1, b2]);
      // Then getWithDeleted also reflects the new order
      expect(author.books.getWithDeleted).toMatchEntity([b1, b2]);
    });

    it("updates get when we read getWithDeleted first after soft-deleting a book", async () => {
      // Given an author with two active books
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1, order: 1 });
      await insertBook({ title: "b2", author_id: 1, order: 2 });
      const em = newEntityManager();
      const author = await em.load(Author, "a:1", "books");
      // And we already read both the active and with-deleted lists
      const [b1, b2] = author.books.get;
      expect(author.books.getWithDeleted).toMatchEntity([b1, b2]);
      // When we soft-delete b1 and read getWithDeleted first
      b1.deletedAt = jan1;
      expect(author.books.getWithDeleted).toMatchEntity([b1, b2]);
      // Then get hides the soft-deleted book
      expect(author.books.get).toMatchEntity([b2]);
    });

    it("hides a soft-deleted book on the first read before any mutation", async () => {
      // Given an author with an active book and a soft-deleted book
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1, order: 1 });
      await insertBook({ title: "b2", author_id: 1, order: 2, deleted_at: jan1 });
      const em = newEntityManager();
      // When we load the author's books and read get first
      const author = await em.load(Author, "a:1", "books");
      const books = author.books.get;
      // Then get returns only the active book in a frozen array
      expect(books).toMatchEntity([{ title: "b1" }]);
      expect(Object.isFrozen(books)).toBe(true);
    });

    it("hides a soft-deleted book after reading getWithDeleted first", async () => {
      // Given an author with an active book and a soft-deleted book
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1, order: 1 });
      await insertBook({ title: "b2", author_id: 1, order: 2, deleted_at: jan1 });
      const em = newEntityManager();
      const author = await em.load(Author, "a:1", "books");
      // When we read getWithDeleted before reading get
      const allBooks = author.books.getWithDeleted;
      // Then getWithDeleted returns both books in a frozen array
      expect(allBooks).toMatchEntity([{ title: "b1" }, { title: "b2" }]);
      expect(Object.isFrozen(allBooks)).toBe(true);
      // When we then read get
      const activeBooks = author.books.get;
      // Then get still hides the soft-deleted book
      expect(activeBooks).toMatchEntity([{ title: "b1" }]);
      expect(Object.isFrozen(activeBooks)).toBe(true);
    });

    it("keeps an earlier get snapshot frozen and unchanged after add, remove, and set", async () => {
      // Given an author with two loaded books and a third book from another author
      await insertAuthor({ first_name: "a1" });
      await insertAuthor({ first_name: "a2" });
      await insertBook({ title: "b1", author_id: 1, order: 1 });
      await insertBook({ title: "b2", author_id: 1, order: 2 });
      await insertBook({ title: "b3", author_id: 2, order: 3 });
      const em = newEntityManager();
      const a1 = await em.load(Author, "a:1", "books");
      const b3 = await em.load(Book, "b:3");
      // And we already read the author's books
      const snapshot = a1.books.get;
      const [b1, b2] = snapshot;
      expect(Object.isFrozen(snapshot)).toBe(true);
      // When we add a book to the collection
      a1.books.add(b3);
      // Then the earlier snapshot still contains only the original two books
      expect(snapshot).toMatchEntity([b1, b2]);
      // When we remove a book from the collection
      a1.books.remove(b1);
      // Then the earlier snapshot still contains the original two books
      expect(snapshot).toMatchEntity([b1, b2]);
      // When we replace the collection via set
      a1.books.set([b3]);
      // Then the earlier snapshot still contains the original two books
      expect(snapshot).toMatchEntity([b1, b2]);
    });

    it("keeps an earlier get snapshot unchanged after moving a book from the m2o side", async () => {
      // Given two authors where the first author owns two loaded books
      await insertAuthor({ first_name: "a1" });
      await insertAuthor({ first_name: "a2" });
      await insertBook({ title: "b1", author_id: 1, order: 1 });
      await insertBook({ title: "b2", author_id: 1, order: 2 });
      const em = newEntityManager();
      const [a1, a2] = await em.loadAll(Author, ["a:1", "a:2"], "books");
      // And we already read the first author's books
      const snapshot = a1.books.get;
      const [b1, b2] = snapshot;
      // When we reassign b1 to the second author from the m2o side
      b1.author.set(a2);
      // Then the first author's earlier snapshot still contains both books
      expect(snapshot).toMatchEntity([b1, b2]);
      expect(a1.books.get).toMatchEntity([b2]);
    });

    it("keeps an earlier get snapshot unchanged after deleting the owner", async () => {
      // Given an author with a loaded book
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1, order: 1 });
      const em = newEntityManager();
      const a1 = await em.load(Author, "a:1", "books");
      // And we already read the author's books
      const snapshot = a1.books.get;
      // When we delete the author
      em.delete(a1);
      // Then the earlier snapshot still contains the book in a frozen array
      expect(snapshot).toMatchEntity([{ title: "b1" }]);
      expect(Object.isFrozen(snapshot)).toBe(true);
    });

    it("keeps another author's empty books isolated when we add a book to the first author", async () => {
      // Given two authors with no books
      await insertAuthor({ first_name: "a1" });
      await insertAuthor({ first_name: "a2" });
      const em = newEntityManager();
      const [a1, a2] = await em.loadAll(Author, ["a:1", "a:2"], "books");
      // And we already read the second author's books
      const emptyBefore = a2.books.get;
      // When we add a new book to the first author
      const b1 = newBook(em, { author: a1 });
      // Then the second author's books stay empty and unchanged
      expect(a1.books.get).toMatchEntity([b1]);
      expect(a2.books.get).toEqual([]);
      expect(emptyBefore).toEqual([]);
    });

    it("re-sorts already-ordered books without mutating an earlier snapshot when order changes", async () => {
      // Given an author whose books already arrive in orderBy order
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1, order: 1 });
      await insertBook({ title: "b2", author_id: 1, order: 2 });
      const em = newEntityManager();
      const a1 = await em.load(Author, "a:1", "books");
      // And we already read the author's books
      const before = a1.books.get;
      const [b1, b2] = before;
      // When we move b2 ahead of b1
      b2.order = 0;
      // Then get returns the new order without modifying the earlier snapshot
      expect(a1.books.get).toMatchEntity([b2, b1]);
      expect(before).toMatchEntity([b1, b2]);
    });

    it("sorts out-of-order books without mutating an earlier snapshot when order changes", async () => {
      // Given an author whose books arrive out of orderBy order
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1, order: 2 });
      await insertBook({ title: "b2", author_id: 1, order: 1 });
      const em = newEntityManager();
      const a1 = await em.load(Author, "a:1", "books");
      // And we already read the author's books
      const first = a1.books.get;
      const [b2, b1] = first;
      expect(first).toMatchEntity([b2, b1]);
      // When we move b1 ahead of b2
      b1.order = 0;
      // Then get returns the updated order and keeps the earlier snapshot frozen
      expect(a1.books.get).toMatchEntity([b1, b2]);
      expect(first).toMatchEntity([b2, b1]);
      expect(Object.isFrozen(first)).toBe(true);
    });
  });

  it("updates unloaded o2m collections when an m2o id changes before its owners load", async () => {
    // Given two authors and a book initially belonging to the first author
    await insertAuthor({ first_name: "a1" });
    await insertAuthor({ first_name: "a2" });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const book = await em.load(Book, "b:1");
    // When we change the book's author id before either author loads
    book.author.id = "a:2";
    // And we load both authors with their books
    const [a1, a2] = await em.loadAll(Author, ["a:1", "a:2"], "books");
    // Then the first author's collection excludes the book and the second author's collection includes it
    expect(a1.books.get).toEqual([]);
    expect(a2.books.get).toMatchEntity([book]);
  });

  it("finds locally-added new entities with preassigned ids", async () => {
    // Given an existing author and a new book with a preassigned id
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    const newB = newBook(em, { title: "b2", author });
    await em.assignNewIds();
    // When searching the unloaded collection by the preassigned id
    const foundBook = await author.books.find(newB.id);
    // Then the collection returns the locally-added new book from memory
    expect(foundBook).toMatchEntity(newB);
  });

  it("clears a prior add when set replaces an unloaded collection", async () => {
    // Given an author with two books in the database and a second author with a third book
    await insertAuthor({ first_name: "a1" });
    await insertAuthor({ first_name: "a2" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 1 });
    await insertBook({ title: "b3", author_id: 2 });
    const em = newEntityManager();
    const a1 = await em.load(Author, "a:1");
    const [b1, b3] = await em.loadAll(Book, ["b:1", "b:3"]);
    // When we add b3 to a1's unloaded books, set them to b1, and load a1's books
    a1.books.add(b3);
    a1.books.set([b1]);
    const books = await a1.books.load();
    // Then b3 is absent from both the collection and its tracked changes
    expect(books).toMatchEntity([b1]);
    expect(a1.changes.books.added).toEqual([]);
    expect(a1.changes.books.removed).toMatchEntity([{ title: "b2" }]);
    expect(a1.changes.books.changed).toMatchEntity([{ title: "b2" }]);
  });

  it("keeps unflushed adds and removes across forceReload and flush", async () => {
    // Given a publisher with two authors and an unattached third author
    await insertPublisher({ name: "p1" });
    await insertAuthor({ first_name: "a1", publisher_id: 1 });
    await insertAuthor({ first_name: "a2", publisher_id: 1 });
    await insertAuthor({ first_name: "a3" });
    const em = newEntityManager();
    const p1 = await em.load(Publisher, "p:1", "authors");
    const [a1, a2] = p1.authors.get;
    const a3 = await em.load(Author, "a:3");
    // And we add a3 and remove a1 without flushing
    p1.authors.add(a3);
    p1.authors.remove(a1);
    // When we forceReload the collection
    await p1.populate({ hint: "authors", forceReload: true });
    // Then the collection keeps the unflushed add and remove
    expect(p1.authors.get).toMatchEntity([a2, a3]);
    expect(p1.changes.authors.added).toMatchEntity([a3]);
    expect(p1.changes.authors.removed).toMatchEntity([a1]);
    // When we flush those edits
    await em.flush();
    // Then the collection stays updated and the database reflects both changes
    expect(p1.authors.get).toMatchEntity([a2, a3]);
    expect(await select("authors")).toMatchObject([
      { first_name: "a1", publisher_id: null },
      { first_name: "a2", publisher_id: 1 },
      { first_name: "a3", publisher_id: 1 },
    ]);
  });

  it("allows remove without loading after set on an unloaded collection", async () => {
    // Given an author with two books while the author's books collection is still unloaded
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 1 });
    const em = newEntityManager();
    const a1 = await em.load(Author, "a:1");
    const [b1, b2] = await em.loadAll(Book, ["b:1", "b:2"]);
    // When we set the author's books and remove b2 without loading
    a1.books.set([b1, b2]);
    a1.books.remove(b2);
    // Then remove succeeds without loading and loading yields only the remaining book
    expect(a1.books.isLoaded).toBe(false);
    expect(await a1.books.load()).toMatchEntity([b1]);
  });

  it("replaces a cached collection view when importEntity copies from an EM at the same cache version", async () => {
    // Given two authors where the first author owns one book
    await insertAuthor({ first_name: "a1" });
    await insertAuthor({ first_name: "a2" });
    await insertBook({ title: "b1", author_id: 1 });
    // And the target EM caches the first author's books at version 0
    const targetEm = newEntityManager();
    const targetAuthor = await targetEm.load(Author, "a:1", "books");
    expect(targetAuthor.books.get).toMatchEntity([{ title: "b1" }]);
    // And another transaction inserts a second book for the first author
    await insertBook({ title: "b2", author_id: 1 });
    // And the source EM loads both books and advances its Book version to 1 via an unrelated write
    const sourceEm = newEntityManager();
    const [sourceAuthor, otherAuthor] = await sourceEm.loadAll(Author, ["a:1", "a:2"], "books");
    newBook(sourceEm, { title: "b3", author: otherAuthor });
    expect(sourceAuthor.books.get).toMatchEntity([{ title: "b1" }, { title: "b2" }]);
    // When the target EM imports the source author's books, advancing its own Book version to 1
    const imported = targetEm.importEntity(sourceAuthor, "books");
    // Then get returns both imported books instead of the stale single-book cache
    expect(imported.books.get).toMatchEntity([{ title: "b1" }, { title: "b2" }]);
  });

  it("leaves the target collection unloaded when importEntity fails on a dirty child", async () => {
    // Given an author with two books where the second book is dirty in the source EM
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 1 });
    const sourceEm = newEntityManager();
    const sourceAuthor = await sourceEm.load(Author, "a:1", "books");
    sourceAuthor.books.get[1].title = "dirty";
    // And the target EM already has the author with books unloaded
    const targetEm = newEntityManager();
    const targetAuthor = await targetEm.load(Author, "a:1");
    // When the target EM tries to import the source author's books
    expect(() => targetEm.importEntity(sourceAuthor, "books")).toThrow("cannot import dirty entities");
    // Then the target author's books remain unloaded and can still load from the database
    expect(targetAuthor.books.isLoaded).toBe(false);
    expect(await targetAuthor.books.load()).toMatchEntity([{ title: "b1" }, { title: "b2" }]);
  });
});
