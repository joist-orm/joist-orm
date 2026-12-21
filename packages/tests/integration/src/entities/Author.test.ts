import { loadPgMetadata } from "joist-codegen/pgMetadata";
import { ReactivePropertyImpl, defaultValue, getMetadata, isNewEntity } from "joist-orm";
import { newPgConnectionConfig } from "joist-utils";
import { Client } from "pg";
import {
  insertAuthor,
  insertBook,
  insertBookReview,
  insertComment,
  insertPublisher,
  select,
} from "src/entities/inserts";
import { jan1, jan2 } from "src/testDates";
import { newEntityManager } from "src/testEm";

import { Author, Book, BookId, Publisher, PublisherSize, newAuthor, newPublisher } from "../entities";
import { makeApiCall } from "../setupDbTests";
import { zeroTo } from "../utils";

describe("Author", () => {
  it("can load an entity with a tagged id", async () => {
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    const a1 = await em.find(Author, {});
    expect(a1[0].id).toEqual("a:1");
  });

  it("data for query", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 1 });
    await insertBook({ title: "b3", author_id: 1 });
    await insertBookReview({ book_id: 3, rating: 5 });
    await insertComment({ parent_author_id: 1, text: "c1" });
    await insertComment({ parent_author_id: 1, text: "c2" });
    await insertComment({ parent_author_id: 1, text: "c3" });
  });

  it("can have business logic methods", async () => {
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    const a1 = await em.load(Author, "1");
    const books = await a1.books.load();
    expect(books.length).toEqual(0);
  });

  it("can have validation logic", async () => {
    const em = newEntityManager();
    em.create(Author, { firstName: "a1", lastName: "a1" });
    await expect(em.flush()).rejects.toThrow("firstName and lastName must be different");
  });

  it("can have multiple validation rules", async () => {
    const em = newEntityManager();
    em.create(Author, { firstName: "NotAllowedLastName", lastName: "NotAllowedLastName" });
    await expect(em.flush()).rejects.toThrow(
      "Validation errors (2): Author#1 firstName and lastName must be different, lastName is invalid",
    );
  });

  it("can return field & code from validation errors", async () => {
    expect.assertions(1);
    const em = newEntityManager();
    const author = newAuthor(em, { lastName: "NotAllowedLastName" });
    try {
      await em.flush();
    } catch (err: any) {
      expect(err.errors[0]).toMatchEntity({
        entity: author,
        field: "lastName",
        code: "invalid-name",
        message: "lastName is invalid",
      });
    }
  });

  it("can have async validation rules", async () => {
    const em = newEntityManager();
    const a1 = em.create(Author, { firstName: "a1" });
    em.create(Book, { title: "a1", author: a1 });
    await expect(em.flush()).rejects.toThrow(
      "Validation error: Author#1 A book title cannot be the author's firstName",
    );
  });

  it("can have reactive validation rules", async () => {
    const em = newEntityManager();
    // Given the book and author start out with acceptable names
    const a1 = em.create(Author, { firstName: "a1" });
    const b1 = em.create(Book, { title: "b1", author: a1 });
    await em.flush();
    // When the book name is later changed to collide with the author
    b1.title = "a1";
    // Then the validation rule is ran even though it's on the author entity
    await expect(em.flush()).rejects.toThrow(
      "Validation error: Author#1:1 A book title cannot be the author's firstName",
    );
  });

  it("can have reactive validation fired on new child", async () => {
    // Given the author has 12 books
    await insertAuthor({ first_name: "a1" });
    await Promise.all(zeroTo(12).map((n) => insertBook({ title: `b${n}`, author_id: 1 })));
    const em = newEntityManager();
    // When we add a 13th book
    const a1 = await em.load(Author, "1");
    const b1 = em.create(Book, { title: "b1", author: a1 });
    // Then the Author validation rule fails
    await expect(em.flush()).rejects.toThrow("Author:1 An author cannot have 13 books");
  });

  it("can have reactive validation fired on deleted child", async () => {
    // Given the author has 14 books
    await insertAuthor({ first_name: "a1" });
    await Promise.all(zeroTo(14).map((n) => insertBook({ title: `b${n}`, author_id: 1 })));
    const em = newEntityManager();
    // When we delete the 14th book
    em.delete(await em.load(Book, "14"));
    // Then the Author validation rule fails
    await expect(em.flush()).rejects.toThrow("An author cannot have 13 books");
  });

  it("can have reactive validation fired on optional child", async () => {
    // Given the author has no publisher
    await insertAuthor({ first_name: "a1" });
    await insertPublisher({ name: "p1" });
    const em = newEntityManager();
    // When we set the publisher
    const a1 = await em.load(Author, "1");
    a1.publisher.set(await em.load(Publisher, "1"));
    // Then flush doesn't blow up
    await em.flush();
  });

  it("does not fire reactive rules twice", async () => {
    // Given we have an existing author
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    const a = await em.load(Author, "a:1");
    // And we later make a book
    const b = em.create(Book, { title: "b", author: a });
    await em.flush();
    // Then book is only validated once
    expect(b.transientFields.rulesInvoked).toEqual(1);
    expect(b.transientFields.firstNameRuleInvoked).toEqual(1);
  });

  it("delete does not blow up due to reactive validation rules", async () => {
    // Given an author and book
    await insertAuthor({ first_name: "a1", number_of_books: 1 });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const a1 = await em.load(Author, "1");
    const b1 = await em.load(Book, "1");
    // When we change the book
    b1.title = "b2";
    // And the author that it would reactively trigger is deleted
    em.delete(a1);
    // Then it works b/c the author cascade delete takes precedence
    await em.flush();
  });

  it("cascading deletes does not blow up due to reactive validation rules", async () => {
    // Given an author and book
    await insertAuthor({ first_name: "a1", number_of_books: 1 });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const a1 = await em.load(Author, "1");
    const b1 = await em.load(Book, "1");
    // When we change the book
    b1.title = "b2";
    // And also delete it
    em.delete(b1);
    // And the book that it would reactively trigger is deleted
    em.delete(a1);
    // Then it works
    await em.flush();
  });

  it("can skip validations", async () => {
    // Given an author with the same first and last name
    // Given that a validation exists preventing the firstName and lastName from being the same values
    const em = newEntityManager();
    em.create(Author, { firstName: "a1", lastName: "a1" });

    // When a flush occurs with the skipValidation option set to true
    // Then it does not throw an exception
    await expect(em.flush({ skipValidation: true })).resolves.toEqual([
      expect.objectContaining({
        firstName: "a1",
        lastName: "a1",
      }),
    ]);
  });

  it("can skip reactive validation rules", async () => {
    const em = newEntityManager();
    // Given the book and author start out with acceptable names
    const a1 = em.create(Author, { firstName: "a1" });
    const b1 = em.create(Book, { title: "b1", author: a1 });
    await em.flush();

    // When the book name is later changed to collide with the author
    b1.title = "a1";

    // Then the author validation rule can be skipped
    const result = await em.flush({ skipValidation: true });
    expect(result).toMatchEntity([a1, b1]);
  });

  it("skips the afterValidation hook when skipValidation is true", async () => {
    // Given an author with the same first and last name
    // Given that a validation exists preventing the firstName and lastName from being the same values
    const em = newEntityManager();
    const a1 = em.create(Author, { firstName: "a1", lastName: "a1" });
    expect(a1.transientFields.afterValidationRan).toBe(false);

    // When a flush occurs with the skipValidation option set to true
    await em.flush({ skipValidation: true });

    // Then it does not run afterValidation hooks
    expect(a1.transientFields.afterValidationRan).toBe(false);
  });

  it("can have lifecycle hooks", async () => {
    const em = newEntityManager();
    const a1 = em.create(Author, { firstName: "a1" });
    expect(a1.transientFields.beforeFlushRan).toBe(false);
    expect(a1.transientFields.beforeCreateRan).toBe(false);
    expect(a1.transientFields.beforeCreateAsyncRan).toBe(false);
    expect(a1.transientFields.beforeUpdateRan).toBe(false);
    expect(a1.transientFields.afterCommitRan).toBe(false);
    expect(a1.transientFields.afterCommitIdIsSet).toBe(false);
    expect(a1.transientFields.afterCommitIsNewEntity).toBe(false);
    expect(a1.transientFields.afterValidationRan).toBe(false);
    expect(a1.transientFields.beforeDeleteRan).toBe(false);
    expect(a1.transientFields.beforeCommitRan).toBe(false);
    await em.flush();
    expect(a1.transientFields.beforeFlushRan).toBe(true);
    expect(a1.transientFields.beforeCreateRan).toBe(true);
    expect(a1.transientFields.beforeCreateAsyncRan).toBe(true);
    expect(a1.transientFields.beforeUpdateRan).toBe(false);
    expect(a1.transientFields.beforeDeleteRan).toBe(false);
    expect(a1.transientFields.afterValidationRan).toBe(true);
    expect(a1.transientFields.beforeCommitRan).toBe(true);
    expect(a1.transientFields.afterCommitRan).toBe(true);
    expect(a1.transientFields.afterCommitIdIsSet).toBe(true);
    expect(a1.transientFields.afterCommitIsNewEntity).toBe(true);
    a1.firstName = "new name";
    a1.transientFields.beforeCreateRan = false;
    a1.transientFields.beforeCreateAsyncRan = false;
    await em.flush();
    expect(a1.transientFields.beforeCreateRan).toBe(false);
    expect(a1.transientFields.beforeCreateAsyncRan).toBe(false);
    expect(a1.transientFields.beforeUpdateRan).toBe(true);
    em.delete(a1);
    await em.flush();
    expect(a1.transientFields.beforeDeleteRan).toBe(true);
    expect(a1.transientFields.afterCommitIsDeletedEntity).toBe(true);
  });

  it("can access the context in hooks", async () => {
    const em = newEntityManager();
    em.create(Author, { firstName: "a1" });
    await em.flush();
    expect(makeApiCall).toHaveBeenCalledWith("Author.beforeFlush");
  });

  describe("changes", () => {
    it("on create set fields are considered changed but not updated", async () => {
      const em = newEntityManager();
      const a1 = em.create(Author, { firstName: "f1", lastName: "ln" });
      expect(a1.changes.firstName.hasChanged).toBe(true);
      expect(a1.changes.firstName.hasUpdated).toBe(false);
      expect(a1.changes.firstName.originalValue).toBe(undefined);
      expect(a1.changes.isPopular.hasChanged).toBe(false);
      expect(a1.changes.fields).toEqual(["createdAt", "updatedAt", "firstName", "lastName", "isFunny"]);
      a1.lastName = undefined;
      expect(a1.changes.lastName.hasChanged).toBe(false);
      expect(a1.changes.lastName.hasUpdated).toBe(false);
      expect(a1.changes.lastName.originalValue).toBe(undefined);
      expect(a1.changes.fields).toEqual(["createdAt", "updatedAt", "firstName", "isFunny"]);
    });

    it("after initial load nothing is considered changed", async () => {
      await insertAuthor({ first_name: "a1" });
      const em = newEntityManager();
      const a1 = await em.load(Author, "1");
      expect(a1.changes.firstName.hasChanged).toBe(false);
      expect(a1.changes.firstName.hasUpdated).toBe(false);
      expect(a1.changes.firstName.originalValue).toBe("a1");
      expect(a1.changes.fields).toEqual([]);
    });

    it("after initial load and mutate then hasChanged is true", async () => {
      await insertAuthor({ first_name: "a1" });
      const em = newEntityManager();
      const a1 = await em.load(Author, "1");
      expect(a1.changes.firstName.hasChanged).toBe(false);
      expect(a1.changes.firstName.hasUpdated).toBe(false);
      expect(a1.changes.firstName.originalValue).toBe("a1");
      expect(a1.changes.fields).toEqual([]);
      a1.firstName = "a2";
      expect(a1.changes.firstName.hasChanged).toBe(true);
      expect(a1.changes.firstName.hasUpdated).toBe(true);
      expect(a1.changes.firstName.originalValue).toEqual("a1");
      expect(a1.changes.fields).toEqual(["firstName"]);
    });

    it("after initial load of undefined and mutate then hasChanged is true", async () => {
      await insertAuthor({ first_name: "a1" });
      const em = newEntityManager();
      const a1 = await em.load(Author, "1");
      expect(a1.changes.lastName.hasChanged).toBe(false);
      expect(a1.changes.lastName.hasUpdated).toBe(false);
      expect(a1.changes.lastName.originalValue).toBe(undefined);
      expect(a1.changes.fields).toEqual([]);
      a1.lastName = "a2";
      expect(a1.changes.lastName.hasChanged).toBe(true);
      expect(a1.changes.lastName.hasUpdated).toBe(true);
      expect(a1.changes.lastName.originalValue).toBe(undefined);
      expect(a1.changes.fields).toEqual(["lastName"]);
      a1.lastName = undefined;
      expect(a1.changes.lastName.hasChanged).toBe(false);
      expect(a1.changes.lastName.hasUpdated).toBe(false);
      expect(a1.changes.lastName.originalValue).toBe(undefined);
      expect(a1.changes.fields).toEqual([]);
    });

    it("has the right type for strings", async () => {
      const em = newEntityManager();
      const a1 = em.create(Author, { firstName: "f1", lastName: "ln" });
      await em.flush();
      a1.firstName = "f11";
      expect(a1.changes.firstName.originalValue!.length).toEqual(2);
    });

    it("works for references", async () => {
      await insertPublisher({ name: "p1" });
      await insertPublisher({ id: 2, name: "p2" });
      await insertAuthor({ first_name: "a1", publisher_id: 1 });
      const em = newEntityManager();
      const a1 = await em.load(Author, "a:1");
      const [p1, p2] = await em.loadAll(Publisher, ["p:1", "p:2"]);
      expect(a1.changes.publisher.hasChanged).toBe(false);
      expect(a1.changes.publisher.originalValue).toBe("p:1");
      expect(await a1.changes.publisher.originalEntity).toBe(p1);
      expect(a1.changes.fields).toEqual([]);
      a1.publisher.set(p2);
      expect(a1.changes.publisher.hasChanged).toBe(true);
      expect(a1.changes.publisher.originalValue).toEqual("p:1");
      const op = await a1.changes.publisher.originalEntity;
      expect(op).toBeInstanceOf(Publisher);
      expect(op!.isSizeLarge).toBe(false);
      expect(a1.changes.fields).toEqual(["publisher"]);
      a1.publisher.set(p1);
      expect(a1.changes.publisher.hasChanged).toBe(false);
      expect(await a1.changes.publisher.originalEntity).toBe(p1);
      expect(a1.changes.fields).toEqual([]);
    });

    it("works for dates", async () => {
      await insertAuthor({ first_name: "a1", graduated: jan1 });
      const em = newEntityManager();
      const a1 = await em.load(Author, "1");
      expect(a1.changes.graduated.originalValue).toEqual(jan1);
      expect(a1.changes.fields).toEqual([]);
      a1.graduated = jan2;
      expect(a1.changes.graduated.hasChanged).toBe(true);
      expect(a1.changes.graduated.hasUpdated).toBe(true);
      expect(a1.changes.graduated.originalValue).toEqual(jan1);
      expect(a1.changes.fields).toEqual(["graduated"]);
    });

    it("works for enums", async () => {
      await insertPublisher({ name: "p1", size_id: 1 });
      const em = newEntityManager();
      const a1 = await em.load(Publisher, "1");
      expect(a1.changes.size.originalValue).toEqual(PublisherSize.Small);
      expect(a1.changes.fields).toEqual([]);
      a1.size = PublisherSize.Large;
      expect(a1.changes.size.hasChanged).toBe(true);
      expect(a1.changes.size.hasUpdated).toBe(true);
      expect(a1.changes.size.originalValue).toEqual(PublisherSize.Small);
      expect(a1.changes.fields).toEqual(["size"]);
      // Make sure we don't put this key here, otherwise deep copies (like Jest diff failures) will fail
      expect("originalEntity" in a1.changes.size).toBe(false);
    });

    it("works for references with new entity", async () => {
      const em = newEntityManager();
      const a1 = newAuthor(em, { publisher: {} });
      expect(a1.changes.publisher.hasChanged).toBe(true);
      expect(a1.changes.publisher.hasUpdated).toBe(false);
      expect(a1.changes.publisher.originalValue).toBe(undefined);
    });

    it("works for references when already loaded", async () => {
      const em = newEntityManager();
      const [p1, p2] = [newPublisher(em), newPublisher(em, { authors: [{}] })];
      const a1 = newAuthor(em, { publisher: p1 });
      expect(a1.changes.publisher.hasChanged).toBe(true);
      expect(a1.changes.publisher.hasUpdated).toBe(false);
      await em.flush();
      a1.publisher.set(p1);
      expect(a1.changes.publisher.hasChanged).toBe(false);
      expect(a1.changes.publisher.hasUpdated).toBe(false);
      a1.publisher.set(p2);
      expect(a1.changes.publisher.hasChanged).toBe(true);
      expect(a1.changes.publisher.hasUpdated).toBe(true);
      a1.publisher.set(p1);
      expect(a1.changes.publisher.hasChanged).toBe(false);
      expect(a1.changes.publisher.hasUpdated).toBe(false);
      expect(a1.publisher.get!.name).toBe("LargePublisher 1");
    });
  });

  it("can enforce validation rules", async () => {
    await insertAuthor({ first_name: "a1", last_name: "l1" });
    const em = newEntityManager();
    const a1 = await em.load(Author, "1");
    a1.lastName = "l2";
    await expect(em.flush()).rejects.toThrow("Validation error: Author:1 lastName cannot be changed");
  });

  it("can set new opts", async () => {
    const em = newEntityManager();
    const author = em.create(Author, { firstName: "a1", lastName: "a1" });
    author.set({ firstName: "a2", lastName: "a2" });
    expect(author.firstName).toEqual("a2");
    expect(author.lastName).toEqual("a2");
  });

  it("cannot set empty string names", async () => {
    const em = newEntityManager();
    em.create(Author, { firstName: "" });
    await expect(em.flush()).rejects.toThrow("firstName is required");
  });

  it("trims strings", async () => {
    const em = newEntityManager();
    const a = em.create(Author, { firstName: " foo " });
    expect(a.firstName).toBe("foo");
  });

  it("coerces strings", async () => {
    const em = newEntityManager();
    const a = em.create(Author, { firstName: 1 as any });
    expect(a.firstName).toBe("1");
  });

  it("does not clean string arrays", async () => {
    const em = newEntityManager();
    const a = em.create(Author, {
      firstName: "a1",
      nickNames: ["", " foo ", "bar"],
    });
    // This test is more documenting current behavior than desired; i.e. we should probably trim & compact these?
    // So the value would be `["foo", "bar"]`?
    expect(a.nickNames).toEqual(["", " foo ", "bar"]);
  });

  it("has strongly typed reference ids", () => {
    const author: Author = null!;
    let bookId: BookId = "1";
    // @ts-expect-error
    bookId = author?.mentor?.id!;
  });

  it("can set protected fields", async () => {
    const em = newEntityManager();
    const author = em.create(Author, { firstName: "a1", isPopular: true });
    expect(author.wasEverPopular).toEqual(true);
    await em.flush();
    // But they cannot be called directly
    expect(() => {
      // @ts-expect-error
      author.wasEverPopular = false;
    }).toThrow(TypeError);
  });

  it("gets not-null validation rules for free", async () => {
    const em = newEntityManager();
    em.createPartial(Author, {});
    await expect(em.flush()).rejects.toThrow("Validation error: Author#1 firstName is required");
  });

  it("has an index on the publisher_id foreign key", async () => {
    // Given the public Authors table also has an archived table with the same name
    const db = await loadSchema();

    // When inspecting the public Authors table's publisher index
    const t = db.tables.find((t) => t.name === "authors" && t.schema.name === "public")!;
    const i = t.indexes.find((i) => i.name === "authors_publisher_id_index")!;

    // Then createEntityTable has indexed the publisher foreign key
    expect(i).toBeDefined();
  });

  it("creates a unique composite index for m2m authors_to_tags", async () => {
    const db = await loadSchema();
    const t = db.tables.find((t) => t.name === "authors_to_tags")!;
    const i = t.indexes.find((i) => i.name === "authors_to_tags_author_id_tag_id_unique_index")!;
    expect(i).toBeDefined();
    expect(i.columns.map((c) => c.name)).toEqual(["author_id", "tag_id"]);
    expect(i.isUnique).toEqual(true);
  });

  it("creates an index for the second column of an m2m relationship", async () => {
    const db = await loadSchema();
    const t = db.tables.find((t) => t.name === "authors_to_tags")!;
    const i = t.indexes.find((i) => i.name === "authors_to_tags_tag_id_index")!;
    expect(i).toBeDefined();
    expect(i.columns.map((c) => c.name)).toEqual(["tag_id"]);
  });

  describe("isNewEntity", () => {
    it("is false after fetch for existing entities", async () => {
      await insertAuthor({ first_name: "a1" });
      const em = newEntityManager();
      const a1 = await em.findOneOrFail(Author, { firstName: "a1" });
      expect(a1.isNewEntity).toBe(false);
    });

    it("is true for new entities until they are flushed", async () => {
      const em = newEntityManager();
      const a1 = em.create(Author, { firstName: "a1" });
      expect(a1.isNewEntity).toBe(true);
      await em.flush();
      expect(a1.isNewEntity).toBe(false);
    });

    it("is true for new entities until they are flushed", async () => {
      const em = newEntityManager();
      const a1: Author = em.create(Author, { firstName: "a1" });
      if (isNewEntity(a1)) {
        expect(a1.books.get).toEqual([]);
      }
    });
  });

  it("can populate itself easily", async () => {
    await insertAuthor({ first_name: "a1", age: 10 });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const a1 = await em.load(Author, "1");
    const a2 = await a1.withLoadedBooks;
    expect(a2.books.get.length).toEqual(1);
  });

  it("can pass factory a key that requests the default value", async () => {
    const em = newEntityManager();
    // Note that `newAuthor` has it's own `firstName` default, which we're overriding here,
    // but that's more coincident, i.e. even if `newAuthor` didn't provide a default, this
    // is showing how expressions in FactoryOpts can set a key to "sometimes a value, sometimes
    // the factory default".
    const a1 = newAuthor(em, { firstName: defaultValue() });
    expect(a1.firstName).toEqual("firstName");
  });

  it("can request default values for non-required fields", async () => {
    const em = newEntityManager();
    const a1 = newAuthor(em, { lastName: defaultValue() });
    expect(a1.lastName).toEqual("lastName");
  });

  // Covers the New<Author> type supporting arrays
  it("can have favorite colors", async () => {
    const em = newEntityManager();
    const a1 = newAuthor(em);
    expect(a1.favoriteColors.length).toEqual(0);
  });

  it("can have async properties", async () => {
    const em = newEntityManager();
    const a1 = newAuthor(em);
    expect(await a1.numberOfBooks2.load()).toEqual(0);
    const a2 = await em.populate(a1, "numberOfBooks2");
    expect(a2.numberOfBooks2.get).toEqual(0);
  });

  it("shares the load hint for a reactive property across authors", () => {
    // Given two authors using the same reactive property for book count
    const em = newEntityManager();
    const first = newAuthor(em).numberOfBooks2;
    const second = newAuthor(em).numberOfBooks2;
    if (!(first instanceof ReactivePropertyImpl && second instanceof ReactivePropertyImpl)) {
      throw new Error("Expected reactive properties");
    }
    // When Joist gets the load hint for the first author's book count
    const hint = first.loadHint;
    // Then Joist reuses that hint for the second author's book count
    expect(second.loadHint).toBe(hint);
  });

  it("leaves other authors' book counts unloaded when one author loads theirs", async () => {
    // Given two authors whose books have yet to load
    await insertAuthor({ first_name: "Ann" });
    await insertAuthor({ first_name: "Bob" });
    const em = newEntityManager();
    const [ann, bob] = await em.loadAll(Author, ["a:1", "a:2"]);
    // When Ann loads her book count
    await ann.numberOfBooks2.load();
    // Then Bob's book count is still unloaded
    expect(bob.numberOfBooks2.isLoaded).toBe(false);
  });

  it("can preload async properties", async () => {
    const em = newEntityManager();
    const p1 = newPublisher(em);
    const a1 = newAuthor(em, { publisher: p1 });
    const pl = await p1.populate({ authors: { books: {}, numberOfBooks2: {} } });
    expect(pl.authors.get[0].numberOfBooks2.get).toEqual(0);
  });

  it("can load nested async properties of references", async () => {
    const em = newEntityManager();
    const a1 = newAuthor(em, { comments: [{}] }) as Author;
    // TODO a1.populate does not work due to lack of consts...needs TS 5.x
    const al = await em.populate(a1, { latestComment2: "parent" });
    expect(al.latestComment2.get!.parent.get).toEqual(al);
    // Ensure the `latestComment2.get` still has `| undefined`
    // @ts-expect-error
    expect(al.latestComment2.get.parent.get).toEqual(al);
  });

  it("can load nested async properties of collections", async () => {
    const em = newEntityManager();
    const a1 = newAuthor(em, { comments: [{}] }) as Author;
    // TODO a1.populate does not work due to lack of consts...needs TS 5.x
    const al = await em.populate(a1, { latestComments: "parent" });
    expect(al.latestComments.get[0].parent.get).toEqual(al);
  });

  it("has an em property", async () => {
    const em = newEntityManager();
    const a1 = newAuthor(em);
    expect(a1.em).toEqual(em);
  });

  it("can access deleted children", async () => {
    // Given an author and two books
    await insertAuthor({ first_name: "a1", number_of_books: 2 });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 1 });
    const em = newEntityManager();
    const a = await em.load(Author, "a:1", { books: "author" });
    // When we delete the 2nd book
    const b2 = a.books.get[1];
    em.delete(b2);
    // Then we can still access both books via getWithDeleted
    expect(a.books.getWithDeleted.length).toBe(2);
    // And b2 still knows that author is/was its parent
    expect(b2.author.get).toBe(a);
    // Even though its deleted
    expect(b2.isDeletedEntity).toBe(true);
  });

  it("isLoaded returns correctly when a field is nullable", async () => {
    // Given an author without a publisher that has two comments
    const em = newEntityManager();
    const a = newAuthor(em, { publisher: null, comments: [{}, {}] });
    // When we ask for latestComment
    const comment = a.latestComment.get;
    // Then it should succeed
    expect(comment).toEqual(a.comments.get[0]);
  });

  it("can access tagName", () => {
    expect(Author.tagName).toBe("a");
  });

  it("can access metadata", () => {
    expect(Author.metadata).toBe(getMetadata(Author));
  });

  it("can read bigints", async () => {
    await insertAuthor({ first_name: "a1", number_of_atoms: "9223372036854775807" });
    const em = newEntityManager();
    const a = await em.load(Author, "a:1");
    expect(a.numberOfAtoms).toBe(9223372036854775807n);
  });

  it("can store bigints", async () => {
    const em = newEntityManager();
    const a = newAuthor(em, { numberOfAtoms: 9223372036854775807n });
    await em.flush();
    expect((await select("authors"))[0].number_of_atoms).toBe("9223372036854775807");
  });

  it("can filter bigints", async () => {
    await insertAuthor({ first_name: "a1", number_of_atoms: "9223372036854775807" });
    const em = newEntityManager();
    const authors = await em.find(Author, { numberOfAtoms: { gt: 1n } });
    expect(authors.length).toBe(1);
  });

  it("can read bytea", async () => {
    await insertAuthor({ first_name: "a1", certificate: new Uint8Array([11, 22]) });
    const em = newEntityManager();
    const a = await em.load(Author, "a:1");

    expect(a.certificate?.at(0)).toBe(11);
    expect(a.certificate?.at(1)).toBe(22);
  });

  it("can store bytea", async () => {
    const em = newEntityManager();
    const a = newAuthor(em, { certificate: new Uint8Array([11, 22]) });
    await em.flush();

    const cert = (await select("authors"))[0].certificate;
    expect(cert.at(0)).toBe(11);
    expect(cert.at(1)).toBe(22);
  });

  it("can filter bytea", async () => {
    await insertAuthor({ first_name: "a1", certificate: new Uint8Array([11, 22]) });
    const em = newEntityManager();
    const authors = await em.find(Author, { certificate: { eq: new Uint8Array([11, 22]) } });
    expect(authors.length).toBe(1);
  });

  it("introspects Authors with a trigger function in another schema", async () => {
    // Given Authors has a trigger whose function lives outside the public schema
    const client = new Client(newPgConnectionConfig());
    await client.connect();
    try {
      await client.query("BEGIN");
      await client.query("CREATE SCHEMA joist_audit_test");
      await client.query(`CREATE FUNCTION joist_audit_test.on_author_change() RETURNS trigger
        LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END'`);
      await client.query(`CREATE TRIGGER author_audit_test BEFORE INSERT ON public.authors
        FOR EACH ROW EXECUTE FUNCTION joist_audit_test.on_author_change()`);

      // When codegen introspects the schema
      const db = await loadPgMetadata(client);

      // Then the Authors columns and relations are still available
      expect(
        db.tables.find((table) => table.name === "authors" && table.schema.name === "public")?.columns.get("id")
          .isPrimaryKey,
      ).toBe(true);
    } finally {
      await client.query("ROLLBACK");
      await client.end();
    }
  });
});

/** Introspects the real integration schema with the same catalog reader as codegen. */
async function loadSchema() {
  const client = new Client(newPgConnectionConfig());
  await client.connect();
  try {
    return await loadPgMetadata(client);
  } finally {
    await client.end();
  }
}
