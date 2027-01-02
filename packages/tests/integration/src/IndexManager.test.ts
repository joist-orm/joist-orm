import { getEmInternalApi } from "joist-orm";
import { insertAuthor, insertBook } from "src/entities/inserts";
import { newEntityManager } from "src/testEm";

import {
  AdminUser,
  Author,
  Book,
  SmallPublisher,
  newAdminUser,
  newAuthor,
  newBook,
  newLargePublisher,
  newPublisher,
  newSmallPublisher,
  newUser,
} from "./entities";
import { zeroTo } from "./utils";

const indexThreshold = 500;

describe("IndexManager", () => {
  it("should not enable indexing for entity types with < 500 entities", async () => {
    const em = newEntityManager();
    // Create 499 authors
    zeroTo(499).forEach((i) => em.create(Author, { firstName: `Author${i}` }));
    // And `find...` to potentially trigger index creation
    await em.findWithNewOrChanged(Author, { firstName: "..." });
    // Then indexing should not be enabled for Author type
    expect(getEmInternalApi(em).indexManager?.isIndexed("a") ?? false).toBe(false);
  });

  it("should enable indexing when entity count reaches 500", async () => {
    const em = newEntityManager();
    // Create 500 authors
    for (let i = 0; i < indexThreshold; i++) em.create(Author, { firstName: `Author${i}` });
    // And `find...` to potentially trigger index creation
    await em.findWithNewOrChanged(Author, { firstName: "..." });
    // IndexManager should now be enabled for Author type
    expect(getEmInternalApi(em).indexManager?.isIndexed("a")).toBe(true);
  });

  it("should find entities using indexes when enabled", async () => {
    const em = newEntityManager();
    // Create 1000 authors to trigger indexing
    const authors = zeroTo(indexThreshold + 10).map((i) => em.create(Author, { firstName: `Author${i}` }));
    // Should use indexed search
    const found = await em.findWithNewOrChanged(Author, { firstName: "Author500" });
    expect(found).toMatchEntity([authors[500]]);
  });

  it("should handle m2o fields with saved entities", async () => {
    const em = newEntityManager();
    // Create publisher first and flush to get ID
    const publisher = newPublisher(em, { name: "Test Publisher" });
    // Create a dummy author for LargePublisher validation
    const spotlightAuthor = em.create(Author, { firstName: "Spotlight" });
    if ("spotlightAuthor" in publisher) {
      (publisher as any).spotlightAuthor.set(spotlightAuthor);
    }
    await em.flush();
    // Create 500+ authors to trigger indexing
    const authors = zeroTo(indexThreshold + 10).map((i) =>
      em.create(Author, {
        firstName: `Author${i}`,
        publisher: i < 500 ? publisher : undefined,
      }),
    );
    // Should find authors by publisher using indexes
    const found = await em.findWithNewOrChanged(Author, { publisher });
    expect(found.length).toBe(500);
    expect(found).toMatchEntity(authors.slice(0, 500));
  });

  it("should handle m2o fields with unsaved entities", async () => {
    const em = newEntityManager();
    // Create unsaved publisher
    const publisher = newPublisher(em, { name: "Unsaved Publisher" });
    // Create 500+ authors to trigger indexing
    const authors = zeroTo(indexThreshold + 10).map((i) =>
      em.create(Author, {
        firstName: `Author${i}`,
        publisher: i < 300 ? publisher : undefined,
      }),
    );
    // Should find authors by unsaved publisher using instance-based index
    const found = await em.findWithNewOrChanged(Author, { publisher });
    expect(found.length).toBe(300);
    expect(found).toMatchEntity(authors.slice(0, 300));
  });

  it("should handle null/undefined m2o fields", async () => {
    const em = newEntityManager();
    // Create 500+ authors to trigger indexing
    zeroTo(indexThreshold + 10).map((i) =>
      em.create(Author, {
        firstName: `NullAuthor${i}`,
      }),
    );
    // Should find authors with null publisher
    const found = await em.findWithNewOrChanged(Author, { publisher: undefined });
    expect(found.length).toBe(510);
  });

  it("should find entities with unset m2o when querying with null", async () => {
    const em = newEntityManager();
    // Create 500+ authors to trigger indexing - none have a publisher set
    zeroTo(indexThreshold + 10).map((i) => newAuthor(em, {}));
    // Querying with null (not undefined) should still find entities indexed under undefined
    const found = await em.findWithNewOrChanged(Author, { publisher: null });
    expect(found.length).toBe(510);
  });

  it("should update indexes when field values change", async () => {
    const em = newEntityManager();
    // Create 1000+ authors to trigger indexing
    const authors = zeroTo(1100).map((i) => em.create(Author, { firstName: `Author${i}` }));
    // Change an author's name
    authors[500].firstName = "Changed Name";
    // Should find by new name
    const foundByNew = await em.findWithNewOrChanged(Author, { firstName: "Changed Name" });
    expect(foundByNew).toMatchEntity([authors[500]]);
    // Should not find by old name
    const foundByOld = await em.findWithNewOrChanged(Author, { firstName: "Author500" });
    expect(foundByOld).toMatchEntity([]);
  });

  it("should handle complex queries with multiple fields", async () => {
    const em = newEntityManager();
    const publisher1 = newPublisher(em, { name: "Publisher 1" });
    const publisher2 = newPublisher(em, { name: "Publisher 2" });
    // Create 1000+ authors to trigger indexing
    for (let i = 0; i < 1100; i++) {
      em.create(Author, {
        firstName: i % 2 === 0 ? "Even" : "Odd",
        lastName: `Author${i}`,
        publisher: i < 500 ? publisher1 : i < 800 ? publisher2 : undefined,
      });
    }
    // Should find authors matching multiple criteria
    const found = await em.findWithNewOrChanged(Author, {
      firstName: "Even",
      publisher: publisher1,
    });
    // Should find even-numbered authors (0, 2, 4, ..., 498) with publisher1
    expect(found.length).toBe(250); // 500 authors with publisher1, half are even
  });

  it("should fall back to linear search for non-indexed types", async () => {
    const em = newEntityManager();
    // Create only 100 authors (below threshold) to test linear search
    const authors = zeroTo(100).map((i) => em.create(Author, { firstName: `TestAuthor${i}` }));
    // Should use linear search since we're below the threshold
    const found = await em.findWithNewOrChanged(Author, { firstName: "TestAuthor50" });
    expect(found).toMatchEntity([authors[50]]);
    // Verify Author type is not indexed (below threshold)
    expect(getEmInternalApi(em).indexManager?.isIndexed("a") ?? false).toBe(false);
  });

  it("should handle entity deletion from indexes", async () => {
    const em = newEntityManager();
    // Create 1000+ authors to trigger indexing
    const authors = zeroTo(1100).map((i) => em.create(Author, { firstName: `Author${i}` }));
    // Delete an author
    em.delete(authors[500]);
    // Should not find deleted author
    const found = await em.findWithNewOrChanged(Author, { firstName: "Author500" });
    expect(found).toMatchEntity([]);
  });

  it("should skip entities deleted and flushed earlier in the em", async () => {
    const em = newEntityManager();
    // Given an author with enough books that finding them by author is indexed
    const author = newAuthor(em);
    const books = zeroTo(indexThreshold).map(() => newBook(em, { author }));
    await em.flush();
    // And one of the books was deleted and flushed, so it lingers in the em
    em.delete(books[0]);
    await em.flush();
    // When we find the author's books
    const found = await em.findWithNewOrChanged(Book, { author });
    // Then the deleted book is skipped rather than failing the lookup
    expect(found).toMatchEntity(books.slice(1));
  });

  it("should maintain index consistency during field updates", async () => {
    const em = newEntityManager();
    const publisher1 = newPublisher(em, { name: "Publisher 1" });
    const publisher2 = newPublisher(em, { name: "Publisher 2" });
    // Create 1000+ authors to trigger indexing
    const authors = zeroTo(1100).map((i) => em.create(Author, { firstName: `Author${i}`, publisher: publisher1 }));
    // Do an initial search to trigger indexing of authors
    await em.findWithNewOrChanged(Author, { publisher: publisher1 });
    // Then change publisher for some authors
    for (let i = 0; i < 100; i++) {
      authors[i].publisher.set(publisher2);
    }
    // Verify correct distribution
    const foundPub1 = await em.findWithNewOrChanged(Author, { publisher: publisher1 });
    const foundPub2 = await em.findWithNewOrChanged(Author, { publisher: publisher2 });
    expect(foundPub1.length).toBe(1000); // 1100 - 100 = 1000
    expect(foundPub2.length).toBe(100);
  });

  it("finds existing publishers by a field unique to their subtype", () => {
    // Given large publishers alone reach the shared indexing threshold for both publisher subtypes
    const em = newEntityManager();
    zeroTo(indexThreshold).forEach(() => newLargePublisher(em));
    // And a small publisher in Denver
    const publisher = newSmallPublisher(em, { city: "Denver" });
    // When we search for small publishers in Denver
    const publishers = em.filterEntities(SmallPublisher, { city: "Denver" });
    // Then the first search finds the small publisher
    expect(publishers).toMatchEntity([publisher]);
  });

  it("finds entities by the new value when a subtype-specific field changes", () => {
    // Given large publishers alone reach the shared indexing threshold for both publisher subtypes
    const em = newEntityManager();
    zeroTo(indexThreshold).forEach(() => newLargePublisher(em));
    // And a small publisher in Denver
    const publisher = newSmallPublisher(em, { city: "Denver" });
    // And we search for small publishers in Austin so Joist indexes their cities before the move
    em.filterEntities(SmallPublisher, { city: "Austin" });
    // When the publisher moves to Austin
    publisher.city = "Austin";
    // Then the next search finds the publisher
    expect(em.filterEntities(SmallPublisher, { city: "Austin" })).toMatchEntity([publisher]);
  });

  it("matches inherited arrays by value below the indexing threshold", () => {
    // Given a single admin with an empty password history
    const em = newEntityManager();
    const admin = newAdminUser(em, { passwordHistory: [] });
    // When we search with a separate empty array
    const admins = em.filterEntities(AdminUser, { passwordHistory: [] });
    // Then the search finds the admin
    expect(admins).toMatchEntity([admin]);
  });

  it("matches inherited arrays by value when the first search targets a subtype", () => {
    // Given one fewer user than the indexing threshold
    const em = newEntityManager();
    zeroTo(indexThreshold - 1).forEach(() => newUser(em));
    // And we add an admin with an empty password history to reach the indexing threshold
    const admin = newAdminUser(em, { passwordHistory: [] });
    // When the first search asks for admins with an empty history
    const admins = em.filterEntities(AdminUser, { passwordHistory: [] });
    // Then the search matches the admin by the contents of the array
    expect(admins).toMatchEntity([admin]);
  });

  it("applies the same filterEntities matching and type checks before and after indexing", async () => {
    // Given an author and book that share raw database id 1
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const book = await em.load(Book, "b:1");
    function assertFilterChecks() {
      // Matches m2o by tagged id
      expect(em.filterEntities(Book, { author: "a:1" })).toMatchEntity([book]);
      // And matches m2o by untagged id
      expect(em.filterEntities(Book, { author: "1" as any })).toMatchEntity([book]);
      // And rejects a wrong entity type for an m2o filter
      expect(() => em.filterEntities(Book, { author: book as any })).toThrow("Invalid author value");
      // And rejects a wrong tag for an m2o filter
      expect(() => em.filterEntities(Book, { author: "b:1" as any })).toThrow(
        "Invalid tagged id, expected tag a, got b:1",
      );
      // And matches primary key by tagged id
      expect(em.filterEntities(Book, { id: "b:1" } as any)).toMatchEntity([book]);
      // And matches primary key by untagged id
      expect(em.filterEntities(Book, { id: "1" } as any)).toMatchEntity([book]);
      // And rejects a wrong tag for a primary key filter
      expect(() => em.filterEntities(Book, { id: "a:1" } as any)).toThrow("Invalid tagged id, expected tag b, got a:1");
      // And rejects an entity instance for a primary key filter
      expect(() => em.filterEntities(Book, { id: book as any } as any)).toThrow("Invalid id value");
    }
    // When running without FieldIndex
    // Then every match and rejection rule passes
    assertFilterChecks();
    // When enough books for another author exist to activate FieldIndex (indexThreshold = 500)
    const otherAuthor = newAuthor(em, { firstName: "a2" });
    for (let i = 0; i < 500; i++) {
      newBook(em, { title: `extra-${i}`, author: otherAuthor });
    }
    // Then indexed filtering passes the exact same assertions
    assertFilterChecks();
  });
});
