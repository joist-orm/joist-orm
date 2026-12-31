import { Plugin, ensureLoaded, isLoaded, withLoaded } from "joist-orm";
import { Author, Book, BookReview, Entity, EntityManager, newAuthor, newBook, newBookReview } from "src/entities";
import {
  del,
  insertAuthor,
  insertAuthorToBestReview,
  insertAuthorToMenteesClosure,
  insertBook,
  insertBookReview,
  select,
} from "src/entities/inserts";
import { newEntityManager, queries, resetQueryCount } from "src/testEm";

describe("ReactiveManyToMany", () => {
  describe("loading behavior", () => {
    it("returns freshly calculated best reviews during validation without saving them", async () => {
      // Given an author whose stored best reviews omit a five-star review
      await insertAuthor({ first_name: "Ann" });
      await insertBook({ title: "Draft", author_id: 1 });
      await insertBookReview({ book_id: 1, rating: 5 });
      const em = newEntityManager();
      const author = await em.load(Author, "a:1", "bestReviews");
      // And a plugin that requests fresh reviews during validation
      let reviews: readonly BookReview[] | undefined;
      class CheckReviews extends Plugin {
        async afterValidate(): Promise<void> {
          reviews = await author.bestReviews.load({ forceReload: true });
        }
      }
      em.addPlugin(new CheckReviews());
      // When Joist validates a change to the author's name
      author.firstName = "Anne";
      await em.flush();
      // Then the plugin sees the five-star review once and the stored membership stays empty
      expect(reviews).toMatchEntity(["br:1"]);
      expect(author.transientFields.bestReviewsCalcInvoked).toBe(1);
      expect(await select("authors_to_best_reviews")).toEqual([]);
    });

    it("can be accessed if implicitly loaded", async () => {
      const em = newEntityManager();
      // Given a new author with a book that has a 5-star review
      const a = newAuthor(em, {
        books: [{ reviews: [{ rating: 5 }] }],
      });
      const [b] = a.books.get;
      const [r] = b.reviews.get;
      // Then we can access bestReviews because the hint is in-memory
      expect(a.bestReviews.get).toMatchEntity([r]);
    });

    it("cannot be accessed if new/unloaded", async () => {
      // Given a new author that gains an existing book whose reviews aren't loaded
      await insertAuthor({ first_name: "a1" });
      await insertBook({ author_id: 1, title: "b1" });
      const em = newEntityManager();
      const a = em.create(Author, { firstName: "a1" });
      const b = await em.load(Book, "b:1");
      a.books.add(b);
      // Then reading bestReviews throws because it hasn't been derived yet
      expect(() => a.bestReviews.get).toThrow("Author#1.bestReviews has not been derived yet");
    });

    it("returns empty array for new author with no reviews", async () => {
      const em = newEntityManager();
      const a = newAuthor(em, {});
      expect(a.bestReviews.get).toEqual([]);
    });

    it("filters reviews below threshold", async () => {
      const em = newEntityManager();
      const a = newAuthor(em, {
        // 1 included, 2 excluded
        books: [{ reviews: [{ rating: 5 }, { rating: 4 }, { rating: 3 }] }],
      });
      const [b] = a.books.get;
      const [br1] = b.reviews.get;
      expect(a.bestReviews.get).toMatchEntity([br1]);
    });

    it("throws when accessing get before loading", async () => {
      await insertAuthor({ first_name: "a1" });
      const em = newEntityManager();
      const a = await em.load(Author, "a:1");
      expect(() => (a.bestReviews as any).get).toThrow("Author:1.bestReviews has not been loaded yet");
    });

    it("load shallow populates the relation", async () => {
      // Given an author with two reviews
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertBookReview({ book_id: 1, rating: 4 });
      await insertBookReview({ book_id: 1, rating: 5 });
      // And only one of them has been derived as a best review
      await insertAuthorToBestReview({ author_id: 1, book_review_id: 2 });
      const em = newEntityManager();
      // When we populate bestReviews
      const a = await em.load(Author, "a:1", "bestReviews");
      // Then it has only the 1 book review
      expect(a.bestReviews.get.length).toBe(1);
      // And we only have 1 BookReview in memory
      expect(em.entities).toMatchEntity(["a:1", "br:2"]);
      // And we did not invoke the calculation
      expect(a.transientFields.bestReviewsCalcInvoked).toBe(0);
    });

    it("load fully populates forceReload", async () => {
      // Given an author with two reviews
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertBookReview({ book_id: 1, rating: 4 });
      await insertBookReview({ book_id: 1, rating: 5 });
      // And only one of them has been derived as a best review
      await insertAuthorToBestReview({ author_id: 1, book_review_id: 2 });
      const em = newEntityManager();
      const a = await em.load(Author, "a:1");
      // When we call forceReload
      const reviews = await a.bestReviews.load({ forceReload: true });
      // Then only the best review is returned
      expect(reviews.length).toBe(1);
      // And we pulled both into memory
      expect(entitiesSorted(em)).toMatchEntity(["a:1", "b:1", "br:1", "br:2"]);
      // And we recalc
      expect(a.transientFields.bestReviewsCalcInvoked).toBe(1);
    });

    it("load fully populates when dirty", async () => {
      // Given an author with two reviews
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertBookReview({ book_id: 1, rating: 4 });
      await insertBookReview({ book_id: 1, rating: 5 });
      // And only one of them has been derived as a best review
      await insertAuthorToBestReview({ author_id: 1, book_review_id: 2 });
      const em = newEntityManager();
      // When we first load the 1st review, and change its rating
      const br1 = await em.load(BookReview, "br:1");
      br1.rating = 6;
      // Then we load bestReviews
      const a = await em.load(Author, "a:1");
      const bestReviews = await a.bestReviews.load();
      // It knows it needs to do a full populate & recalc
      expect(bestReviews).toMatchEntity([br1, "br:2"]);
      expect(entitiesSorted(em)).toMatchEntity(["a:1", "b:1", "br:1", "br:2"]);
      expect(a.transientFields.bestReviewsCalcInvoked).toBe(1);
    });
  });

  describe("reactive recalculation", () => {
    it("recalculates when rating changes across threshold", async () => {
      const em = newEntityManager();
      const a = newAuthor(em, { books: [{ reviews: [{ rating: 4 }] }] });
      await em.flush();
      // Initially not in bestReviews
      expect(a.bestReviews.get).toEqual([]);
      // Change rating to 5
      const [b] = a.books.get;
      const [r] = b.reviews.get;
      r.rating = 5;
      // Now should be included
      expect(a.bestReviews.get).toMatchEntity([r]);
    });

    it("recalculates when review is added", async () => {
      const em = newEntityManager();
      const a = newAuthor(em, { books: [{}] });
      await em.flush();
      expect(a.bestReviews.get).toEqual([]);
      // Add a 5-star review
      const [b] = a.books.get;
      const r = newBookReview(em, { book: b, rating: 5 });
      expect(a.bestReviews.get).toMatchEntity([r]);
    });

    it("recalculates when review is removed", async () => {
      const em = newEntityManager();
      const a = newAuthor(em, {
        books: [{ reviews: [{ rating: 5 }] }],
      });
      await em.flush();
      const [b] = a.books.get;
      const [r] = b.reviews.get;
      expect(a.bestReviews.get).toMatchEntity([r]);
      // Delete the review
      em.delete(r);
      expect(a.bestReviews.get).toEqual([]);
    });

    it("recalculates when book is added to author", async () => {
      const em = newEntityManager();
      const a = newAuthor(em, {});
      const b = newBook(em, { title: "b1", author: a, reviews: [{ rating: 5 }] });
      await em.flush();
      expect(a.bestReviews.get).toMatchEntity([b.reviews.get[0]]);
    });

    it("recalculates when book is removed from author", async () => {
      const em = newEntityManager();
      const a1 = newAuthor(em, {
        books: [{ reviews: [{ rating: 5 }] }],
      });
      const a2 = newAuthor(em, {});
      await em.flush();
      const [b] = a1.books.get;
      expect(a1.bestReviews.get.length).toBe(1);
      // Move book to different author
      b.author.set(a2);
      expect(a1.bestReviews.get).toEqual([]);
    });

    it("other side reflects changes in real-time as ratings change", async () => {
      // Given an author with two reviews
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertBookReview({ book_id: 1, rating: 4 });
      await insertBookReview({ book_id: 1, rating: 5 });
      await insertAuthorToBestReview({ author_id: 1, book_review_id: 2 });
      const em = newEntityManager();
      // When we load the author & review
      const a = await em.load(Author, "a:1", "bestReviews");
      const br1 = await em.load(BookReview, "br:1", "bestReviewAuthors");
      // Initially br1 is not a "best review" so the other side is empty
      expect(br1.bestReviewAuthors.get).toEqual([]);
      // When the rating changes to 5 (above threshold)
      br1.rating = 5;
      // Then the controlling side (Author.bestReviews) is initially stale
      expect(a.bestReviews.get).toMatchEntity(["br:2"]);
      // But when we reload it
      await a.bestReviews.load();
      // Then it knows it needs to recalc
      expect(a.bestReviews.get).toMatchEntity([br1, "br:2"]);
      // And the other side (BookReview.bestReviewAuthors) reflects this in real-time
      expect(br1.bestReviewAuthors.get).toMatchEntity([a]);
      // When the rating drops back below threshold
      br1.rating = 3;
      // Then both sides reflect the change
      expect(a.bestReviews.get).toMatchEntity(["br:2"]);
      expect(br1.bestReviewAuthors.get).toMatchEntity([]);
    });
  });

  it("recalculates stale members once we load the missing data", async () => {
    // Given an author with a stored best review, whose books aren't loaded
    await insertAuthor({ first_name: "a1" });
    await insertBook({ author_id: 1, title: "b1" });
    await insertBookReview({ book_id: 1, rating: 5 });
    await insertAuthorToBestReview({ author_id: 1, book_review_id: 1 });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1", "bestReviews");
    // And the author gains a second five-star review
    newBook(em, { author, reviews: [{ rating: 5 }] });
    // And we read the stored members, because we can't recalculate them until the books load
    expect(author.bestReviews.get.length).toBe(1);
    // When we load the author's books and reviews
    await author.populate({ books: "reviews" });
    // Then we get both reviews
    expect(author.bestReviews.get.length).toBe(2);
  });

  it("recalculates stale members once we load missing data, even if em.populate ran after a mutation", async () => {
    // Given an author with a stored best review, whose best reviews and books aren't loaded
    await insertAuthor({ first_name: "a1" });
    await insertBook({ author_id: 1, title: "b1" });
    await insertBookReview({ book_id: 1, rating: 5 });
    await insertAuthorToBestReview({ author_id: 1, book_review_id: 1 });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    // And the author gains a second five-star review before we populate the stored members
    newBook(em, { author, reviews: [{ rating: 5 }] });
    const loaded = await em.populate(author, "bestReviews");
    expect(loaded.bestReviews.get.length).toBe(1);
    // When we load the author's books and reviews
    await author.populate({ books: "reviews" });
    // Then we get both reviews
    expect(loaded.bestReviews.get.length).toBe(2);
  });

  it("stays loaded during a pending mutation and after a no-op flush", async () => {
    // Given an author whose stored best reviews are loaded while their books aren't loaded, and a second author
    await insertAuthor({ first_name: "a1" });
    await insertAuthor({ id: 2, first_name: "a2" });
    await insertBook({ author_id: 1, title: "b1" });
    await insertBookReview({ book_id: 1, rating: 5 });
    await insertAuthorToBestReview({ author_id: 1, book_review_id: 1 });
    const em = newEntityManager();
    const a1 = await em.load(Author, "a:1", "bestReviews");
    const a2 = await em.load(Author, "a:2");
    // When a2 gains and immediately deletes a book, marking Author.bestReviews dirty without recalculating a1 on flush
    const tempBook = newBook(em, { author: a2, reviews: [{ rating: 5 }] });
    em.delete(tempBook);
    // Then a1's best reviews stay loaded and readable via withLoaded and ensureLoaded
    expect(a1.bestReviews.isLoaded).toBe(true);
    expect(withLoaded(a1).bestReviews.length).toBe(1);
    expect(ensureLoaded(a1, "bestReviews").bestReviews.get.length).toBe(1);
    // When we flush with no database writes
    await em.flush();
    // Then a1's best reviews still report themselves as loaded and return the stored review without crashing
    expect(a1.bestReviews.isLoaded).toBe(true);
    expect(a1.bestReviews.get.length).toBe(1);
  });

  it("stays loaded for withLoaded and ensureLoaded when we populate it after a mutation", async () => {
    // Given an author who has a stored best review and unloaded books
    await insertAuthor({ first_name: "a1" });
    await insertBook({ author_id: 1, title: "b1" });
    await insertBookReview({ book_id: 1, rating: 5 });
    await insertAuthorToBestReview({ author_id: 1, book_review_id: 1 });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    // And the author gains a second five-star review, which might change bestReviews
    newBook(em, { author, reviews: [{ rating: 5 }] });
    // When we populate bestReviews
    const { bestReviews } = await withLoaded(author.populate("bestReviews"));
    // Then it reports itself as loaded and we can read the stored review
    expect(author.bestReviews.isLoaded).toBe(true);
    expect(isLoaded(author, "bestReviews")).toBe(true);
    expect(bestReviews.length).toBe(1);
    expect(ensureLoaded(author, "bestReviews").bestReviews.get.length).toBe(1);
  });

  it("updates the inverse side when bestReviews recalculates during load", async () => {
    // Given an author whose books and reviews are loaded while bestReviews isn't loaded
    await insertAuthor({ id: 1, first_name: "a1" });
    await insertBook({ author_id: 1, title: "b1" });
    await insertBookReview({ book_id: 1, rating: 5 });
    await insertBookReview({ id: 2, book_id: 1, rating: 3 });
    await insertAuthorToBestReview({ author_id: 1, book_review_id: 1 });
    const em = newEntityManager();
    const a1 = await em.load(Author, "a:1", { books: { reviews: "bestReviewAuthors" } });
    const review2 = a1.books.get[0].reviews.get[1];
    // And review2's rating rises to 5 so it now qualifies as a best review
    review2.rating = 5;
    // When we load a1's bestReviews, recalculating membership from the already-loaded books and reviews
    await a1.bestReviews.load();
    // Then review2's inverse collection includes a1
    expect(review2.bestReviewAuthors.get).toMatchEntity([a1]);
  });

  it("updates the inverse side's get when we read getWithDeleted first after soft-deleting an author", async () => {
    // Given a five-star review, and we already read both its active and with-deleted inverse author lists
    await insertAuthor({ id: 1, first_name: "a1" });
    await insertBook({ author_id: 1, title: "b1" });
    await insertBookReview({ book_id: 1, rating: 5 });
    await insertAuthorToBestReview({ author_id: 1, book_review_id: 1 });
    const em = newEntityManager();
    const review = await em.load(BookReview, "br:1", "bestReviewAuthors");
    const [author] = review.bestReviewAuthors.get;
    expect(review.bestReviewAuthors.getWithDeleted).toMatchEntity([author]);
    // When we soft-delete the author and read getWithDeleted first
    author.deletedAt = new Date();
    expect(review.bestReviewAuthors.getWithDeleted).toMatchEntity([author]);
    // Then get hides the soft-deleted author
    expect(review.bestReviewAuthors.get).toEqual([]);
  });

  it("hides a deleted review from get when a caller reads getWithDeleted first", async () => {
    // Given an author with a five-star review
    await insertAuthor({ id: 1, first_name: "a1" });
    await insertBook({ author_id: 1, title: "b1" });
    await insertBookReview({ book_id: 1, rating: 5 });
    await insertAuthorToBestReview({ author_id: 1, book_review_id: 1 });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1", "bestReviews");
    // And we already read both its active and with-deleted lists
    const [review] = author.bestReviews.get;
    expect(author.bestReviews.getWithDeleted).toMatchEntity([review]);
    // When we delete the review and read getWithDeleted first
    em.delete(review);
    expect(author.bestReviews.getWithDeleted).toMatchEntity([review]);
    // Then get hides the deleted review
    expect(author.bestReviews.get).toEqual([]);
  });

  it("does not re-query on repeated em.populate calls while dirty", async () => {
    // Given an author with a stored best review whose books aren't loaded
    await insertAuthor({ first_name: "a1" });
    await insertBook({ author_id: 1, title: "b1" });
    await insertBookReview({ book_id: 1, rating: 5 });
    await insertAuthorToBestReview({ author_id: 1, book_review_id: 1 });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    // And the author gains a second five-star review before we populate the stored members
    newBook(em, { author, reviews: [{ rating: 5 }] });
    await em.populate(author, "bestReviews");
    // When we populate bestReviews again while the books are still unloaded
    resetQueryCount();
    await em.populate(author, "bestReviews");
    // Then Joist reuses the loaded join rows without issuing another query
    expect(queries).toEqual([]);
  });

  describe("persistence", () => {
    it("persists new join table rows on flush", async () => {
      const em = newEntityManager();
      newAuthor(em, { books: [{ reviews: [{ rating: 5 }] }] });
      await em.flush();
      // Check join table has the row
      const rows = await select("authors_to_best_reviews");
      expect(rows).toMatchObject([{ author_id: 1, book_review_id: 1 }]);
    });

    it("deletes join table rows on flush when review drops below threshold", async () => {
      const em = newEntityManager();
      const a = newAuthor(em, { books: [{ reviews: [{ rating: 5 }] }] });
      await em.flush();
      // Verify row exists
      let rows = await select("authors_to_best_reviews");
      expect(rows.length).toBe(1);
      // Drop rating below threshold
      const [b] = a.books.get;
      const [r] = b.reviews.get;
      r.rating = 4;
      await em.flush();
      // Verify row deleted
      rows = await select("authors_to_best_reviews");
      expect(rows.length).toBe(0);
    });
  });

  describe("deleted entities", () => {
    it("filters by default", async () => {
      const em = newEntityManager();
      const a = newAuthor(em, {
        books: [{ reviews: [{ rating: 5 }] }],
      });
      await em.flush();
      const [b] = a.books.get;
      const [r] = b.reviews.get;
      expect(a.bestReviews.get).toMatchEntity([r]);
      // Delete the review
      em.delete(r);
      expect(a.bestReviews.get).toEqual([]);
    });

    it("included by getWithDeleted", async () => {
      const em = newEntityManager();
      const a = newAuthor(em, {
        books: [{ reviews: [{ rating: 5 }] }],
      });
      await em.flush();
      const [b] = a.books.get;
      const [r] = b.reviews.get;
      em.delete(r);
      expect(a.bestReviews.getWithDeleted).toMatchEntity([r]);
    });

    it("hides a soft-deleted member from get when a caller reads getWithDeleted first", async () => {
      // Given a mentor and mentee with a persisted closure row, and we load only the closure
      await insertAuthor({ id: 1, first_name: "m1" });
      await insertAuthor({ id: 2, first_name: "m2", mentor_id: 1 });
      await insertAuthorToMenteesClosure({ mentor_id: 1, mentee_id: 1 });
      await insertAuthorToMenteesClosure({ mentor_id: 1, mentee_id: 2 });
      const em = newEntityManager();
      const mentor = await em.load(Author, "a:1", "menteesClosure");
      const [, mentee] = mentor.menteesClosure.get;
      expect(mentor.menteesClosure.getWithDeleted).toMatchEntity([mentor, mentee]);
      // When we soft-delete the mentee and a caller reads getWithDeleted first
      mentee.deletedAt = new Date();
      expect(mentor.menteesClosure.getWithDeleted).toMatchEntity([mentor, mentee]);
      // Then get hides the soft-deleted mentee
      expect(mentor.menteesClosure.get).toMatchEntity([mentor]);
      // When we restore the mentee
      mentee.deletedAt = undefined;
      // Then get includes the mentee again
      expect(mentor.menteesClosure.get).toMatchEntity([mentor, mentee]);
    });
  });

  describe("read-only enforcement", () => {
    it("throws on set()", async () => {
      const em = newEntityManager();
      const a = newAuthor(em, {});
      expect(() => (a.bestReviews as any).set([])).toThrow("Cannot set");
    });
  });

  describe("caching", () => {
    it("caches calculation result", async () => {
      const em = newEntityManager();
      const a = newAuthor(em, {
        books: [{ reviews: [{ rating: 5 }] }],
      });
      // Reset counter
      a.transientFields.bestReviewsCalcInvoked = 0;
      // First access
      a.bestReviews.get;
      expect(a.transientFields.bestReviewsCalcInvoked).toBe(1);
      // Second access should use cache
      a.bestReviews.get;
      expect(a.transientFields.bestReviewsCalcInvoked).toBe(1);
    });

    it("invalidates cache on dependency mutation", async () => {
      const em = newEntityManager();
      const a = newAuthor(em, {
        books: [{ reviews: [{ rating: 5 }] }],
      });
      a.transientFields.bestReviewsCalcInvoked = 0;
      a.bestReviews.get;
      expect(a.transientFields.bestReviewsCalcInvoked).toBe(1);
      // Mutate a dependency
      const [b] = a.books.get;
      const [r] = b.reviews.get;
      r.rating = 4;
      // Should recalculate
      a.bestReviews.get;
      expect(a.transientFields.bestReviewsCalcInvoked).toBe(2);
    });

    it("reuses frozen views after an unrelated edit", async () => {
      // Given an author with a five-star review in their best reviews
      const em = newEntityManager();
      const author = newAuthor(em, { books: [{ reviews: [{ rating: 5 }] }] });
      await em.flush();
      author.transientFields.bestReviewsCalcInvoked = 0;
      const active = author.bestReviews.get;
      const withDeleted = author.bestReviews.getWithDeleted;
      // When the author changes an unrelated field
      author.firstName = "Renamed";
      // Then both frozen views stay cached without recalculating
      expect(author.bestReviews.get).toBe(active);
      expect(author.bestReviews.getWithDeleted).toBe(withDeleted);
      expect(author.transientFields.bestReviewsCalcInvoked).toBe(0);
    });

    it("reuses the inverse collection after an unrelated edit", async () => {
      // Given a five-star review in an author's best reviews
      const em = newEntityManager();
      const author = newAuthor(em, { books: [{ reviews: [{ rating: 5 }] }] });
      await em.flush();
      const review = author.books.get[0].reviews.get[0];
      const bestAuthors = await review.bestReviewAuthors.load();
      // When the book changes title
      author.books.get[0].title = "New title";
      // Then the review keeps the same list of best-review authors
      expect(review.bestReviewAuthors.get).toBe(bestAuthors);
    });
  });

  describe("recursive collections", () => {
    it("menteesClosure includes self and all recursive children", async () => {
      const em = newEntityManager();
      // Given a mentor chain: a1 -> a2 -> a3
      const a1 = newAuthor(em);
      const a2 = newAuthor(em, { mentor: a1 });
      const a3 = newAuthor(em, { mentor: a2 });
      await em.flush();
      // Then a1's menteesClosure includes a1, a2, and a3
      expect(a1.menteesClosure.get).toMatchEntity([a1, a2, a3]);
      // And a2's menteesClosure includes a2 and a3
      expect(a2.menteesClosure.get).toMatchEntity([a2, a3]);
      // And a3's menteesClosure includes only a3
      expect(a3.menteesClosure.get).toMatchEntity([a3]);
    });

    it("menteesClosure recalculates when mentee is added", async () => {
      const em = newEntityManager();
      const a1 = newAuthor(em);
      await em.flush();
      expect(a1.menteesClosure.get).toMatchEntity([a1]);
      // When we add a mentee
      const a2 = newAuthor(em, { mentor: a1 });
      // Then the closure updates
      expect(a1.menteesClosure.get).toMatchEntity([a1, a2]);
    });

    it("menteesClosure recalculates when mentee is removed", async () => {
      const em = newEntityManager();
      const a1 = newAuthor(em);
      const a2 = newAuthor(em, { mentor: a1 });
      await em.flush();
      expect(a1.menteesClosure.get).toMatchEntity([a1, a2]);
      // When we remove the mentee
      a2.mentor.set(undefined);
      // Then the closure updates
      expect(a1.menteesClosure.get).toMatchEntity([a1]);
    });

    it("menteesClosure recalculates when nested mentee changes", async () => {
      await insertAuthor({ first_name: "a1" });
      await insertAuthor({ first_name: "a2", mentor_id: 1 });
      await insertAuthor({ first_name: "a3", mentor_id: 2 });
      await insertAuthor({ first_name: "a4", mentor_id: 3 });
      // a1 closure
      await insertAuthorToMenteesClosure({ mentor_id: 1, mentee_id: 1 });
      await insertAuthorToMenteesClosure({ mentor_id: 1, mentee_id: 2 });
      await insertAuthorToMenteesClosure({ mentor_id: 1, mentee_id: 3 });
      await insertAuthorToMenteesClosure({ mentor_id: 1, mentee_id: 4 });
      // a2 closure
      await insertAuthorToMenteesClosure({ mentor_id: 2, mentee_id: 2 });
      await insertAuthorToMenteesClosure({ mentor_id: 2, mentee_id: 3 });
      await insertAuthorToMenteesClosure({ mentor_id: 2, mentee_id: 4 });
      // a3 closure
      await insertAuthorToMenteesClosure({ mentor_id: 3, mentee_id: 3 });
      await insertAuthorToMenteesClosure({ mentor_id: 3, mentee_id: 4 });
      // a4 closure
      await insertAuthorToMenteesClosure({ mentor_id: 4, mentee_id: 4 });
      const em = newEntityManager();
      // When a3 moves from a2 to directly under a1
      const [a1, a2, a3, a4] = await em.find(Author, {}, { populate: "menteesClosure" });
      expect(a1.menteesClosure.get).toMatchEntity([a1, a2, a3, a4]);
      a3.mentor.set(a1);
      await em.flush();
      // Then a1 still has all three
      expect(a1.menteesClosure.get).toMatchEntity([a1, a2, a3, a4]);
      // And a2 no longer has a3
      expect(a2.menteesClosure.get).toMatchEntity([a2]);
      // And a3 still has itself & a4
      expect(a3.menteesClosure.get).toMatchEntity([a3, a4]);
      const rows = await select("author_to_mentees_closure");
      // a1 rows are unchanged
      expect(rows[0]).toMatchObject({ mentor_id: 1, mentee_id: 1 });
      expect(rows[1]).toMatchObject({ mentor_id: 1, mentee_id: 2 });
      expect(rows[2]).toMatchObject({ mentor_id: 1, mentee_id: 3 });
      expect(rows[3]).toMatchObject({ mentor_id: 1, mentee_id: 4 });
      // a2 closure
      expect(rows[4]).toMatchObject({ mentor_id: 2, mentee_id: 2 });
      // a3 closure
      expect(rows[5]).toMatchObject({ mentor_id: 3, mentee_id: 3 });
      expect(rows[6]).toMatchObject({ mentor_id: 3, mentee_id: 4 });
      // a4 closure
      expect(rows[7]).toMatchObject({ mentor_id: 4, mentee_id: 4 });
    });

    it("menteesClosure can find all books with one join", async () => {
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertAuthor({ first_name: "a2", mentor_id: 1 });
      await insertBook({ title: "b2", author_id: 2 });
      await insertAuthor({ first_name: "a3", mentor_id: 2 });
      await insertBook({ title: "b3", author_id: 3 });
      // a1 closure
      await insertAuthorToMenteesClosure({ mentor_id: 1, mentee_id: 1 });
      await insertAuthorToMenteesClosure({ mentor_id: 1, mentee_id: 2 });
      await insertAuthorToMenteesClosure({ mentor_id: 1, mentee_id: 3 });
      // a2 closure
      await insertAuthorToMenteesClosure({ mentor_id: 2, mentee_id: 2 });
      await insertAuthorToMenteesClosure({ mentor_id: 2, mentee_id: 3 });
      // a3 closure
      await insertAuthorToMenteesClosure({ mentor_id: 3, mentee_id: 3 });
      const em = newEntityManager();
      // Find all books of the mentor a1 & its mentees
      const books1 = await em.find(Book, { author: { mentorsClosure: "a:1" } });
      expect(books1).toMatchEntity([{ title: "b1" }, { title: "b2" }, { title: "b3" }]);
      // Find all books of the mentee a2 & its mentors
      const books2 = await em.find(Book, { author: { menteesClosure: "a:2" } });
      expect(books2).toMatchEntity([{ title: "b1" }, { title: "b2" }]);
    });
  });

  it("removes persisted membership when recalculating an unloaded collection", async () => {
    // Given a persisted best review whose author is not loaded
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBookReview({ book_id: 1, rating: 5 });
    await insertAuthorToBestReview({ author_id: 1, book_review_id: 1 });
    const em = newEntityManager();
    const review = await em.load(BookReview, "br:1");
    // When the review no longer qualifies as a best review
    review.rating = 4;
    await em.flush();
    // Then the persisted best-review membership is empty
    expect(await select("authors_to_best_reviews")).toEqual([]);
  });

  it("loads persisted membership even when the derivation hint is already loaded", async () => {
    // Given a persisted best review with its author's derivation inputs loaded
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBookReview({ book_id: 1, rating: 5 });
    await insertAuthorToBestReview({ author_id: 1, book_review_id: 1 });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1", { books: "reviews" });
    // When the review no longer qualifies as a best review
    author.books.get[0].reviews.get[0].rating = 4;
    await em.flush();
    // Then the persisted best-review membership is empty
    expect(await select("authors_to_best_reviews")).toEqual([]);
  });

  it("removes stale persisted membership when force reloading", async () => {
    // Given a materialized best review that no longer meets the rating threshold
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBookReview({ book_id: 1, rating: 4 });
    await insertAuthorToBestReview({ author_id: 1, book_review_id: 1 });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    // When best reviews are explicitly recalculated and persisted
    await author.bestReviews.load({ forceReload: true });
    await em.flush();
    // Then the persisted best-review membership is empty
    expect(await select("authors_to_best_reviews")).toEqual([]);
  });

  it("does not derive membership while deleting an unloaded author", async () => {
    // Given a persisted author whose best reviews have not been loaded
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBookReview({ book_id: 1, rating: 5 });
    await insertAuthorToBestReview({ author_id: 1, book_review_id: 1 });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    // When the author is deleted and its relations are detached
    em.delete(author);
    await em.flush();
    // Then delete cleanup does not evaluate the derivation on the detached author
    expect(author.transientFields.bestReviewsCalcInvoked).toBe(0);
  });

  it("removes pending membership when deleting a new author", async () => {
    // Given a new author whose best reviews have already been derived
    const em = newEntityManager();
    const author = newAuthor(em, { books: [{ reviews: [{ rating: 5 }] }] });
    author.bestReviews.get;
    // When the author is deleted before its membership is persisted
    em.delete(author);
    await em.flush();
    // Then no pending best-review rows are persisted
    expect(await select("authors_to_best_reviews")).toEqual([]);
  });

  it("loads a fork's persisted membership before recalculating imported members", async () => {
    // Given an author with a materialized best review loaded in the original manager
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBookReview({ book_id: 1, rating: 5 });
    await insertAuthorToBestReview({ author_id: 1, book_review_id: 1 });
    const em = newEntityManager();
    await em.load(Author, "a:1", "bestReviews");
    // And a fork has inherited the loaded members but not the original manager's join rows
    const fork = em.fork();
    const review = await fork.load(BookReview, "br:1");
    // When the review no longer qualifies as a best review in the fork
    review.rating = 4;
    await fork.flush();
    // Then the persisted best-review membership is empty
    expect(await select("authors_to_best_reviews")).toEqual([]);
  });

  it("populate uses the stored members even when a mutation might have changed them", async () => {
    // Given an author with two reviews
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBookReview({ book_id: 1, rating: 4 });
    await insertBookReview({ book_id: 1, rating: 5 });
    // And only one of them has been derived as a best review
    await insertAuthorToBestReview({ author_id: 1, book_review_id: 2 });
    const em = newEntityManager();
    // And the 1st review's rating changes, which makes bestReviews maybe-dirty
    const br1 = await em.load(BookReview, "br:1");
    br1.rating = 6;
    // When we populate bestReviews
    const a = await em.load(Author, "a:1", "bestReviews");
    // Then it uses the stored best review, instead of loading the author's reviews to recalculate it
    expect(a.bestReviews.get).toMatchEntity(["br:2"]);
  });

  it.each(["get", "getWithDeleted"] as const)("reuses the frozen result of %s until a dependency changes", (getter) => {
    // Given an author with one qualifying review
    const author = newAuthor(newEntityManager(), { books: [{ reviews: [{ rating: 5 }] }] });
    // When we read the author's best reviews twice
    const reviews = author.bestReviews[getter];
    // Then both reads return the same immutable list
    expect(author.bestReviews[getter]).toBe(reviews);
    expect(Object.isFrozen(reviews)).toBe(true);
    // When the rating drops below the threshold
    reviews[0].rating = 4;
    // Then the review no longer qualifies
    expect(author.bestReviews[getter]).toEqual([]);
  });

  it("hides soft-deleted members from the inverse collection's get until we restore them", async () => {
    // Given a review that belongs to one author's best reviews
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBookReview({ book_id: 1, rating: 5 });
    await insertAuthorToBestReview({ author_id: 1, book_review_id: 1 });
    const review = await newEntityManager().load(BookReview, "br:1", "bestReviewAuthors");
    // When we read the authors twice
    const authors = review.bestReviewAuthors.get;
    // Then both reads share a frozen snapshot
    expect(review.bestReviewAuthors.get).toBe(authors);
    expect(Object.isFrozen(authors)).toBe(true);
    // When the author is soft-deleted
    authors[0].deletedAt = new Date();
    // Then only getWithDeleted includes the author
    expect(review.bestReviewAuthors.get).toEqual([]);
    expect(review.bestReviewAuthors.getWithDeleted).toMatchEntity(authors);
    // When the author is restored
    authors[0].deletedAt = undefined;
    // Then the author is visible again
    expect(review.bestReviewAuthors.get).toMatchEntity(authors);
  });

  it("includes new members in the loaded inverse collection after flush", async () => {
    // Given a review that does not qualify for the author's best reviews
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBookReview({ book_id: 1, rating: 4 });
    const em = newEntityManager();
    const review = await em.load(BookReview, "br:1", "bestReviewAuthors");
    expect(review.bestReviewAuthors.get).toEqual([]);
    // When the review qualifies and Joist saves the new membership
    review.rating = 5;
    await em.flush();
    // Then the review lists the author
    expect(review.bestReviewAuthors.get).toMatchEntity([{ firstName: "a1" }]);
  });

  it("removes a pending inverse link when the related entity stops qualifying before flush", async () => {
    // Given a review that starts below the threshold
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBookReview({ book_id: 1, rating: 4 });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1", "bestReviews");
    const review = await em.load(BookReview, "br:1");
    // And the inverse first loads while the review qualifies
    review.rating = 5;
    await author.bestReviews.load();
    expect(await review.bestReviewAuthors.load()).toMatchEntity([author]);
    // When the author recalculates after the rating drops again
    review.rating = 4;
    await author.bestReviews.load();
    // Then the inverse no longer includes the author
    expect(await review.bestReviewAuthors.load()).toEqual([]);
  });

  it("removes stale members when importing an updated inverse collection", async () => {
    // Given a review that appears in the author's best reviews
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBookReview({ book_id: 1, rating: 5 });
    await insertAuthorToBestReview({ author_id: 1, book_review_id: 1 });
    const em = newEntityManager();
    const review = await em.load(BookReview, "br:1", "bestReviewAuthors");
    expect(review.bestReviewAuthors.get).toMatchEntity([{ firstName: "a1" }]);
    // And another writer removes the review from the author's list
    await del("authors_to_best_reviews", 1);
    const source = await newEntityManager().load(BookReview, "br:1", "bestReviewAuthors");
    // When we import the updated list of authors
    em.importEntity(source, "bestReviewAuthors");
    // Then the review no longer lists the author
    expect(review.bestReviewAuthors.get).toHaveLength(0);
  });

  it("preserves source order when we import an inverse collection with a later link already loaded", async () => {
    // Given a writer whose mentor also has a mentor
    await insertAuthor({ first_name: "grandmentor" });
    await insertAuthor({ first_name: "mentor", mentor_id: 1 });
    await insertAuthor({ first_name: "writer", mentor_id: 2 });
    await insertAuthorToMenteesClosure({ mentor_id: 1, mentee_id: 3 });
    await insertAuthorToMenteesClosure({ mentor_id: 2, mentee_id: 3 });
    const source = await newEntityManager().load(Author, "a:3", "mentorsClosure");
    // And we already loaded the writer through the second mentor
    const em = newEntityManager();
    await em.load(Author, "a:2", "menteesClosure");
    // When we import the writer's mentors
    const writer = em.importEntity(source, "mentorsClosure");
    // Then the mentors appear in the same order as in the source
    expect(writer.mentorsClosure.get).toMatchEntity([{ firstName: "grandmentor" }, { firstName: "mentor" }]);
  });

  it("appends deleted members in their previous order for getWithDeleted when the callback omits them", async () => {
    // Given three reviews that all qualify as the author's best reviews
    const em = newEntityManager();
    const author = newAuthor(em, { books: [{ reviews: [{ rating: 5 }, { rating: 5 }, { rating: 5 }] }] });
    await em.flush();
    const [first, middle, last] = author.bestReviews.get;
    // When we delete the last review and then the first
    em.delete(last);
    em.delete(first);
    // Then the remaining review comes first, and the deleted reviews follow in their original order
    expect(author.bestReviews.getWithDeleted).toMatchEntity([middle, first, last]);
  });

  it.each(["all", "entity", "deepLoad"] as const)(
    "reloads members without queuing pending changes when another EntityManager adds one (refresh: %s)",
    async (mode) => {
      // Given an author with one non-qualifying review saved to the database
      const em = newEntityManager();
      const author = newAuthor(em, { books: [{ reviews: [{ rating: 1 }] }] });
      await em.flush();
      expect(author.bestReviews.get).toEqual([]);
      // And another EntityManager adds a five-star review and flushes the join row
      const em2 = newEntityManager();
      const a2 = await em2.load(Author, author.id);
      newBook(em2, { author: a2, reviews: [{ rating: 5 }] });
      await em2.flush();
      // When the first EntityManager refreshes
      if (mode === "all") await em.refresh();
      else if (mode === "entity") await em.refresh(author);
      else await em.refresh({ deepLoad: true });
      // Then bestReviews includes the new five-star review and leaves no pending changes
      expect(author.bestReviews.get).toMatchEntity([{ rating: 5 }]);
      expect(em.pendingChanges).toEqual([]);
    },
  );

  it("keeps canonical join rows clean on refresh when a visibility plugin hides a qualifying member", async () => {
    // Given an author with one non-qualifying review in the database
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ title: "Draft", author_id: 1 });
    await insertBookReview({ book_id: 1, rating: 1 });
    // And an EntityManager with a visibility plugin that hides that review loads the author
    const em = newEntityManager();
    class HideReview extends Plugin {
      canViewEntity(entity: Entity): boolean {
        return !(entity instanceof BookReview && entity.id === "br:1");
      }
    }
    em.addPlugin(new HideReview());
    const author = await em.load(Author, "a:1", { books: "reviews", bestReviews: {} });
    // And another EntityManager raises the review rating to five and flushes the join row
    const em2 = newEntityManager();
    const r2 = await em2.load(BookReview, "br:1");
    r2.rating = 5;
    await em2.flush();
    // When the first EntityManager refreshes
    await em.refresh();
    // Then untrusted reads still hide the review, and Joist keeps the join row clean with no pending changes
    expect(author.bestReviews.get).toEqual([]);
    expect(em.pendingChanges).toEqual([]);
  });
});

function entitiesSorted(em: EntityManager): Entity[] {
  return [...em.entities].sort((a, b) => a.toTaggedString().localeCompare(b.toTaggedString()));
}
