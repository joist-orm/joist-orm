import { deTagId, getMetadata, tagId, tagIds, unsafeDeTagIds } from "joist-orm";
import { Author, Book, newAuthor } from "src/entities";
import { insertAuthor, insertBook, insertBookReview, insertBookToTag, insertTag } from "src/entities/inserts";
import { newEntityManager } from "src/testEm";

describe("taggedIds", () => {
  it("can tag id", async () => {
    expect(tagId(Author, 1)).toEqual("a:1");
    expect(tagId(Author, "1")).toEqual("a:1");
    expect(tagId(Author, "a:1")).toEqual("a:1");
    expect(() => tagId(Author, "b:1")).toThrow("Invalid tagged id, expected tag a, got b:1");
    expect(tagId(Author, null)).toBeUndefined();
    expect(tagId(Author, undefined)).toBeUndefined();
    expect(tagId(getMetadata(Author), 1)).toEqual("a:1");
    expect(tagId(getMetadata(Author), "1")).toEqual("a:1");
  });

  it("can tag ids", async () => {
    expect(tagIds(Author, [1, 2])).toEqual(["a:1", "a:2"]);
    expect(tagIds(Author, ["1", "2", "a:3"])).toEqual(["a:1", "a:2", "a:3"]);
    expect(() => tagIds(Author, ["b:1"])).toThrow("Invalid tagged id, expected tag a, got b:1");
    expect(tagIds(getMetadata(Author), [1, 2])).toEqual(["a:1", "a:2"]);
    expect(tagIds(getMetadata(Author), ["1", "2"])).toEqual(["a:1", "a:2"]);
  });

  it("is type-safe with id and idMaybe", async () => {
    // Given we have an author
    const em = newEntityManager();
    const a = newAuthor(em);
    await em.flush();
    // And we want to return an author
    let a2: Author;
    // Then we get a type error for assign the id to the entity
    // @ts-expect-error
    a2 = a.id;
    // @ts-expect-error
    a2 = a.idMaybe;
  });

  it("can detag ids", async () => {
    expect(deTagId(getMetadata(Author), "a:1")).toEqual("1");
    expect(deTagId(getMetadata(Author), undefined)).toBeUndefined();
    expect(unsafeDeTagIds(["a:1"])).toEqual(["1"]);
    // This fails because this test suite is globally configured to use colon-delimited ids.
    expect(unsafeDeTagIds(["a1"])).toEqual([undefined]);
  });

  it("skips formatting tagged ids during load, populate, filters, and lens queries until a caller reads id", async () => {
    // Given an author with a book, a review, and a tag
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBookReview({ book_id: 1, rating: 5 });
    await insertTag({ name: "t1" });
    await insertBookToTag({ book_id: 1, tag_id: 1 });
    const em = newEntityManager();
    // When we load, populate, filter by entity, and query the author's books, tags, and reviews
    const [author] = await em.find(Author, {}, { populate: { books: ["author", "reviews", "tags"] } });
    const book = author.books.get[0];
    const [foundBook] = await em.find(Book, { author });
    const foundByO2m = await author.books.find("b:1");
    const hasTag = await book.tags.includes(book.tags.get[0]);
    const lensReviews = await author.load((a) => a.books.reviews, { sql: true });
    // Then those queries return the right rows and the author and book still have no cached tagged id
    expect(foundBook).toBe(book);
    expect(foundByO2m).toBe(book);
    expect(hasTag).toBe(true);
    expect(lensReviews).toHaveLength(1);
    expect((author as any).__taggedId).toBeUndefined();
    expect((book as any).__taggedId).toBeUndefined();
    expect(book.author.get).toBe(author);
    // When a caller reads the author's public id
    const id = author.id;
    // Then the getter formats "a:1" and caches it on the author
    expect(id).toBe("a:1");
    expect((author as any).__taggedId).toBe("a:1");
    expect(author.idTagged).toBe("a:1");
  });
});
