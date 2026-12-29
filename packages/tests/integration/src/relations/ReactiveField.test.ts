import { getEmInternalApi, noValue } from "joist-orm";
import {
  insertAuthor,
  insertAuthorToTag,
  insertBook,
  insertBookReview,
  insertBookToTag,
  insertComment,
  insertImage,
  insertPublisher,
  insertSmallPublisherGroup,
  insertTag,
  insertTask,
  select,
  update,
} from "src/entities/inserts";
import { jan1 } from "src/testDates";
import { knex, newEntityManager, queries, resetQueryCount } from "src/testEm";

import {
  Author,
  Book,
  BookRange,
  BookReview,
  Comment,
  Image,
  Publisher,
  Tag,
  TaskThird,
  newAuthor,
  newBook,
  newBookAdvance,
  newBookReview,
  newComment,
  newLargePublisher,
  newPublisher,
  newSmallPublisher,
} from "../entities";

describe("ReactiveField", () => {
  it("can repopulate a changed tree", async () => {
    // Given a tree of Author (that can have public reviews)/Book/Review
    await insertAuthor({ first_name: "a1", age: 21, graduated: new Date() });
    await insertAuthor({ first_name: "a2", age: 21, graduated: new Date() });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 2 });
    await insertBookReview({ rating: 1, book_id: 1 });
    const em = newEntityManager();
    // And we can recalc the numberOfPublicReviews tree
    const a = await em.load(Author, "a:1");
    expect(await a.numberOfPublicReviews.load({ forceReload: true })).toBe(1);
    // When we move Book b2 into a1 (instead of creating a new one, to ensure its review collection is not loaded)
    const b2 = await em.load(Book, "b:2");
    b2.author.set(a);
    // Then calc it again, it will return the cached value
    expect(a.numberOfPublicReviews.get).toBe(1);
    // But if we try to .load it again, it will know it needs to reload its subgraph
    expect(await a.numberOfPublicReviews.load()).toBe(1);
    // And also if we call force the load
    expect(await a.numberOfPublicReviews.load({ forceReload: true })).toBe(1);
  });

  it("calcs reactive fields on create", async () => {
    const em = newEntityManager();
    const a1 = em.create(Author, { firstName: "a1" });
    em.create(Book, { title: "b1", author: a1 });
    await em.flush();
    expect(a1.numberOfBooks.get).toEqual(1);
    const rows = await select("authors");
    expect(rows[0].number_of_books).toEqual(1);
  });

  it("calcs reactive enums on create", async () => {
    const em = newEntityManager();
    const a1 = em.create(Author, { firstName: "a1" });
    em.create(Book, { title: "b1", author: a1 });
    await em.flush();
    expect(a1.rangeOfBooks.get).toEqual(BookRange.Few);
    const rows = await select("authors");
    expect(rows[0].range_of_books).toEqual(1);
  });

  it("caches get calls", async () => {
    const em = newEntityManager();
    const a1 = em.create(Author, { firstName: "a1" });
    expect(a1.numberOfBooks.get).toBe(0);
    expect(a1.transientFields.numberOfBooksCalcInvoked).toBe(1);
    expect(a1.numberOfBooks.get).toBe(0);
    expect(a1.transientFields.numberOfBooksCalcInvoked).toBe(1);
    // An unrelated mutation does not reset the cache
    a1.lastName = "l1";
    expect(a1.numberOfBooks.get).toBe(0);
    expect(a1.transientFields.numberOfBooksCalcInvoked).toBe(1);
    // But changing a dependency does
    a1.firstName = "a2";
    expect(a1.numberOfBooks.get).toBe(0);
    expect(a1.transientFields.numberOfBooksCalcInvoked).toBe(2);
  });

  it("skips recalculating on load or flush after get calculates a dirty field", async () => {
    // Given an author whose books are loaded
    await insertAuthor({ first_name: "a1", number_of_books: 0 });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1", "books");
    // And the author gains a book, so `numberOfBooks` recalculates on `.get`
    newBook(em, { author });
    expect(author.numberOfBooks.get).toBe(1);
    expect(author.transientFields.numberOfBooksCalcInvoked).toBe(1);
    // When we explicitly load `numberOfBooks` and then flush
    expect(await author.numberOfBooks.load()).toBe(1);
    await em.flush();
    // Then Joist reuses the calculated value instead of running the callback again
    expect(author.transientFields.numberOfBooksCalcInvoked).toBe(1);
  });

  it("can access reactive fields immediately without loading", async () => {
    const em = newEntityManager();
    const a1 = em.create(Author, { firstName: "a1" });
    expect(a1.numberOfBooks.get).toEqual(0);
  });

  it("recalcs when o2m relation updated", async () => {
    const em = newEntityManager();
    // Given an author with initially no books
    const a1 = em.create(Author, { firstName: "a1" });
    await em.flush();
    expect(a1.numberOfBooks.get).toEqual(0);
    expect(a1.transientFields.numberOfBooksCalcInvoked).toBe(1);
    // When we add a book
    em.create(Book, { title: "b1", author: a1 });
    // Then the author ReactiveField is recaled
    await em.flush();
    expect(a1.numberOfBooks.get).toEqual(1);
    expect(a1.transientFields.numberOfBooksCalcInvoked).toBe(2);
    const rows = await select("authors");
    expect(rows[0].number_of_books).toEqual(1);
  });

  it("recalcs when o2m relation soft deleted", async () => {
    // Given a PublisherGroup with a will-be-stale numberOfBookReviews
    await insertSmallPublisherGroup({ id: 1, name: "pg1", number_of_book_reviews: 100 });
    await insertPublisher({ name: "p1", group_id: 1 });
    const em = newEntityManager();
    // When we soft-delete the publisher
    const p1 = await em.load(Publisher, "p:1");
    p1.deletedAt = new Date();
    await em.flush();
    // Then the PublisherGroup's numberOfBookReviews is recalculated
    const rows = await select("publisher_groups");
    expect(rows[0].number_of_book_reviews).toEqual(0);
  });

  it("can em.recalc to update a stale value", async () => {
    const em = newEntityManager();
    // Given an author with a book that has a review that should be public
    const a1 = em.create(Author, { firstName: "a1", age: 22, graduated: new Date() });
    const b1 = newBook(em, { author: a1 });
    const br = newBookReview(em, { rating: 1, book: b1 });
    const comment = newComment(em, { text: "", parent: br });
    await em.flush();
    expect(a1.numberOfPublicReviews2.get).toEqual(1);
    expect(br.isTest.get).toEqual(false);

    // And the comment is set to be Test, but not calculated
    await knex.raw(`UPDATE comments SET text = 'Test' WHERE id = ${comment.idUntagged}`);

    // When the objects are loaded into a new Entity Manager
    const em2 = newEntityManager();
    const a2 = await em2.load(Author, a1.id);
    const br2 = await em2.load(BookReview, br.id);

    // Then nothing has been touched
    expect(a2.numberOfPublicReviews2.get).toEqual(1);
    expect(br2.isTest.get).toEqual(false);

    // And when the book review object is touched and flushed to have its fields recalculated
    await em2.recalc(br2);

    // Then the value is updated on both the book review AND its dependent field on the author
    expect(br2.isTest.get).toEqual(true);
    expect(a2.numberOfPublicReviews2.get).toEqual(0);

    // And when we flush, both entities were committed
    const entities = await em2.flush();
    expect(entities).toMatchEntity([a2, br2]);
    // Then the author's hooks ran as expected
    expect(a2.transientFields.beforeFlushRan).toBe(true);
  });

  it("can em.recalc to update multiple stale, dependent values", async () => {
    const em = newEntityManager();
    // Given an author with a book that has a review that should be public
    const a1 = em.create(Author, { firstName: "a1", age: 22, graduated: new Date() });
    const b1 = newBook(em, { author: a1 });
    const br = newBookReview(em, { rating: 1, book: b1 });
    const comment = newComment(em, { text: "", parent: br });

    await em.flush();
    expect(a1.numberOfPublicReviews2.get).toEqual(1);
    expect(br.isTest.get).toEqual(false);
    expect(br.isTestChain.get).toEqual(false);

    // And the comment is set to be Test, but not calculated
    await knex.raw(`UPDATE comments SET text = 'Test' WHERE id = ${comment.idUntagged}`);

    // When the objects are loaded into a new Entity Manager
    const em2 = newEntityManager();
    const a2 = await em2.load(Author, a1.id);
    const br2 = await em2.load(BookReview, br.id);

    // Then nothing has been touched
    expect(a2.numberOfPublicReviews2.get).toEqual(1);
    expect(br2.isTest.get).toEqual(false);
    expect(br2.isTestChain.get).toEqual(false);

    // And when the book review object is touched and flushed to have its fields recalculated
    await em2.recalc(br2);

    // Then the value is updated on both the book review AND its dependent field on the author
    expect(br2.isTest.get).toEqual(true);
    expect(br2.isTestChain.get).toEqual(true);
    expect(a2.numberOfPublicReviews2.get).toEqual(0);

    // And when we flush, both entities were committed
    const entities = await em2.flush();
    expect(entities).toMatchEntity([a2, br2]);
    // Then the author's hooks ran as expected
    expect(a2.transientFields.beforeFlushRan).toBe(true);

    // And the values in the db are correct
    expect(await select("book_reviews")).toMatchObject([{ is_test: true, is_test_chain: true }]);
  });

  it("does not transitively load reactive fields used by other reactive fields", async () => {
    {
      const em = newEntityManager();
      // Given an author with a RF, numberOfPublicReviews2, that uses a RF on BookReview, isPublic
      const a1 = em.create(Author, { firstName: "a1", age: 22, graduated: new Date() });
      const b1 = newBook(em, { author: a1 });
      const br = newBookReview(em, { rating: 1, book: b1 });
      newComment(em, { text: "", parent: br });
      await em.flush();
    }
    // When we want to recalc numberOfPublicReviews2
    const em2 = newEntityManager();
    const a1 = await em2.load(Author, "a:1");
    const b1 = await em2.load(Book, "b:1");
    // And we make a new BookReview that doesn't have isPublic calculated yet
    const br2 = em2.create(BookReview, { book: b1, rating: 2 });
    // Then the numberOfPublicReviews2.load will ensure br2.isPublic is loaded first
    expect(await a1.numberOfPublicReviews2.load()).toBe(2);
    // And we calc'd the br2.isPublic b/c it's new
    expect(br2.transientFields.numberOfIsPublicCalcs).toBe(1);
    // But we did not recalc br1.isPublic because it's already set
    const br1 = await em2.load(BookReview, "br:1");
    expect(br1.transientFields.numberOfIsPublicCalcs).toBe(0);
  });

  it("can save when reactive fields values don't change", async () => {
    const em = newEntityManager();
    // Given an author with a book
    const a1 = em.create(Author, { firstName: "a1" });
    const b1 = em.create(Book, { author: a1, title: "b1" });
    await em.flush();
    expect(a1.numberOfBooks.get).toEqual(1);
    // And we calc'd it once during flush, and again in the ^ `.get`
    expect(a1.transientFields.numberOfBooksCalcInvoked).toBe(1);
    // When we change the book
    b1.title = "b12";
    await em.flush();
    // Then the author derived value didn't change
    expect(a1.numberOfBooks.get).toEqual(1);
    // And the cache wasn't invalidated
    expect(a1.transientFields.numberOfBooksCalcInvoked).toBe(1);
  });

  it("can recalc RFs with em.recalc", async () => {
    const em = newEntityManager();
    // Given an author with a book
    const a1 = newAuthor(em, { firstName: "a1" });
    await em.flush();
    expect(a1.numberOfBooks.get).toEqual(0);
    expect(a1.transientFields.numberOfBooksCalcInvoked).toBe(1);
    // When we touch the author
    await em.recalc(a1);
    // Then the derived value was recalculated
    expect(a1.transientFields.numberOfBooksCalcInvoked).toBe(2);
    // Even though it didn't technically change
    expect(a1.numberOfBooks.get).toEqual(0);
  });

  it("can recalc RRs with em.recalc", async () => {
    // Given a stale ReactiveReference
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 1 });
    await insertBookReview({ book_id: 2, rating: 1 });
    await update("authors", { id: 1, favorite_book_id: 1 });
    // And initially we see the stale value
    const em = newEntityManager();
    const a1 = await em.load(Author, "a:1", "favoriteBook");
    expect(a1.favoriteBook.get!.title).toBe("b1");
    expect(a1.transientFields.favoriteBookCalcInvoked).toBe(0);
    // When we recalc the author
    await em.recalc(a1);
    // Then the derived value was recalculated
    expect(a1.transientFields.favoriteBookCalcInvoked).toBe(1);
    // And it was updated
    expect(a1.favoriteBook.get!.title).toBe("b2");
  });

  it("can recalc RFs without assigned ids", async () => {
    const em = newEntityManager();
    // When we have a new author
    const a1 = newAuthor(em, { firstName: "a1" });
    // And Author.search accesses `a.id` before it is assigned
    await em.recalc(a1);
    // Then the id is assigned and Author.search is recalculated
    expect(a1.search.get).toBe("a:1 a1");
  });

  it("throws when recalculating RFs that use deleted entities", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const a = await em.load(Author, "a:1");
    const b = await em.load(Book, "b:1");
    // When we delete author, which will eventually percolate to the Book
    em.delete(a);
    // Then recalcing the Book still surfaces the TypeError
    await expect(em.recalc(b)).rejects.toThrow(TypeError);
    // And a subsequent flush finishes the pending cascade cleanly
    await em.flush();
    expect(a.isDeletedEntity).toBe(true);
    expect(b.isDeletedEntity).toBe(true);
  });

  it("ignores type errors in downstream reactions on recalc", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBookReview({ rating: 1, book_id: 1 });
    const em = newEntityManager();
    const a = await em.load(Author, "a:1");
    const b = await em.load(Book, "b:1");
    const br = await em.load(BookReview, "br:1");
    em.delete(a);
    // Changing br.rating will cause book.search which depends on author to be recalced. Since author is a deleted
    // entity, it will cause book.search to throw an error.  This is suppressed by the reaction manager to be re-run
    // during flush once things have "settled".  By the time flush gets to re-running the pending errors reactables, the
    // book will have been cascade deleted and no reactables will be run against it.
    br.rating = 2;
    await em.recalc(br);
    expect(getEmInternalApi(em).rm.hasPendingTypeErrors).toBe(true);
    await em.flush();
    expect(a.isDeletedEntity).toBe(true);
    expect(b.isDeletedEntity).toBe(true);
    expect(br.isDeletedEntity).toBe(true);
  });

  it("can recalc getters with em.recalc", async () => {
    // Given an author
    const em = newEntityManager();
    newAuthor(em);
    await em.flush();
    // And their initials have drifted out of sync
    await update("authors", { id: 1, initials: "bad" });
    // When we call recalc
    const em2 = newEntityManager();
    const a2 = await em2.load(Author, "a:1");
    await em2.recalc(a2);
    await em2.flush();
    // Then it's been updated
    expect(await select("authors")).toMatchObject([{ initials: "a" }]);
  });

  it("might be stale until being loaded by calling .load()", async () => {
    // Given an author with a book
    await insertAuthor({ first_name: "a1", number_of_books: 1 });
    await insertBook({ title: "b1", author_id: 1 });
    // When we load the author
    const em = newEntityManager();
    const a1 = await em.load(Author, "a:1");
    // We can access the numberOfBooks without it being calculated
    expect(a1.numberOfBooks.get).toEqual(1);
    expect(a1.transientFields.numberOfBooksCalcInvoked).toBe(0);
    // And when we create a new book
    em.create(Book, { title: "b2", author: a1 });
    // Then numberOfBooks is initially still stale (Because `a1.books` is not loaded so we cannot recalc it)
    expect(a1.numberOfBooks.get).toEqual(1);
    expect(a1.transientFields.numberOfBooksCalcInvoked).toBe(0);
    // But if we load it via a load call, then we'll get the live value
    expect(await a1.numberOfBooks.load()).toEqual(2);
    // we'll have invoked the calc
    expect(a1.transientFields.numberOfBooksCalcInvoked).toBe(1);
    // and a1 will be dirty with a changed numberOfBooks
    expect(a1.isDirtyEntity).toBe(true);
    expect(a1.changes.numberOfBooks.hasChanged).toBe(true);
  });

  it("is not loaded by em.populate() calls", async () => {
    // Given an author with a book
    await insertAuthor({ first_name: "a1", number_of_books: 1 });
    await insertBook({ title: "b1", author_id: 1 });
    // When we load the author
    const em = newEntityManager();
    const a1 = await em.load(Author, "a:1");
    // We can access the numberOfBooks without it being calculated
    expect(a1.numberOfBooks.get).toEqual(1);
    expect(a1.transientFields.numberOfBooksCalcInvoked).toBe(0);
    // And if we load it via a populate hint (i.e. some other RF that is including
    // it as a dependency, without really wanting it to be fully loaded & recalced).
    await em.populate(a1, "numberOfBooks");
    // Then we still get the existing/correct value and did not recalc it
    expect(a1.numberOfBooks.get).toEqual(1);
    expect(a1.transientFields.numberOfBooksCalcInvoked).toBe(0);
  });

  it("is not loaded by read-only hints", async () => {
    // Given an existing publisher with title p1
    await insertPublisher({ name: "p1" });
    await insertAuthor({ first_name: "a1", publisher_id: 1 });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    // When we make a comment associated to the book
    const b = await em.load(Book, "b:1");
    const c = newComment(em, { text: "p1", books: [b] });
    // Then the rule does not run
    await em.flush();
    // And we did not load the Publisher into memory (i.e. the rule was not invoked)
    expect(em.entities).toMatchEntity(["b:1", "comment#1:1", "a:1"]);
    // But if we create a new publisher, and steal the author
    const a = await em.load(Author, "a:1");
    newPublisher(em, { name: "p2", authors: [a] });
    c.text = "p2";
    // Then it does fail
    await expect(em.flush()).rejects.toThrow("Publisher name cannot equal the comment text");
  });

  describe("after we read a stale value", () => {
    it("recalculates once we load the missing collection", async () => {
      // Given an author with a stored number of books, whose books aren't loaded
      await insertAuthor({ first_name: "a1", number_of_books: 1 });
      await insertBook({ author_id: 1, title: "b1" });
      const em = newEntityManager();
      const author = await em.load(Author, "a:1");
      // And the author gains a second book
      newBook(em, { author });
      // And we read the stored number, because we can't count the books until they load
      expect(author.numberOfBooks.get).toBe(1);
      // When we load the author's books
      await author.books.load();
      // Then we count both books
      expect(author.numberOfBooks.get).toBe(2);
    });

    it("recalculates once we load the missing reference", async () => {
      // Given a book with a stored search value, whose author isn't loaded
      await insertAuthor({ first_name: "a1" });
      await insertBook({ author_id: 1, title: "b1" });
      await update("books", { id: 1, search: "stored" });
      const em = newEntityManager();
      const book = await em.load(Book, "b:1", "reviews");
      // And we change the title
      book.title = "b2";
      // And we read the stored search value, because we can't recalculate it without the author
      expect(book.search.get).toBe("stored");
      // When we load the book's author
      await book.author.load();
      // Then the search value has the new title (and `-Infinity`, because the book has no reviews)
      expect(book.search.get).toBe("a1 b2 -Infinity");
    });

    it("recalculates once we load a polymorphic reference, even if its target is already in memory", async () => {
      // Given a comment with a stored parentTags value, whose parent isn't loaded
      await insertAuthor({ first_name: "a1", number_of_books: 1 });
      await insertTag({ name: "t1" });
      await insertAuthorToTag({ author_id: 1, tag_id: 1 });
      await insertComment({ text: "c1", parent_author_id: 1, parent_tags: "stored" });
      const em = newEntityManager();
      const comment = await em.load(Comment, "comment:1");
      // And we load the parent author separately and rename the author's tag
      const author = await em.load(Author, "a:1", ["tags", "books"]);
      author.tags.get[0].name = "t2";
      // And we read the stored parentTags value while the comment's parent isn't loaded
      expect(comment.parentTags.get).toBe("stored");
      // When we load the comment's parent, which is already in memory, so Joist doesn't run a query
      await comment.parent.load();
      // Then the comment has the tag's new name, and intentionally keeps the stored `books=1` (even though
      // `author.books` is loaded and empty) because merely having books loaded doesn't trigger a recalc
      expect(comment.parentTags.get).toBe("books=1-t2");
    });

    it("recalculates a dependent property once we load the missing data", async () => {
      // Given a property that reads the author's stored number of books
      await insertAuthor({ first_name: "a1", number_of_books: 1 });
      await insertBook({ author_id: 1, title: "b1" });
      const em = newEntityManager();
      const author = await em.load(Author, "a:1", "commentParentInfo");
      // And we read the property after the author gains a second book
      newBook(em, { author });
      expect(author.commentParentInfo.get).toBe("books=1");
      // When we load the author's books
      await author.books.load();
      // Then the property reads the new number
      expect(author.commentParentInfo.get).toBe("books=2");
    });

    it("recalculates when we read an unloaded polymorphic reference whose target is in memory", async () => {
      // Given a comment with a stored parentTags value, whose parent isn't loaded
      await insertAuthor({ first_name: "a1", number_of_books: 1 });
      await insertTag({ name: "t1" });
      await insertAuthorToTag({ author_id: 1, tag_id: 1 });
      await insertComment({ text: "c1", parent_author_id: 1, parent_tags: "stored" });
      const em = newEntityManager();
      const comment = await em.load(Comment, "comment:1");
      // And we load the parent author separately and rename the author's tag
      const author = await em.load(Author, "a:1", ["tags", "books"]);
      author.tags.get[0].name = "t2";
      // And we read the stored parentTags value while the comment's parent isn't loaded
      expect(comment.parentTags.get).toBe("stored");
      // When we get the comment's parent without loading it, so Joist finds the author in memory
      expect((comment.parent as any).get).toMatchEntity(author);
      // Then the comment has the tag's new name, and intentionally keeps the stored `books=1` (even though
      // `author.books` is loaded and empty) because merely having books loaded doesn't trigger a recalc
      expect(comment.parentTags.get).toBe("books=1-t2");
    });

    it("recalculates once em.populate loads a ReactiveReference whose target is already in memory", async () => {
      // Given a publisher with a stored list of favorite titles
      await insertPublisher({ name: "p1" });
      await insertAuthor({ first_name: "a1", publisher_id: 1 });
      await insertBook({ author_id: 1, title: "b1" });
      await update("authors", { id: 1, favorite_book_id: 1 });
      await update("publishers", { id: 1, titles_of_favorite_books: "stored" });
      const em = newEntityManager();
      const publisher = await em.load(Publisher, "p:1", "authors");
      // And we rename the author's favorite book
      const book = await em.load(Book, "b:1");
      book.title = "b2";
      // And we read the stored titles, because the author's favorite book isn't loaded
      expect(publisher.titlesOfFavoriteBooks.get).toBe("stored");
      // When we populate the favorite book
      await em.populate(publisher.authors.get[0], "favoriteBook");
      // Then the publisher has the new title
      expect(publisher.titlesOfFavoriteBooks.get).toBe("b2");
    });

    it("recalculates without recursing when onInvalidate re-entrantly reads the field", async () => {
      // Given an author with a stored number of books, whose books aren't loaded
      await insertAuthor({ first_name: "a1", number_of_books: 1 });
      await insertBook({ author_id: 1, title: "b1" });
      const em = newEntityManager();
      const author = await em.load(Author, "a:1");
      // And we read the stored number after the author gains a second book
      newBook(em, { author });
      expect(author.numberOfBooks.get).toBe(1);
      // And onInvalidate re-entrantly reads the number again
      let invalidations = 0;
      author.transientFields.onNumberOfBooksInvalidate = () => {
        invalidations++;
        expect(author.numberOfBooks.get).toBe(2);
      };
      // When we load the author's books and read the book count
      await author.books.load();
      expect(invalidations).toBe(0);
      expect(author.numberOfBooks.get).toBe(2);
      // Then onInvalidate ran once without recursing and the count is cached for repeated reads
      expect(author.numberOfBooks.get).toBe(2);
      expect(invalidations).toBe(1);
    });

    it("recalculates once we load the missing data for an upstream reactive field", async () => {
      // Given an author with a stored public review count, and a review whose comment isn't loaded
      await insertAuthor({ first_name: "a1", age: 30, graduated: new Date() });
      await update("authors", { id: 1, numberOfPublicReviews2: 1 });
      await insertBook({ author_id: 1, title: "b1" });
      await insertBookReview({ book_id: 1, rating: 5, is_public: true, is_test: false });
      await insertComment({ parent_book_review_id: 1, text: "great book" });
      const em = newEntityManager();
      const author = await em.load(Author, "a:1", { books: "reviews" });
      const review = author.books.get[0].reviews.get[0];
      const comment = await em.load(Comment, "comment:1");
      // And we mark the comment as a test comment, making `review.isTest` dirty while `review.comment` is unloaded
      comment.text = "Test";
      // And we read the stored count while the upstream `review.isTest` is stale
      expect(author.numberOfPublicReviews2.get).toBe(1);
      // When we load the review's missing comment
      await review.comment.load();
      // Then the author recalculates and excludes the test review
      expect(author.numberOfPublicReviews2.get).toBe(0);
    });

    it("recalculates stale upstream and downstream fields once missing data loads", async () => {
      // Given an author with a stored count of public reviews and a review whose comment is unloaded
      await insertAuthor({ first_name: "a1", age: 30, graduated: new Date() });
      await update("authors", { id: 1, numberOfPublicReviews2: 1 });
      await insertBook({ author_id: 1, title: "b1" });
      await insertBookReview({ book_id: 1, rating: 5, is_public: true, is_test: false });
      await insertComment({ parent_book_review_id: 1, text: "great book" });
      const em = newEntityManager();
      const author = await em.load(Author, "a:1", { books: "reviews" });
      const review = author.books.get[0].reviews.get[0];
      const comment = await em.load(Comment, "comment:1");
      // And the comment changes to a test comment while the review's comment relation is unloaded
      comment.text = "Test";
      // And both the upstream review flag and downstream author count cache their stale stored values
      expect(review.isTest.get).toBe(false);
      expect(author.numberOfPublicReviews2.get).toBe(1);
      // When the review loads its comment
      await review.comment.load();
      // Then both derived fields discard their stale stored values and recalculate
      expect(review.isTest.get).toBe(true);
      expect(author.numberOfPublicReviews2.get).toBe(0);
    });

    it("recalculates a multi-hop derived chain once we load the missing data", async () => {
      // Given a review whose chained isTestChain field watches isTest, which watches the review's unloaded o2o comment
      await insertAuthor({ first_name: "a1" });
      await insertBook({ author_id: 1, title: "b1" });
      await insertBookReview({ book_id: 1, rating: 5, is_test: false });
      await update("book_reviews", { id: 1, is_test_chain: false });
      await insertComment({ parent_book_review_id: 1, text: "normal" });
      const em = newEntityManager();
      const review = await em.load(BookReview, "br:1");
      // Loading the comment separately leaves `review.comment` unloaded because it's a one-to-one (FK is on comments)
      const comment = await em.load(Comment, "comment:1");
      // And we update the comment so isTest (and transitively isTestChain) becomes stale
      comment.text = "Test";
      // And we read the stored chained value without reading isTest directly
      expect(review.isTestChain.get).toBe(false);
      // When we load the review's o2o comment
      await review.comment.load();
      // Then the chained field recalculates to true
      expect(review.isTestChain.get).toBe(true);
    });

    it("fires onInvalidate once on the next read after multiple mutations and an unrelated load", async () => {
      // Given an author with a stored book count whose books aren't loaded, and an unrelated tag in the database
      await insertAuthor({ first_name: "a1", number_of_books: 1 });
      await insertTag({ name: "t1" });
      const em = newEntityManager();
      const author = await em.load(Author, "a:1");
      // And we read the stale count after adding a book
      newBook(em, { author });
      expect(author.numberOfBooks.get).toBe(1);
      // And we count onInvalidate calls
      let invalidations = 0;
      author.transientFields.onNumberOfBooksInvalidate = () => {
        invalidations++;
      };
      // When a second mutation occurs and an unrelated entity loads before the next read
      author.firstName = "a1-renamed";
      await em.load(Tag, "t:1");
      // Then onInvalidate has not fired yet
      expect(invalidations).toBe(0);
      // When we read numberOfBooks twice
      expect(author.numberOfBooks.get).toBe(1);
      expect(author.numberOfBooks.get).toBe(1);
      // Then onInvalidate fired once on the first read and not again
      expect(invalidations).toBe(1);
    });

    it("resorts a downstream collection before onInvalidate runs on the next read", async () => {
      // Given a publisher whose authors collection is ordered by numberOfBooks ASC
      await insertPublisher({ name: "p1" });
      await insertAuthor({ id: 1, first_name: "a1", publisher_id: 1, number_of_books: 1 });
      await insertAuthor({ id: 2, first_name: "a2", publisher_id: 1, number_of_books: 2 });
      await insertBook({ author_id: 1, title: "b1" });
      const em = newEntityManager();
      const publisher = await em.load(Publisher, "p:1", "authors");
      const [a1, a2] = publisher.authors.get;
      // And a1 gains two more books while a1.books is unloaded, then we read the sorted authors
      newBook(em, { author: a1 });
      newBook(em, { author: a1 });
      expect(publisher.authors.get).toMatchEntity([a1, a2]);
      // And a1's onInvalidate reads the publisher's sorted authors
      let observedAuthors: Author[] | undefined;
      a1.transientFields.onNumberOfBooksInvalidate = () => {
        observedAuthors = [...publisher.authors.get];
      };
      // When we load a1's books and then read a1's book count
      await a1.books.load();
      expect(observedAuthors).toBeUndefined();
      expect(a1.numberOfBooks.get).toBe(3);
      // Then onInvalidate ran on the next read and saw the re-sorted authors with a1 now after a2
      expect(observedAuthors).toMatchEntity([a2, a1]);
    });

    it("does not fire onInvalidate on a false-positive stale read during or after flush", async () => {
      // Given two authors with stored book counts, plus an unrelated tag in the database
      await insertAuthor({ id: 1, first_name: "a1", number_of_books: 1 });
      await insertAuthor({ id: 2, first_name: "a2", number_of_books: 1 });
      await insertTag({ name: "t1" });
      const em = newEntityManager();
      const [a1, a2] = await em.loadAll(Author, ["a:1", "a:2"]);
      // And a2's firstName changes and reverts, making a1.numberOfBooks a false-positive stale read
      a2.firstName = "a2-temp";
      a2.firstName = "a2";
      expect(a1.numberOfBooks.get).toBe(1);
      // And we count onInvalidate calls on a1
      let invalidations = 0;
      a1.transientFields.onNumberOfBooksInvalidate = () => {
        invalidations++;
      };
      // When we flush with no database work, load an unrelated tag, and read a1's book count again
      await em.flush();
      await em.load(Tag, "t:1");
      expect(a1.numberOfBooks.get).toBe(1);
      // Then a1's onInvalidate never fired
      expect(invalidations).toBe(0);
    });

    it("fires onInvalidate once on the next read when both an upstream and downstream derived field are read stale", async () => {
      // Given a review whose isTestChain field watches isTest, which watches the review's unloaded o2o comment
      await insertAuthor({ first_name: "a1" });
      await insertBook({ author_id: 1, title: "b1" });
      await insertBookReview({ book_id: 1, rating: 5, is_test: false });
      await update("book_reviews", { id: 1, is_test_chain: false });
      await insertComment({ parent_book_review_id: 1, text: "normal" });
      const em = newEntityManager();
      const review = await em.load(BookReview, "br:1");
      // Loading the comment separately leaves `review.comment` unloaded because it's a one-to-one (FK is on comments)
      const comment = await em.load(Comment, "comment:1");
      // And we mutate the comment and read both the upstream and downstream stale fields
      comment.text = "Test";
      expect(review.isTest.get).toBe(false);
      expect(review.isTestChain.get).toBe(false);
      // And we count onInvalidate calls on the downstream field
      let invalidations = 0;
      review.transientFields.onIsTestChainInvalidate = () => {
        invalidations++;
      };
      // When we load the review's o2o comment
      await review.comment.load();
      // Then onInvalidate has not run yet
      expect(invalidations).toBe(0);
      // When we read the downstream field twice
      expect(review.isTestChain.get).toBe(true);
      expect(review.isTestChain.get).toBe(true);
      // Then the downstream field invalidated once and recalculated to true
      expect(invalidations).toBe(1);
    });

    it("does not query when calling load() on a field that is only transitively dirty", async () => {
      // Given an author with a stored public review count whose books aren't loaded, and a review's comment
      await insertAuthor({ first_name: "a1", age: 30, graduated: new Date() });
      await update("authors", { id: 1, numberOfPublicReviews2: 1 });
      await insertBook({ author_id: 1, title: "b1" });
      await insertBookReview({ book_id: 1, rating: 5, is_public: true, is_test: false });
      await insertComment({ parent_book_review_id: 1, text: "ok" });
      const em = newEntityManager();
      const author = await em.load(Author, "a:1");
      const comment = await em.load(Comment, "comment:1");
      // And we update the comment, dirtying review.isTest directly and author.numberOfPublicReviews2 transitively
      comment.text = "Test";
      // When we call load() on the transitively dirty reactive field
      resetQueryCount();
      expect(await author.numberOfPublicReviews2.load()).toBe(1);
      // Then Joist returns the stored value without loading books or reviews
      expect(queries).toEqual([]);
    });
  });

  it("is loaded when it has a stored value, and on a new entity once its dependencies load", async () => {
    // Given an existing author with a stored book count and unloaded books/tags
    await insertAuthor({ first_name: "a1", number_of_books: 1 });
    await insertTag({ name: "t1" });
    await insertAuthorToTag({ author_id: 1, tag_id: 1 });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    // Then the author's stored book count already reports itself as loaded because `.get` can return it
    expect(author.numberOfBooks.isLoaded).toBe(true);
    // Given a new comment whose parentTags depends on the author's unloaded books and tags
    const comment = newComment(em, { parent: author, text: "c1" });
    expect(comment.parentTags.isLoaded).toBe(false);
    // When we load the author's books and tags directly
    await author.populate(["books", "tags"]);
    // Then the new comment's derived field reports itself as loaded and calculates its value, intentionally
    // keeping the author's stored `books=1` (even though `author.books` is loaded and empty) because merely
    // having books loaded doesn't trigger a recalc
    expect(comment.parentTags.isLoaded).toBe(true);
    expect(comment.parentTags.get).toBe("books=1-t1");
  });

  it("calculates its value on a new entity, even if the field has a default", async () => {
    // Given a task type that sets a default for `asyncDerived`, and only calculates `asyncDerived` from a getter
    const em = newEntityManager();
    // When we create a task without setting any fields that `asyncDerived` depends on
    const task = em.create(TaskThird, { durationInDays: 1 });
    // Then `asyncDerived` returns the calculated value instead of the default
    expect(task.asyncDerived.get).toBe("SyncDerivedThird AsyncDerived");
  });

  it("populates and calculates a new entity's field with a default when its dependencies are unloaded", async () => {
    // Given an existing task in the database
    await insertTask({ type: "THIRD", duration_in_days: 7 });
    const em = newEntityManager();
    // And a new task referencing that existing task by id, so `copiedFrom` is unloaded while `asyncDerived` has a sync default
    const task = em.create(TaskThird, { durationInDays: 1, copiedFrom: "task:1" });
    // Then `asyncDerived` does not treat the uncalculated default as loaded or fresh
    expect(task.asyncDerived.isLoaded).toBe(false);
    expect((task.asyncDerived as any).isLoadedForRecalc).toBe(false);
    // When we populate `asyncDerived`
    await em.populate(task, "asyncDerived");
    // Then Joist loads `copiedFrom` and calculates the derived value instead of returning the default
    expect(task.asyncDerived.isLoaded).toBe(true);
    expect((task.asyncDerived as any).isLoadedForRecalc).toBe(true);
    expect(task.asyncDerived.get).toBe("SyncDerivedThird AsyncDerived (7)");
  });

  it("populates and calculates a new entity's field with a default even after reading the default", async () => {
    // Given an existing task in the database
    await insertTask({ type: "THIRD", duration_in_days: 7 });
    const em = newEntityManager();
    // And a new task referencing that existing task by id whose `asyncDerived` default is read before populating
    const task = em.create(TaskThird, { durationInDays: 1, copiedFrom: "task:1" });
    expect(task.asyncDerived.get).toBe("not calculated yet");
    // When we check `isLoaded` and then populate `asyncDerived`
    expect(task.asyncDerived.isLoaded).toBe(false);
    await em.populate(task, "asyncDerived");
    // Then Joist still loads `copiedFrom` and calculates the derived value instead of keeping the default
    expect(task.asyncDerived.isLoaded).toBe(true);
    expect(task.asyncDerived.get).toBe("SyncDerivedThird AsyncDerived (7)");
  });

  it("recalculates a stale value once we set an unloaded one-to-one reference to its existing target", async () => {
    // Given an author and their existing image loaded separately, so the author's image reference isn't loaded
    await insertAuthor({ first_name: "a1" });
    await insertImage({ type_id: 2, author_id: 1, file_name: "f1" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    const image = await em.load(Image, "i:1");
    // And we rename the image and read the stale stored file name while author.image is still unloaded
    image.fileName = "f2";
    expect(author.imageFileName.get).toBeUndefined();
    // When we assign the existing image back onto the unloaded one-to-one reference
    author.image.set(image);
    // Then `author.imageFileName` recalculates to the new name
    expect(author.imageFileName.get).toBe("f2");
  });

  it("returns its stored value before any mutation, even if an upstream reactive field differs", async () => {
    // Given a review whose stored `isTestChain` differs from its stored `isTest`
    await insertAuthor({ first_name: "a1" });
    await insertBook({ author_id: 1, title: "b1" });
    await insertBookReview({ book_id: 1, rating: 5, is_test: true });
    await update("book_reviews", { id: 1, is_test_chain: false });
    const em = newEntityManager();
    const review = await em.load(BookReview, "br:1");
    // When we read `isTestChain` without changing any fields
    const value = review.isTestChain.get;
    // Then Joist returns the stored value without dirtying the review
    expect(value).toBe(false);
    expect(review.isDirtyEntity).toBe(false);
  });

  it("returns its stored value before any mutation, even if its dependencies are loaded", async () => {
    // Given an author whose stored book count differs from their loaded books
    await insertAuthor({ first_name: "a1", number_of_books: 5 });
    await insertBook({ author_id: 1, title: "b1" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1", "books");
    // When we read `numberOfBooks` without changing any fields
    const count = author.numberOfBooks.get;
    // Then Joist returns the stored count without running the calculation or dirtying the author
    expect(count).toBe(5);
    expect(author.transientFields.numberOfBooksCalcInvoked).toBe(0);
    expect(author.isDirtyEntity).toBe(false);
  });

  it("returns its stored value before any mutation, even if an upstream reactive reference is loaded", async () => {
    // Given a publisher whose stored favorite titles differ from its author's loaded favorite book
    await insertPublisher({ name: "p1" });
    await insertAuthor({ first_name: "a1", publisher_id: 1 });
    await insertBook({ author_id: 1, title: "b1" });
    await update("authors", { id: 1, favorite_book_id: 1 });
    await update("publishers", { id: 1, titles_of_favorite_books: "stored" });
    const em = newEntityManager();
    const publisher = await em.load(Publisher, "p:1", { authors: "favoriteBook" });
    // When we read `titlesOfFavoriteBooks` without changing any fields
    const titles = publisher.titlesOfFavoriteBooks.get;
    // Then Joist returns the stored titles without dirtying the publisher
    expect(titles).toBe("stored");
    expect(publisher.isDirtyEntity).toBe(false);
  });

  it("recalculates from a clean upstream reactive field whose own dependencies are unloaded", async () => {
    // Given an author with one public, non-test review whose comment is unloaded
    await insertAuthor({ first_name: "a1", age: 21, graduated: new Date() });
    await update("authors", { id: 1, numberOfPublicReviews2: 1 });
    await insertBook({ author_id: 1, title: "b1" });
    await insertBookReview({ book_id: 1, rating: 5, is_public: true, is_test: false });
    await insertComment({ parent_book_review_id: 1, text: "great" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1", { books: "reviews" });
    const review = author.books.get[0].reviews.get[0];
    // When we change the review's rating without touching its comment or public status
    review.rating = 0;
    // Then `author.numberOfPublicReviews2` treats the clean stored `isPublic` and `isTest` as fresh and recalculates
    expect(author.numberOfPublicReviews2.get).toBe(0);
  });

  describe("onInvalidate", () => {
    it("does not fire on initial read, and fires once lazily on the next read after upstream mutations", async () => {
      // Given a persisted author with one book and an onInvalidate counter
      await insertAuthor({ first_name: "a1", number_of_books: 1 });
      await insertBook({ title: "b1", author_id: 1 });
      const em = newEntityManager();
      const author = await em.load(Author, "a:1", "books");
      let invalidations = 0;
      let booksInCallback: number | undefined;
      author.transientFields.onNumberOfBooksInvalidate = () => {
        invalidations++;
        booksInCallback = author.books.get.length;
      };
      // When we read numberOfBooks for the first time
      expect(author.numberOfBooks.get).toBe(1);
      // Then onInvalidate does not fire on initial read
      expect(invalidations).toBe(0);
      // When we add two books before reading again
      newBook(em, { author });
      newBook(em, { author });
      // Then onInvalidate does not fire mid-mutation
      expect(invalidations).toBe(0);
      // When we read numberOfBooks twice
      expect(author.numberOfBooks.get).toBe(3);
      expect(author.numberOfBooks.get).toBe(3);
      // Then onInvalidate fired once on the first read and saw the updated books collection
      expect(invalidations).toBe(1);
      expect(booksInCallback).toBe(3);
    });

    it("fires once during a forced reload when the field was previously cached", async () => {
      // Given a persisted author whose book count has been read
      await insertAuthor({ first_name: "a1", number_of_books: 1 });
      await insertBook({ title: "b1", author_id: 1 });
      const em = newEntityManager();
      const author = await em.load(Author, "a:1", "books");
      expect(author.numberOfBooks.get).toBe(1);
      let invalidations = 0;
      author.transientFields.onNumberOfBooksInvalidate = () => {
        invalidations++;
      };
      // And another transaction inserts a second book
      await insertBook({ title: "b2", author_id: 1 });
      // When we force-reload numberOfBooks and then read it again
      expect(await author.numberOfBooks.load({ forceReload: true })).toBe(2);
      expect(author.numberOfBooks.get).toBe(2);
      // Then onInvalidate fired once before recalculating
      expect(invalidations).toBe(1);
    });
  });

  describe("dirty tracking", () => {
    it("crawls both old & new values while reversing m2os", async () => {
      const em = newEntityManager();
      // Given two authors
      const a1 = em.create(Author, { firstName: "a1" });
      const a2 = em.create(Author, { firstName: "a2" });
      //  And a book that is originally associated with a1
      const b1 = em.create(Book, { title: "b1", author: a1 });
      await em.flush();
      expect(a1.numberOfBooks.get).toEqual(1);
      expect(a2.numberOfBooks.get).toEqual(0);
      // When we move the book to a2
      b1.author.set(a2);
      await em.flush();
      // Then both derived values got updated
      expect(a1.numberOfBooks.get).toEqual(0);
      expect(a2.numberOfBooks.get).toEqual(1);
    });

    it("crawls unloaded old values while reversing m2os", async () => {
      const em = newEntityManager();
      // Given a book & author already in the database
      await insertAuthor({ first_name: "a1", number_of_books: 1 });
      await insertBook({ title: "b1", author_id: 1 });
      // When we make a new author for b1 (and a1 is not even in the UnitOfWork)
      const a2 = em.create(Author, { firstName: "a2" });
      const b1 = await em.load(Book, "1");
      b1.author.set(a2);
      await em.flush();
      // Then both authors derived values got updated
      const rows = await select("authors");
      expect(rows[0]).toMatchObject({ id: 1, number_of_books: 0 });
      expect(rows[1]).toMatchObject({ id: 2, number_of_books: 1 });
    });

    it("crawls down through o2ms", async () => {
      // Given an author is 21 but not graduated (so BookReview won't be published)
      await insertAuthor({ first_name: "a1", age: 21 });
      await insertBook({ title: "b1", author_id: 1 });
      // And a new book review is created
      const em = newEntityManager();
      const b1 = await em.load(Book, "1");
      em.create(BookReview, { rating: 1, book: b1 });
      await em.flush();
      // Then the review is initially private
      const rows = await select("book_reviews");
      expect(rows[0].is_public).toBe(false);

      // And when the author graduates
      const em2 = newEntityManager();
      const a1 = await em2.load(Author, "1");
      a1.graduated = new Date();
      await em2.flush();
      // Then the review is now public
      const rows2 = await select("book_reviews");
      expect(rows2[0].is_public).toBe(true);
    });
  });

  it("cannot access RFs before flush", async () => {
    await insertAuthor({ first_name: "a1", number_of_books: 1 });
    const em = newEntityManager();
    const br1 = newBookReview(em, { book: { author: "a:1" } });
    expect(() => br1.isPublic.get).toThrow("isPublic has not been derived yet");
  });

  it("can react through polys", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertTag({ name: "t1" });
    await insertTag({ name: "t2" });
    await insertComment({ text: "c1", parent_author_id: 1 });
    await insertAuthorToTag({ author_id: 1, tag_id: 1 });
    await insertAuthorToTag({ author_id: 1, tag_id: 2 });
    const em = newEntityManager();
    const t1 = await em.load(Tag, "t:1");
    t1.name = "t11";
    await em.flush();
    const rows = await select("comments");
    expect(rows[0]).toMatchObject({ parent_tags: "books=0-t11-t2" });
  });

  it("can react through polys on a different poly component", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBookReview({ rating: 1, book_id: 1 });
    await insertTag({ name: "t1" });
    await insertTag({ name: "t2" });
    await insertComment({ text: "c1", parent_book_id: 1 });
    await insertBookToTag({ book_id: 1, tag_id: 1 });
    await insertBookToTag({ book_id: 1, tag_id: 2 });
    const em = newEntityManager();
    const t1 = await em.load(Tag, "t:1");
    t1.name = "t11";
    await em.flush();
    const rows = await select("comments");
    expect(rows[0]).toMatchObject({ parent_tags: "reviews=1-t11-t2" });
  });

  it("can react through recursive parents", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertAuthor({ first_name: "a2", mentor_id: 1 });
    await insertAuthor({ first_name: "a3", mentor_id: 2 });
    await insertAuthor({ first_name: "a4", mentor_id: 3 });
    {
      const em = newEntityManager();
      const a1 = await em.load(Author, "a:1");
      a1.firstName = "a1++";
      await em.flush();
      const rows = await select("authors");
      expect(rows[3]).toMatchObject({ mentor_names: "a3, a2, a1++" });
    }
    // Same but unhook the mentor
    {
      const em = newEntityManager();
      const a3 = await em.load(Author, "a:3");
      a3.mentor.set(undefined);
      await em.flush();
      const rows = await select("authors");
      expect(rows[0]).toMatchObject({ mentor_names: null });
      expect(rows[1]).toMatchObject({ mentor_names: "a1++" });
      expect(rows[2]).toMatchObject({ mentor_names: null });
      expect(rows[3]).toMatchObject({ mentor_names: "a3" });
    }
  });

  it("can react through recursive children", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertAuthor({ first_name: "a2", mentor_id: 1 });
    await insertAuthor({ first_name: "a3", mentor_id: 2 });
    await insertAuthor({ first_name: "a4", mentor_id: 3 });
    {
      const em = newEntityManager();
      const a4 = await em.load(Author, "a:4");
      a4.firstName = "a4++";
      await em.flush();
      let rows = await select("authors");
      expect(rows[0]).toMatchObject({ mentee_names: "a2, a3, a4++" });
    }
    // Same but unhook the mentor
    {
      const em = newEntityManager();
      const a3 = await em.load(Author, "a:3");
      a3.mentor.set(undefined);
      await em.flush();
      let rows = await select("authors");
      expect(rows[0]).toMatchObject({ id: 1, mentee_names: "a2" });
      expect(rows[1]).toMatchObject({ id: 2, mentor_id: 1, mentee_names: null });
      expect(rows[2]).toMatchObject({ id: 3, mentor_id: null, mentee_names: "a4++" });
      expect(rows[3]).toMatchObject({ id: 4, mentor_id: 3, mentee_names: null });
    }
  });

  it("reacts to soft deletion and resurrection through recursive relations", async () => {
    // Given three Authors in a mentor chain with current persisted reactive fields
    const em = newEntityManager();
    const a1 = newAuthor(em, { firstName: "a1" });
    // And a2 is both a mentee of a1 and a mentor of a3
    const a2 = newAuthor(em, { firstName: "a2", mentor: a1 });
    // And a3 observes both ancestors through mentorsRecursive
    newAuthor(em, { firstName: "a3", mentor: a2 });
    await em.flush();

    // When the middle Author is soft-deleted without changing its name or mentor
    a2.softDelete();
    await em.flush();

    // Then a1 loses the branch, while a3 still sees a1 through its soft-deleted mentor
    expect(await select("authors")).toMatchObject([
      { id: 1, mentee_names: null },
      { id: 2, mentor_names: "a1", mentee_names: "a3" },
      { id: 3, mentor_names: "a1" },
    ]);

    // When the middle Author is resurrected
    a2.deletedAt = undefined;
    await em.flush();

    // Then both recursive directions have their original membership
    expect(await select("authors")).toMatchObject([
      { id: 1, mentee_names: "a2, a3" },
      { id: 2, mentor_names: "a1", mentee_names: "a3" },
      { id: 3, mentor_names: "a2, a1" },
    ]);
  });

  it("throws validation rules instead of NPEs in lambdas accessing unset required relations", async () => {
    const em = newEntityManager();
    newBook(em, { author: noValue() });
    await expect(em.flush()).rejects.toThrow("Book#1 author is required");
  });

  it("still throws valid NPEs in lambdas", async () => {
    const em = newEntityManager();
    const b1 = newBook(em);
    b1.transientFields.throwNpeInSearch = true;
    await expect(em.flush()).rejects.toThrow("Cannot read properties of undefined (reading 'willFail')");
  });

  it("still throws valid NPEs during em.recalc", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const b1 = await em.load(Book, "b:1");
    b1.transientFields.throwNpeInSearch = true;
    await expect(em.recalc(b1)).rejects.toThrow("Cannot read properties of undefined (reading 'willFail')");
  });

  it("cache invalidates transitive RFs", async () => {
    const em = newEntityManager();
    const p = newPublisher(em);
    const a = newAuthor(em);
    const b1 = newBook(em, { title: "b1", reviews: [{ rating: 2 }] });
    const b2 = newBook(em, { title: "b2", reviews: [{ rating: 1 }] });
    // Given we've accessed (and cached) two RFs, where one depends on the other
    expect(a.favoriteBook.get).toMatchEntity(b1);
    expect(p.titlesOfFavoriteBooks.get).toBe("b1");
    // When we change the dependent RF
    b2.reviews.get[0].rating = 3;
    // Then the downstream RF changes *without* first accessing `favoriteBook` (accessing `favoriteBook`
    // would, as a side effect, realize it's dirty and invalidate `titlesOfFavoriteBooks`, but we want to
    // test the scenario where the "middle" RF is not accessed)
    expect(p.titlesOfFavoriteBooks.get).toBe("b2");
    // And, yes, favoriteBook was re-calced as well
    expect(a.favoriteBook.get).toMatchEntity(b2);
  });

  it("cache invalidates on o2m paths in RFs", async () => {
    const em = newEntityManager();
    const p = newPublisher(em);
    const b1 = newBook(em);
    newBookAdvance(em, { publisher: p, book: b1 });
    // Given we'd called (and cached) a RF that depends on an o2m path
    expect(p.bookAdvanceTitlesSnapshot.get).toBe("LargePublisher 1,PENDING");
    expect(p.transientFields.bookAdvanceTitlesSnapshotCalcs).toBe(1);
    // When we add a new BA in the same/initial EM
    newBookAdvance(em, { publisher: p, book: b1 });
    // Then it's recalced
    expect(p.bookAdvanceTitlesSnapshot.get).toBe("LargePublisher 1,PENDING,PENDING");
    expect(p.transientFields.bookAdvanceTitlesSnapshotCalcs).toBe(2);
    // But if we don't change anything, it's not recalced
    expect(p.bookAdvanceTitlesSnapshot.get).toBe("LargePublisher 1,PENDING,PENDING");
    expect(p.transientFields.bookAdvanceTitlesSnapshotCalcs).toBe(2);
    // And if we change the name, it's recalced again
    p.name = "p1";
    expect(p.bookAdvanceTitlesSnapshot.get).toBe("p1,PENDING,PENDING");
    expect(p.transientFields.bookAdvanceTitlesSnapshotCalcs).toBe(3);
  });

  it("cache invalidates on solely o2m paths in RFs", async () => {
    const em = newEntityManager();
    const p = newPublisher(em);
    const b1 = newBook(em);
    newBookAdvance(em, { publisher: p, book: b1 });
    // Given we'd called (and cached) a RF that depends on an o2m path
    expect(p.numberOfBookAdvancesSnapshot.get).toBe("1");
    expect(p.transientFields.numberOfBookAdvancesSnapshotCalcs).toBe(1);
    // When we add a new BA in the same/initial EM
    newBookAdvance(em, { publisher: p, book: b1 });
    // Then it's recalced
    expect(p.numberOfBookAdvancesSnapshot.get).toBe("2");
    expect(p.transientFields.numberOfBookAdvancesSnapshotCalcs).toBe(2);
  });

  it("recalculates when an immutable dependency changes before the first flush", async () => {
    const em = newEntityManager();
    const a = newAuthor(em, { age: 10 });
    // Given a new author whose `tagsOfAllBooks` cached a value using immutable `Author.age`
    expect(a.tagsOfAllBooks.get).toBe("age-10");
    // When we change the author's age before the first flush
    a.age = 20;
    // Then `CacheManager` clears the cached value so `.get` reflects the new age without flushing
    expect(a.tagsOfAllBooks.get).toBe("age-20");
  });

  it("saves the latest reactive value when a hook sets an immutable field on a new entity", async () => {
    // Given a new author whose `tagsOfAllBooks` includes their immutable `age`
    const em = newEntityManager();
    const a = newAuthor(em);
    // And a `beforeCreate` hook sets the age, after `em.flush` has already calculated `tagsOfAllBooks`
    a.transientFields.ageInBeforeCreate = { age: 30 };
    // When we flush
    await em.flush();
    // Then Joist saves `tagsOfAllBooks` with the author's age
    const [row] = await select("authors");
    expect(row.tags_of_all_books).toBe("age-30");
  });

  it("saves the latest reactive value when a hook clears an immutable field on a new entity", async () => {
    // Given a new author whose `tagsOfAllBooks` includes their initial immutable `age`
    const em = newEntityManager();
    const a = newAuthor(em, { age: 30 });
    // And a `beforeCreate` hook clears the age, after `em.flush` has already calculated `tagsOfAllBooks`
    a.transientFields.ageInBeforeCreate = { age: undefined };
    // When we flush
    await em.flush();
    // Then Joist saves `tagsOfAllBooks` without the cleared age
    const [row] = await select("authors");
    expect(row.age).toBeNull();
    expect(row.tags_of_all_books).toBeNull();
  });

  it("saves a related entity's reactive value when a hook sets an immutable field on a new entity", async () => {
    // Given a review that is public only when its new, graduated author has an immutable `age` of at least 21
    const em = newEntityManager();
    const a = newAuthor(em, { graduated: jan1 });
    newBookReview(em, { book: { author: a } });
    // And a `beforeCreate` hook sets the author's age, after `em.flush` has already calculated `isPublic`
    a.transientFields.ageInBeforeCreate = { age: 30 };
    // When we flush
    await em.flush();
    // Then Joist saves the review as public
    const [row] = await select("book_reviews");
    expect(row.is_public).toBe(true);
  });

  it("saves a parent's reactive value when a hook sets an immutable foreign key on a new child", async () => {
    // Given an existing book whose `search` field includes its highest review rating
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const book = await em.load(Book, "b:1");
    // And a `beforeCreate` hook sets the immutable `book` foreign key on a new review
    const review = em.createPartial(BookReview, { rating: 5 });
    review.transientFields.bookInBeforeCreate = book;
    // When we flush
    await em.flush();
    // Then the parent book recalculates and saves its `search` value with the new review's rating
    const [row] = await select("books");
    expect(row.search).toBe("a1 b1 5");
  });

  it("preserves the sorted collection cache when recalculating an unchanged reactive field", async () => {
    // Given an author whose book count has already been calculated
    await insertAuthor({ first_name: "a1", number_of_books: 2 });
    // And two books whose insertion order differs from their display order
    await insertBook({ title: "b1", author_id: 1, order: 2 });
    await insertBook({ title: "b2", author_id: 1, order: 1 });
    const em = newEntityManager();
    const a = await em.load(Author, "a:1", "books");
    await a.numberOfBooks.load();
    const books = a.books.get;
    // When the count is explicitly recalculated without changing any books
    await a.numberOfBooks.load();
    // Then the calculation's no-op write does not evict the sorted books
    expect(a.books.get === books).toBe(true);
  });

  it("does not recalculate a cached reactive field for a normalized no-op dependency write", async () => {
    // Given an author with a cached book count that also depends on firstName
    await insertAuthor({ first_name: "a1", number_of_books: 0 });
    const em = newEntityManager();
    const a = await em.load(Author, "a:1", "books");
    await a.numberOfBooks.load();
    const calculations = a.transientFields.numberOfBooksCalcInvoked;
    // When firstName is assigned a value that sanitizes to its current value
    a.firstName = " a1 ";
    void a.numberOfBooks.get;
    // Then the cached calculation is reused
    expect(a.transientFields.numberOfBooksCalcInvoked).toBe(calculations);
  });

  it("reuses a cached derived array for an equal array dependency write", async () => {
    // Given an author with cached uppercase nicknames
    await insertAuthor({ first_name: "a1", nick_names: ["one", "two"] });
    const em = newEntityManager();
    const a = await em.load(Author, "a:1");
    const upper = await a.nickNamesUpper.load();
    // When the nicknames are assigned an equal but distinct array
    a.nickNames = ["one", "two"];
    // Then field equality preserves the derived array's identity
    expect(a.nickNamesUpper.get).toBe(upper);
  });

  it("updates a cached derived value when a dependency changes", async () => {
    // Given an author with cached search text based on a book's title
    await insertAuthor({ first_name: "a1" });
    // And a persisted book included in the search text
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const a = await em.load(Author, "a:1", "books");
    await a.search.load();
    // When the book's title changes
    a.books.get[0].title = "b2";
    // Then the cached search text reflects the new title immediately
    expect(a.search.get).toBe("a:1 a1 b2");
  });

  it("updates a cached derived value when a dirty dependency reverts to its original value", async () => {
    // Given an author with cached search text based on a persisted book
    await insertAuthor({ first_name: "a1" });
    // And a book with its original title
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const a = await em.load(Author, "a:1", "books");
    const b = a.books.get[0];
    await a.search.load();
    // And search text has been cached for a dirty title
    b.title = "b2";
    void a.search.get;
    // When the title reverts to its persisted value
    b.title = "b1";
    // Then the cached search text reflects the original title immediately
    expect(a.search.get).toBe("a:1 a1 b1");
  });

  it("clears an application intermediate cache lazily on the next read and resumes tracking on recalculation", async () => {
    // Given an author whose book count has populated an application-owned cache
    const em = newEntityManager();
    const author = newAuthor(em);
    await em.flush();
    await author.numberOfBooks.load();
    expect(author.transientFields.numberOfBooksCache).toBe(0);
    // When a book joins the author's collection
    newBook(em, { author });
    // Then the intermediate cache stays intact until the next read
    expect(author.transientFields.numberOfBooksCache).toBe(0);
    // When the field is read from the new membership
    const count = author.numberOfBooks.get;
    // Then onInvalidate cleared the old cache and the application cache was rebuilt with the new count
    expect(count).toBe(1);
    expect(author.transientFields.numberOfBooksCache).toBe(1);
    // When another book joins after recalculation and we read again
    newBook(em, { author });
    expect(author.transientFields.numberOfBooksCache).toBe(1);
    // Then lazy invalidation clears the rebuilt cache and recalculates
    expect(author.numberOfBooks.get).toBe(2);
    expect(author.transientFields.numberOfBooksCache).toBe(2);
  });

  it("preserves an application intermediate cache for unrelated writes", async () => {
    // Given an author with a cached book count
    const em = newEntityManager();
    const author = newAuthor(em);
    await em.flush();
    await author.numberOfBooks.load();
    let invalidations = 0;
    author.transientFields.onNumberOfBooksInvalidate = () => {
      invalidations++;
    };
    // When a field outside the count's dependencies changes and we read again
    author.lastName = "Changed";
    expect(author.numberOfBooks.get).toBe(0);
    // Then the cached intermediate value survives without running onInvalidate
    expect(invalidations).toBe(0);
    expect(author.transientFields.numberOfBooksCache).toBe(0);
  });

  it("keeps one entity's factory value when another entity recalculates the same field", async () => {
    // Given Ann's factory pins her book count to 10
    const em = newEntityManager();
    const ann = newAuthor(em, { firstName: "Ann", withNumberOfBooks: 10 });
    // And Bob has calculated his own book count
    const bob = newAuthor(em, { firstName: "Bob" });
    expect(bob.numberOfBooks.get).toBe(0);
    // And we count Bob's onInvalidate calls
    let invalidations = 0;
    bob.transientFields.onNumberOfBooksInvalidate = () => {
      invalidations++;
    };
    // When both authors gain a book
    newBook(em, { author: ann });
    newBook(em, { author: bob });
    // Then Bob's onInvalidate has not fired yet before flush or read
    expect(invalidations).toBe(0);
    // When we flush
    await em.flush();
    // Then Bob's onInvalidate fired once during flush, Ann keeps her pinned count, and Bob saves his recalculated count
    expect(invalidations).toBe(1);
    expect(ann.numberOfBooks.get).toBe(10);
    expect(bob.numberOfBooks.get).toBe(1);
    expect(await select("authors")).toMatchObject([{ number_of_books: 10 }, { number_of_books: 1 }]);
  });

  it("keeps a factory value after the field's dependencies change", async () => {
    // Given an author whose factory pins nickNamesUpper to a value that doesn't match its nickNames
    const em = newEntityManager();
    const author = newAuthor(em, { nickNames: ["n1"], withNickNamesUpper: ["PINNED"] });
    expect(author.nickNamesUpper.get).toEqual(["PINNED"]);
    // When the author's nickNames change
    author.nickNames = ["n2"];
    // Then the author still returns the pinned value
    expect(author.nickNamesUpper.get).toEqual(["PINNED"]);
    // When we flush
    await em.flush();
    // Then the author returns and saves the pinned value
    expect(author.nickNamesUpper.get).toEqual(["PINNED"]);
    expect(await select("authors")).toMatchObject([{ nick_names_upper: ["PINNED"] }]);
  });

  it("load returns the stored value when no mutation might have changed it", async () => {
    // Given an author whose stored book count is stale in the database
    await insertAuthor({ first_name: "a1", number_of_books: 1 });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 1 });
    const em = newEntityManager();
    const a1 = await em.load(Author, "a:1");
    // When the field is loaded, without anything in the em changing
    const count = await a1.numberOfBooks.load();
    // Then it returns the stored count, instead of loading the author's books
    expect(count).toBe(1);
  });

  it("invalidates an inherited transitive reactive field across publisher subtypes", () => {
    // Given small (fewest books) and large (most books) publishers with cached favoriteAuthorName
    const em = newEntityManager();
    const small = newSmallPublisher(em);
    newAuthor(em, { publisher: small, firstName: "Ann", books: [{}] });
    const bob = newAuthor(em, { publisher: small, firstName: "Bob" });
    const large = newLargePublisher(em);
    newAuthor(em, { publisher: large, firstName: "Cat", books: [{}] });
    const dan = newAuthor(em, { publisher: large, firstName: "Dan" });
    expect(small.favoriteAuthorName.get).toBe("Bob");
    expect(large.favoriteAuthorName.get).toBe("Cat");
    // When Bob and Dan each publish two books, changing each publisher's favoriteAuthor
    newBook(em, { author: bob });
    newBook(em, { author: bob });
    newBook(em, { author: dan });
    newBook(em, { author: dan });
    // Then both subtypes reflect their new favorite authors immediately
    expect(small.favoriteAuthorName.get).toBe("Ann");
    expect(large.favoriteAuthorName.get).toBe("Dan");
  });

  it("recalculates and flushes a field after a second edit invalidates its cache", async () => {
    // Given a persisted book and an author whose search field has no onInvalidate callback
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1", "books");
    const book = author.books.get[0];
    // And we edit the book's title and read author.search so it caches the calculated text
    book.title = "b2";
    expect(author.search.get).toBe("a:1 a1 b2");
    // When the book's title changes again and we flush without reading search first
    book.title = "b3";
    await em.flush();
    // Then Joist recalculates and saves the latest search text
    const [row] = await select("authors");
    expect(row.search).toBe("a:1 a1 b3");
    expect(author.search.get).toBe("a:1 a1 b3");
  });
});
