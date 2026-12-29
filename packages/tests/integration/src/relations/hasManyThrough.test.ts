import { insertAuthor, insertBook, insertBookReview } from "src/entities/inserts";
import { newEntityManager } from "src/testEm";

import { Author, BookReview, newAuthor } from "../entities";

describe("hasManyThrough", () => {
  it("can load a collection", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "t", author_id: 1 });
    await insertBookReview({ rating: 5, book_id: 1 });

    const em = newEntityManager();
    const author = await em.load(Author, "1");
    const reviews = await author.reviews.load();
    expect(reviews).toHaveLength(1);
  });

  it("can populate a collection", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "t", author_id: 1 });
    await insertBookReview({ rating: 5, book_id: 1 });

    const em = newEntityManager();
    const author = await em.load(Author, "1", "reviews");
    expect(author.reviews.get).toHaveLength(1);
  });

  it("does not cache the values", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "t", author_id: 1 });
    await insertBookReview({ rating: 5, book_id: 1 });

    const em = newEntityManager();
    const author = await em.load(Author, "1", ["books", "reviews"]);
    const book = author.books.get[0];
    expect(author.reviews.get).toHaveLength(1);
    em.create(BookReview, { rating: 4, book });
    expect(author.reviews.get).toHaveLength(2);
  });

  it("in tests can be called before and after flush", async () => {
    const em = newEntityManager();
    // Given a new deeply loaded test entity
    const author = newAuthor(em);
    // Then we can call `.get` even though we've not explicitly populated the collection
    expect(author.reviews.get).toHaveLength(0);
    // And after flushing (i.e. the entity is no longer new)
    await em.flush();
    // Then it still works
    expect(author.reviews.get).toHaveLength(0);
  });

  it("returns the members when loading or force-reloading a loaded collection", async () => {
    // Given an author with books and reviews already loaded
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "t", author_id: 1 });
    await insertBookReview({ rating: 5, book_id: 1 });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1", { books: "reviews" });
    // When we call load on the already-loaded collection
    const reviews = await author.reviews.load();
    // Then it resolves to the author's reviews
    expect(reviews).toHaveLength(1);
    // When we force-reload the collection
    const reloaded = await em.populate(author, { hint: "reviews", forceReload: true });
    // Then it resolves to the author's reviews
    expect(reloaded.reviews.get).toHaveLength(1);
  });
});
