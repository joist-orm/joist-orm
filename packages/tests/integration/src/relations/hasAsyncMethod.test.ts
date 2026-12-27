import { convertToLoadHint, getMetadata, isLoaded } from "joist-orm";
import { Author, Book, Publisher, newAuthor, newBook, newPublisher, newTag } from "src/entities";
import { insertAuthor, insertBook, insertBookToTag, insertPublisher, insertTag } from "src/entities/inserts";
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

  it("clears other caches before rethrowing an onInvalidate error during hydration", async () => {
    // Given Ann with a book and Bob, both with cached lists of matching books
    await insertAuthor({ first_name: "Ann" });
    await insertAuthor({ first_name: "Bob" });
    await insertBook({ author_id: 1, title: "Programming" });
    const em = newEntityManager();
    const ann = await em.load(Author, "a:1", "taggedBooksWithTitle");
    const bob = await em.load(Author, "a:2", "taggedBooksWithTitle");
    ann.taggedBooksWithTitle.call("Programming", "Featured");
    bob.taggedBooksWithTitle.call("Programming", "Featured");
    // And the application fails to clear Ann's results
    jest.spyOn(ann.transientFields.taggedBooks, "clear").mockImplementationOnce(() => {
      throw new Error("Failed to clear Ann's results");
    });
    // When Joist replaces Ann's book row with fresh data
    const rows = [{ id: 1, author_id: 1, title: "Updated" }];
    // Then Joist reports the failure after clearing Bob's results
    expect(() => em.hydrate(Book, rows, { overwriteExisting: true })).toThrow("Failed to clear Ann's results");
    // When Joist overwrites a `Book` row, it invalidates every cache watching `Book`'s stored fields,
    // including both Ann's and Bob's `taggedBooksWithTitle`. Even after Ann's callback throws, Joist
    // finishes resetting Bob's cache before rethrowing.
    expect(bob.transientFields.taggedBooks.size).toBe(0);
  });

  it("preserves cached results when hydrating an unwatched entity row", async () => {
    // Given an author with a cached list of matching books
    await insertAuthor({ first_name: "Ann" });
    const em = newEntityManager();
    const ann = await em.load(Author, "a:1", "taggedBooksWithTitle");
    ann.taggedBooksWithTitle.call("Programming", "Featured");
    // When Joist overwrites Ann's row even though `taggedBooksWithTitle` does not watch `Author` fields
    em.hydrate(Author, [{ id: 1, first_name: "Anne" }], { overwriteExisting: true });
    // Then the cached results stay intact
    expect(ann.transientFields.taggedBooks.size).toBe(1);
  });

  it("preserves cached results when importing an unrelated entity", async () => {
    // Given an author with a cached list of matching books and a publisher in another entity manager
    await insertAuthor({ first_name: "Ann" });
    await insertPublisher({ name: "p1" });
    const em = newEntityManager();
    const ann = await em.load(Author, "a:1", "taggedBooksWithTitle");
    ann.taggedBooksWithTitle.call("Programming", "Featured");
    const sourcePublisher = await newEntityManager().load(Publisher, "p:1");
    // When we import the unrelated publisher
    em.importEntity(sourcePublisher);
    // Then the cached results stay intact
    expect(ann.transientFields.taggedBooks.size).toBe(1);
  });

  it("runs onInvalidate once after importEntity finishes installing imported books", async () => {
    // Given an author with an empty cached list of matching books
    await insertAuthor({ first_name: "Ann" });
    const em = newEntityManager();
    const ann = await em.load(Author, "a:1", ["taggedBooksWithTitle", "books"]);
    ann.taggedBooksWithTitle.call("Programming", "Featured");
    // And another entity manager loads two newly inserted books for Ann
    await insertBook({ author_id: 1, title: "Programming" });
    await insertBook({ author_id: 1, title: "Architecture" });
    const sourceAnn = await newEntityManager().load(Author, "a:1", "books");
    // And onInvalidate records how many books it sees when called
    const countsInCallback: number[] = [];
    jest.spyOn(ann.transientFields.taggedBooks, "clear").mockImplementation(() => {
      countsInCallback.push(ann.books.get.length);
    });
    // When we import Ann's books into the original entity manager
    em.importEntity(sourceAnn, "books");
    // Then onInvalidate runs once after both books are installed
    expect(countsInCallback).toEqual([2]);
  });

  it("clears other caches before rethrowing an onInvalidate error during a field update", async () => {
    // Given two authors with cached lists of matching books
    await insertAuthor({ first_name: "Ann" });
    await insertAuthor({ first_name: "Bob" });
    await insertBook({ author_id: 1, title: "Programming" });
    const em = newEntityManager();
    const ann = await em.load(Author, "a:1", ["taggedBooksWithTitle", "books"]);
    const bob = await em.load(Author, "a:2", "taggedBooksWithTitle");
    ann.taggedBooksWithTitle.call("Programming", "Featured");
    bob.taggedBooksWithTitle.call("Programming", "Featured");
    // And the application fails to clear Ann's results
    jest.spyOn(ann.transientFields.taggedBooks, "clear").mockImplementationOnce(() => {
      throw new Error("Failed to clear Ann's results");
    });
    // When a watched book field changes
    const book = ann.books.get[0];
    // Then Joist reports the failure after clearing Bob's results
    expect(() => {
      book.title = "Updated";
    }).toThrow("Failed to clear Ann's results");
    // `CacheManager` resets every registered `Author.taggedBooksWithTitle` when `Book.title` changes,
    // so Joist still clears Bob's results even after Ann's callback throws.
    expect(bob.transientFields.taggedBooks.size).toBe(0);
  });

  it("clears collection caches before running onInvalidate during a field update", async () => {
    // Given an author with a book and a cached list of matching books
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ author_id: 1, title: "Programming" });
    const em = newEntityManager();
    const ann = await em.load(Author, "a:1", ["taggedBooksWithTitle", "books"]);
    ann.taggedBooksWithTitle.call("Programming", "Featured");
    // And the author's books collection has cached its visible members
    expect(ann.books.get).toHaveLength(1);
    // And onInvalidate reads the author's books collection
    let visibleBooksInCallback: number | undefined;
    jest.spyOn(ann.transientFields.taggedBooks, "clear").mockImplementationOnce(() => {
      visibleBooksInCallback = ann.books.get.length;
    });
    // When we soft-delete the author's book
    ann.books.get[0].deletedAt = new Date();
    // Then onInvalidate sees the updated books collection without the soft-deleted book
    expect(visibleBooksInCallback).toBe(0);
  });

  it("calls onInvalidate once when a forced reload refreshes a method and its dependencies", async () => {
    // Given an author with a cached list of matching books
    await insertAuthor({ first_name: "Ann" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1", "taggedBooksWithTitle");
    author.taggedBooksWithTitle.call("Programming", "Featured");
    const clear = jest.spyOn(author.transientFields.taggedBooks, "clear");
    // When Joist reloads the method and its underlying collection
    await em.populate(author, { hint: "taggedBooksWithTitle", forceReload: true });
    // Then the application's invalidation callback clears the results once
    expect(clear).toHaveBeenCalledTimes(1);
  });

  it.each(["refresh", "forceReload"])(
    "%s invalidates cached method results when a collection dependency changes",
    async (operation) => {
      // Given an author who has cached an empty list of matching books
      await insertAuthor({ first_name: "Ann" });
      const em = newEntityManager();
      const author = await em.load(Author, "a:1", "taggedBooksWithTitle");
      author.taggedBooksWithTitle.call("Programming", "Featured");
      // And another transaction adds a matching book
      await insertBook({ author_id: 1, title: "Programming" });
      await insertTag({ name: "Featured" });
      await insertBookToTag({ book_id: 1, tag_id: 1 });
      // When Joist reloads the books without loading the new book's tags
      if (operation === "refresh") await em.refresh(author);
      else await em.populate(author, { hint: "books", forceReload: true });
      const books = await author.taggedBooksWithTitle.load("Programming", "Featured");
      // Then the method loads the new book's tags and finds the match
      expect(books).toMatchEntity([{ title: "Programming" }]);
    },
  );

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

  it("preserves cached results when force-reloading an unrelated collection", async () => {
    // Given an author with cached tagged books and loaded comments
    await insertAuthor({ first_name: "Ann" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1", ["taggedBooksWithTitle", "comments"]);
    author.taggedBooksWithTitle.call("Programming", "Featured");
    // When Joist force-reloads the author's comments, outside `taggedBooksWithTitle`'s reactive hint
    await em.populate(author, { hint: "comments", forceReload: true });
    // Then the cached results stay intact
    expect(author.transientFields.taggedBooks.size).toBe(1);
  });

  it("invalidates cached results when force-reloading a watched m2m collection", async () => {
    // Given an author with an untagged book and an empty cached result
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ author_id: 1, title: "Programming" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1", ["taggedBooksWithTitle", "books"]);
    author.taggedBooksWithTitle.call("Programming", "Featured");
    // And another transaction adds the Featured tag to the book
    await insertTag({ name: "Featured" });
    await insertBookToTag({ book_id: 1, tag_id: 1 });
    // When Joist force-reloads the book's tags
    await em.populate(author.books.get[0], { hint: "tags", forceReload: true });
    // Then `taggedBooksWithTitle` clears its cache and returns the newly tagged book
    expect(author.transientFields.taggedBooks.size).toBe(0);
    expect(await author.taggedBooksWithTitle.load("Programming", "Featured")).toMatchEntity([{ title: "Programming" }]);
  });

  it("invalidates an application cache when Joist assigns ids", async () => {
    // Given the application has cached the ids of an author's books, and their one book has no id yet
    const em = newEntityManager();
    const author = newAuthor(em);
    const book = newBook(em, { author });
    expect(await author.cachedIdsOfBooks.load()).toEqual([undefined]);
    // When Joist assigns ids without flushing
    await em.assignNewIds();
    // Then the ids include the book's new id
    expect(await author.cachedIdsOfBooks.load()).toEqual([book.id]);
  });

  it("invalidates an application cache when flush assigns ids", async () => {
    // Given an existing author has a new book
    await insertAuthor({ first_name: "Ann" });
    const em = newEntityManager();
    const author = await em.load(Author, "1", "books");
    const book = newBook(em, { author });
    // And the application has cached the ids of the author's books
    expect(await author.cachedIdsOfBooks.load()).toEqual([undefined]);
    // When Joist saves the book
    await em.flush();
    // Then the ids include the book's new id
    expect(await author.cachedIdsOfBooks.load()).toEqual([book.id]);
  });

  it("can be called after we load its dependencies directly", async () => {
    // Given an author whose books aren't loaded
    await insertAuthor({ first_name: "a1" });
    await insertBook({ author_id: 1, title: "b1" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    // And we already checked that we can't call a method that reads the books
    expect(isLoaded(author, "cachedIdsOfBooks")).toBe(false);
    // When we load the books without loading the method
    await author.books.load();
    // Then we can call the method
    if (!isLoaded(author, "cachedIdsOfBooks")) throw new Error("cachedIdsOfBooks was not loaded");
    expect(author.cachedIdsOfBooks.call()).toEqual(["b:1"]);
  });

  it("reads a ReactiveField's stored value until em.flush recalculates it", async () => {
    // Given an author with a stored number of books, whose books haven't loaded
    await insertAuthor({ first_name: "a1", number_of_books: 1 });
    await insertBook({ author_id: 1, title: "b1" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    // When the author gains a second book
    newBook(em, { author });
    // Then a reactive async method can still read the stored number
    expect(await author.numberOfBooksPlus.load(10)).toBe(11);
    // And after we flush, it reads the new number
    await em.flush();
    expect(await author.numberOfBooksPlus.load(10)).toBe(12);
  });
});
