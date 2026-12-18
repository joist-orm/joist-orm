import {
  deTagId,
  isTaggedId,
  normalizeTaggedId,
  sameEntity,
  setTaggedIdDelimiter,
  tagFromId,
  unsafeDeTagIds,
} from "joist-orm";
import { Author, Book, Comment, newBook, newComment } from "src/entities";
import { insertAuthor, insertBook } from "src/entities/inserts";
import { newEntityManager } from "src/setupDbTests";

describe("legacy tag delimiter", () => {
  it("loads an old link and a slug as the same author", async () => {
    // Given an author whose old links use a colon
    await insertAuthor({ first_name: "Ann" });
    const em = newEntityManager();
    // When the old link supplies the ID without an entity constructor
    const author = await em.load("a:1");
    // Then a slug lookup reuses that author
    expect(await em.load(Author, "a1")).toBe(author);
  });

  it("returns only slugs for a mixed batch of author IDs", async () => {
    // Given Ann is the first author
    await insertAuthor({ first_name: "Ann" });
    // And Bob is the second
    await insertAuthor({ first_name: "Bob" });
    // When a request mixes old links, slugs and database keys
    const authors = await newEntityManager().loadAll(Author, ["a:2", "a1", "2"]);
    // Then each result uses its slug in request order
    expect(authors.map((a) => a.id)).toEqual(["a2", "a1", "a2"]);
  });

  it("finds an already loaded author by the old ID", async () => {
    // Given an author loaded by slug
    await insertAuthor({ first_name: "Ann" });
    const em = newEntityManager();
    const author = await em.load(Author, "a1");
    // When a caller looks up the old link in memory
    const existing = em.getEntity("a:1");
    // Then the caller gets the loaded author
    expect(existing).toBe(author);
  });

  it("rejects an old book ID where an author ID is expected", async () => {
    // Given a link to a book
    const id = "book:1";
    // When the caller requests an author
    const author = newEntityManager().load(Author, id);
    // Then the tag mismatch prevents the lookup
    await expect(author).rejects.toThrow("Invalid tagged id, expected tag a");
  });

  it("preserves bigint keys in filters", async () => {
    // Given Ann is an author
    await insertAuthor({ first_name: "Ann" });
    // And her book's key exceeds JavaScript's safe integer range
    await insertBook({ id: "9007199254740993", title: "Book", author_id: 1 });
    // When both filters use old links
    const book = await newEntityManager().findOneOrFail(Book, { id: "book:9007199254740993", author: "a:1" });
    // Then the slug retains every digit
    expect(book.id).toEqual("book9007199254740993");
  });

  it("finds a book by its old ID in a loaded collection", async () => {
    // Given an author with a loaded book
    const em = newEntityManager();
    const book = newBook(em);
    await em.flush();
    // When the caller follows an old book link
    const found = await book.author.get.books.find("book:1");
    // Then the author returns that book
    expect(found).toBe(book);
  });

  it("stores a slug when assigning an author by an old ID", async () => {
    // Given a book without an author
    const em = newEntityManager();
    const book = em.createPartial(Book, { title: "Book" });
    // When a caller assigns an author by the old ID
    book.author.id = "a:1";
    // Then the reference exposes the slug immediately
    expect(book.author.id).toEqual("a1");
  });

  it("resolves the right polymorphic target for an old ID", async () => {
    // Given a comment on a book
    const em = newEntityManager();
    newComment(em, { parent: newBook(em) });
    await em.flush();
    // When a caller searches for comments via an old book link
    const comment = await newEntityManager().findOneOrFail(Comment, { parent: "book:1" });
    // Then the comment points to the book by slug
    expect(comment.parent.id).toEqual("book1");
  });

  it("treats an old ID and its slug as equal", () => {
    // Given a saved author ID
    const saved = "a:1";
    // When a caller compares it with a slug
    const same = sameEntity(saved, "a1");
    // Then both identify the same author
    expect(same).toBe(true);
  });

  it("normalizes only the delimiter, preserving the digits", () => {
    // Given an old link with leading zeros
    const saved = "book:001";
    // When a caller normalizes the link for a cache key
    const id = normalizeTaggedId(saved);
    // Then the digits are unchanged
    expect(id).toEqual("book001");
  });

  it("leaves client IDs alone even when they contain a colon", () => {
    // Given a client ID that contains a colon
    const clientId = "a#draft:1";
    // When a caller normalizes the ID
    const id = normalizeTaggedId(clientId);
    // Then it still identifies the draft
    expect(id).toEqual(clientId);
  });

  it("accepts slugs before switching writers", async () => {
    // Given the first deployment still writes colons
    setTaggedIdDelimiter(":", "");
    try {
      // And an author has a slug link
      await insertAuthor({ first_name: "Ann" });
      // When that link reaches the old writer
      const author = await newEntityManager().load("a1");
      // Then the author still has a colon ID
      expect(author.id).toEqual("a:1");
    } finally {
      setTaggedIdDelimiter(undefined, ":");
    }
  });

  it("extracts the tag from an old link", () => {
    // Given an old book link
    const id = "book:1";
    // When the caller identifies its entity type
    const tag = tagFromId(id);
    // Then the tag excludes the delimiter
    expect(tag).toEqual("book");
  });

  it("extracts database keys only from recognized ID formats", () => {
    // Given IDs from both deployments and an unrelated format
    const ids = ["a:1", "book2", "a_3"];
    // When the caller extracts database keys without metadata
    const keys = unsafeDeTagIds(ids);
    // Then the unrelated format has no key
    expect(keys).toEqual(["1", "2", undefined]);
  });

  it("recognizes old links for the expected entity type", () => {
    // Given an old link to Ann
    const id = "a:1";
    // When the caller validates the link as an author ID
    const recognized = isTaggedId(Author.metadata, id);
    // Then the original tag still identifies an author
    expect(recognized).toBe(true);
  });

  it("rejects an old book ID when extracting an author's database key", () => {
    // Given an old book link
    const id = "book:1";
    // When the caller asks for an author key
    // Then Joist rejects the book tag
    expect(() => deTagId(Author.metadata, id)).toThrow("Invalid tagged id, expected tag a");
  });

  it("registers an explicitly assigned old ID under its slug", () => {
    // Given a new author with an ID supplied by an import
    const em = newEntityManager();
    const author = em.create(Author, { firstName: "Ann", id: "a:42" });
    // When the caller looks up Ann by slug before flushing
    const found = em.getEntity("a42");
    // Then the import and the lookup share one author
    expect(found).toBe(author);
  });

  it("rejects a book ID before registering a new author", () => {
    // Given a book ID from an old import
    const id = "book:1";
    // When the import tries to assign it to an author
    // Then Joist rejects the mismatched tag
    expect(() => newEntityManager().create(Author, { firstName: "Ann", id })).toThrow(
      "Invalid tagged id, expected tag a",
    );
  });

  it("creates only one book when concurrent requests spell its author ID differently", async () => {
    // Given an author without books
    await insertAuthor({ first_name: "Ann" });
    const em = newEntityManager();
    // When two callers request the same title for Ann
    const [first, second] = await Promise.all([
      em.findOrCreate(Book, { author: "a:1", title: "Book" }),
      em.findOrCreate(Book, { author: "a1", title: "Book" }),
    ]);
    // Then they share one new book
    expect(first).toBe(second);
  });

  it("normalizes indexed author IDs without changing literal book titles", () => {
    // Given enough books for Joist to index the author field
    const em = newEntityManager();
    for (let i = 0; i < 500; i++) em.create(Book, { author: "a2", title: `Book ${i}` });
    // And only one book belongs to Ann
    const book = em.create(Book, { author: "a1", title: "a:1" });
    // When a caller filters by an old link and a title that looks like an ID
    const found = em.filterEntities(Book, { author: "a:1", title: "a:1" });
    // Then only the author filter uses the slug
    expect(found).toEqual([book]);
  });

  it("does not recognize a client ID as a database ID before switching writers", () => {
    // Given the first deployment still writes colons
    setTaggedIdDelimiter(":", "");
    try {
      // When a draft ID contains a colon
      const recognized = isTaggedId("a#draft:1");
      // Then Joist does not recognize the draft ID as a database ID
      expect(recognized).toBe(false);
    } finally {
      setTaggedIdDelimiter(undefined, ":");
    }
  });

  it("preserves mixed-case tags and all digits after a multi-character delimiter", () => {
    // Given old links that separate the tag and key with two colons
    setTaggedIdDelimiter(undefined, "::");
    try {
      // When a caller normalizes a link with a zero-padded key
      const id = normalizeTaggedId("bookReview::001");
      // Then only the two colons disappear
      expect(id).toEqual("bookReview001");
    } finally {
      setTaggedIdDelimiter(undefined, ":");
    }
  });

  it("accepts only valid author IDs in either supported format", () => {
    // Given author links with missing tags, missing keys, repeated separators, or letters in the key
    const ids = [":1", "a:", "a::1", "a:1b2", "a:1", "a1"];
    // When a caller selects valid author links
    const recognized = ids.filter((id) => isTaggedId(Author.metadata, id));
    // Then Joist recognizes only `a:1` and `a1`
    expect(recognized).toEqual(["a:1", "a1"]);
  });

  it("matches an author to a slug while writers still use colons", () => {
    // Given the first deployment accepts slugs as the alternate format
    setTaggedIdDelimiter(":", "");
    try {
      // And an imported author has a colon ID
      const author = newEntityManager().create(Author, { firstName: "Ann", id: "a:1" });
      // When a caller compares the author to a slug
      const same = sameEntity(author, "a1");
      // Then both identify Ann
      expect(same).toBe(true);
    } finally {
      setTaggedIdDelimiter(undefined, ":");
    }
  });
});
