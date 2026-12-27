import { insertAuthor, insertAuthorToBestReview, insertBook, insertBookReview } from "src/entities/inserts";
import { newEntityManager } from "src/testEm";

import { Author, Book, BookReview, newAuthor, newBook } from "../entities";

describe("hasManyDerived", () => {
  it("can load a collection", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBookReview({ rating: 5, book_id: 1 });

    const em = newEntityManager();
    const author = await em.load(Author, "1");
    const books = await author.reviewedBooks.load();
    expect(books.length).toBeGreaterThan(0);
  });

  it("can populate a collection", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBookReview({ rating: 5, book_id: 1 });

    const em = newEntityManager();
    const author = await em.load(Author, "1", "reviewedBooks");
    expect(author.reviewedBooks.get.length).toBeGreaterThan(0);
  });

  it("does not cache the collection value", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 1 });
    await insertBookReview({ rating: 5, book_id: 1 });

    const em = newEntityManager();
    const [b1, b2] = await em.loadAll(Book, ["1", "2"]);
    const author = await em.load(Author, "1", "reviewedBooks");
    const review = await em.load(BookReview, "1");

    expect(author.reviewedBooks.get).toEqual([b1]);
    review.book.set(b2);
    expect(author.reviewedBooks.get).toEqual([b2]);
  });

  it("can set a collection", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 1 });
    await insertBookReview({ rating: 5, book_id: 1 });

    const em = newEntityManager();
    const [b1, b2] = await em.loadAll(Book, ["1", "2"]);
    const author = await em.load(Author, "1", "reviewedBooks");

    expect(author.reviewedBooks.get).toEqual([b1]);
    author.reviewedBooks.set([b2]);
    await em.flush();
    expect(author.reviewedBooks.get).toEqual([b2]);
  });

  it("can add to a collection", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });

    const em = newEntityManager();
    const book = await em.load(Book, "1", "reviews");
    const author = await em.load(Author, "1", "reviewedBooks");

    expect(author.reviewedBooks.get).toHaveLength(0);
    author.reviewedBooks.add(book);
    await em.flush();
    expect(author.reviewedBooks.get).toEqual([book]);
  });

  it("can remove from a collection", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBookReview({ rating: 5, book_id: 1 });

    const em = newEntityManager();
    const book = await em.load(Book, "1", "reviews");
    const author = await em.load(Author, "1", "reviewedBooks");

    expect(author.reviewedBooks.get).toEqual([book]);
    author.reviewedBooks.remove(book);
    await em.flush();
    expect(author.reviewedBooks.get).toHaveLength(0);
  });

  it("can be refreshed", async () => {
    await insertAuthor({ first_name: "a1" });

    const em = newEntityManager();
    const author = await em.load(Author, "a:1", "reviewedBooks");
    expect(author.reviewedBooks.get).toEqual([]);

    await insertBook({ title: "b1", author_id: 1 });
    await insertBookReview({ rating: 5, book_id: 1 });
    await em.refresh(author);

    expect(author.reviewedBooks.get.length).toEqual(1);
  });

  it("in tests can be called before and after flush", async () => {
    const em = newEntityManager();
    // Given a new deeply loaded test entity
    const a = newAuthor(em);
    // Then we can call `.get` even though we've not explicitly populated the collection
    expect(a.reviewedBooks.get).toBeDefined();
    // And after flushing (i.e. the entity is no longer new)
    await em.flush();
    // Then it still works
    expect(a.reviewedBooks.get).toBeDefined();
  });

  it("re-evaluates whether the relation is loaded on changes to the graph", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertAuthor({ first_name: "a2" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 2 });
    await insertBookReview({ rating: 5, book_id: 1 });

    const em = newEntityManager();
    // When I populate reviewedBooks
    const author = await em.load(Author, "1", "reviewedBooks");
    // Then it is loaded
    expect(author.reviewedBooks.isLoaded).toEqual(true);

    // When I add a book to the author which does not have it's reviews loaded
    const b2 = await em.load(Book, "2");
    author.books.add(b2);

    // Then the collection is no longer loaded
    expect(author.reviewedBooks.isLoaded).toEqual(false);
  });

  it("reads a ReactiveManyToMany's stored members until em.flush recalculates them", async () => {
    // Given an author whose derived collection loaded their stored best reviews, but not their books
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBookReview({ rating: 5, book_id: 1 });
    await insertAuthorToBestReview({ author_id: 1, book_review_id: 1 });
    const em = newEntityManager();
    const author = await em.load(Author, "1", "bestReviewsCopy");
    // When the author gains a second book with another five-star review
    newBook(em, { author, reviews: [{ rating: 5 }] });
    // Then we can still read the stored reviews
    expect(author.bestReviewsCopy.get).toMatchEntity([{ rating: 5 }]);
    // And after we flush, we read both reviews
    await em.flush();
    expect(author.bestReviewsCopy.get).toMatchEntity([{ rating: 5 }, { rating: 5 }]);
  });
});
