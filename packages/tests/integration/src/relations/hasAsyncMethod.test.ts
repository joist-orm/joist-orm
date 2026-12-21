import { convertToLoadHint, getMetadata, isLoaded } from "joist-orm";
import { Author, Book, newAuthor, newBook, newPublisher, newTag } from "src/entities";
import { insertAuthor, insertBook, insertBookToTag, insertTag } from "src/entities/inserts";
import { newEntityManager, numberOfQueries, resetQueryCount } from "src/testEm";

describe("hasAsyncMethod", () => {
  it("can be accessed via a promise", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ author_id: 1, title: "programming in action" });
    // Given a stock author
    const em = newEntityManager();
    const a1 = await em.load(Author, "a:1");
    // When we access an async method
    const books = await a1.booksWithTitle.load("programming");
    // Then we get back the expected value
    expect(books).toMatchEntity([{ title: "programming in action" }]);
    // And it call it again via load
    resetQueryCount();
    const book2 = await a1.booksWithTitle.load("programming");
    expect(books).toMatchEntity([{ title: "programming in action" }]);
    // Then it didn't reload
    expect(numberOfQueries).toBe(0);
  });

  it("cannot be accessed via a call when unloaded", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ author_id: 1, title: "programming in action" });
    // Given a stock author
    const em = newEntityManager();
    const a1 = await em.load(Author, "a:1");
    // When we access an async method via call, we get a compile error
    expect(() => {
      // @ts-expect-error
      a1.booksWithTitle.call("programming");
    }).toThrow("hasReactiveAsyncMethod.call was called but not loaded");
  });

  it("can be accessed via call when loaded", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ author_id: 1, title: "programming in action" });
    // Given an author with `booksWithTitle` loaded
    const em = newEntityManager();
    const a1 = await em.load(Author, "a:1", "booksWithTitle");
    // When we access an async method via call
    const books = a1.booksWithTitle.call("programming");
    // Then we get back the expected value
    expect(books).toMatchEntity([{ title: "programming in action" }]);
  });

  it("can be accessed via a call on deep new entities", async () => {
    const em = newEntityManager();
    // Given a factory-created author
    const a1 = newAuthor(em);
    // When we access an async method via call
    const books = a1.booksWithTitle.call("programming");
    // Then we get back the expected value
    expect(books).toMatchEntity([]);
  });

  it("without params can be accessed via a promise", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ author_id: 1, title: "programming in action" });
    // Given a stock author
    const em = newEntityManager();
    const a1 = await em.load(Author, "a:1");
    // When we access an async method
    expect(await a1.booksTitles.load()).toBe("programming in action");
  });

  it("without params can be accessed via call", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ author_id: 1, title: "programming in action" });
    // Given a stock author
    const em = newEntityManager();
    const a1 = await em.load(Author, "a:1", "booksTitles");
    // When we access an async method
    expect(a1.booksTitles.call()).toBe("programming in action");
  });

  it("loads taggedBooksWithTitle after the method cached `isLoaded` as false", async () => {
    // Given a book whose author has yet to load the books and their tags
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ author_id: 1, title: "Programming" });
    const em = newEntityManager();
    const book = await em.load(Book, "b:1", "author");
    // And taggedBooksWithTitle caches `false` because the books are still unloaded
    void book.author.get.taggedBooksWithTitle.isLoaded;
    // When Joist loads taggedBooksWithTitle through the book
    const hint = convertToLoadHint<Book>(getMetadata(Book), { author: "taggedBooksWithTitle" });
    await em.populate(book, hint);
    // Then the author can filter books by title and tag without another load
    expect(book.author.get.taggedBooksWithTitle.isLoaded).toBe(true);
  });

  it("requires another load when the author gains a book with unloaded tags", async () => {
    // Given a book whose author can filter books by title and tag
    const em = newEntityManager();
    const book = newBook(em);
    const hint = convertToLoadHint<Book>(getMetadata(Book), { author: "taggedBooksWithTitle" });
    isLoaded(book, hint);
    // And another author's book has unloaded tags
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ author_id: 1, title: "Programming" });
    const other = await em.load(Book, "b:1");
    // When the second book moves to the first author
    other.author.set(book.author.get);
    // Then taggedBooksWithTitle needs the second book's tags before it can run
    expect(isLoaded(book, hint)).toBe(false);
  });

  it("refreshes taggedBooksWithTitle when a forced populate reloads the author's books", async () => {
    // Given an author who cached an empty list of matching books
    await insertAuthor({ first_name: "Ann" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1", "taggedBooksWithTitle");
    author.taggedBooksWithTitle.call("Programming", "Featured");
    // And a direct database insert adds a matching book without notifying the entity manager
    await insertBook({ author_id: 1, title: "Programming" });
    await insertTag({ name: "Featured" });
    await insertBookToTag({ book_id: 1, tag_id: 1 });
    // When Joist reloads the dependencies of taggedBooksWithTitle
    await em.populate(author, { hint: "taggedBooksWithTitle", forceReload: true });
    // Then taggedBooksWithTitle includes the new book
    expect(author.taggedBooksWithTitle.call("Programming", "Featured")).toMatchEntity([{ title: "Programming" }]);
  });

  it("invalidates an application cache through another method's primitive dependencies before flush", async () => {
    // Given a persisted author with cached results
    const em = newEntityManager();
    const author = newAuthor(em);
    const book = newBook(em, { author, title: "Original" });
    await em.flush();
    await author.taggedBooksWithTitle.load("first", "Featured");
    await author.taggedBooksWithTitle.load("second", "Featured");
    // When a title declared by booksWithTitle changes
    book.title = "Revised";
    // Then taggedBooksWithTitle's application cache is already empty
    expect(author.transientFields.taggedBooks.size).toBe(0);
  });

  it("invalidates an application cache when book membership changes before flush", async () => {
    // Given an author with cached results and a book owned by another author
    const em = newEntityManager();
    const author = newAuthor(em);
    const book = newBook(em, { author: newAuthor(em) });
    await em.flush();
    await author.taggedBooksWithTitle.load("first", "Featured");
    // When the book moves to this author
    book.author.set(author);
    // Then the method's application cache is already empty
    expect(author.transientFields.taggedBooks.size).toBe(0);
  });

  it("invalidates an application cache for m2m membership before flush", async () => {
    // Given an author's book and an existing tag
    const em = newEntityManager();
    const author = newAuthor(em);
    const book = newBook(em, { author });
    const tag = newTag(em, { name: "Featured" });
    await em.flush();
    await author.taggedBooksWithTitle.load("first", "Featured");
    // When the book gains a tag
    book.tags.add(tag);
    // Then the method's application cache is already empty
    expect(author.transientFields.taggedBooks.size).toBe(0);
    // When the application rebuilds its cache and the tag is removed
    await author.taggedBooksWithTitle.load("first", "Featured");
    book.tags.remove(tag);
    // Then the new registration is invalidated too
    expect(author.transientFields.taggedBooks.size).toBe(0);
  });

  it("preserves cached results for unrelated fields and entity types", async () => {
    // Given an author with cached results
    const em = newEntityManager();
    const author = newAuthor(em);
    // And a publisher outside the declared dependencies
    const publisher = newPublisher(em);
    await em.flush();
    await author.taggedBooksWithTitle.load("first", "Featured");
    await author.taggedBooksWithTitle.load("second", "Featured");
    // When unrelated fields change
    author.firstName = "Changed";
    publisher.name = "Changed";
    // Then all cached results survive
    expect([...author.transientFields.taggedBooks.keys()]).toEqual([
      JSON.stringify(["first", "Featured"]),
      JSON.stringify(["second", "Featured"]),
    ]);
  });
});
