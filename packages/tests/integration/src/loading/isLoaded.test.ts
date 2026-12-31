import { assertLoaded, ensureLoaded, isLoaded } from "joist-orm";
import { Author, Book, Publisher } from "src/entities";
import { insertAuthor, insertBook, insertBookReview, insertComment, insertPublisher } from "src/entities/inserts";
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

    it("skips evaluating a leaf reactive field for an empty hint", async () => {
      // Given Ann has a stored book count and her books are already loaded
      await insertAuthor({ first_name: "Ann", number_of_books: 1 });
      const em = newEntityManager();
      const author = await em.load(Author, "a:1", "books");
      // When we check `isLoaded` on Ann's `numberOfBooks` with an empty nested hint
      expect(isLoaded(author, { numberOfBooks: {} })).toBe(true);
      // Then Joist doesn't recalculate Ann's book count
      expect(author.transientFields.numberOfBooksCalcInvoked).toBe(0);
    });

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

    it("skips building a collection view when checking nested hints", async () => {
      // Given a book with two loaded reviews whose comment relations are already loaded
      await insertAuthor({ first_name: "Ann" });
      await insertBook({ author_id: 1, title: "First" });
      await insertBookReview({ book_id: 1, rating: 5 });
      await insertBookReview({ book_id: 1, rating: 4 });
      const em = newEntityManager();
      const book = await em.load(Book, "b:1", { reviews: "comment" });
      const getSpy = jest.spyOn(book.reviews, "get", "get");
      // When a caller checks whether the nested comments are loaded
      const loaded = isLoaded(book, { reviews: "comment" });
      // Then `isLoaded` reports the comments as loaded without calling `.get` to build a view
      expect(loaded).toBe(true);
      expect(getSpy).not.toHaveBeenCalled();
    });

    it("skips soft-deleted collection members when checking nested hints", async () => {
      // Given an author with one live book and one soft-deleted book (`Author.books` excludes soft-deleted rows)
      await insertAuthor({ first_name: "Ann" });
      await insertBook({ author_id: 1, title: "Live" });
      await insertBook({ author_id: 1, title: "Deleted", deleted_at: new Date() });
      const em = newEntityManager();
      const author = await em.load(Author, "a:1", "books");
      // And only the live book has reviews loaded
      await em.load(Book, "b:1", "reviews");
      // When a caller checks whether the author's books have reviews loaded
      const loaded = isLoaded(author, { books: "reviews" });
      // Then `isLoaded` ignores the soft-deleted book just like `author.books.get` does
      expect(loaded).toBe(true);
    });

    it("checks soft-deleted collection members when the relation includes soft deletes", async () => {
      // Given a publisher with one live author and one soft-deleted author
      // (`Publisher.authors` sets `softDeletes: "include"`)
      await insertPublisher({ name: "p1" });
      await insertAuthor({ first_name: "Ann", publisher_id: 1 });
      await insertAuthor({ first_name: "Bob", publisher_id: 1, deleted_at: new Date() });
      const em = newEntityManager();
      const publisher = await em.load(Publisher, "p:1", "authors");
      // And only the live author has books loaded
      await em.load(Author, "a:1", "books");
      // When a caller checks whether the publisher's authors have books loaded
      const loaded = isLoaded(publisher, { authors: "books" });
      // Then `isLoaded` reports false because `publisher.authors.get` includes the soft-deleted author
      expect(loaded).toBe(false);
    });

    it("ignores explicit undefined entries without poisoning the cached plan for an empty hint", async () => {
      // Given an author whose books are unloaded
      await insertAuthor({ first_name: "Ann" });
      const em = newEntityManager();
      const author = await em.load(Author, "a:1");
      // When the caller checks an object hint with an explicit undefined entry before an empty hint
      const undefinedHintLoaded = isLoaded(author, { books: undefined });
      const emptyHintLoaded = isLoaded(author, {});
      // Then both treat the undefined entry as absent instead of poisoning the empty-hint plan
      expect(undefinedHintLoaded).toBe(true);
      expect(emptyHintLoaded).toBe(true);
    });

    it("returns true for populated collections without instantiating relation wrappers", async () => {
      // Given an author loaded with books and reviews, and the caller has not read any relation getters
      await insertAuthor({ first_name: "Ann" });
      await insertBook({ author_id: 1, title: "First" });
      await insertBookReview({ book_id: 1, rating: 5 });
      const em = newEntityManager();
      const author = await em.load(Author, "a:1", { books: "reviews" });
      // When the caller checks whether the author's books and reviews are loaded
      const loaded = isLoaded(author, { books: "reviews" });
      // Then `isLoaded` returns true and leaves `__relations` unallocated
      expect(loaded).toBe(true);
      expect((author as any).__relations).toBeUndefined();
    });
  });

  describe("ensureLoaded", () => {
    it("returns the entity with its relations typed as loaded", async () => {
      // Given an author with a loaded book
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      const em = newEntityManager();
      // And a variable typed as a plain `Author`, so that TypeScript doesn't know that the books are loaded
      const author: Author = await em.load(Author, "a:1", "books");
      // When we ensure that the author's books are loaded
      const loaded = ensureLoaded(author, { books: {} });
      // Then we can read the books
      expect(loaded.books.get.length).toBe(1);
    });

    it("rejects a misspelled key when the hint also has a valid key", async () => {
      // Given an author with loaded books, but without a loaded publisher
      await insertAuthor({ first_name: "a1" });
      const em = newEntityManager();
      // And a variable typed as a plain `Author`, so that TypeScript doesn't know that the books are loaded
      const author: Author = await em.load(Author, "a:1", "books");
      // When we misspell `publisher`, next to the valid `books` key
      // @ts-expect-error `publsher` isn't a loadable key
      const loaded = ensureLoaded(author, { books: {}, publsher: {} });
      // Then only the compiler catches the misspelling, because `isLoaded` skips unknown keys at runtime
      expect(loaded).toBe(author);
    });
  });

  describe("assertLoaded", () => {
    it("rejects a misspelled key when the hint also has a valid key", async () => {
      // Given an author with loaded books, but without a loaded publisher
      await insertAuthor({ first_name: "a1" });
      const em = newEntityManager();
      // And a variable typed as a plain `Author`, so that TypeScript doesn't know that the books are loaded
      const author: Author = await em.load(Author, "a:1", "books");
      // When we misspell `publisher`, next to the valid `books` key
      // @ts-expect-error `publsher` isn't a loadable key
      const assertion = () => assertLoaded(author, { books: {}, publsher: {} });
      // Then only the compiler catches the misspelling, because `isLoaded` skips unknown keys at runtime
      expect(assertion).not.toThrow();
    });
  });
});
