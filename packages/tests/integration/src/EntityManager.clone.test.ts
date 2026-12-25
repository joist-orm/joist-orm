import { expectTypeOf } from "expect-type";
import { type Entity, EntityManager, type MaybeAbstractEntityConstructor, Plugin } from "joist-orm";
import { insertAuthor, insertBook } from "src/entities/inserts";
import { newEntityManager } from "src/testEm";

import {
  Author,
  Book,
  BookReview,
  Comment,
  Image,
  ImageType,
  Publisher,
  SmallPublisher,
  Tag,
  newAuthor,
  newBook,
  newComment,
  newPublisher,
  newSmallPublisher,
} from "./entities";

describe("EntityManager.clone", () => {
  it("can clone entities", async () => {
    const em = newEntityManager();

    // Given an entity
    const p1 = newPublisher(em, { name: "p1" });
    const a1 = em.create(Author, { firstName: "a1", publisher: p1 });
    await em.flush();

    // When we clone that entity
    const a2 = await em.clone(a1);
    await em.flush();

    // Then we expect the cloned entity to have the same properties as the original
    expect(a2.firstName).toEqual(a1.firstName);
    expect(a2.publisher.id).toEqual(p1.id);
    expect(a2.id).not.toEqual(a1.id);
    expect(await numberOf(em, Author, Publisher)).toEqual([2, 1]);
    expect(p1.authors.get).toEqual([a1, a2]);
  });

  it("can clones subtype entities with base fields", async () => {
    const em = newEntityManager();

    // Given an entity
    const p1 = newSmallPublisher(em, { name: "p1" });
    await em.flush();

    // When we clone that entity
    const p2 = await em.clone(p1);
    await em.flush();

    // Then we expect the cloned entity to have the same properties as the original
    expect(p2.name).toEqual(p1.name);
    expect(p2.id).not.toEqual(p1.id);
    expect(p2).toBeInstanceOf(SmallPublisher);
  });

  it("can clone m2os and maintain loaded", async () => {
    // Given an entity created in 1 UoW
    const em = newEntityManager();
    const p1 = newPublisher(em, { name: "p1" });
    const a1 = em.create(Author, { firstName: "a1", publisher: p1 });
    await em.flush();

    // When we clone it in a 2nd UoW
    const em2 = newEntityManager();
    const a2 = await em2.load(Author, a1.id);
    const a3 = await em2.clone(a2);

    // Then the a3.publisher loaded state is correct
    expect(a3.publisher.isLoaded).toBe(false);
  });

  it("can clone m2os and not create duplicates", async () => {
    const em = newEntityManager();
    // Given 1 author w/2 books
    const a1 = newAuthor(em, { books: [{}, {}] });
    // And we clone the books, but ask the singular author to be cloned
    const [b1_clone, b2_clone] = await em.clone(a1.books.get, { deep: "author" });
    // Then the cloned books end up with the same author
    expect(b1_clone).toMatchEntity({ author: b2_clone.author.get });
    // And we only created 1 new author
    expect(em.getEntities(Author)).toMatchEntity([a1, {}]);
  });

  it("does not steal a unique same-table m2o when both twins are cloned", async () => {
    const em = newEntityManager();
    // Given two books paired by the unique Book.prequel / Book.sequel o2o
    const a1 = newAuthor(em);
    const b1 = newBook(em, { author: a1, title: "b1" });
    const b2 = newBook(em, { author: a1, title: "b2", prequel: b1 });
    await em.flush();

    // And b1.sequel is loaded
    await b1.sequel.load();
    expect(b1.sequel.get).toBe(b2);

    // When we clone both twins in one call
    const [b3, b4] = await em.clone([b1, b2]);

    // Then the source pairing is still intact in-memory
    expect(b2.prequel.get).toBe(b1);
    expect(b1.sequel.get).toBe(b2);
    // And the clones are remapped to each other
    expect(b4.prequel.get).toBe(b3);
    expect(b3.sequel.get).toBe(b4);
    await em.flush();
  });

  it("can clone entities and referenced entities", async () => {
    // Given an entity with a reference to another entity
    {
      const em = newEntityManager();
      const a1 = newAuthor(em, { firstName: "a1" });
      const b1 = newBook(em, { title: "b1", author: a1 });
      // And the author itself points to the book we'll clone
      a1.currentDraftBook.set(b1);
      await em.flush();
    }

    // When we clone that entity and its reference
    // (and use a new EM to ensure Book.author is not loaded, to reproduce a duplication bug)
    const em = newEntityManager();
    const a1 = await em.load(Author, "a:1", "books");
    const b1 = await em.load(Book, "b:1");
    const a2 = await em.clone(a1, { deep: "books" });
    // And a1 was left alone
    expect(a1.books.get.length).toBe(1);
    await em.flush();

    // Then we expect the cloned entity to have a cloned copy of the original's reference
    expect(a2.books.get[0].title).toEqual(b1.title);
    // But the book is a different book
    const [b2] = a2.books.get;
    expect(b2).not.toBe(b1);
    // And a2 got updated to point to its cloned book
    expect(await a2.currentDraftBook.load()).toBe(b2);
  });

  it("can clone entities and referenced entities when already loaded", async () => {
    // Given an entity with a reference to another entity
    const em = newEntityManager();
    const a1 = newAuthor(em, { firstName: "a1" });
    const b1 = newBook(em, { title: "b1", author: a1 });
    // And the author itself points to the book we'll clone
    a1.currentDraftBook.set(b1);
    await em.flush();

    // When we clone that entity and its reference
    const a2 = await em.clone(a1, { deep: "books" });
    // And a1 was left alone
    expect(a1.books.get.length).toBe(1);
    await em.flush();

    // Then we expect the cloned entity to have a cloned copy of the original's reference
    expect(a2.books.get[0].title).toEqual(b1.title);
    // But the book is a different book
    const [b2] = a2.books.get;
    expect(b2).not.toBe(b1);
    // And a2 got updated to point to its cloned book
    expect(await a2.currentDraftBook.load()).toBe(b2);
  });

  it("can clone entities and referenced entities that are undefined", async () => {
    const em = newEntityManager();
    // Given an entity with a reference (publisher) that is not set
    const a1 = newAuthor(em, { firstName: "a1" });
    await em.flush();
    // When we clone that entity and its reference
    const a2 = await em.clone(a1, { deep: "publisher" });
    await em.flush();
    expect(a2).toMatchEntity({ publisher: undefined });
  });

  it("cannot clone many-to-many references", async () => {
    const em = newEntityManager();

    // Given an entity with a reference to another entity with a many-to-many reference
    const a1 = em.create(Author, { firstName: "a1" });
    const b1 = em.create(Book, { title: "b1", author: a1 });
    const t1 = em.create(Tag, { name: "t1", books: [b1] });
    await em.flush();

    // When we clone that entity and its nested references, which include a many-to-many reference
    const promise = em.clone(a1, { deep: { books: "tags" } });

    // Then we expect the cloning to fail
    await expect(promise).rejects.toThrow("Uncloneable relation: tags");
  });

  it("can clone nested references", async () => {
    const em = newEntityManager();

    // Given an entity with a reference to another entity with a one-to-one
    const a1 = em.create(Author, { firstName: "a1" });
    const b1 = em.create(Book, { title: "b1", author: a1 });
    const i1 = em.create(Image, { fileName: "11", type: ImageType.BookImage, book: b1 });
    await em.flush();

    // When we clone that entity and its nested references
    const a2 = await em.clone(a1, { deep: { books: "image" } });
    await em.flush();

    // Then we expect the cloned entity to have cloned copies of all its nested references
    const b2 = (await a2.books.load())[0];
    const i2 = await b2.image.load();
    expect(i2).toBeDefined();
    expect(i2).not.toEqual(i1);
    expect(i2?.fileName).toEqual(i1.fileName);
    expect(i2?.type).toEqual(i1.type);
    expect(await numberOf(em, Author, Book, Image)).toEqual([2, 2, 2]);
  });

  it("should only clone referenced entities when specified", async () => {
    const em = newEntityManager();

    // Given an entity with a reference to another entity
    const a1 = em.create(Author, { firstName: "a1", books: [newBook(em)] });
    await em.flush();

    // When we clone that entity and don't pass a populate hint for the reference
    const a2 = await em.clone(a1);
    await em.flush();

    // Then we expect the cloned entity to have no references
    expect(await a2.books.load()).toHaveLength(0);
  });

  it("can clone entities and report what has changed", async () => {
    const em = newEntityManager();
    // Given an entity
    const p1 = newPublisher(em, { name: "p1" });
    const a1 = em.create(Author, { firstName: "a1", publisher: p1 });
    await em.flush();
    // When we clone that entity
    const a2 = await em.clone(a1);
    // Then it is new
    expect(a2.isNewEntity).toBe(true);
    // And all the fields look changed
    expect(a2.changes.fields).toEqual([
      "createdAt",
      "updatedAt",
      "firstName",
      "nickNames",
      "isFunny",
      "favoriteColors",
      "publisher",
    ]);
    // And if we revert the publisher
    a2.publisher.set(undefined);
    // Then it is no longer changed
    expect(a2.changes.publisher.hasChanged).toBe(false);
    expect(a2.changes.publisher.hasUpdated).toBe(false);
    expect(a2.changes.publisher.originalValue).toBe(undefined);
    expect(a2.changes.fields).toEqual([
      "createdAt",
      "updatedAt",
      "firstName",
      "nickNames",
      "isFunny",
      "favoriteColors",
    ]);
  });

  it("can clone entities and report what has changed w/undefined m2o", async () => {
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    // Given we load an existing entity
    const a1 = await em.load(Author, "a:1");
    // When we clone that entity
    const a2 = await em.clone(a1);
    // Then it is new
    expect(a2.isNewEntity).toBe(true);
    // And only the currently set fields look changed
    expect(a2.changes.fields).toEqual(["createdAt", "updatedAt", "firstName", "isFunny", "favoriteColors"]);
    // And specifically the publisher is not changed
    expect(a2.changes.publisher.hasChanged).toBe(false);
    expect(a2.changes.publisher.hasUpdated).toBe(false);
    expect(a2.changes.publisher.originalValue).toBe(undefined);
  });

  it("can skip primitives", async () => {
    const em = newEntityManager();
    const p1 = newPublisher(em, { name: "p1" });
    const a1 = em.create(Author, { firstName: "a1", publisher: p1 });
    const a2 = await em.clone(a1, { skip: ["firstName"] });
    expect(a2.firstName).toBe(undefined);
  });

  it("can skip m2os", async () => {
    const em = newEntityManager();
    const p1 = newPublisher(em, { name: "p1" });
    const a1 = em.create(Author, { firstName: "a1", publisher: p1 });
    const a2 = await em.clone(a1, { skip: ["publisher"] });
    expect(a2.publisher.isSet).toBe(false);
  });

  it("can skip deep m2os", async () => {
    const em = newEntityManager();
    const p1 = newPublisher(em, { name: "p1" });
    const a1 = newAuthor(em, { firstName: "a1", publisher: p1 });
    const b1 = newBook(em, { author: a1 });
    const b2 = await em.clone(b1, { deep: "author", skip: { author: "publisher" } });
    expect(b2.author.get.publisher.isSet).toBe(false);
  });

  it("can clone polymorphic references", async () => {
    const em = newEntityManager();
    // Given an entity that is a polymorphic parent of two children
    const a1 = newAuthor(em, { comments: [{}, {}] });
    await em.flush();
    // When we clone the entity
    const a2 = await em.clone(a1, { deep: "comments" });
    await em.flush();
    // Then we expect the cloned entity to have cloned copies of all its nested references
    expect(a2.comments.get.length).toBe(2);
    expect(a2.comments.get[0].id).toBe("comment:3");
    expect(a2.comments.get[1].id).toBe("comment:4");
    expect(a2.comments.get[0].parent.get).toBe(a2);
  });

  it("can clone polymorphic references directly", async () => {
    const em = newEntityManager();
    // Given an entity with a polymorphic parent
    const c1 = newComment(em, { parent: {} });
    expect(c1.parent.get).toBeInstanceOf(Author);
    await em.flush();
    // When we clone it in a new UoW
    const em2 = newEntityManager();
    const c2 = await em2.load(Comment, c1.id);
    const c3 = await em2.clone(c2);
    // Then the parent can be loaded
    expect(await c3.parent.load()).toBeInstanceOf(Author);
  });

  it("can clone a collection of entities", async () => {
    const em = newEntityManager();

    // Given an author with 2 books, both of which have comments
    const a1 = newAuthor(em, {
      firstName: "a1",
      books: [
        { title: "b1", comments: [{ text: "Great book!" }] },
        { title: "b2", comments: [{ text: "Ok book" }] },
      ],
    });
    const [b1, b2] = a1.books.get;
    await em.flush();

    // When I ask to clone just the books
    const [b3, b4, ...others] = await em.clone(a1.books.get, {
      deep: "comments",
    });
    await em.flush();

    // Then we expect the author to now have 4 books
    expect(a1.books.get).toHaveLength(4);
    expect(b3.title).toEqual(b1.title);
    expect(b3).not.toEqual(b1);
    expect(b4.title).toEqual(b2.title);
    expect(b4).not.toEqual(b2);
    // And only one author exists, and comments were also cloned
    expect(await numberOf(em, Author, Book, Comment)).toEqual([1, 4, 4]);
    // And that only the clones of the original entities are included in the result
    expect(others).toHaveLength(0);
  });

  it("returns empty array when entire collection of entities is skipped", async () => {
    const em = newEntityManager();

    // Given an author with 2 books, both of which have comments
    const a1 = newAuthor(em, {
      books: [{}, {}],
    });
    await em.flush();

    // When I ask to clone just the books, but skip them all
    const clones = await em.clone(a1.books.get, { skipIf: () => true });
    const result = await em.flush();

    // Then I expect clones to be empty
    expect(clones).toHaveLength(0);
    // And nothing was saved
    expect(result).toHaveLength(0);
    // And only one author and 2 books exist
    expect(await numberOf(em, Author, Book)).toEqual([1, 2]);
  });

  it("calls postClone for each cloned entity", async () => {
    const em = newEntityManager();

    // Given an author with 2 books, both of which have comments
    const a1 = newAuthor(em, {
      firstName: "a1",
      books: [
        { title: "b1", comments: [{ text: "Great book!" }] },
        { title: "b2", comments: [{ text: "Ok book" }] },
      ],
    });
    await em.flush();
    // When we clone the author
    const postClone = jest.fn();
    await em.clone(a1, { deep: { books: "comments" }, postClone });
    // Then I expect `postClone` was called once for each entity to be cloned
    expect(postClone).toHaveBeenCalledTimes(5);
  });

  describe("skipIf", () => {
    it("can skip the main entity you asked to clone", async () => {
      const em = newEntityManager();
      // Given an entity to clone
      const p1 = newPublisher(em, { name: "p1", authors: [{}] });
      await em.flush();
      // When I attempt to clone it, but ask to skip the entity
      await expect(em.clone(p1, { skipIf: (e) => e === p1 }))
        // Then I expect it to fail
        .rejects.toThrow("no entities were cloned given the provided option");
    });

    it("can skip cloning child entity trees", async () => {
      const em = newEntityManager();

      // Given an author with 2 books, both of which have comments
      const a1 = newAuthor(em, {
        firstName: "a1",
        books: [
          { title: "b1", comments: [{ text: "Great book!" }] },
          { title: "b2", comments: [{ text: "Ok book" }] },
        ],
      });
      await em.flush();

      // When we clone the book, but ask to skip `b2`
      const a2 = await em.clone(a1, {
        deep: { books: "comments" },
        // Skip B2, it is only Ok
        skipIf: (e) => e instanceof Book && e.title === "b2",
      });
      await em.flush();

      // Then we expect the cloned entity to have a cloned copy of the `b1` only
      expect(a2.books.get).toHaveLength(1);
      // But the book is a different book
      expect(a2.books.get[0]).not.toBe(a1.books.get[0]);
      // And only one comment entity was cloned
      expect(await numberOf(em, Author, Book, Comment)).toEqual([2, 3, 3]);
    });
  });

  it("can protected fields", async () => {
    // Given an entity created and set a protected field
    const em = newEntityManager();
    const a1 = em.create(Author, { firstName: "a1", isPopular: true });
    expect(a1.wasEverPopular).toBe(true);
    // When we clone it
    const a2 = await em.clone(a1);
    // Then the clone got the same value (...although that is b/c for this test,
    // it went through the same codepath, and didn't actually copy the value)
    expect(a2.wasEverPopular).toBe(true);
    await em.flush();
  });

  it("does not recalculate the source author's book count when overriding the cloned books' author", async () => {
    // Given two authors, and only the first has a book
    const em = newEntityManager();
    const [a1, a2] = [newAuthor(em, { books: [{}] }), newAuthor(em)];
    await em.flush();
    const calculations = a1.transientFields.numberOfBooksCalcInvoked;

    // When we clone just the books directly into the second author
    await em.clone(a1.books.get, { overrides: () => ({ author: a2 }) });
    await em.flush();

    // Then the source author's unchanged books do not trigger another calculation
    expect(a1.transientFields.numberOfBooksCalcInvoked).toBe(calculations);
  });

  it("persists cloned books under the overridden author", async () => {
    // Given two authors, and only the first has a book
    const em = newEntityManager();
    const [a1, a2] = [newAuthor(em, { books: [{ title: "b1" }] }), newAuthor(em)];
    await em.flush();

    // When we clone the books directly into the second author and save them
    await em.clone(a1.books.get, { overrides: () => ({ author: a2 }) });
    await em.flush();
    const reloadedAuthor = await newEntityManager().load(Author, a2.id, "books");

    // Then the copied book belongs to the second author in the database
    expect(reloadedAuthor).toMatchEntity({ books: [{ title: "b1", author: reloadedAuthor }] });
  });

  it("only exposes the overridden author to field hooks", async () => {
    // Given two authors, and only the first has a book
    const em = newEntityManager();
    const [a1, a2] = [newAuthor(em, { books: [{}] }), newAuthor(em)];
    await em.flush();

    // And a plugin observes every book-author assignment during cloning
    const plugin = new CloneParentAssignmentsPlugin();
    em.addPlugin(plugin);

    // When we clone just the books directly into the second author
    const [clonedBook] = await em.clone(a1.books.get, { overrides: () => ({ author: a2 }) });

    // Then field hooks never see an assignment to the source author
    expect(plugin.assignments).toMatchEntity([{ entity: clonedBook, field: "author", value: a2.id }]);
  });

  it("applies overrides to skipped fields before synchronous defaults and postClone", async () => {
    // Given a book whose notes were derived from its original title
    const em = newEntityManager();
    const book = newBook(em, { title: "b1" });
    const notes: string[] = [];

    // When we skip the title and notes but supply a new title during creation
    await em.clone(book, {
      skip: ["title", "notes"],
      overrides: (original) => (original instanceof Book ? { title: `${original.title} copy` } : {}),
      postClone: (_original, clone) => {
        if (clone instanceof Book) notes.push(clone.notes);
      },
    });

    // Then postClone sees notes defaulted from the overridden title, not the original title
    expect(notes).toEqual(["Notes for b1 copy"]);
  });

  it("does not restore an explicitly cleared reference from the cloned graph", async () => {
    // Given an author whose current draft is one of its books
    const em = newEntityManager();
    const author = newAuthor(em, { books: [{}] });
    // And the draft reference would normally be remapped to the cloned book
    author.currentDraftBook.set(author.books.get[0]);

    // When we clone the author and books but explicitly clear the draft
    const clone = await em.clone(author, {
      deep: "books",
      overrides: (original) => (original instanceof Author ? { currentDraftBook: undefined } : {}),
    });
    await em.flush();

    // Then remapping does not restore the cleared draft reference
    expect(clone.currentDraftBook.isSet).toBe(false);
  });

  it("does not remap an overridden reference to an original entity that is also cloned", async () => {
    // Given a book whose author will also be cloned
    const em = newEntityManager();
    const author = newAuthor(em, { books: [{}] });
    const [book] = author.books.get;
    await em.flush();

    // When we explicitly keep the copied book on the original author
    const clone = await em.clone(book, {
      deep: "author",
      overrides: (original) => (original instanceof Book ? { author } : {}),
    });
    await em.flush();

    // Then automatic remapping does not replace the explicit author
    expect(clone.author.id).toBe(author.id);
  });

  it("overrides polymorphic parents on deep-cloned children", async () => {
    // Given an author with a comment and another author without comments
    const em = newEntityManager();
    const [a1, a2] = [newAuthor(em, { comments: [{ text: "Great" }] }), newAuthor(em)];

    // When we clone the first author but send its copied comments to the second author
    await em.clone(a1, {
      deep: "comments",
      overrides: (original) => (original instanceof Comment ? { parent: a2, text: `${original.text} copy` } : {}),
    });
    await em.flush();

    // Then the deep-cloned comment uses its overridden parent and text
    expect(a2.comments.get).toMatchEntity([{ parent: a2, text: "Great copy" }]);
  });

  it("dispatches postClone handlers to each entity type in a deep clone", async () => {
    // Given an author with a reviewed book
    const em = newEntityManager();
    const author = newAuthor(em, { firstName: "a1", books: [{ title: "b1", reviews: [{ rating: 3 }] }] });

    // When each entity type customizes its own copy
    const clone = await em.clone(author, {
      deep: { books: "reviews" },
      postClone: {
        Author: (original, copy) => {
          copy.firstName = `${original.firstName} copy`;
        },
        Book: (original, copy) => {
          copy.title = `${original.title} copy`;
        },
        BookReview: (original, copy) => {
          copy.rating = original.rating + 1;
        },
      },
    });
    await em.flush();

    // Then the author, book, and review each use the matching handler
    expect(clone).toMatchEntity({ firstName: "a1 copy", books: [{ title: "b1 copy", reviews: [{ rating: 4 }] }] });
  });

  it("uses per-type overrides without changing the source parent's books", async () => {
    // Given an author with a book and another author without books
    const em = newEntityManager();
    const [a1, a2] = [newAuthor(em, { books: [{ title: "b1" }] }), newAuthor(em)];
    await em.flush();
    const calculations = a1.transientFields.numberOfBooksCalcInvoked;

    // When only copied books are given a new author and title
    await em.clone(a1, {
      deep: "books",
      overrides: { Book: (original) => ({ author: a2, title: `${original.title} copy` }) },
    });
    await em.flush();

    // Then the source author does not react to a temporary copied book
    expect(a1.transientFields.numberOfBooksCalcInvoked).toBe(calculations);
  });

  it("skips only matching entity types and their children", async () => {
    // Given an author with two reviewed books
    const em = newEntityManager();
    const author = newAuthor(em, {
      books: [
        { title: "b1", reviews: [{ rating: 3 }] },
        { title: "b2", reviews: [{ rating: 5 }] },
      ],
    });

    // When the book predicate excludes the second book
    const clone = await em.clone(author, {
      deep: { books: "reviews" },
      skipIf: { Book: (original) => original.title === "b2" },
    });
    await em.flush();

    // Then types without a predicate are copied along with the first book
    expect(clone).toMatchEntity({ books: [{ title: "b1", reviews: [{ rating: 3 }] }] });
  });

  it("waits for asynchronous per-type postClone handlers", async () => {
    // Given a book whose copied title is set asynchronously
    const em = newEntityManager();
    const book = newBook(em, { title: "b1" });

    // When the matching handler yields before setting the title
    const clone = await em.clone(book, {
      postClone: {
        Book: async (original, copy) => {
          await Promise.resolve();
          copy.title = `${original.title} copy`;
        },
      },
    });

    // Then cloning returns only after the copied title is set
    expect(clone.title).toBe("b1 copy");
  });

  it("prefers a concrete-type handler without also invoking the base-type handler", async () => {
    // Given a small publisher with handlers for both its concrete and base types
    const em = newEntityManager();
    const publisher = newSmallPublisher(em, { name: "p1" });

    // When both handlers would append a different suffix
    const clone = await em.clone(publisher, {
      postClone: {
        Publisher: (_original, copy) => {
          copy.name += " base";
        },
        SmallPublisher: (_original, copy) => {
          copy.name += " small";
        },
      },
    });
    await em.flush();

    // Then only the concrete-type suffix is applied
    expect(clone.name).toBe("p1 small");
  });

  it("falls back to base-type handlers for all clone callbacks", async () => {
    // Given two small publishers and handlers declared only for their Publisher base type
    const em = newEntityManager();
    const publishers = [newSmallPublisher(em, { name: "p1" }), newSmallPublisher(em, { name: "excluded" })];

    // When the base handlers select and customize the copies
    const clones = await em.clone(publishers, {
      skipIf: { Publisher: (original) => original.name === "excluded" },
      overrides: { Publisher: (original) => ({ name: `${original.name} copy` }) },
      postClone: {
        Publisher: (_original, copy) => {
          copy.name += " draft";
        },
      },
    });
    await em.flush();

    // Then the unexcluded subtype uses its base-type creation options and post-processing
    expect(clones).toMatchEntity([{ name: "p1 copy draft" }]);
  });

  it("does not fall back to a base predicate when the concrete predicate returns false", async () => {
    // Given a small publisher whose base predicate would exclude it
    const em = newEntityManager();
    const publisher = newSmallPublisher(em, { name: "p1" });

    // When its concrete predicate keeps it
    const clones = await em.clone([publisher], {
      skipIf: { Publisher: () => true, SmallPublisher: () => false },
    });
    await em.flush();

    // Then the concrete predicate determines whether it is copied
    expect(clones).toMatchEntity([{ name: "p1" }]);
  });

  it("type-checks per-type callback parameters and creation options", () => {
    // Given callback assertions against generated Author, Book, and BookReview types
    // When TypeScript checks valid and invalid callback maps
    // Then the assertions are checked without executing invalid calls
    expect(typeof cloneCallbackTypeAssertions).toBe("function");
  });

  it("clones unloaded m2o references without tagging the source entity", async () => {
    // Given an author and a book whose author reference stays unloaded
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const book = await em.load(Book, "b:1");
    // When cloning the book while its author reference is still unloaded
    const cloned = await em.clone(book);
    // Then the clone inherits the author reference without tagging the original book
    expect((book as any).__taggedId).toBeUndefined();
    expect(cloned.author.id).toBe("a:1");
  });
});

