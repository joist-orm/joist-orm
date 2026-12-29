import { expect } from "@jest/globals";
import { Deferred, ManyToOneReferenceImpl, NoIdError, assertLoaded } from "joist-orm";
import { insertAuthor, insertBook, insertComment, insertPublisher, select, update } from "src/entities/inserts";
import { newEntityManager, numberOfQueries, resetQueryCount } from "src/testEm";

import { Author, Book, newAuthor, newBook, newPublisher, newUser } from "../entities";

describe("ManyToOneReference", () => {
  it("can load a foreign key", async () => {
    await insertAuthor({ first_name: "f" });
    await insertBook({ title: "t", author_id: 1 });

    const em = newEntityManager();
    const book = await em.load(Book, "1");
    const author = await book.author.load();
    expect(author.firstName).toEqual("f");
  });

  it("can return the id when set", async () => {
    await insertAuthor({ first_name: "f" });
    await insertBook({ title: "t", author_id: 1 });
    const em = newEntityManager();
    const book = await em.load(Book, "1");
    expect(book.author.id).toBe("a:1");
    expect(book.author.idIfSet).toBe("a:1");
  });

  it("cannot return the id when unset", async () => {
    await insertAuthor({ first_name: "f" });
    const em = newEntityManager();
    const author = await em.load(Author, "1");
    expect(() => author.publisher.id).toThrow("Reference Author:1.publisher is unset");
    expect(author.publisher.idIfSet).toBe(undefined);
    expect(author.publisher.idMaybe).toBeUndefined();
  });

  it("cannot return the id when set to new entity", async () => {
    await insertAuthor({ first_name: "f" });
    const em = newEntityManager();
    const author = await em.load(Author, "1");
    author.publisher.set(newPublisher(em));
    expect(() => author.publisher.id).toThrow("Reference Author:1.publisher is assigned to a new entity");
    expect(() => author.publisher.idIfSet).toThrow("Reference Author:1.publisher is assigned to a new entity");
    expect(author.publisher.idMaybe).toBeUndefined();
  });

  it("can load a null foreign key", async () => {
    await insertAuthor({ first_name: "f" });
    const em = newEntityManager();
    const author = await em.load(Author, "1", "publisher");
    expect(author.publisher.get).toBeUndefined();
  });

  it("can save a foreign key", async () => {
    const em = newEntityManager();
    const author = em.create(Author, { firstName: "a1" });
    em.create(Book, { title: "t1", author });
    await em.flush();

    const rows = await select("books");
    expect(rows[0].author_id).toEqual(1);
  });

  it("batch loads foreign keys", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertAuthor({ first_name: "a2" });
    await insertBook({ title: "t1", author_id: 1 });
    await insertBook({ title: "t2", author_id: 2 });

    const em = newEntityManager();
    const [b1, b2] = await Promise.all([em.load(Book, "1"), em.load(Book, "2")]);
    resetQueryCount();
    const [a1, a2] = await Promise.all([b1.author.load(), b2.author.load()]);
    expect(a1.firstName).toEqual("a1");
    expect(a2.firstName).toEqual("a2");
    expect(numberOfQueries).toEqual(1);
  });

  it("can save changes to a foreign key", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertAuthor({ first_name: "a2" });
    await insertBook({ title: "b1", author_id: 1 });

    const em = newEntityManager();
    const a2 = await em.load(Author, "2");
    const b1 = await em.load(Book, "1");
    b1.author.set(a2);
    await em.flush();

    const rows = await select("books");
    expect(rows[0].author_id).toEqual(2);
  });

  it("removes deleted entities from collections", async () => {
    // Given an author with a publisher
    await insertPublisher({ name: "p1" });
    await insertAuthor({ first_name: "a1", publisher_id: 1 });
    const em = newEntityManager();
    // And we load the author with a1.publisher already populated
    const a1 = await em.load(Author, "1", "publisher");
    const p1 = a1.publisher.get!;
    // When we delete the publisher
    em.delete(p1);
    await em.flush();
    // Then the a1.publisher field should be undefined
    expect(a1.publisher.get).toBeUndefined();
  });

  it("keeps collections up to date", async () => {
    const em = newEntityManager();
    // Given an author with a loaded list of books
    const a1 = em.create(Author, { firstName: "a1" });
    const b1 = em.create(Book, { title: "b1", author: a1 });
    // And the book is initially in the author's loaded collection
    expect(a1.books.get).toMatchEntity([b1]);
    // When we make a new author and move to the book to it
    const a2 = em.create(Author, { firstName: "a2" });
    b1.author.set(a2);
    // Then both a1 and a2 book collections are correct
    expect(a1.books.get).toEqual([]);
    expect(a2.books.get).toEqual([b1]);
  });

  it("keeps collections up to date when set via id", async () => {
    const em = newEntityManager();
    // Given an author with a loaded list of books
    const a1 = em.create(Author, { firstName: "a1" });
    const b1 = em.create(Book, { title: "b1", author: a1 });
    // And the book is initially in the author's loaded collection
    expect(a1.books.get).toMatchEntity([b1]);
    // When we make a new author and move to the book to it
    const a2 = em.create(Author, { firstName: "a2" });
    await em.flush();
    b1.author.id = "a:2";
    // Then both a1 and a2 book collections are correct
    expect(a1.books.get).toMatchEntity([]);
    expect(a2.books.get).toMatchEntity([b1]);
  });

  it("rejects an entity from another EntityManager even when its ID matches", async () => {
    // Given Ann wrote a draft
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ title: "Draft", author_id: 1 });
    const draft = await newEntityManager().load(Book, "b:1", "author");
    // And a second EntityManager loads Ann
    const ann = await newEntityManager().load(Author, "a:1");
    // When we assign the second EntityManager's copy of Ann to the draft
    // Then Joist rejects the assignment
    expect(() => draft.author.set(ann)).toThrow("from another EntityManager");
  });

  it("includes a pending assignment when the inverse collection loads later", async () => {
    // Given Ann has a book and Ben has none
    await insertAuthor({ first_name: "Ann" });
    await insertAuthor({ first_name: "Ben" });
    await insertBook({ title: "Draft", author_id: 1 });
    // And we load Ann's book without loading Ben
    const em = newEntityManager();
    const book = await em.load(Book, "b:1", "author");
    // When we move the book to Ben by ID before loading his books
    book.author.id = "a:2";
    const ben = await em.load(Author, "a:2", "books");
    // Then Ben's books include the draft before we flush
    expect(ben.books.get).toEqual([book]);
  });

  it("can refresh", async () => {
    const em = newEntityManager();
    // Given an author with a publisher
    const a1 = newAuthor(em, { publisher: {} });
    expect(a1.publisher.get).toBeDefined();
    await em.flush();
    // When another transaction unsets the fk
    await update("authors", { id: 1, publisher_id: null });
    // And we refresh
    await em.refresh(a1);
    // Then the foreign key is now unset
    expect(a1.publisher.get).toBeUndefined();
  });

  it("can forceReload with a new value", async () => {
    const em = newEntityManager();
    // Given an author with a publisher
    const a1 = newAuthor(em, { publisher: {} });
    expect(a1.publisher.get).toBeDefined();
    // When we forceReload the publisher
    await a1.publisher.load({ forceReload: true });
    // Then it is still defined
    expect(a1.publisher.get).toBeDefined();
  });

  it("can be renamed", () => {
    // see createTable("users",...) in 1580658856631_author.ts for the actual rename
    const em = newEntityManager();
    const user = newUser(em);
    expect((user as any).author).not.toBeDefined();
    expect(user.authorManyToOne).toBeDefined();
  });

  it("can be set as an empty string", () => {
    const em = newEntityManager();
    const a = newAuthor(em);
    a.set({ publisher: "" });
    expect(a.publisher.idIfSet).toBe(undefined);
  });

  it("fails when set to the wrong tag", () => {
    const em = newEntityManager();
    const a = newAuthor(em);
    expect(() => {
      a.set({ publisher: "b:1" });
    }).toThrow("Invalid tagged id, expected tag p, got b:1");
  });

  it("throws NoIdError from id", () => {
    const em = newEntityManager();
    const book = newBook(em);
    expect(() => book.author.id).toThrow(new NoIdError("Reference Book#1.author is assigned to a new entity"));
  });

  it("throws NoIdError from idIfSet", () => {
    const em = newEntityManager();
    const book = newBook(em);
    expect(() => book.author.idIfSet).toThrow(new NoIdError("Reference Book#1.author is assigned to a new entity"));
  });

  it("can cascade delete when set in this em", async () => {
    const em = newEntityManager();
    // Given a book that was pointed at its comment by `set`, so `data.randomComment` holds the entity
    const b1 = newBook(em, { randomComment: {} });
    await em.flush();
    em.delete(b1);
    await em.flush();
    // Then the comment is cascade deleted
    expect(await select("comments")).toHaveLength(0);
  });

  it("can cascade delete when loaded from the database", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertComment({ text: "c1" });
    await insertBook({ title: "b1", author_id: 1, random_comment_id: 1 });
    const em = newEntityManager();
    // Given a book whose m2o came from the db, so `data.randomComment` is the tagged id `comment:1`,
    // and we've explicitly populated the relation before deleting
    const b1 = await em.load(Book, "b:1", "randomComment");
    expect(b1.randomComment.get).toBeDefined();
    em.delete(b1);
    await em.flush();
    // Then the comment is still cascade deleted
    expect(await select("comments")).toHaveLength(0);
  });

  it("can cascade delete when not loaded until the flush", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertComment({ text: "c1" });
    await insertBook({ title: "b1", author_id: 1, random_comment_id: 1 });
    const em = newEntityManager();
    // Given the m2o is still an unloaded foreign key when we delete, so `flushDeletes` is the
    // one that has to `load()` it before cascading
    const b1 = await em.load(Book, "b:1");
    expect(b1.randomComment.isLoaded).toBe(false);
    em.delete(b1);
    await em.flush();
    // Then the comment is still cascade deleted
    expect(await select("comments")).toHaveLength(0);
  });

  it("returns the replacement author when the author changes during a load", async () => {
    // Given a book whose author is outside the identity map
    await insertAuthor({ first_name: "Original" });
    await insertBook({ title: "Draft", author_id: 1 });
    const em = newEntityManager();
    const book = await em.load(Book, "b:1");
    // And we create a replacement author
    const replacement = newAuthor(em);
    // When we assign the replacement while the original author is loading
    const pending = book.author.load();
    book.author.set(replacement);
    // Then the pending load returns the replacement
    expect(await pending).toBe(replacement);
  });

  it("returns a replacement assigned by ID when both targets load in the same batch", async () => {
    // Given Ann wrote a draft
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ title: "Draft", author_id: 1 });
    // And the book's EntityManager hasn't loaded Ann or Ben
    await insertAuthor({ first_name: "Ben" });
    const em = newEntityManager();
    const book = await em.load(Book, "b:1");
    // When we reassign the draft by ID and load Ben while Ann is loading
    const pending = book.author.load();
    book.author.id = "a:2";
    const ben = em.load(Author, "a:2");
    // Then the pending author load returns Ben
    expect(await pending).toBe(await ben);
  });

  it("retries loading after a transient database failure", async () => {
    // Given Ann wrote a draft
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ title: "Draft", author_id: 1 });
    const em = newEntityManager();
    const book = await em.load(Book, "b:1");
    // And the next database lookup fails with a transient error
    const findMethod = em.driver.executeFindRowData ? "executeFindRowData" : "executeFind";
    const spy = jest.spyOn(em.driver, findMethod as any).mockRejectedValueOnce(new Error("transient db error"));
    try {
      // When the first author load fails
      await expect(book.author.load()).rejects.toThrow("transient db error");
      // Then the reference stays unloaded
      expect(book.author.isLoaded).toBe(false);
      // When we retry loading the author
      const author = await book.author.load();
      // Then the retry queries the database and resolves to Ann
      expect(author.firstName).toBe("Ann");
      assertLoaded(book, "author");
      expect(book.author.get).toBe(author);
    } finally {
      spy.mockRestore();
    }
  });

  it("returns the original target when a caller reassigns and restores it during a load", async () => {
    // Given Ann wrote a draft and Ben is already in memory
    await insertAuthor({ first_name: "Ann" });
    await insertAuthor({ first_name: "Ben" });
    await insertBook({ title: "Draft", author_id: 1 });
    const em = newEntityManager();
    const book = await em.load(Book, "b:1");
    const ben = await em.load(Author, "a:2");
    // When we reassign the draft to Ben and back to Ann while Ann loads
    const pending = book.author.load();
    book.author.set(ben);
    book.author.id = "a:1";
    // Then the load resolves to Ann and caches Ann on the reference
    const ann = await pending;
    expect(ann.firstName).toBe("Ann");
    assertLoaded(book, "author");
    expect(book.author.get).toBe(ann);
  });

  it("returns undefined when a caller clears the reference during a load", async () => {
    // Given Ann belongs to Acme and Acme is not yet in memory
    await insertPublisher({ name: "Acme" });
    await insertAuthor({ first_name: "Ann", publisher_id: 1 });
    const em = newEntityManager();
    const ann = await em.load(Author, "a:1");
    // When we clear Ann's publisher while Acme loads
    const pending = ann.publisher.load();
    ann.publisher.set(undefined);
    // Then the stale load does not overwrite the cleared reference
    expect(await pending).toBeUndefined();
    assertLoaded(ann, "publisher");
    expect(ann.publisher.get).toBeUndefined();
  });

  it("marks a reference loaded mid-load when another query loads its target", async () => {
    // Given Ann wrote a draft and Ann is not yet in memory
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ title: "Draft", author_id: 1 });
    const em = newEntityManager();
    const book = await em.load(Book, "b:1");
    // And we pause the next database query while other queries continue
    const findMethod = em.driver.executeFindRowData ? "executeFindRowData" : "executeFind";
    const original = (em.driver[findMethod] as (...args: any[]) => Promise<any>).bind(em.driver);
    const entered = new Deferred<void>();
    const release = new Deferred<void>();
    let released = false;
    const spy = jest.spyOn(em.driver, findMethod as any).mockImplementationOnce(async (...args: any[]) => {
      entered.resolve();
      await release.promise;
      return original(...args);
    });
    try {
      // When we start loading the author and another query loads Ann before it returns
      const pending = book.author.load();
      await entered.promise;
      expect(book.author.isLoaded).toBe(false);
      const [ann] = await em.find(Author, { firstName: "Ann" });
      // Then the reference is already loaded with Ann
      assertLoaded(book, "author");
      expect(book.author.get).toBe(ann);
      // When the paused query finishes
      released = true;
      release.resolve();
      // Then the original load resolves to Ann
      expect(await pending).toBe(ann);
    } finally {
      spy.mockRestore();
      if (!released) release.resolve();
    }
  });

  it("loads the updated target on em.refresh after the foreign key changes in the database", async () => {
    // Given Ann wrote a draft and Ben exists in the database
    await insertAuthor({ first_name: "Ann" });
    await insertAuthor({ first_name: "Ben" });
    await insertBook({ title: "Draft", author_id: 1 });
    const em = newEntityManager();
    const book = await em.load(Book, "b:1", "author");
    expect(book.author.get.firstName).toBe("Ann");
    // When another transaction moves the draft to Ben and we refresh the book
    await update("books", { id: 1, author_id: 2 });
    await em.refresh(book);
    // Then the reference points to Ben
    expect(book.author.get.firstName).toBe("Ben");
    expect(book.author.id).toBe("a:2");
  });

  it("reports hasBeenSet as true on persisted entities before and after reads or em.refresh", async () => {
    // Given Ann belongs to Acme and Ben has no publisher
    await insertPublisher({ name: "Acme" });
    await insertAuthor({ first_name: "Ann", publisher_id: 1 });
    await insertAuthor({ first_name: "Ben" });
    const em = newEntityManager();
    // When we load both persisted authors
    const [ann, ben] = await em.loadAll(Author, ["a:1", "a:2"]);
    // Then hasBeenSet is true before reading either reference
    expect(ann.publisher.hasBeenSet).toBe(true);
    expect(ben.publisher.hasBeenSet).toBe(true);
    // When we read each reference's id and isSet
    expect(ann.publisher.id).toBe("p:1");
    expect(ann.publisher.isSet).toBe(true);
    expect(ben.publisher.idIfSet).toBeUndefined();
    expect(ben.publisher.isSet).toBe(false);
    // Then hasBeenSet stays true
    expect(ann.publisher.hasBeenSet).toBe(true);
    expect(ben.publisher.hasBeenSet).toBe(true);
    // When we refresh both authors from the database
    await em.refresh([ann, ben]);
    // Then hasBeenSet stays true for both null and non-null foreign keys
    expect(ann.publisher.hasBeenSet).toBe(true);
    expect(ben.publisher.hasBeenSet).toBe(true);
  });

  it("keeps a deleted new target readable via withDeleted after forceReload and unload", async () => {
    // Given a new book points to a new author
    const em = newEntityManager();
    const ann = newAuthor(em, { firstName: "Ann" });
    const book = newBook(em, { title: "Draft", author: ann });
    // And we mark Ann for deletion
    em.delete(ann);
    // When we forceReload the already-loaded reference with withDeleted
    const loaded = await book.author.load({ forceReload: true, withDeleted: true });
    // Then forceReload keeps Ann in memory for withDeleted reads while hiding her from normal reads
    expect(loaded).toBe(ann);
    expect(book.author.getWithDeleted).toBe(ann);
    expect(book.author.get).toBeUndefined();
    // When we unload the reference and read it again
    if (!(book.author instanceof ManyToOneReferenceImpl)) throw new Error("Expected ManyToOneReferenceImpl");
    book.author.unload();
    // Then isLoaded resolves the unfiltered target so withDeleted still returns Ann
    expect(book.author.isLoaded).toBe(true);
    expect(book.author.getWithDeleted).toBe(ann);
    expect(book.author.get).toBeUndefined();
    expect(await book.author.load({ withDeleted: true })).toBe(ann);
  });
});
