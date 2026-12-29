import { CustomReference } from "joist-orm";
import { insertAuthor, insertBook, insertBookReview, insertImage, select } from "src/entities/inserts";
import { newEntityManager } from "src/testEm";

import { Author, Book, BookReview, Image, ImageType, newBook } from "../entities";

describe("CustomReference", () => {
  it("retries a custom reference after its first load fails", async () => {
    // Given an author whose featured book is temporarily unavailable
    const em = newEntityManager();
    const book = newBook(em);
    let available = false;
    const featured = CustomReference.create<Author, Book, undefined>(book.author.get, {
      isLoaded: () => false,
      load: async () => {
        if (!available) throw new Error("Book unavailable");
      },
      get: () => book,
    });
    // And the first attempt fails
    await expect(featured.load()).rejects.toThrow("Book unavailable");
    // When the book becomes available
    available = true;
    // Then the same reference can load it
    expect(await featured.load()).toBe(book);
  });

  it("can load a reference", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertImage({ type_id: 2, file_name: "i1", author_id: 1 });

    const em = newEntityManager();
    const i1 = await em.load(Image, "1");
    const a2 = await i1.owner.load();
    expect((a2 as Author).firstName).toEqual("a1");
  });

  it("can populate a reference", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertImage({ type_id: 2, file_name: "i1", author_id: 1 });

    const em = newEntityManager();
    const image = await em.load(Image, "1", "owner");
    expect((image.owner.get as Author).firstName).toEqual("a1");
  });

  it("does not cache the reference value", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertAuthor({ first_name: "a2" });
    await insertImage({ type_id: 2, file_name: "f1", author_id: 1 });

    const em = newEntityManager();
    const [a1, a2] = await em.loadAll(Author, ["1", "2"]);
    const i1 = await em.load(Image, "1", "owner");
    expect(i1.owner.get).toEqual(a1);
    i1.author.set(a2);
    expect(i1.owner.get).toEqual(a2);
  });

  it("can set a reference", async () => {
    const em = newEntityManager();
    const image = em.create(Image, { type: ImageType.AuthorImage, fileName: "f1" });
    const author = em.create(Author, { firstName: "a1" });
    image.owner.set(author);
    await em.flush();

    const rows = await select("images");
    expect(rows[0].author_id).toEqual(1);
  });

  it("can set changes to a loaded reference", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertAuthor({ first_name: "a2" });
    await insertImage({ type_id: 2, file_name: "f1", author_id: 1 });

    const em = newEntityManager();
    const a2 = await em.load(Author, "2");
    const i1 = await em.load(Image, "1", "owner");
    i1.owner.set(a2);
    await em.flush();

    const rows = await select("images");
    expect(rows[0].author_id).toEqual(2);
  });

  it("cannot set changes to a unloaded reference", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertAuthor({ first_name: "a2" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBookReview({ rating: 5, book_id: 1 });

    const em = newEntityManager();
    const a2 = await em.load(Author, "2");
    const r1 = await em.load(BookReview, "1");

    expect(() => r1.author.set(a2)).toThrow("BookReview:1.author was not loaded");
  });

  it("can load against a new entity", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const book = await em.load(Book, "1");
    const review = em.createPartial(BookReview, { book, rating: 5 });
    const author = await review.author.load();
    expect(author.firstName).toEqual("a1");
  });

  it("stays loaded during forceReload when a stale read is pending", async () => {
    // Given an author with two books
    await insertAuthor({ id: 1, first_name: "a1" });
    await insertBook({ id: 1, title: "b1", author_id: 1 });
    await insertBook({ id: 2, title: "b2", author_id: 1 });
    // And a second author whose books stay unloaded
    await insertAuthor({ id: 2, first_name: "a2", number_of_books: 1 });
    await insertBook({ id: 3, title: "b3", author_id: 2 });
    const em = newEntityManager();
    const a1 = await em.load(Author, "a:1");
    const a2 = await em.load(Author, "a:2");
    const [b1, b2] = await em.loadAll(Book, ["b:1", "b:2"]);
    // And a custom reference relies on load() to mark itself loaded
    let current = b1;
    const featured = CustomReference.create<Author, Book, undefined>(a1, {
      isLoaded: () => false,
      load: async () => {},
      get: () => current,
    });
    expect(await featured.load()).toBe(b1);
    // And a2 gains a book while its books are unloaded, so reading numberOfBooks caches a stale stored value
    newBook(em, { author: a2, title: "b4" });
    expect(a2.numberOfBooks.get).toBe(1);
    // When the backing reference changes and we force-reload while the stale read is pending
    current = b2;
    const reloaded = await featured.load({ forceReload: true });
    // Then the reference returns b2 and stays loaded for subsequent reads
    expect(reloaded).toBe(b2);
    expect(featured.isLoaded).toBe(true);
    expect(featured.get).toBe(b2);
  });
});
