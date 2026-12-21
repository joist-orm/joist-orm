import { isLoaded } from "joist-orm";
import { Author } from "src/entities";
import { insertAuthor, insertBook, insertBookReview, insertComment } from "src/entities/inserts";
import { newEntityManager } from "src/testEm";

describe("isLoaded", () => {
  describe("with a string hint", () => {
    it("returns true for a loaded relation", async () => {
      await insertAuthor({ first_name: "a" });
      await insertBook({ author_id: 1, title: "t" });
      const em = newEntityManager();
      const author = await em.load(Author, "1", "books");
      expect(isLoaded(author, "books")).toEqual(true);
    });

    it("returns false for an  unloaded relation", async () => {
      await insertAuthor({ first_name: "a" });
      await insertBook({ author_id: 1, title: "t" });
      const em = newEntityManager();
      const author = await em.load(Author, "1");
      expect(isLoaded(author, "books")).toEqual(false);
    });
  });

  describe("with an array hint", () => {
    it("returns true if all relations are loaded", async () => {
      await insertAuthor({ first_name: "a" });
      await insertAuthor({ first_name: "b", mentor_id: 1 });
      await insertBook({ author_id: 1, title: "t" });
      const em = newEntityManager();
      const author = await em.load(Author, "2", ["books", "mentor"]);
      expect(isLoaded(author, ["books", "mentor"])).toEqual(true);
    });

    it("returns false if any relations are unloaded", async () => {
      await insertAuthor({ first_name: "a" });
      await insertAuthor({ first_name: "b", mentor_id: 1 });
      await insertBook({ author_id: 1, title: "t" });
      const em = newEntityManager();
      const author = await em.load(Author, "2", ["books"]);
      expect(isLoaded(author, ["books", "mentor"])).toEqual(false);
    });
  });

  describe("with an object hint", () => {
    it.each(["isLoaded", "populate"])(
      "%s skips checking individual collection members for an empty hint",
      async (operation) => {
        // Given an author with two loaded books
        await insertAuthor({ first_name: "Ann" });
        await insertBook({ author_id: 1, title: "First" });
        await insertBook({ author_id: 1, title: "Second" });
        const em = newEntityManager();
        const author = await em.load(Author, "1", "books");
        // And we track iteration on a copy because Joist freezes the loaded books
        const books = [...author.books.get];
        const iterator = jest.spyOn(books, Symbol.iterator);
        jest.spyOn(author.books, "get", "get").mockReturnValue(books);
        // When the caller asks for just the books
        if (operation === "isLoaded") isLoaded(author, { books: {} });
        else await em.populate(author, { books: {} });
        // Then Joist never starts iterating over the books
        expect(iterator).not.toHaveBeenCalled();
      },
    );

    it("returns true if all relations are loaded", async () => {
      await insertAuthor({ first_name: "a" });
      await insertBook({ author_id: 1, title: "t" });
      await insertBookReview({ book_id: 1, rating: 5 });
      await insertComment({ text: "t", parent_book_review_id: 1 });
      const em = newEntityManager();
      const author = await em.load(Author, "1", { books: { reviews: "comment" } });
      expect(isLoaded(author, { books: "reviews" })).toEqual(true);
    });

    it("returns false if any relations are unloaded", async () => {
      await insertAuthor({ first_name: "a" });
      await insertBook({ author_id: 1, title: "t" });
      await insertBookReview({ book_id: 1, rating: 5 });
      const em = newEntityManager();
      const author = await em.load(Author, "1");
      expect(isLoaded(author, { books: "reviews" })).toEqual(false);
    });

    it("returns false if any nested relations are unloaded", async () => {
      await insertAuthor({ first_name: "a" });
      await insertBook({ author_id: 1, title: "t" });
      await insertBookReview({ book_id: 1, rating: 5 });
      const em = newEntityManager();
      const author = await em.load(Author, "1", "books");
      expect(isLoaded(author, { books: "reviews" })).toEqual(false);
    });
  });
});
