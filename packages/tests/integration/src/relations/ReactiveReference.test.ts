import { getEmInternalApi } from "joist-core";
import {
  ReactionLogger,
  assertLoaded,
  ensureLoaded,
  isLoaded,
  maybePopulateThen,
  setReactionLogging,
  withLoaded,
} from "joist-orm";
import { stripAnsi } from "joist-utils";
import { Author, Book, BookReview, Publisher, newAuthor, newBook, newPublisher, newSmallPublisher } from "src/entities";
import { insertAuthor, insertBook, insertBookReview, insertPublisher, select, update } from "src/entities/inserts";
import { newEntityManager, queries, resetQueryCount } from "src/testEm";

let reactionOutput: string[] = [];

describe("ReactiveReference", () => {
  it("can be accessed if implicitly loaded", async () => {
    const em = newEntityManager();
    // Given a new author, with at least 1 book
    const a = newAuthor(em, { books: [{}] });
    const [b1] = a.books.get;
    // And we've not explicitly asked for `favoriteBook` to be loaded
    // Then we can access it anyway, because it realizes the load hint is in-memory
    expect(a.favoriteBook.get).toMatchEntity(b1);
  });

  it("is loaded and readable through withLoaded after a mutation when its dependencies are loaded", async () => {
    // Given an author whose stored favorite book isn't loaded
    await insertAuthor({ first_name: "a1" });
    await insertBook({ author_id: 1, title: "b1" });
    await insertBookReview({ book_id: 1, rating: 3 });
    await insertBook({ author_id: 1, title: "b2" });
    await insertBookReview({ book_id: 2, rating: 4 });
    await update("authors", { id: 1, favorite_book_id: 2 });
    const em = newEntityManager();
    // And we load the author's books and reviews (the dependencies of `favoriteBook`)
    const author = await em.load(Author, "a:1", { books: "reviews" });
    // When we raise the first book's review rating
    author.books.get[0].reviews.get[0].rating = 5;
    // Then `favoriteBook` reports itself as loaded and returns the new favorite through `withLoaded` and `ensureLoaded`
    expect(author.favoriteBook.isLoaded).toBe(true);
    expect(isLoaded(author, "favoriteBook")).toBe(true);
    assertLoaded(author, "favoriteBook");
    expect(withLoaded(author).favoriteBook).toMatchEntity({ title: "b1" });
    expect(ensureLoaded(author, "favoriteBook").favoriteBook.get).toMatchEntity({ title: "b1" });
  });

  it("reuses its stored entity from memory before any mutation when its dependencies are loaded", async () => {
    // Given an author whose stored favorite book isn't populated, while its books and reviews are loaded
    await insertAuthor({ first_name: "a1" });
    await insertBook({ author_id: 1, title: "b1" });
    await insertBookReview({ book_id: 1, rating: 5 });
    await insertBook({ author_id: 1, title: "b2" });
    await insertBookReview({ book_id: 2, rating: 3 });
    await update("authors", { id: 1, favorite_book_id: 2 });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1", { books: "reviews" });
    // When we read `favoriteBook` without changing any fields
    expect(author.favoriteBook.isLoaded).toBe(true);
    assertLoaded(author, "favoriteBook");
    const favorite = withLoaded(author).favoriteBook;
    // Then Joist returns the stored entity from memory without running the calculation or dirtying the author
    expect(favorite).toMatchEntity({ title: "b2" });
    expect(author.transientFields.favoriteBookCalcInvoked).toBe(0);
    expect(author.isDirtyEntity).toBe(false);
  });

  it("recalculates a stale reference once we load the missing data", async () => {
    // Given an author with a stored favorite book, whose books aren't loaded
    await insertAuthor({ first_name: "a1" });
    await insertBook({ author_id: 1, title: "b1" });
    await insertBookReview({ book_id: 1, rating: 3 });
    await update("authors", { id: 1, favorite_book_id: 1 });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1", "favoriteBook");
    // And the author gains a higher-rated book
    newBook(em, { author, title: "b2", reviews: [{ rating: 5 }] });
    // And we read the stored favorite, because we can't compare the ratings until the books load
    expect(author.favoriteBook.get).toMatchEntity({ title: "b1" });
    // When we load the author's books and reviews
    await author.populate({ books: "reviews" });
    // Then we get the better book
    expect(author.favoriteBook.get).toMatchEntity({ title: "b2" });
  });

  it("recalculates a stale reference once we load missing data, even if em.populate ran after a mutation", async () => {
    // Given an author with a stored favorite book, whose favorite book and books aren't loaded
    await insertAuthor({ first_name: "a1" });
    await insertBook({ author_id: 1, title: "b1" });
    await insertBookReview({ book_id: 1, rating: 3 });
    await update("authors", { id: 1, favorite_book_id: 1 });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    // And the author gains a higher-rated book before we populate the stored favorite
    newBook(em, { author, title: "b2", reviews: [{ rating: 5 }] });
    const loaded = await em.populate(author, "favoriteBook");
    expect(loaded.favoriteBook.get).toMatchEntity({ title: "b1" });
    // When we load the author's books and reviews
    await author.populate({ books: "reviews" });
    // Then we get the better book
    expect(loaded.favoriteBook.get).toMatchEntity({ title: "b2" });
  });

  it("stays loaded during a pending mutation and after a no-op flush", async () => {
    // Given an author whose stored favorite book is loaded while their books aren't loaded, and a second author
    await insertAuthor({ first_name: "a1" });
    await insertAuthor({ id: 2, first_name: "a2" });
    await insertBook({ author_id: 1, title: "b1" });
    await update("authors", { id: 1, favorite_book_id: 1 });
    const em = newEntityManager();
    const a1 = await em.load(Author, "a:1", "favoriteBook");
    const a2 = await em.load(Author, "a:2");
    // When a2 gains and immediately deletes a book, marking Author.favoriteBook dirty without recalculating a1 on flush
    const tempBook = newBook(em, { author: a2, title: "temp" });
    em.delete(tempBook);
    // Then a1's favorite book stays loaded and readable via withLoaded and ensureLoaded
    expect(a1.favoriteBook.isLoaded).toBe(true);
    expect(withLoaded(a1).favoriteBook).toMatchEntity({ title: "b1" });
    expect(ensureLoaded(a1, "favoriteBook").favoriteBook.get).toMatchEntity({ title: "b1" });
    // When we flush with no database writes
    await em.flush();
    // Then a1's favorite book still reports itself as loaded and returns the stored book without crashing
    expect(a1.favoriteBook.isLoaded).toBe(true);
    expect(a1.favoriteBook.get).toMatchEntity({ title: "b1" });
  });

  it("stays unloaded after a no-op flush when the reference was never loaded", async () => {
    // Given an author whose favorite book and books aren't loaded, and a second author
    await insertAuthor({ first_name: "a1" });
    await insertAuthor({ id: 2, first_name: "a2" });
    await insertBook({ author_id: 1, title: "b1" });
    await update("authors", { id: 1, favorite_book_id: 1 });
    const em = newEntityManager();
    const a1 = await em.load(Author, "a:1");
    const a2 = await em.load(Author, "a:2");
    // And a2 gains and immediately deletes a book, then we check a1's unloaded favoriteBook
    const tempBook = newBook(em, { author: a2, title: "temp" });
    em.delete(tempBook);
    expect(a1.favoriteBook.isLoaded).toBe(false);
    // When we flush with no database writes
    await em.flush();
    // Then a1's never-loaded reference still reports itself as unloaded
    expect(a1.favoriteBook.isLoaded).toBe(false);
  });

  it("stays loaded after em.populate and em.flush when dependencies were already in memory during a mutation", async () => {
    // Given an author with loaded books and reviews and an unloaded favoriteBook, and a second author
    await insertAuthor({ id: 1, first_name: "a1" });
    await insertAuthor({ id: 2, first_name: "a2" });
    await insertBook({ author_id: 1, title: "b1" });
    await insertBookReview({ book_id: 1, rating: 3 });
    await update("authors", { id: 1, favorite_book_id: 1 });
    const em = newEntityManager();
    const a1 = await em.load(Author, "a:1", { books: "reviews" });
    const a2 = await em.load(Author, "a:2");
    // And a2 gains a book, marking Author.favoriteBook dirty
    newBook(em, { author: a2 });
    // When we populate a1's favoriteBook and flush without reading `.get` first
    const loaded = await em.populate(a1, "favoriteBook");
    await em.flush();
    // Then a1's favoriteBook stays loaded and returns b1
    expect(loaded.favoriteBook.isLoaded).toBe(true);
    expect(loaded.favoriteBook.get).toMatchEntity({ title: "b1" });
  });

  it("recalculates after forceReload brings in a better book while its dependencies stay loaded", async () => {
    // Given an author whose favoriteBook was recalculated from loaded books and reviews, and a second author
    await insertAuthor({ id: 1, first_name: "a1" });
    await insertAuthor({ id: 2, first_name: "a2" });
    await insertBook({ id: 1, author_id: 1, title: "b1" });
    await insertBookReview({ book_id: 1, rating: 3 });
    await update("authors", { id: 1, favorite_book_id: 1 });
    const em = newEntityManager();
    const a1 = await em.load(Author, "a:1", { favoriteBook: {}, books: "reviews" });
    const a2 = await em.load(Author, "a:2");
    newBook(em, { author: a2 });
    assertLoaded(a1, "favoriteBook");
    expect(a1.favoriteBook.get).toMatchEntity({ title: "b1" });
    await em.flush();
    // And a higher-rated book is inserted into the database out-of-band
    await insertBook({ id: 3, author_id: 1, title: "b2" });
    await insertBookReview({ book_id: 3, rating: 5 });
    // When we forceReload a1's books and reviews
    await a1.populate({ hint: { books: "reviews" }, forceReload: true });
    // Then a1's favoriteBook recalculates to b2
    expect(a1.favoriteBook.get).toMatchEntity({ title: "b2" });
  });

  it("resets a hasProperty that read a stale reference once we load the missing data", async () => {
    // Given an author with a stored favoriteBook whose books aren't loaded
    await insertAuthor({ first_name: "a1" });
    await insertBook({ author_id: 1, title: "b1" });
    await insertBookReview({ book_id: 1, rating: 3 });
    await update("authors", { id: 1, favorite_book_id: 1 });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1", "favoriteBookTitle");
    // And the author gains a higher-rated book while books are unloaded
    newBook(em, { author, title: "b2", reviews: [{ rating: 5 }] });
    // And we read a hasProperty that caches the stale favoriteBook title
    expect(author.favoriteBookTitle.get).toBe("b1");
    // When we load the books and reviews needed to recalculate favoriteBook
    await author.populate({ books: "reviews" });
    // Then the hasProperty resets and returns the new favoriteBook title
    expect(author.favoriteBookTitle.get).toBe("b2");
  });

  it("stays loaded for withLoaded and ensureLoaded when we populate it after a mutation", async () => {
    // Given an author with a stored favorite book
    await insertAuthor({ first_name: "a1" });
    await insertBook({ author_id: 1, title: "b1" });
    await update("authors", { id: 1, favorite_book_id: 1 });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    // And the author gains a second book, which might change the favorite
    newBook(em, { author });
    // When we populate the favorite book
    const { favoriteBook } = await withLoaded(author.populate("favoriteBook"));
    // Then it reports itself as loaded and we can read the stored favorite
    expect(author.favoriteBook.isLoaded).toBe(true);
    expect(isLoaded(author, "favoriteBook")).toBe(true);
    expect(favoriteBook).toMatchEntity({ title: "b1" });
    expect(ensureLoaded(author, "favoriteBook").favoriteBook.get).toMatchEntity({ title: "b1" });
    // And maybePopulateThen runs synchronously with no extra queries
    resetQueryCount();
    const syncTitle = maybePopulateThen(author, "favoriteBook", (a) => a.favoriteBook.get?.title);
    expect(syncTitle).toBe("b1");
    expect(queries.length).toBe(0);
  });

  it("lets a downstream reactive field recalculate after a no-op flush clears a pending mutation", async () => {
    // Given a publisher with an author whose stored favoriteBook is loaded (not their books), and a second author
    await insertPublisher({ name: "p1" });
    await insertAuthor({ id: 1, first_name: "a1", publisher_id: 1 });
    await insertAuthor({ id: 2, first_name: "a2" });
    await insertBook({ author_id: 1, title: "b1" });
    await update("authors", { id: 1, favorite_book_id: 1 });
    await update("publishers", { id: 1, titles_of_favorite_books: "stored" });
    const em = newEntityManager();
    const publisher = await em.load(Publisher, "p:1", { authors: "favoriteBook" });
    const a2 = await em.load(Author, "a:2");
    // And a2 gains and deletes a book, so the publisher's field won't recalculate from the stale favoriteBook
    const tempBook = newBook(em, { author: a2, title: "temp" });
    em.delete(tempBook);
    expect(publisher.titlesOfFavoriteBooks.get).toBe("stored");
    // When we flush with no database writes and then rename a1's favorite book
    await em.flush();
    publisher.authors.get[0].favoriteBook.get!.title = "b1-renamed";
    // Then the downstream reactive field sees a1's favoriteBook as fresh again and recalculates
    expect(publisher.titlesOfFavoriteBooks.get).toBe("b1-renamed");
  });

  it("reports the initial value as changed", async () => {
    const em = newEntityManager();
    // Given a new author, with at least 1 book
    const a = newAuthor(em, { books: [{}] });
    // When the field hasn't been accessed yet, it's reported as not changed
    expect(a.changes.favoriteBook.hasChanged).toBe(false);
    expect(a.changes.favoriteBook.hasUpdated).toBe(false);
    // But as soon as we access it
    a.favoriteBook.get;
    // Then the field is considered changed
    expect(a.changes.favoriteBook.hasChanged).toBe(true);
    expect(a.changes.favoriteBook.hasUpdated).toBe(false);
  });

  it("reports the cached value as unchanged", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await update("authors", { id: 1, favorite_book_id: 1 });
    const em = newEntityManager();
    const a = await em.load(Author, "a:1", "favoriteBook");
    expect(a.favoriteBook.isLoaded).toBe(true);
    expect(a.changes.favoriteBook.hasChanged).toBe(false);
    expect(a.changes.favoriteBook.hasUpdated).toBe(false);
  });

  it("load does not populates if unnecessary for calculating on a new entity", async () => {
    const em = newEntityManager();
    // Given a new author
    const a = em.create(Author, { firstName: "a1" });
    const spy = jest.spyOn(em, "populate");
    resetQueryCount();
    // When we load the favoriteBook
    const result = await a.favoriteBook.load();
    expect(result).toBeUndefined();
    expect(queries.length).toEqual(0);
    expect(a.favoriteBook.isLoaded).toBe(true);
    // Then b/c its load hint was already loaded (it's a new entity), there is no need to call populate
    expect(spy).not.toHaveBeenCalled();
  });

  it("load does not populate if already calculated", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await update("authors", { id: 1, favorite_book_id: 1 });
    const em = newEntityManager();
    const a = await em.load(Author, "a:1");
    const spy = jest.spyOn(em, "populate");
    resetQueryCount();
    const result = await a.favoriteBook.load();
    expect(result).toBeDefined();
    expect(queries.length).toEqual(1);
    expect(a.favoriteBook.isLoaded).toBe(true);
    expect(spy).not.toHaveBeenCalled();
  });

  it("load automatically populates if the already loaded graph is stale", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBookReview({ book_id: 1, rating: 1 });
    await insertAuthor({ first_name: "a2" });
    await insertBook({ title: "b2", author_id: 2 });
    await insertBookReview({ book_id: 2, rating: 2 });
    await update("authors", { id: 1, favorite_book_id: 1 });
    const em = newEntityManager();
    // Given we have an existing author
    const a1 = await em.load(Author, "a:1", "favoriteBook");
    // And we've already loaded its favoriteBook
    expect(a1.favoriteBook.isLoaded).toBe(true);
    // ...call this multiple times and watch it not tick...
    expect(a1.favoriteBook.get!.title).toBe("b1");
    // When we mutate the graph by moving b2 (which has reviews unloaded) into a1
    const b2 = await em.load(Book, "b:2");
    b2.author.set(a1);
    // And we access a1.favoriteBook again we see the stale value
    expect(a1.favoriteBook.get!.title).toBe("b1");
    // But if we load it again
    const spy = jest.spyOn(em, "populate");
    await a1.favoriteBook.load();
    expect(spy).toHaveBeenCalledWith(a1, { hint: { books: { reviews: {} } } });
    // Then we see the correct value
    expect(a1.favoriteBook.get!.title).toBe("b2");
  });

  it("load recalculates already-cached references on em.delete", async () => {
    // Given the favoriteBook is initially b1 with rating=2
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBookReview({ book_id: 1, rating: 2 });
    await insertBook({ title: "b2", author_id: 1 });
    await insertBookReview({ book_id: 2, rating: 1 });
    await update("authors", { id: 1, favorite_book_id: 1 });
    const em = newEntityManager();
    const [a1, br1] = await Promise.all([em.load(Author, "a:1"), em.load(BookReview, "br:1")]);
    // And we've already calculated favoriteBook so RR has it loaded/cached
    await a1.favoriteBook.load({ forceReload: true });
    expect(a1.favoriteBook.idTaggedMaybe).toEqual("b:1");
    expect(a1.transientFields.favoriteBookCalcInvoked).toEqual(1);
    // When we delete br2
    em.delete(br1);
    // Then the RM knows `favoriteBook` is dirty
    expect(getEmInternalApi(em).rm.isMaybePendingRecalc(a1, "favoriteBook")).toBe(true);
    expect(a1.transientFields.favoriteBookCalcInvoked).toEqual(1);
    // And calling `.get` recalculates the value
    expect((a1.favoriteBook as any).get?.id).toEqual("b:2");
    expect(a1.transientFields.favoriteBookCalcInvoked).toEqual(2);
    // And when we explicitly load
    const favoriteBook = await a1.favoriteBook.load();
    // Then the value is changed
    expect(favoriteBook?.idTaggedMaybe).toEqual("b:2");
    expect(a1.favoriteBook.idTaggedMaybe).toEqual("b:2");
    expect(a1.transientFields.favoriteBookCalcInvoked).toEqual(2);
  });

  it("load recalculates already-cached references on setField", async () => {
    // Given the favoriteBook is initially b1 with rating=2
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBookReview({ book_id: 1, rating: 2 });
    await insertBook({ title: "b2", author_id: 1 });
    await insertBookReview({ book_id: 2, rating: 1 });
    await update("authors", { id: 1, favorite_book_id: 1 });
    const em = newEntityManager();
    const [a1, br2] = await Promise.all([em.load(Author, "a:1"), em.load(BookReview, "br:2")]);
    // And we've already calculated favoriteBook so RR has it loaded/cached
    await a1.favoriteBook.load({ forceReload: true });
    expect(a1.favoriteBook.idTaggedMaybe).toEqual("b:1");
    expect(a1.transientFields.favoriteBookCalcInvoked).toEqual(1);
    // When we change b2's only review rating
    br2.rating = 3;
    // Then the RM does not know `favoriteBook` is dirty
    expect(getEmInternalApi(em).rm.isMaybePendingRecalc(a1, "favoriteBook")).toBe(true);
    expect(a1.transientFields.favoriteBookCalcInvoked).toEqual(1);
    // And calling `.get` returns the latest value
    expect((a1.favoriteBook as any).get?.id).toEqual("b:2");
    expect(a1.transientFields.favoriteBookCalcInvoked).toEqual(2);
    // And when we explicitly load
    const favoriteBook = await a1.favoriteBook.load();
    // Then the value is changed
    expect(favoriteBook?.idTaggedMaybe).toEqual("b:2");
    expect(a1.favoriteBook.idTaggedMaybe).toEqual("b:2");
    expect(a1.transientFields.favoriteBookCalcInvoked).toEqual(2);
  });

  it("load does not issue a query if empty", async () => {
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    const a = await em.load(Author, "a:1");
    const spy = jest.spyOn(em, "populate");
    resetQueryCount();
    const result = await a.favoriteBook.load();
    expect(result).toBeUndefined();
    expect(queries).toEqual([]);
    expect(a.favoriteBook.isLoaded).toBe(true);
    expect(spy).not.toHaveBeenCalled();
  });

  it("doesn't lose loaded-ness after mutation", async () => {
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    // Given a new author, with at least 1 book
    const a = await em.load(Author, "a:1", "favoriteBook");
    expect(a.favoriteBook.isLoaded).toBe(true);
    a.lastName = "l1";
    expect(a.favoriteBook.isLoaded).toBe(true);
  });

  it("em.delete with o2o reference does not fail", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await update("authors", { id: 1, favorite_book_id: 1 });
    const em = newEntityManager();
    // Given we delete a book
    const b = await em.load(Book, "b:1");
    em.delete(b);
    // Then the `Book.favoriteAuthor` o2o does not blow up by setting `Author.favoriteBook` to null
    await em.flush();
  });

  it("works on CTI base types", async () => {
    const em = newEntityManager();
    // Given a LargePublisher (...that uses the Publisher.favoriteBook impl)
    const p = newPublisher(em, {
      authors: [
        // Given one author with 1 book
        { books: [{}] },
        // And another author with 2 books
        { books: [{}, {}] },
      ],
    });
    await em.flush();
    // Then the base favoriteAuthor impl picked the one with 2 books
    expect(p.favoriteAuthor.get).toMatchEntity({ firstName: "a2" });
  });

  it("can be overriden by CTI subtypes", async () => {
    const em = newEntityManager();
    const sp = newSmallPublisher(em, {
      authors: [
        // Given one author with 1 book
        { books: [{}] },
        // And another author with 2 books
        { books: [{}, {}] },
      ],
    });
    await em.flush();
    // Then the subtype favoriteAuthor impl picked the one with 1 book
    expect(sp.favoriteAuthor.get).toMatchEntity({ firstName: "a1" });
  });

  it("drives recalc of downstream ReactiveFields", async () => {
    // Given two books, and the 1st is currently the favorite
    await insertPublisher({ name: "p1" });
    await insertAuthor({ first_name: "a1", publisher_id: 1 });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 1 });
    await update("authors", { id: 1, favorite_book_id: 1 });
    await insertBookReview({ book_id: 1, rating: 2 });
    await insertBookReview({ book_id: 2, rating: 1 });
    // When we make the 2nd book to have a higher rating
    const em = newEntityManager();
    const br2 = await em.load(BookReview, "br:2");
    br2.rating = 3;
    await em.flush();
    // Then we recalculated the "titles_of_favorite_books" as well
    const rows = await select("publishers");
    expect(rows).toMatchObject([{ id: 1, titles_of_favorite_books: "b2" }]);
  });

  it("drives recalc of downstream ReactiveFields through o2o", async () => {
    // Given two books, and the 1st is currently the favorite
    await insertPublisher({ name: "p1" });
    await insertAuthor({ first_name: "a1", publisher_id: 1 });
    await insertBook({ title: "b1", author_id: 1 });
    await update("authors", { id: 1, favorite_book_id: 1 });
    // When we change the title of the book
    const em = newEntityManager();
    const b1 = await em.load(Book, "b:1");
    b1.title = "b22";
    await em.flush();
    // Then we recalculated the "titles_of_favorite_books" as well
    const rows = await select("publishers");
    expect(rows).toMatchObject([{ id: 1, titles_of_favorite_books: "b22" }]);
    expect(reactionOutput).toMatchInlineSnapshot(`
     [
       "b:1.title changed, queuing b:1.author.search↩",
       "b:1.title changed, queuing b:1.search↩",
       "b:1.title changed, queuing b:1.favoriteAuthor.publisher.titlesOfFavoriteBooks↩",
       "b:1.title changed, queuing b:1.favoriteAuthor.publisher@LargePublisher.titlesOfFavoriteBooks↩",
       "b:1.title changed, queuing b:1.favoriteAuthor.publisher@SmallPublisher.titlesOfFavoriteBooks↩",
       "Recalculating reactive fields values... (em.entities=1)↩",
       "  Walked 1 Book.(self) paths, found 1 Book.search to recalc↩",
       "    [ b:1 ] -> [ b:1 ]↩",
       "  Walked 1 Book.author paths, found 1 Author.search to recalc↩",
       "    [ b:1 ] -> [ a:1 ]↩",
       "  Walked 1 Book.favoriteAuthor.publisher paths, found 1 Publisher.titlesOfFavoriteBooks to recalc↩",
       "    [ b:1 ] -> [ p:1 ]↩",
       "  Walked 1 Book.favoriteAuthor.publisher@LargePublisher paths, found 0 LargePublisher.titlesOfFavoriteBooks to recalc↩",
       "  Walked 1 Book.favoriteAuthor.publisher@SmallPublisher paths, found 1 SmallPublisher.titlesOfFavoriteBooks to recalc↩",
       "    [ b:1 ] -> [ p:1 ]↩",
       "  Loading 3 actions... (em.entities=3)↩",
       "    Book.search -> [ b:1 ]↩",
       "    Author.search -> [ a:1 ]↩",
       "    SmallPublisher.titlesOfFavoriteBooks -> [ p:1 ]↩",
       "a:1.search changed, queuing a:1.rf↩",
       "    took 0 millis (em.entities=3)↩",
       "  Walked 1 Author.(self) paths, found 1 Author.rf to recalc↩",
       "    [ a:1 ] -> [ a:1 ]↩",
       "  Loading 1 actions... (em.entities=3)↩",
       "    Author.rf -> [ a:1 ]↩",
       "    took 0 millis (em.entities=3)↩",
       "Validating from 3 changed entities... (em.entities=3)↩",
       "  Walked 1 Book.(self) paths, found 1 Book.addRule(Book.ts:134) to validate↩",
       "    [ b:1 ] -> [ b:1 ]↩",
       "  Walked 1 Book.author paths, found 1 Author.addRule(Author.ts:594) to validate↩",
       "    [ b:1 ] -> [ a:1 ]↩",
       "  Walked 1 Book.author.books paths, found 1 Book.addRule(Book.ts:86) to validate↩",
       "    [ b:1 ] -> [ b:1 ]↩",
       "  Walked 1 Book.author.publisher paths, found 1 Publisher.addRule(Publisher.ts:225) to validate↩",
       "    [ b:1 ] -> [ p:1 ]↩",
     ]
    `);
  });

  it("load uses the stored entity after a flush has recalculated pending changes", async () => {
    // Given two authors that each have a stored favorite book
    await insertAuthor({ first_name: "a1" });
    await insertAuthor({ first_name: "a2" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 2 });
    await update("authors", { id: 1, favorite_book_id: 1 });
    await update("authors", { id: 2, favorite_book_id: 2 });
    const em = newEntityManager();
    const [a1, a2] = await em.loadAll(Author, ["a:1", "a:2"]);
    // And a1 gets a new book, which marks favoriteBook as maybe-dirty for all authors
    em.create(Book, { title: "b3", author: a1 });
    // And the flush recalculates a1's favorite book
    await em.flush();
    // When a2's favorite book is loaded
    await a2.favoriteBook.load();
    // Then a2's books are not loaded to recalculate it, because nothing is pending recalc anymore
    expect(a2.books.isLoaded).toBe(false);
  });

  it("populate uses the stored entity even when a mutation might have changed it", async () => {
    // Given an author with a stored favorite book
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await update("authors", { id: 1, favorite_book_id: 1 });
    const em = newEntityManager();
    const a1 = await em.load(Author, "a:1");
    // And a new book, which makes favoriteBook maybe-dirty
    em.create(Book, { title: "b2", author: a1 });
    // When the favorite book is populated
    await em.populate(a1, "favoriteBook");
    // Then it uses the stored book, instead of loading the author's books and reviews to recalculate it
    expect(a1.transientFields.favoriteBookCalcInvoked).toBe(0);
  });
});

beforeEach(() => {
  reactionOutput = [];
  setReactionLogging(new StubReactionLogger());
});

class StubReactionLogger extends ReactionLogger {
  constructor() {
    super((line: string) => {
      reactionOutput.push(stripAnsi(line).replace("\n", "↩"));
    });
  }
  // Ensure deterministic output
  now = () => 0;
}

afterAll(() => {
  setReactionLogging(false);
});
