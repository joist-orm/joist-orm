import { insertAuthor, insertBookReview } from "src/entities/inserts";
import { newEntityManager } from "src/setupDbTests";

import { Author, BookReview, newBookReview } from "./entities";

describe("BookReview", () => {
  it("works", async () => {
    const em = newEntityManager();
    newBookReview(em);
    await em.flush();

    await em.find(BookReview, {});
  });

  it("preserves text primary keys that contain a colon across hydration and entity filters", async () => {
    // Given an author and a book review whose untagged text key contains a colon
    const authorId = await insertAuthor({ first_name: "a1" });
    await insertBookReview({ id: "other:review-1", rating: 5, book_id: authorId });
    // When hydrating the review and filtering authors by the review entity
    const em = newEntityManager();
    const [loaded] = await em.find(BookReview, {});
    const authors = await em.find(Author, { bookReviews: loaded });
    // Then hydration and SQL entity filters keep "other:review-1" intact
    expect(loaded.id).toBe("other:review-1");
    expect(authors).toMatchEntity([{ id: authorId }]);
  });
});
