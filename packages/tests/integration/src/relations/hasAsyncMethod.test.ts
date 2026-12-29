import { assertLoaded, convertToLoadHint, getMetadata, isLoaded } from "joist-orm";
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

  it("invalidates cached results lazily on the next call when hydrating a watched entity row", async () => {
    // Given Ann with a book and a cached list of matching books
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ author_id: 1, title: "Programming" });
    await insertTag({ name: "Featured" });
    await insertBookToTag({ book_id: 1, tag_id: 1 });
    const em = newEntityManager();
    const ann = await em.load(Author, "a:1", "taggedBooksWithTitle");
    const clear = jest.spyOn(ann.transientFields.taggedBooks, "clear");
    expect(ann.taggedBooksWithTitle.call("Programming", "Featured")).toMatchEntity([{ title: "Programming" }]);
    // Then the initial call does not trigger onInvalidate
    expect(clear).toHaveBeenCalledTimes(0);
    // When Joist replaces Ann's book row with fresh data
    em.hydrate(Book, [{ id: 1, author_id: 1, title: "Updated" }], { overwriteExisting: true });
    // Then onInvalidate has not run yet
    expect(clear).toHaveBeenCalledTimes(0);
    // When we call taggedBooksWithTitle again
    expect(ann.taggedBooksWithTitle.call("Updated", "Featured")).toMatchEntity([{ title: "Updated" }]);
    // Then onInvalidate ran once before recomputing, and does not run again on a repeated call
    expect(clear).toHaveBeenCalledTimes(1);
    expect(ann.taggedBooksWithTitle.call("Updated", "Featured")).toMatchEntity([{ title: "Updated" }]);
    expect(clear).toHaveBeenCalledTimes(1);
  });

  it("preserves cached results when hydrating an unwatched entity row", async () => {
    // Given an author with a cached list of matching books
    await insertAuthor({ first_name: "Ann" });
    const em = newEntityManager();
    const ann = await em.load(Author, "a:1", "taggedBooksWithTitle");
    ann.taggedBooksWithTitle.call("Programming", "Featured");
    const clear = jest.spyOn(ann.transientFields.taggedBooks, "clear");
    // When Joist overwrites Ann's row even though `taggedBooksWithTitle` does not watch `Author` fields
    em.hydrate(Author, [{ id: 1, first_name: "Anne" }], { overwriteExisting: true });
    ann.taggedBooksWithTitle.call("Programming", "Featured");
    // Then the cached results stay intact without running onInvalidate
    expect(clear).toHaveBeenCalledTimes(0);
    expect(ann.transientFields.taggedBooks.size).toBe(1);
  });

  it("preserves cached results when importing an unrelated entity", async () => {
    // Given an author with a cached list of matching books and a publisher in another entity manager
    await insertAuthor({ first_name: "Ann" });
    await insertPublisher({ name: "p1" });
    const em = newEntityManager();
    const ann = await em.load(Author, "a:1", "taggedBooksWithTitle");
    ann.taggedBooksWithTitle.call("Programming", "Featured");
    const clear = jest.spyOn(ann.transientFields.taggedBooks, "clear");
    const sourcePublisher = await newEntityManager().load(Publisher, "p:1");
    // When we import the unrelated publisher and call the method again
    em.importEntity(sourcePublisher);
    ann.taggedBooksWithTitle.call("Programming", "Featured");
    // Then the cached results stay intact without running onInvalidate
    expect(clear).toHaveBeenCalledTimes(0);
    expect(ann.transientFields.taggedBooks.size).toBe(1);
  });

  it("runs onInvalidate once on the next load after importEntity installs imported books", async () => {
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
    // Then onInvalidate has not run mid-import
    expect(countsInCallback).toEqual([]);
    // When we next load taggedBooksWithTitle
    await ann.taggedBooksWithTitle.load("Programming", "Featured");
    // Then onInvalidate runs once and sees both imported books
    expect(countsInCallback).toEqual([2]);
  });

  it("runs onInvalidate on the next call after a book is soft-deleted and sees the updated collection", async () => {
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
    // When we soft-delete the author's book and then call the method again
    ann.books.get[0].deletedAt = new Date();
    expect(visibleBooksInCallback).toBeUndefined();
    ann.taggedBooksWithTitle.call("Programming", "Featured");
    // Then onInvalidate ran on the next call and saw the updated books collection without the soft-deleted book
    expect(visibleBooksInCallback).toBe(0);
  });

  it("calls onInvalidate once on the next call after a forced reload refreshes a method and its dependencies", async () => {
    // Given an author with a cached list of matching books
    await insertAuthor({ first_name: "Ann" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1", "taggedBooksWithTitle");
    author.taggedBooksWithTitle.call("Programming", "Featured");
    const clear = jest.spyOn(author.transientFields.taggedBooks, "clear");
    // When Joist reloads the method and its underlying collection
    await em.populate(author, { hint: "taggedBooksWithTitle", forceReload: true });
    // Then onInvalidate has not run yet
    expect(clear).toHaveBeenCalledTimes(0);
    // When we call the method twice after the forced reload
    author.taggedBooksWithTitle.call("Programming", "Featured");
    author.taggedBooksWithTitle.call("Programming", "Featured");
    // Then the application's invalidation callback cleared the results once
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

  it("invalidates an application cache on the next call after primitive dependencies change before flush", async () => {
    // Given a persisted author with cached results
    const em = newEntityManager();
    const author = newAuthor(em);
    const tag = newTag(em, { name: "Featured" });
    const book = newBook(em, { author, title: "Original", tags: [tag] });
    await em.flush();
    await author.taggedBooksWithTitle.load("Original", "Featured");
    await author.taggedBooksWithTitle.load("Revised", "Featured");
    const clear = jest.spyOn(author.transientFields.taggedBooks, "clear");
    // When a title declared by booksWithTitle changes twice before the next call
    book.title = "Intermediate";
    book.title = "Revised";
    // Then onInvalidate has not run yet
    expect(clear).toHaveBeenCalledTimes(0);
    // When we call taggedBooksWithTitle again
    const books = author.taggedBooksWithTitle.call("Revised", "Featured");
    // Then onInvalidate ran once, clearing stale entries, and returns the updated match
    expect(clear).toHaveBeenCalledTimes(1);
    expect(books).toMatchEntity([book]);
    expect([...author.transientFields.taggedBooks.keys()]).toEqual([JSON.stringify(["Revised", "Featured"])]);
  });

  it("invalidates an application cache on the next call when book membership changes before flush", async () => {
    // Given an author with cached results and a book owned by another author
    const em = newEntityManager();
    const author = newAuthor(em);
    const tag = newTag(em, { name: "Featured" });
    const book = newBook(em, { author: newAuthor(em), title: "Moved", tags: [tag] });
    await em.flush();
    expect(await author.taggedBooksWithTitle.load("Moved", "Featured")).toEqual([]);
    const clear = jest.spyOn(author.transientFields.taggedBooks, "clear");
    // When the book moves to this author and we call the method again
    book.author.set(author);
    expect(clear).toHaveBeenCalledTimes(0);
    const books = await author.taggedBooksWithTitle.load("Moved", "Featured");
    // Then onInvalidate cleared the stale entry and the method returns the moved book
    expect(clear).toHaveBeenCalledTimes(1);
    expect(books).toMatchEntity([book]);
  });

  it("invalidates an application cache on the next call for m2m membership before flush", async () => {
    // Given an author's book and an existing tag
    const em = newEntityManager();
    const author = newAuthor(em);
    const book = newBook(em, { author, title: "Tagged" });
    const tag = newTag(em, { name: "Featured" });
    await em.flush();
    expect(await author.taggedBooksWithTitle.load("Tagged", "Featured")).toEqual([]);
    const clear = jest.spyOn(author.transientFields.taggedBooks, "clear");
    // When the book gains a tag and we call the method again
    book.tags.add(tag);
    expect(clear).toHaveBeenCalledTimes(0);
    expect(await author.taggedBooksWithTitle.load("Tagged", "Featured")).toMatchEntity([book]);
    // Then onInvalidate ran once and the method returns the tagged book
    expect(clear).toHaveBeenCalledTimes(1);
    // When the tag is removed and we call the method again
    book.tags.remove(tag);
    expect(clear).toHaveBeenCalledTimes(1);
    expect(await author.taggedBooksWithTitle.load("Tagged", "Featured")).toEqual([]);
    // Then onInvalidate ran again and the method drops the untagged book
    expect(clear).toHaveBeenCalledTimes(2);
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
    const clear = jest.spyOn(author.transientFields.taggedBooks, "clear");
    // When unrelated fields change and we call the method again
    author.firstName = "Changed";
    publisher.name = "Changed";
    author.taggedBooksWithTitle.call("first", "Featured");
    // Then all cached results survive without running onInvalidate
    expect(clear).toHaveBeenCalledTimes(0);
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
    const clear = jest.spyOn(author.transientFields.taggedBooks, "clear");
    // When Joist force-reloads the author's comments, outside `taggedBooksWithTitle`'s reactive hint
    await em.populate(author, { hint: "comments", forceReload: true });
    author.taggedBooksWithTitle.call("Programming", "Featured");
    // Then the cached results stay intact without running onInvalidate
    expect(clear).toHaveBeenCalledTimes(0);
    expect(author.transientFields.taggedBooks.size).toBe(1);
  });

  it("invalidates cached results on the next load when force-reloading a watched m2m collection", async () => {
    // Given an author with an untagged book and an empty cached result
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ author_id: 1, title: "Programming" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1", ["taggedBooksWithTitle", "books"]);
    author.taggedBooksWithTitle.call("Programming", "Featured");
    const clear = jest.spyOn(author.transientFields.taggedBooks, "clear");
    // And another transaction adds the Featured tag to the book
    await insertTag({ name: "Featured" });
    await insertBookToTag({ book_id: 1, tag_id: 1 });
    // When Joist force-reloads the book's tags
    await em.populate(author.books.get[0], { hint: "tags", forceReload: true });
    // Then `taggedBooksWithTitle` clears its cache lazily on the next load and returns the newly tagged book
    expect(clear).toHaveBeenCalledTimes(0);
    expect(await author.taggedBooksWithTitle.load("Programming", "Featured")).toMatchEntity([{ title: "Programming" }]);
    expect(clear).toHaveBeenCalledTimes(1);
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

  it("reports itself as loaded once we load its dependencies directly", async () => {
    // Given an author whose books aren't loaded
    await insertAuthor({ first_name: "a1" });
    await insertBook({ author_id: 1, title: "b1" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    // And we already checked that the reactive async method isn't loaded
    expect(isLoaded(author, "cachedIdsOfBooks")).toBe(false);
    // When we load the books directly
    await author.books.load();
    // Then the method is loaded and returns the book ids
    assertLoaded(author, "cachedIdsOfBooks");
    expect(author.cachedIdsOfBooks.call()).toEqual(["b:1"]);
  });

  it("re-checks a reactive async method without onInvalidate only when a watched field changes", async () => {
    // Given an author whose booksWithTitle method has cached that its dependencies are loaded
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ author_id: 1, title: "Programming" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1", "booksWithTitle");
    const book = await em.load(Book, "b:1");
    const checkBooksLoaded = jest.spyOn(author.books, "isLoaded", "get");
    expect(author.booksWithTitle.isLoaded).toBe(true);
    expect(checkBooksLoaded).toHaveBeenCalledTimes(1);
    // When an unrelated author field changes
    author.firstName = "Annie";
    // Then booksWithTitle keeps its cached loaded state without re-checking its books
    expect(author.booksWithTitle.isLoaded).toBe(true);
    expect(checkBooksLoaded).toHaveBeenCalledTimes(1);
    // When a watched book title changes
    book.title = "Updated";
    // Then booksWithTitle re-checks its dependencies and returns the updated match
    expect(author.booksWithTitle.isLoaded).toBe(true);
    expect(checkBooksLoaded).toHaveBeenCalledTimes(2);
    expect(author.booksWithTitle.call("Updated")).toMatchEntity([{ title: "Updated" }]);
  });
});