async function numberOf(em: EntityManager, ...args: MaybeAbstractEntityConstructor<any>[]): Promise<number[]> {
  return Promise.all(
    args.map(async (ec) => {
      const entities = await em.find(ec, {});
      return entities.length;
    }),
  );
}

/** Records parent assignments even when a later reassignment would hide them from the final graph. */
class CloneParentAssignmentsPlugin extends Plugin {
  readonly assignments: { entity: Entity; field: string; value: unknown }[] = [];

  /** Observes book-author assignments during cloning. */
  beforeSetField(entity: Entity, field: string, value: unknown): void {
    if (entity instanceof Book && field === "author") {
      this.assignments.push({ entity, field, value });
    }
  }
}

/**
 * Checks callback inference and rejected maps against generated entity types.
 *
 * Invalid calls are checked by TypeScript but never executed.
 */
function cloneCallbackTypeAssertions() {
  const em = newEntityManager();
  const author = newAuthor(em);

  void em.clone(author, {
    deep: { books: "reviews" },
    skipIf: {
      Book: (original) => {
        expectTypeOf(original).toEqualTypeOf<Book>();
        return original.title === "excluded";
      },
    },
    overrides: {
      BookReview: (original) => {
        expectTypeOf(original).toEqualTypeOf<BookReview>();
        return { rating: original.rating + 1 };
      },
    },
    postClone: {
      Author: (original, clone) => {
        expectTypeOf(original).toEqualTypeOf<Author>();
        expectTypeOf(clone).toEqualTypeOf<Author>();
      },
      Book: (_original, clone) => {
        expectTypeOf(clone).toEqualTypeOf<Book>();
        // @ts-expect-error Concrete entity typing does not promise loaded references.
        void clone.author.get;
      },
    },
  });

  // @ts-expect-error Book creation options do not accept a numeric title.
  void em.clone(author, {
    overrides: { Book: () => ({ title: 123 }) },
  });

  // @ts-expect-error Book predicates must return booleans.
  void em.clone(author, {
    skipIf: { Book: () => "yes" },
  });

  // @ts-expect-error Handler keys must name registered entity types.
  void em.clone(author, {
    postClone: { Bok: () => {} },
  });
}
