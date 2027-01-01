import { type Entity, type LoadedCollection, Plugin } from "joist-orm";
import {
  countOfBookToTags,
  del,
  deleteBookToTag,
  insertAuthor,
  insertAuthorToTag,
  insertBook,
  insertBookToTag,
  insertPublisher,
  insertTag,
  select,
  update,
} from "src/entities/inserts";
import { newEntityManager, numberOfQueries, queries, resetQueryCount } from "src/testEm";

import {
  Author,
  Book,
  Tag,
  bookConfig,
  newAuthor,
  newBook,
  newBookReview,
  newSmallPublisher,
  newTag,
  newUser,
} from "../entities";
import { jan1 } from "../testDates";
import { twoOf, zeroTo } from "../utils";

describe("ManyToManyCollection", () => {
  it("can load a many-to-many", async () => {
    await insertAuthor({ id: 1, first_name: "a1" });
    await insertBook({ id: 2, title: "b1", author_id: 1 });
    await insertTag({ id: 3, name: "t1" });
    await insertBookToTag({ id: 4, book_id: 2, tag_id: 3 });

    const em = newEntityManager();
    const book = await em.load(Book, "2");
    const tags = await book.tags.load();
    expect(tags.length).toEqual(1);
    expect(tags[0].name).toEqual("t1");
  });

  it("can load both sides of many-to-many", async () => {
    await insertAuthor({ id: 1, first_name: "a1" });
    await insertBook({ id: 2, title: "b1", author_id: 1 });
    await insertTag({ id: 3, name: "t1" });
    await insertBookToTag({ id: 4, book_id: 2, tag_id: 3 });

    const em = newEntityManager();
    const book = await em.load(Book, "2", "tags");
    const tag = await em.load(Tag, "3", "books");
    expect(book.tags.get.length).toEqual(1);
    expect(tag.books.get.length).toEqual(1);
    expect(book.tags.get[0]).toStrictEqual(tag);
    expect(tag.books.get[0]).toStrictEqual(book);
    expect((em as any).__api.joinRows({ joinTableName: "books_to_tags" }).size).toEqual(1);
  });

  it("can load a many-to-many with constant queries", async () => {
    // Given a book has 5 tags
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await Promise.all(zeroTo(5).map((i) => insertTag({ name: `t${i}` })));
    await Promise.all(zeroTo(5).map((i) => insertBookToTag({ book_id: 1, tag_id: i + 1 })));

    const em = newEntityManager();
    const book = await em.load(Book, "1");
    resetQueryCount();
    const tags = await book.tags.load();
    expect(tags.length).toEqual(5);
    // 1 query to the join table, and 1 query to the tags table
    expect(numberOfQueries).toEqual(2);
  });

  it("can load both sides of a many-to-many with constant queries", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    // Given a book has 5 tags
    await Promise.all(zeroTo(5).map((i) => insertTag({ name: `t${i}` })));
    await Promise.all(zeroTo(5).map((i) => insertBookToTag({ book_id: 1, tag_id: i + 1 })));
    // And the 1st tag itself has two more books
    await Promise.all(zeroTo(2).map((i) => insertBook({ title: `b${i + 1}`, author_id: 1 })));
    await Promise.all(zeroTo(2).map((i) => insertBookToTag({ book_id: i + 2, tag_id: 1 })));

    const em = newEntityManager();
    const book = await em.load(Book, "1");
    const tag = await em.load(Tag, "1");
    resetQueryCount();
    const [b1Tags, t1Books] = await Promise.all([book.tags.load(), tag.books.load()]);
    expect(b1Tags.length).toEqual(5);
    expect(t1Books.length).toEqual(3);
    // 1 query to the join table, 1 query to the tags table (for t2-5), and 1 query to the books table (for b2-3)
    expect(numberOfQueries).toEqual(3);
  });

  it("can add an existing tag to an existing book", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ id: 2, title: "b1", author_id: 1 });
    await insertTag({ id: 3, name: `t1` });
    const em = newEntityManager();
    const book = await em.load(Book, "2");
    const tag = await em.load(Tag, "3");

    // Spam adding/removing to repro a bug that only happened after 3x add/removes
    book.tags.add(tag);
    book.tags.remove(tag);
    book.tags.add(tag);
    book.tags.remove(tag);
    book.tags.add(tag);

    await em.flush();
    const rows = await select("books_to_tags");
    expect(rows[0]).toEqual(expect.objectContaining({ id: 1, book_id: 2, tag_id: 3 }));
  });

  it("can add an existing tag to an existing book and then load", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ id: 2, title: "b1", author_id: 1 });
    await insertTag({ id: 3, name: `t1` });
    const em = newEntityManager();
    const book = await em.load(Book, "2");
    const tag = await em.load(Tag, "3");
    book.tags.add(tag);
    expect(await book.tags.load()).toMatchEntity([tag]);
  });

  it("can add a new tag tag to a new book", async () => {
    const em = newEntityManager();
    const book = newBook(em);
    const tag = newTag(em, 1);

    // Spam adding/removing to repro a bug that only happened after 3x add/removes
    book.tags.add(tag);
    expect(book.tags.get).toMatchEntity([tag]);
    expect(tag.books.get).toMatchEntity([book]);
    book.tags.remove(tag);
    expect(book.tags.get).toMatchEntity([]);
    expect(tag.books.get).toMatchEntity([]);

    book.tags.add(tag);
    expect(book.tags.get).toMatchEntity([tag]);
    expect(tag.books.get).toMatchEntity([book]);
    book.tags.remove(tag);
    expect(book.tags.get).toMatchEntity([]);
    expect(tag.books.get).toMatchEntity([]);

    book.tags.add(tag);
    expect(book.tags.get).toMatchEntity([tag]);
    expect(tag.books.get).toMatchEntity([book]);

    await em.flush();
    const rows = await select("books_to_tags");
    expect(rows[0]).toEqual(expect.objectContaining({ id: 1, book_id: 1, tag_id: 1 }));
  });

  it("can add existing tag-to-book m2m rows without failing", async () => {
    await insertAuthor({ first_name: "a1" });
    // Given two books/two tags, and 1 book->tag each
    await insertBook({ id: 2, title: "b1", author_id: 1 });
    await insertBook({ id: 3, title: "b2", author_id: 1 });
    await insertTag({ id: 4, name: `t1` });
    await insertTag({ id: 5, name: `t2` });
    await insertBookToTag({ book_id: 2, tag_id: 4 });
    await insertBookToTag({ book_id: 3, tag_id: 5 });

    const em = newEntityManager();
    const [b2, b3] = await em.loadAll(Book, ["b:2", "b:3"]);
    const [t4, t5] = await em.loadAll(Tag, ["t:4", "t:5"]);

    // When we add the existing relations again
    b2.tags.add(t4);
    t5.books.add(b3);
    // And also add new m2ms
    b2.tags.add(t5);
    t4.books.add(b3);
    await em.flush();

    // Then both the old and new m2ms exist
    let rows = await select("books_to_tags");
    expect(rows).toMatchObject([
      { book_id: 2, tag_id: 4 },
      { book_id: 3, tag_id: 5 },
      { book_id: 2, tag_id: 5 },
      { book_id: 3, tag_id: 4 },
    ]);

    // And if we then remove all of those rows
    b2.tags.remove(t4);
    t5.books.remove(b3);
    b2.tags.remove(t5);
    t4.books.remove(b3);
    await em.flush();

    // Then there are none left
    rows = await select("books_to_tags");
    expect(rows).toMatchObject([]);
  });

  it("cannot add undefined", async () => {
    const em = newEntityManager();
    const book = newBook(em);
    expect(() => {
      book.set({ tags: [undefined as any] });
    }).toThrow("Cannot add a m2m row with an entity that is undefined");
  });

  it("can get on a pending delete entity", async () => {
    // Not being able to m2m.get on a pending delete entity caused a flakey test
    // due to a CustomReference checking .isLoaded which wanted to check that a
    // pending-delete entity included in the CustomReference's sub-graph was loaded.
    await insertAuthor({ id: 1, first_name: "a1" });
    await insertBook({ id: 2, title: "b1", author_id: 1 });
    await insertTag({ id: 3, name: "t1" });
    await insertBookToTag({ id: 4, book_id: 2, tag_id: 3 });

    const em = newEntityManager();
    const book = await em.load(Book, "2", "tags");
    em.delete(book);
    expect(book.tags.get.length).toBe(1);
  });

  it("can add a new book to a tag", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ id: 2, title: "b1", author_id: 1 });
    await insertTag({ id: 3, name: `t1` });

    const em = newEntityManager();
    const book = await em.load(Book, "2");
    const tag = await em.load(Tag, "3");

    tag.books.add(book);
    await em.flush();

    const rows = await select("books_to_tags");
    expect(rows[0]).toEqual(expect.objectContaining({ id: 1, book_id: 2, tag_id: 3 }));
  });

  it("can add a new tag to a new book", async () => {
    const em = newEntityManager();
    const author = em.create(Author, { firstName: "a1" });
    const book = em.create(Book, { title: "b1", author });
    const tag = em.create(Tag, { name: "t3" });

    book.author.set(author);
    book.tags.add(tag);
    expect(tag.books.get).toContain(book);

    await em.flush();

    expect(await countOfBookToTags()).toEqual(1);
  });

  it("can add a new 2nd tag to a existing book", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertTag({ name: "t1" });
    await insertBookToTag({ book_id: 1, tag_id: 1 });

    const em = newEntityManager();
    const book = await em.load(Book, "b:1");
    const tag = em.create(Tag, { name: "t2" });

    book.tags.add(tag);
    expect(tag.books.get).toContain(book);
    expect((await book.tags.load()).length).toBe(2);
    await em.flush();

    expect(await countOfBookToTags()).toEqual(2);
  });

  it("can remove a tag from a book", async () => {
    await insertAuthor({ id: 1, first_name: "a1" });
    await insertBook({ id: 2, title: "b1", author_id: 1 });
    await insertTag({ id: 3, name: `t1` });
    await insertTag({ id: 4, name: `t2` });
    await insertBookToTag({ book_id: 2, tag_id: 3 });
    await insertBookToTag({ book_id: 2, tag_id: 4 });

    const em = newEntityManager();
    const book = await em.load(Book, "2", "tags");
    const tag = await em.load(Tag, "3");
    book.tags.remove(tag);
    expect(book.tags.get.length).toEqual(1);
    await em.flush();

    const rows = await select("books_to_tags");
    expect(rows.length).toEqual(1);
  });

  it("can remove a tag from a book before being loaded", async () => {
    await insertAuthor({ id: 1, first_name: "a1" });
    await insertBook({ id: 2, title: "b1", author_id: 1 });
    await insertTag({ id: 3, name: `t1` });
    await insertTag({ id: 4, name: `t2` });
    await insertBookToTag({ book_id: 2, tag_id: 3 });
    await insertBookToTag({ book_id: 2, tag_id: 4 });

    const em = newEntityManager();
    const book = await em.load(Book, "2");
    const tag = await em.load(Tag, "3");
    // When the tag is removed before book.tags is loaded
    book.tags.remove(tag);
    // And book.tags is loaded
    const tags = await book.tags.load();
    // Then the removed tag is still not present
    expect(tags.length).toEqual(1);
    expect(tags[0].name).toEqual("t2");
    await em.flush();

    expect(await countOfBookToTags()).toEqual(1);
  });

  it("can remove a tag from a book without ever being loaded", async () => {
    await insertAuthor({ id: 1, first_name: "a1" });
    await insertBook({ id: 2, title: "b1", author_id: 1 });
    await insertTag({ id: 3, name: `t1` });
    await insertTag({ id: 4, name: `t2` });
    await insertBookToTag({ book_id: 2, tag_id: 3 });
    await insertBookToTag({ book_id: 2, tag_id: 4 });

    const em = newEntityManager();
    const book = await em.load(Book, "2");
    const tag = await em.load(Tag, "3");
    // When the tag is removed when book.tags is unloaded
    book.tags.remove(tag);
    await em.flush();

    expect(await countOfBookToTags()).toEqual(1);
  });

  it("can delete a tag that is on a book", async () => {
    await insertAuthor({ id: 1, first_name: "a1" });
    await insertBook({ id: 2, title: "b1", author_id: 1 });
    await insertTag({ id: 3, name: `t1` });
    await insertTag({ id: 4, name: `t2` });
    await insertBookToTag({ book_id: 2, tag_id: 3 });
    await insertBookToTag({ book_id: 2, tag_id: 4 });
    // Given a book with two tags
    const em = newEntityManager();
    const b1 = await em.load(Book, "2", "tags");
    const t1 = await em.load(Tag, "3");
    const t2 = await em.load(Tag, "4");
    // When the tag is deleted
    em.delete(t1);
    await em.flush();
    // Then the deleted tag is removed from the book collection
    expect(b1.tags.get.map((t) => t.id)).toEqual([t2.id]);
    // And the tag itself was deleted
    expect((await select("tags")).length).toEqual(1);
    // And the join table entry was deleted
    expect((await select("books_to_tags")).length).toEqual(1);
  });

  it("can delete a tag that is on a book with an RQF loop", async () => {
    await insertPublisher({ name: "p1" });
    await insertAuthor({ id: 1, first_name: "a1", publisher_id: 1 });
    await insertBook({ id: 2, title: "b1", author_id: 1 });
    await insertTag({ id: 3, name: `t1` });
    await insertTag({ id: 4, name: `t2` });
    await insertBookToTag({ book_id: 2, tag_id: 3 });
    await insertBookToTag({ book_id: 2, tag_id: 4 });
    // Given a book with two tags
    const em = newEntityManager();
    const b1 = await em.load(Book, "2", "tags");
    const t1 = await em.load(Tag, "3");
    const t2 = await em.load(Tag, "4");
    // When the tag is deleted
    em.delete(t1);
    // ...and we also recalc a RFQ
    newBookReview(em, { book: "b:2" });
    await em.flush();
    // Then the deleted tag is removed from the book collection
    expect(b1.tags.get.map((t) => t.id)).toEqual([t2.id]);
    // And the tag itself was deleted
    expect((await select("tags")).length).toEqual(1);
    // And the join table entry was deleted
    expect((await select("books_to_tags")).length).toEqual(1);
  });

  it("can delete multiple tags on a book", async () => {
    await insertAuthor({ id: 1, first_name: "a1" });
    await insertBook({ id: 2, title: "b1", author_id: 1 });
    await insertTag({ id: 3, name: `t1` });
    await insertTag({ id: 4, name: `t2` });
    await insertBookToTag({ book_id: 2, tag_id: 3 });
    await insertBookToTag({ book_id: 2, tag_id: 4 });
    // Given a book with two tags
    const em = newEntityManager();
    const b1 = await em.load(Book, "2", "tags");
    const t1 = await em.load(Tag, "3");
    const t2 = await em.load(Tag, "4");
    // When both tags are deleted
    em.delete(t1);
    em.delete(t2);
    await em.flush();
    // Then the deleted tag is removed from the book collection
    expect(b1.tags.get.length).toEqual(0);
    // And the join table rows were deleted
    expect((await select("books_to_tags")).length).toEqual(0);
  });

  it("can remove a newly-added tag that was added to a new entity", async () => {
    await insertTag({ id: 1, name: `t1` });
    // Given we create a new book
    const em = newEntityManager();
    const b1 = newBook(em);
    const t1 = await em.load(Tag, "1");
    // And add-then-remove the tag
    b1.tags.add(t1);
    b1.tags.remove(t1);
    // And the book itself is pruned
    em.delete(b1);
    await em.flush();
  });

  it("cannot add to a deleted entity's m2m", async () => {
    await insertAuthor({ id: 1, first_name: "a1" });
    await insertBook({ id: 2, title: "b1", author_id: 1 });
    await insertTag({ id: 3, name: "t1" });
    // Given a book with two tags
    const em = newEntityManager();
    const b1 = await em.load(Book, "2");
    const t1 = await em.load(Tag, "3");
    // And the book is deleted
    em.delete(b1);
    // Then we cannot add to the tags collection
    expect(() => b1.tags.add(t1)).toThrow("Book:2 is marked as deleted");
  });

  it("cannot remove to a deleted entity's m2m", async () => {
    await insertAuthor({ id: 1, first_name: "a1" });
    await insertBook({ id: 2, title: "b1", author_id: 1 });
    await insertTag({ id: 3, name: "t1" });
    // Given a book with two tags
    const em = newEntityManager();
    const b1 = await em.load(Book, "2");
    const t1 = await em.load(Tag, "3");
    // And the book is deleted
    em.delete(b1);
    await em.flush();
    // Then we cannot remove from the tags collection
    expect(() => b1.tags.remove(t1)).toThrow("Book:2 is marked as deleted");
  });

  it("can set to both add and remove", async () => {
    // Given the book already has t1 and t2 on it
    await insertAuthor({ first_name: "a1" });
    await insertBook({ id: 2, title: "b1", author_id: 1 });
    await insertTag({ id: 3, name: `t1` });
    await insertTag({ id: 4, name: `t2` });
    await insertTag({ id: 5, name: `t3` });
    await insertBookToTag({ book_id: 2, tag_id: 3 });
    await insertBookToTag({ book_id: 2, tag_id: 4 });

    // When we set t2 and t3
    const em = newEntityManager();
    const book = await em.load(Book, "2", "tags");
    const [t2, t3] = await em.loadAll(Tag, ["4", "5"]);
    book.tags.set([t2, t3]);
    await em.flush();

    // Then we removed t1, left t2, and added t3
    const rows = await select("books_to_tags");
    expect(rows.length).toEqual(2);
    expect(rows[0]).toEqual(expect.objectContaining({ book_id: 2, tag_id: 4 }));
    expect(rows[1]).toEqual(expect.objectContaining({ book_id: 2, tag_id: 5 }));
  });

  it("can set when unloaded and flush without loading", async () => {
    // Given a book
    await insertAuthor({ first_name: "a1" });
    await insertBook({ id: 2, title: "b1", author_id: 1 });
    await insertTag({ id: 3, name: `t3` });
    await insertTag({ id: 4, name: `t4` });
    await insertTag({ id: 5, name: `t5` });
    // And it initially has book.tags=[t3,t4]
    await insertBookToTag({ book_id: 2, tag_id: 3 });
    await insertBookToTag({ book_id: 2, tag_id: 4 });
    const em = newEntityManager();
    const book = await em.load(Book, "b:2");
    const [t4, t5] = await em.loadAll(Tag, ["t:4", "t:5"]);
    // When we set tags without loading first
    book.tags.set([t4, t5]);
    // And we immediately flush, without any other .load/.add/etc
    await em.flush();
    // Then t3 was removed and t5 was added (t4 stayed)
    const rows = await select("books_to_tags");
    expect(rows.length).toEqual(2);
    expect(rows).toMatchObject([
      { book_id: 2, tag_id: 4 },
      { book_id: 2, tag_id: 5 },
    ]);
  });

  it("can set when unloaded and load before flush", async () => {
    // Given a book
    await insertAuthor({ first_name: "a1" });
    await insertBook({ id: 2, title: "b1", author_id: 1 });
    await insertTag({ id: 3, name: `t3` });
    await insertTag({ id: 4, name: `t4` });
    await insertTag({ id: 5, name: `t5` });
    // And it initially has book.tags=[t3,t4]
    await insertBookToTag({ book_id: 2, tag_id: 3 });
    await insertBookToTag({ book_id: 2, tag_id: 4 });
    const em = newEntityManager();
    const book = await em.load(Book, "b:2");
    const [t4, t5] = await em.loadAll(Tag, ["t:4", "t:5"]);
    // When we set tags without loading first
    book.tags.set([t4, t5]);
    // And then load the collection before flush
    const tags = await book.tags.load();
    // Then the pending set was applied during load
    expect(tags).toMatchEntity([t4, t5]);
    // And when we flush
    await em.flush();
    // Then t3 was removed and t5 was added (t4 stayed)
    const rows = await select("books_to_tags");
    expect(rows).toMatchObject([
      { book_id: 2, tag_id: 4 },
      { book_id: 2, tag_id: 5 },
    ]);
  });

  it("can add/remove after unloaded set", async () => {
    // Given a book
    await insertAuthor({ first_name: "a1" });
    await insertBook({ id: 2, title: "b1", author_id: 1 });
    await insertTag({ id: 3, name: `t3` });
    await insertTag({ id: 4, name: `t4` });
    await insertTag({ id: 5, name: `t5` });
    await insertTag({ id: 6, name: `t6` });
    // And it initially has book.tags=[t3,t4]
    await insertBookToTag({ book_id: 2, tag_id: 3 });
    await insertBookToTag({ book_id: 2, tag_id: 4 });
    const em = newEntityManager();
    const book = await em.load(Book, "b:2");
    const [t4, t5, t6] = await em.loadAll(Tag, ["t:4", "t:5", "t:6"]);
    // When we set tags without loading, to [t4,t5] (remove t3, add t5)
    book.tags.set([t4, t5]);
    // And then an additional add t3, remove t4
    book.tags.add(t6);
    book.tags.remove(t4);
    await em.flush();
    // Then the final state is [t5, t6]
    const rows = await select("books_to_tags");
    expect(rows).toMatchObject([
      { book_id: 2, tag_id: 6 },
      { book_id: 2, tag_id: 5 },
    ]);
  });

  it("last unloaded set wins", async () => {
    // Given a book
    await insertAuthor({ first_name: "a1" });
    await insertBook({ id: 2, title: "b1", author_id: 1 });
    await insertTag({ id: 3, name: `t3` });
    await insertTag({ id: 4, name: `t4` });
    await insertTag({ id: 5, name: `t5` });
    // And it initially has book.tags=[t3,t4]
    await insertBookToTag({ book_id: 2, tag_id: 3 });
    await insertBookToTag({ book_id: 2, tag_id: 4 });
    const em = newEntityManager();
    const book = await em.load(Book, "b:2");
    const [t3, t5] = await em.loadAll(Tag, ["t:3", "t:5"]);
    // When we set twice without loading
    book.tags.set([t3]);
    book.tags.set([t5]);
    await em.flush();
    // Then the last set wins (cast since we know there's a pending set)
    const rows = await select("books_to_tags");
    expect(rows.length).toEqual(1);
    expect(rows[0]).toMatchObject({ book_id: 2, tag_id: 5 });
  });

  it("unloaded sets trigger reactive validation rules", async () => {
    // Given a book
    await insertAuthor({ first_name: "a1" });
    await insertBook({ id: 2, title: "b1", author_id: 1 });
    await insertTag({ id: 3, name: `t3` });
    await insertTag({ id: 4, name: `t4` });
    await insertTag({ id: 5, name: `t5` });
    await insertTag({ id: 6, name: `t6` });
    // And it initially has book.tags=[t3,t4,t5,t6]
    await insertBookToTag({ book_id: 2, tag_id: 3 });
    await insertBookToTag({ book_id: 2, tag_id: 4 });
    await insertBookToTag({ book_id: 2, tag_id: 5 });
    await insertBookToTag({ book_id: 2, tag_id: 6 });
    const em = newEntityManager();
    // When we load only t6 and set its books=[]
    const t6 = await em.load(Tag, "t:6");
    t6.books.set([]);
    // Then the Book is invalid because it cannot have three tags
    await expect(em.flush()).rejects.toThrow("Cannot have exactly three tags");
  });

  it("can include on a new entity", async () => {
    // Given a tag
    const em = newEntityManager();
    await insertTag({ name: `t1` });
    const tag = await em.load(Tag, "t:1");
    resetQueryCount();
    // And a new book
    const book = newBook(em);
    // When we ask the book if it has the tag
    const includes = await book.tags.includes(tag);
    // Then it does not
    expect(includes).toBe(false);
    // And we did not need to make a query
    expect(numberOfQueries).toEqual(0);
  });

  it("can include on a new other entity", async () => {
    // Given a tag
    const em = newEntityManager();
    await insertTag({ name: `t1` });
    const tag = await em.load(Tag, "t:1");
    resetQueryCount();
    // And a new book
    const book = newBook(em);
    // When we ask the tag if it has the book
    const includes = await tag.books.includes(book);
    // Then it does not
    expect(includes).toBe(false);
    // And we did not need to make a query
    expect(numberOfQueries).toEqual(0);
  });

  it("can include on existing entities", async () => {
    // Given lots of tags and book
    const em = newEntityManager();
    await insertTag({ name: "t1" });
    await insertTag({ name: "t2" });
    await insertAuthor({ first_name: "a1" });
    await insertBook({ author_id: 1, title: "b1" });
    await insertBookToTag({ book_id: 1, tag_id: 1 });
    const t1 = await em.load(Tag, "t:1");
    const t2 = await em.load(Tag, "t:2");
    const book = await em.load(Book, "b:1");
    resetQueryCount();
    // When we ask each other if they include each other
    const p1 = t1.books.includes(book);
    const p2 = t2.books.includes(book);
    const p3 = book.tags.includes(t1);
    const p4 = book.tags.includes(t2);
    const [includes1, includes2, includes3, includes4] = await Promise.all([p1, p2, p3, p4]);
    // Then they do
    expect(includes1).toBe(true);
    expect(includes2).toBe(false);
    expect(includes3).toBe(true);
    expect(includes4).toBe(false);
    // And we used only a single query
    expect(numberOfQueries).toEqual(1);
    // And we did not load the other tags
    expect(em.entities.length).toEqual(3);
    // And if we redo a .includes
    const includes1_2 = await t1.books.includes(book);
    // Then it was cached
    expect(includes1_2).toBe(true);
    expect(numberOfQueries).toEqual(1);
  });

  it("can include just added entities on new entities", async () => {
    // Given a new book and tag
    const em = newEntityManager();
    const book = newBook(em);
    const tag = newTag(em, 1);
    // And we've added them together in-memory
    book.tags.add(tag);
    // Then we can answer includes
    const p1 = tag.books.includes(book);
    const p2 = book.tags.includes(tag);
    const [includes1, includes2] = await Promise.all([p1, p2]);
    expect(includes1).toBe(true);
    expect(includes2).toBe(true);
    // And we did not make any db queries
    expect(numberOfQueries).toEqual(0);
  });

  it("can include just added entities on existing entities", async () => {
    // Given an existing book and tag
    const em = newEntityManager();
    await insertTag({ name: "t1" });
    await insertAuthor({ first_name: "a1" });
    await insertBook({ author_id: 1, title: "b1" });
    resetQueryCount();
    const book = await em.load(Book, "b:1");
    const tag = await em.load(Tag, "t:1");
    // And we've added them together in-memory
    book.tags.add(tag);
    // Then we can answer includes
    const p1 = tag.books.includes(book);
    const p2 = book.tags.includes(tag);
    const [includes1, includes2] = await Promise.all([p1, p2]);
    expect(includes1).toBe(true);
    expect(includes2).toBe(true);
  });

  it("returns false from includes on both sides when a caller removes a tag from an unloaded collection", async () => {
    // Given a book that has the Fiction tag, while both sides of the relation are unloaded
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ title: "Draft", author_id: 1 });
    await insertTag({ name: "Fiction" });
    await insertBookToTag({ book_id: 1, tag_id: 1 });
    const em = newEntityManager();
    const book = await em.load(Book, "b:1");
    const tag = await em.load(Tag, "t:1");
    // When the caller removes the tag before loading book.tags
    book.tags.remove(tag);
    // Then includes returns false on both sides without querying the stale join row
    resetQueryCount();
    expect(await book.tags.includes(tag)).toBe(false);
    expect(await tag.books.includes(book)).toBe(false);
    expect(numberOfQueries).toBe(0);
  });

  it("can forceReload a new many-to-many that is empty", async () => {
    const em = newEntityManager();
    const author = newAuthor(em);
    const book = em.create(Book, { title: "b1", author });
    const loaded = await book.populate({ hint: "tags", forceReload: true });
    expect(loaded.tags.get.length).toBe(0);
  });

  it("can forceReload a new many-to-many that is not empty", async () => {
    const em = newEntityManager();
    const author = newAuthor(em);
    const t1 = newTag(em, { name: "t1" });
    const book = em.create(Book, { title: "b1", author, tags: [t1] });
    const loaded = await book.populate({ hint: "tags", forceReload: true });
    expect(loaded.tags.get.length).toBe(1);
  });

  it("can be renamed", () => {
    // see createManyToManyTable("users_to_comments",...) in 1580658856631_author.ts for the actual rename
    const em = newEntityManager();
    const user = newUser(em);
    expect((user as any).comments).not.toBeDefined();
    expect(user.likedComments).toBeDefined();
  });

  describe("changes", () => {
    it("detects adds", async () => {
      const em = newEntityManager();
      const a = newAuthor(em);
      const t = newTag(em, { authors: [a] });
      expect(t.changes.authors.added).toMatchEntity([a]);
      expect(a.changes.tags.added).toMatchEntity([t]);
      expect(t.changes.authors.hasChanged).toBe(true);
      expect(t.changes.authors.hasUpdated).toBe(false);
      expect(a.changes.tags.hasChanged).toBe(true);
      expect(a.changes.tags.hasUpdated).toBe(false);
    });

    it("detects removes", async () => {
      await insertAuthor({ first_name: "a1" });
      await insertAuthor({ first_name: "a2" });
      await insertAuthor({ first_name: "a3" });
      await insertTag({ name: "t1" });
      await insertTag({ name: "t2" });
      // t1.authors=[a1,a2]
      await insertAuthorToTag({ author_id: 1, tag_id: 1 });
      await insertAuthorToTag({ author_id: 2, tag_id: 1 });
      // t2.authors=[a2,a3]
      await insertAuthorToTag({ author_id: 2, tag_id: 2 });
      await insertAuthorToTag({ author_id: 3, tag_id: 2 });
      const em = newEntityManager();
      const a1 = await em.load(Author, "a:1");
      const t1 = await em.load(Tag, "t:1");
      // When we remove a1 from t1
      t1.authors.remove(a1);
      // Then both sides show the removal
      expect(t1.changes.authors.removed).toMatchEntity([a1]);
      expect(a1.changes.tags.removed).toMatchEntity([t1]);
      // And are considered updated
      expect(t1.changes.authors.hasUpdated).toBe(true);
      expect(a1.changes.tags.hasUpdated).toBe(true);
    });

    it("detects changes", async () => {
      await insertAuthor({ first_name: "a1" });
      await insertAuthor({ first_name: "a2" });
      await insertAuthor({ first_name: "a3" });
      await insertTag({ name: "t1" });
      await insertTag({ name: "t2" });
      // t1.authors=[a1,a2]
      await insertAuthorToTag({ author_id: 1, tag_id: 1 });
      await insertAuthorToTag({ author_id: 2, tag_id: 1 });
      // t2.authors=[a2,a3]
      await insertAuthorToTag({ author_id: 2, tag_id: 2 });
      await insertAuthorToTag({ author_id: 3, tag_id: 2 });
      const em = newEntityManager();
      const a1 = await em.load(Author, "a:1");
      const [t1, t2] = await em.find(Tag, {});
      // When we remove a1 from t1
      t1.authors.remove(a1);
      // And add a1 to t2
      t2.authors.add(a1);
      // Then a1.changed shows both added/removed
      expect(a1.changes.tags.changed).toMatchEntity([t1, t2]);
      expect(await a1.changes.tags.originalEntities).toMatchEntity([t1]);
      // And t1/t2.changed reflect show the same change
      expect(t1.changes.authors.changed).toMatchEntity([a1]);
      expect(t2.changes.authors.changed).toMatchEntity([a1]);
      expect(await t1.changes.authors.originalEntities).toMatchEntity([a1, { id: "a:2" }]);
      expect(await t2.changes.authors.originalEntities).toMatchEntity([{ id: "a:2" }, { id: "a:3" }]);
      expect(a1.changes.tags.hasUpdated).toBe(true);
      expect(t1.changes.authors.hasUpdated).toBe(true);
      expect(t2.changes.authors.hasUpdated).toBe(true);
    });

    it("is not changed when new and other changes", async () => {
      const em = newEntityManager();
      const [a1, a2] = twoOf(() => newAuthor(em));
      expect(a1.changes.tags.hasChanged).toBe(false);
      a2.tags.add(newTag(em, 1));
      expect(a1.changes.tags.hasChanged).toBe(false);
    });

    it("is not changed when existing and other changes", async () => {
      await insertAuthor({ first_name: "a1" });
      await insertAuthor({ first_name: "a2" });
      const em = newEntityManager();
      const [a1, a2] = await em.find(Author, {}, { populate: "tags" });
      a2.tags.add(newTag(em, 1));
      expect(a1.changes.tags.hasChanged).toBe(false);
    });

    it("reports no tag change after a forced reload sees an external deletion", async () => {
      // Given a persisted book with one loaded tag
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertTag({ name: "t1" });
      await insertBookToTag({ id: 1, book_id: 1, tag_id: 1 });
      const em = newEntityManager();
      const book = await em.load(Book, "b:1", "tags");
      const [tag] = book.tags.get;
      expect(book.changes.tags.hasChanged).toBe(false);
      expect(book.changes.fields).toEqual([]);
      // And another writer deletes the join row in the database
      await deleteBookToTag(1);
      // When we force-reload the book's tags
      await book.populate({ hint: "tags", forceReload: true });
      // Then the book no longer has the tag, and the book and the tag do not report a local change
      expect(book.tags.get).toEqual([]);
      expect(book.changes.tags.hasChanged).toBe(false);
      expect(book.changes.fields).toEqual([]);
      expect(book.changes.tags.added).toEqual([]);
      expect(book.changes.tags.removed).toEqual([]);
      expect(tag.changes.books.hasChanged).toBe(false);
      expect(tag.changes.fields).toEqual([]);
      expect(tag.changes.books.removed).toEqual([]);
    });

    it("clears a tag change when a caller removes a newly added tag before flush", async () => {
      // Given a persisted book with unloaded tags and an unassigned tag
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertTag({ name: "t1" });
      const em = newEntityManager();
      const book = await em.load(Book, "b:1");
      const tag = await em.load(Tag, "t:1");
      // When we add the tag to the book and then remove it before flush
      book.tags.add(tag);
      expect(book.changes.tags.hasChanged).toBe(true);
      expect(book.changes.fields).toEqual(["tags"]);
      book.tags.remove(tag);
      // Then the book and the tag do not report a change
      expect(book.changes.tags.hasChanged).toBe(false);
      expect(book.changes.fields).toEqual([]);
      expect(book.changes.tags.added).toEqual([]);
      expect(book.changes.tags.removed).toEqual([]);
      expect(tag.changes.books.hasChanged).toBe(false);
      expect(tag.changes.fields).toEqual([]);
    });

    it("clears a tag change when a caller re-adds a removed persisted tag before flush", async () => {
      // Given a persisted book with one loaded tag
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertTag({ name: "t1" });
      await insertBookToTag({ book_id: 1, tag_id: 1 });
      const em = newEntityManager();
      const book = await em.load(Book, "b:1", "tags");
      const [tag] = book.tags.get;
      // When we remove the tag and then add it back before flush
      book.tags.remove(tag);
      expect(book.changes.tags.hasChanged).toBe(true);
      expect(book.changes.fields).toEqual(["tags"]);
      book.tags.add(tag);
      // Then the book and the tag do not report a change
      expect(book.changes.tags.hasChanged).toBe(false);
      expect(book.changes.fields).toEqual([]);
      expect(book.changes.tags.added).toEqual([]);
      expect(book.changes.tags.removed).toEqual([]);
      expect(tag.changes.books.hasChanged).toBe(false);
      expect(tag.changes.fields).toEqual([]);
    });

    it("reports no tag change on an unchanged book with loaded tags when another book edits its tags", async () => {
      // Given two persisted books that each have a loaded tag
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertBook({ title: "b2", author_id: 1 });
      await insertTag({ name: "t1" });
      await insertTag({ name: "t2" });
      await insertBookToTag({ book_id: 1, tag_id: 1 });
      await insertBookToTag({ book_id: 2, tag_id: 1 });
      const em = newEntityManager();
      const [b1, b2] = await em.loadAll(Book, ["b:1", "b:2"], "tags");
      const [t1, t2] = await em.loadAll(Tag, ["t:1", "t:2"]);
      // When the second book swaps its tag
      b2.tags.remove(t1);
      b2.tags.add(t2);
      // Then the first book reports no tag change while the second book does
      expect(b1.changes.tags.hasChanged).toBe(false);
      expect(b1.changes.fields).toEqual([]);
      expect(b2.changes.tags.hasChanged).toBe(true);
      expect(b2.changes.fields).toEqual(["tags"]);
    });

    it("reports a change on both sides when a caller edits a tag's unloaded books", async () => {
      // Given a persisted book linked to t1 and an unlinked t2, without loading either collection
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertTag({ name: "t1" });
      await insertTag({ name: "t2" });
      await insertBookToTag({ book_id: 1, tag_id: 1 });
      const em = newEntityManager();
      const book = await em.load(Book, "b:1");
      const [t1, t2] = await em.loadAll(Tag, ["t:1", "t:2"]);
      // When t1 removes the book and t2 adds the book from the tag side
      t1.books.remove(book);
      t2.books.add(book);
      // Then the book and both tags report the relation change through hasChanged and fields
      expect(book.changes.tags.hasChanged).toBe(true);
      expect(book.changes.fields).toEqual(["tags"]);
      expect(book.changes.tags.added).toMatchEntity([t2]);
      expect(book.changes.tags.removed).toMatchEntity([t1]);
      expect(t1.changes.books.hasChanged).toBe(true);
      expect(t1.changes.fields).toEqual(["books"]);
      expect(t2.changes.books.hasChanged).toBe(true);
      expect(t2.changes.fields).toEqual(["books"]);
    });

    it("keeps a flushed tag removal observable in afterCommit and clears it after flush", async () => {
      // Given a persisted book with one loaded tag
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertTag({ name: "t1" });
      await insertBookToTag({ book_id: 1, tag_id: 1 });
      const em = newEntityManager();
      const book = await em.load(Book, "b:1", "tags");
      const [tag] = book.tags.get;
      book.transientFields.afterCommitCheckTagsChanged = undefined;
      // When we remove the tag and flush
      book.tags.remove(tag);
      await em.flush();
      // Then afterCommit observed the removal, and after flush the book and the tag report no change
      expect(book.transientFields.afterCommitCheckTagsChanged).toBe(true);
      expect(book.changes.tags.hasChanged).toBe(false);
      expect(book.changes.fields).toEqual([]);
      expect(book.changes.tags.removed).toEqual([]);
      expect(tag.changes.books.hasChanged).toBe(false);
      expect(tag.changes.fields).toEqual([]);
      expect(tag.changes.books.removed).toEqual([]);
    });

    it("reports a change on a tag with more existing books than changed links", async () => {
      // Given a tag linked to three loaded books and a fourth unlinked book
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertBook({ title: "b2", author_id: 1 });
      await insertBook({ title: "b3", author_id: 1 });
      await insertBook({ title: "b4", author_id: 1 });
      await insertTag({ name: "t1" });
      await insertBookToTag({ book_id: 1, tag_id: 1 });
      await insertBookToTag({ book_id: 2, tag_id: 1 });
      await insertBookToTag({ book_id: 3, tag_id: 1 });
      const em = newEntityManager();
      const tag = await em.load(Tag, "t:1", "books");
      const b4 = await em.load(Book, "b:4", "tags");
      const [b1, b2, b3] = tag.books.get;
      // When we link the fourth book to the tag (1 pending change vs. 4 links on the tag)
      b4.tags.add(tag);
      // Then the tag and fourth book report the change while the unchanged books do not
      expect(tag.changes.books.hasChanged).toBe(true);
      expect(tag.changes.fields).toEqual(["books"]);
      expect(b4.changes.tags.hasChanged).toBe(true);
      expect(b4.changes.fields).toEqual(["tags"]);
      expect(b1.changes.tags.hasChanged).toBe(false);
      expect(b2.changes.tags.hasChanged).toBe(false);
      expect(b3.changes.tags.hasChanged).toBe(false);
    });

    it("clears a flushed tag addition after flush completes", async () => {
      // Given a persisted book and an unassigned tag
      const em = newEntityManager();
      const book = newBook(em);
      const tag = newTag(em, { name: "t1" });
      await em.flush();
      book.transientFields.afterCommitCheckTagsChanged = undefined;
      // When we add the tag and flush
      book.tags.add(tag);
      await em.flush();
      // Then afterCommit observed the addition, and after flush the book and the tag report no change
      expect(book.transientFields.afterCommitCheckTagsChanged).toBe(true);
      expect(book.changes.tags.hasChanged).toBe(false);
      expect(book.changes.fields).toEqual([]);
      expect(book.changes.tags.added).toEqual([]);
      expect(tag.changes.books.hasChanged).toBe(false);
      expect(tag.changes.fields).toEqual([]);
    });

    it("reflects a later tag addition on a captured changes status without creating join rows early", async () => {
      // Given a persisted book and an unassigned tag before Joist loads or edits books_to_tags
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertTag({ name: "t1" });
      const em = newEntityManager();
      const book = await em.load(Book, "b:1");
      const tag = await em.load(Tag, "t:1");
      // When we capture book.changes.tags and check hasChanged and fields
      const status = book.changes.tags;
      expect(status.hasChanged).toBe(false);
      expect(book.changes.fields).toEqual([]);
      // Then the EntityManager still has no JoinRows for books_to_tags
      expect((em as any).__api.getJoinRows("books_to_tags")).toBeUndefined();
      // When we add the tag to the book
      book.tags.add(tag);
      // Then the captured status reports the new tag
      expect(status.hasChanged).toBe(true);
      expect(status.added).toMatchEntity([tag]);
      expect(book.changes.fields).toEqual(["tags"]);
    });

    it("clears the added tag from changes when a flush runs a reactive query pass", async () => {
      // Given a new book with a tag, and a new author that triggers a reactive query pass on flush
      const em = newEntityManager();
      const book = newBook(em, { tags: [{ name: "t1" }] });
      const [tag] = book.tags.get;
      // When we flush the entity manager
      await em.flush();
      // Then the book and the tag report no change after the flush completes
      expect(book.changes.tags.hasChanged).toBe(false);
      expect(book.changes.fields).toEqual([]);
      expect(book.changes.tags.added).toEqual([]);
      expect(tag.changes.books.hasChanged).toBe(false);
      expect(tag.changes.fields).toEqual([]);
      expect(tag.changes.books.added).toEqual([]);
    });

    it.each(["beforeCommit", "afterCommit"] as const)("rejects adding a tag during %s", async (hook) => {
      // Given a persisted author, book, and unassigned tag
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertTag({ name: "t1" });
      const em = newEntityManager();
      const author = await em.load(Author, "a:1");
      const book = await em.load(Book, "b:1", "tags");
      const tag = await em.load(Tag, "t:1");
      // And a commit hook tries to add the tag to the book during the flush
      const callback = () => book.tags.add(tag);
      if (hook === "beforeCommit") em.beforeCommit(callback);
      else em.afterCommit(callback);
      // When we flush the author's edit
      author.firstName = "a2";
      // Then Joist rejects the m2m mutation and leaves book.tags unchanged
      await expect(em.flush()).rejects.toThrow(
        "Cannot mutate an entity during an em.flush outside of a entity hook or from afterCommit",
      );
      expect(book.tags.get).toEqual([]);
    });
  });

  describe("touchOnChange", () => {
    it("detects adds m2m - using factories", async () => {
      const em = newEntityManager();
      const book = newBook(em, { title: "To be changed by hook" });
      const t1 = newTag(em, { name: "t1" });
      await em.flush();

      book.tags.add(t1);
      await em.flush();
      expect(book.tags.get).toHaveLength(1);
      // this test assumes there is a hook that fires when the tags collection is modified, that sets the title of the book to "Tags Changed"
      expect(book.title).toBe("Tags Changed");
      // and another on the tags to change the tag name
      expect(t1.name).toBe("Books Changed");
      // and we expect the state of the join rows to be clear after the flush but keep the relation loaded
      const joinRows = (em as any).__api.joinRows({ joinTableName: "books_to_tags" });
      expect(joinRows.hasChanges).toBe(false);
      expect(joinRows.size).toEqual(1);
    });

    it("detects adds m2m - using insert and loads", async () => {
      await insertAuthor({ first_name: "a1" });
      await insertBook({ id: 2, title: "To be changed by hook", author_id: 1 });
      await insertTag({ id: 3, name: "t1" });
      const em = newEntityManager();
      const book = await em.load(Book, "2");
      const tag = await em.load(Tag, "3");

      book.tags.add(tag);
      await em.flush();

      // this test assumes there is a hook that fires when the tags collection is modified, that sets the title of the book to "Tags Changed"
      expect(book.title).toBe("Tags Changed");
      // and another on the tags to change the tag name
      expect(tag.name).toBe("Books Changed");
      // and we expect the state of the join rows to be clear after the flush but keep the relation loaded
      const joinRows = (em as any).__api.joinRows({ joinTableName: "books_to_tags" });
      expect(joinRows.hasChanges).toBe(false);
      expect(joinRows.size).toEqual(1);
    });

    it("detects remove m2m - using insert and loads", async () => {
      await insertAuthor({ first_name: "a1" });
      await insertBook({ id: 2, title: "To be changed by hook 1", author_id: 1 });
      await insertBook({ id: 3, title: "To be changed by hook 2", author_id: 1 });
      await insertTag({ id: 4, name: "t1" });
      await insertBookToTag({ id: 5, book_id: 2, tag_id: 4 });
      await insertBookToTag({ id: 6, book_id: 3, tag_id: 4 });
      const em = newEntityManager();
      const book = await em.load(Book, "2");
      const tag = await em.load(Tag, "4");

      book.tags.remove(tag);
      await em.flush();

      // this test assumes there is a hook that fires when the tags collection is modified, that sets the title of the book to "Tags Changed"
      expect(book.title).toBe("Tags Changed");
      // and another on the tags to change the tag name
      expect(tag.name).toBe("Books Changed");
      // and we expect the state of the join rows to be clear after the flush but keep the relation loaded
      const joinRows = (em as any).__api.joinRows({ joinTableName: "books_to_tags" });
      expect(joinRows.hasChanges).toBe(false);
      expect(joinRows.size).toEqual(2);
    });

    it("detects adds m2m - until afterCommit", async () => {
      const em = newEntityManager();
      const book = newBook(em, { title: "To be changed by hook" });
      const t1 = newTag(em, { name: "t1" });
      await em.flush();
      expect(book.transientFields.afterCommitCheckTagsChanged).toBe(undefined);
      // When we set the m2m relation
      book.tags.add(t1);
      await em.flush();
      // Then we observed `book.changes.fields` had tags in it
      expect(book.transientFields.afterCommitCheckTagsChanged).toBe(true);
    });

    it("detects adds m2m on subtypes", async () => {
      const em = newEntityManager();
      const sp = newSmallPublisher(em);
      const t1 = newTag(em, { name: "t1" });
      await em.flush();
      sp.transientFields.beforeFlushRan = false;
      // When we set the m2m relation
      sp.tags.add(t1);
      await em.flush();
      expect(sp.transientFields.beforeFlushRan).toBe(true);
    });
  });

  it("fails when m2m includes hits the entityLimit", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 1 });
    await insertTag({ name: "t1" });
    await insertTag({ name: "t2" });
    await insertTag({ name: "t3" });
    await insertTag({ name: "t4" });
    await insertBookToTag({ book_id: 1, tag_id: 1 });
    await insertBookToTag({ book_id: 1, tag_id: 2 });
    await insertBookToTag({ book_id: 2, tag_id: 3 });
    await insertBookToTag({ book_id: 2, tag_id: 4 });
    const em = newEntityManager();
    const [b1, b2] = await em.loadAll(Book, ["b:1", "b:2"]);
    const [t1, t2, t3, t4] = await em.loadAll(Tag, ["t:1", "t:2", "t:3", "t:4"]);
    // Set limit so the batched includes query (4 concurrent checks = 4 join rows) hits it
    em.entityLimit = 4;
    const result = Promise.all([
      b1.tags.includes(t1),
      b1.tags.includes(t2),
      b2.tags.includes(t3),
      b2.tags.includes(t4),
    ]);
    await expect(result).rejects.toThrow("Query returned more than 4 entityLimit rows");
  });

  it("m2m join table query does not use LIMIT", async () => {
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertTag({ name: "t1" });
    await insertTag({ name: "t2" });
    await insertTag({ name: "t3" });
    await insertBookToTag({ book_id: 1, tag_id: 1 });
    await insertBookToTag({ book_id: 1, tag_id: 2 });
    await insertBookToTag({ book_id: 1, tag_id: 3 });
    const em = newEntityManager();
    const book = await em.load(Book, "b:1");
    resetQueryCount();
    const tags = await book.tags.load();
    // The m2m join table query should not have a LIMIT clause
    expect(queries[0]).toEqual(
      `SELECT "btt".* FROM books_to_tags AS btt WHERE btt.book_id = ANY($1) ORDER BY btt.id ASC`,
    );
    expect(tags).toMatchEntity([{ name: "t1" }, { name: "t2" }, { name: "t3" }]);
  });

  it("returns m2m items in join-row-id order even when populated via the lazy (batch-loader) path", async () => {
    // Given a book and three tags, with the join rows inserted in a different
    // order than the tag ids — so "ORDER BY join-row.id" vs "ORDER BY tag.id"
    // would produce visibly different orderings.
    await insertAuthor({ first_name: "a1" });
    await insertBook({ id: 1, title: "b1", author_id: 1 });
    await insertTag({ id: 1, name: "t1" });
    await insertTag({ id: 2, name: "t2" });
    await insertTag({ id: 3, name: "t3" });
    // Insert m2m rows in reverse tag order: btt:1 -> t3, btt:2 -> t1, btt:3 -> t2
    await insertBookToTag({ id: 1, book_id: 1, tag_id: 3 });
    await insertBookToTag({ id: 2, book_id: 1, tag_id: 1 });
    await insertBookToTag({ id: 3, book_id: 1, tag_id: 2 });
    // When we load the tags via the lazy (batch-loader) path
    const em1 = newEntityManager();
    const book1 = await em1.load(Book, "b:1");
    const lazyTags = await book1.tags.load();
    // And separately via `em.load` with a populate hint
    const em2 = newEntityManager();
    const book2 = await em2.load(Book, "b:1", "tags");
    const populatedTags = book2.tags.get;
    // Then both paths agree on the ordering — join-row id order
    const lazyNames = lazyTags.map((t) => t.name);
    const populatedNames = populatedTags.map((t) => t.name);
    expect(lazyNames).toEqual(["t3", "t1", "t2"]);
    expect(populatedNames).toEqual(["t3", "t1", "t2"]);
  });

  it("returns m2m items in join-row-id order even when populated across multiple batches", async () => {
    // Given a book with three tags
    await insertAuthor({ first_name: "a1" });
    await insertBook({ id: 1, title: "b1", author_id: 1 });
    await insertTag({ id: 1, name: "t1" });
    await insertTag({ id: 2, name: "t2" });
    await insertTag({ id: 3, name: "t3" });
    await insertBookToTag({ id: 1, book_id: 1, tag_id: 1 });
    await insertBookToTag({ id: 2, book_id: 1, tag_id: 2 });
    await insertBookToTag({ id: 3, book_id: 1, tag_id: 3 });
    const em = newEntityManager();
    const [book, tag3] = await Promise.all([em.load(Book, "b:1"), em.load(Tag, "t:3")]);
    // When we first load from the *other side* (tag3.books) — this runs one m2m batch
    // and inserts the (book:1, tag:3) row into JoinRows's shared index first.
    await tag3.books.load();
    // Then we load book.tags in a later tick — this runs a second batch that finds
    // (book:1, tag:3) already in the index and only appends the other rows. Without
    // a post-sort, Map iteration would reflect insertion order: [t3, t1, t2].
    const tags = await book.tags.load();
    // Instead, the collection should come back in join-row-id order, regardless of
    // which batch contributed which rows.
    expect(tags.map((t) => t.name)).toEqual(["t1", "t2", "t3"]);
  });

  it("does not insert m2m rows for an entity deleted during a reaction", async () => {
    const em = newEntityManager();
    // Given an existing author and book review
    const author = newAuthor(em);
    const review = newBookReview(em);
    await em.flush();
    // And a brand-new (never-flushed) tag linked into the review's `tags` m2m
    const tag = newTag(em, { name: "noop", bookReviews: [review] });
    // And a beforeFlush hook causes triggers a reaction (graduated is set, triggering a deletion of tag)
    author.transientFields.setGraduatedInFlush = true;
    author.transientFields.deleteTagDuringReaction = tag;
    author.firstName = "other change";
    // Then the flush succeeds: the pending join row to the deleted-never-flushed tag must be pruned, not inserted
    await em.flush();
    // And no join row was written
    expect(await select("book_reviews_to_tags")).toMatchObject([]);
  });

  // `Tag.authors` is configured with `softDeletes: "include"` in joist-config.json
  describe("softDeletes: include", () => {
    it("m2m.get includes soft-deleted entities when configured", async () => {
      // Given a tag with an active author a1 and a soft-deleted author a2
      await insertAuthor({ id: 1, first_name: "a1" });
      await insertAuthor({ id: 2, first_name: "a2", deleted_at: jan1 });
      await insertTag({ id: 3, name: "t1" });
      await insertAuthorToTag({ author_id: 1, tag_id: 3 });
      await insertAuthorToTag({ author_id: 2, tag_id: 3 });
      const em = newEntityManager();
      const tag = await em.load(Tag, "t:3", "authors");
      // Then the soft-deleted author is still included in both get and load
      expect(tag.authors.get).toMatchEntity([{ firstName: "a1" }, { firstName: "a2" }]);
      expect(await tag.authors.load()).toMatchEntity([{ firstName: "a1" }, { firstName: "a2" }]);
    });

    it("m2m.get without the flag still hides soft-deleted entities", async () => {
      // Given a tag with a soft-deleted book (`Tag.books` is not configured to include soft-deletes)
      await insertAuthor({ id: 1, first_name: "a1" });
      await insertBook({ id: 2, title: "b1", author_id: 1, deleted_at: jan1 });
      await insertTag({ id: 3, name: "t1" });
      await insertBookToTag({ book_id: 2, tag_id: 3 });
      const em = newEntityManager();
      const tag = await em.load(Tag, "t:3", "books");
      // Then the soft-deleted book is hidden from get but present in getWithDeleted
      expect(tag.books.get).toEqual([]);
      expect(tag.books.getWithDeleted).toMatchEntity([{ title: "b1" }]);
    });
  });

  it("can set when unloaded in a hook", async () => {
    // Given an author with tags t1 and t2
    await insertAuthor({ first_name: "a1" });
    await insertTag({ name: "t1" });
    await insertTag({ name: "t2" });
    await insertAuthorToTag({ author_id: 1, tag_id: 1 });
    await insertAuthorToTag({ author_id: 1, tag_id: 2 });
    const em = newEntityManager();
    const a1 = await em.load(Author, "a:1");
    const t2 = await em.load(Tag, "t:2");
    // And the author is renamed, so its hooks run
    a1.firstName = "a2";
    // And its beforeFlush hook will set its tags to only t2, without loading them first
    a1.transientFields.setTagsInFlush = [t2];
    // When flushing
    await em.flush();
    // Then t1 was removed
    expect(await select("authors_to_tags")).toMatchObject([{ author_id: 1, tag_id: 2 }]);
  });

  describe("cached membership", () => {
    it.each(["get", "getWithDeleted"] as const)("reuses the same array for %s", (getter) => {
      // Given a book with one tag
      const book = newBook(newEntityManager(), { tags: [{}] });
      // When we read its tags twice without changing the book
      const tags = book.tags[getter];
      // Then both reads return the same array
      expect(book.tags[getter]).toBe(tags);
    });

    it.each(["get", "getWithDeleted"] as const)("freezes the array returned by %s", (getter) => {
      // Given a book with one tag
      const book = newBook(newEntityManager(), { tags: [{}] });
      // When we read its tags
      const tags = book.tags[getter];
      // Then callers cannot mutate the shared array
      expect(Object.isFrozen(tags)).toBe(true);
    });

    it("reflects edits from either side of a loaded collection", () => {
      // Given a book whose empty tag list has already been read
      const em = newEntityManager();
      const book = newBook(em);
      const [first, second] = twoOf((i) => newTag(em, i + 1));
      expect(book.tags.get).toEqual([]);
      // When the first tag adds the book
      first.books.add(book);
      // Then the book lists the first tag
      expect(book.tags.get).toMatchEntity([first]);
      // When the book replaces its tags
      book.tags.set([second]);
      // Then only the replacement remains
      expect(book.tags.get).toMatchEntity([second]);
      // When the book removes the replacement
      book.tags.remove(second);
      // Then the book has no tags
      expect(book.tags.get).toEqual([]);
    });

    it("hides a deleted member before flush when its type lacks soft deletes", () => {
      // Given a book whose tags have already been read
      const em = newEntityManager();
      const book = newBook(em, { tags: [{}] });
      const [tag] = book.tags.get;
      // When the tag is deleted
      em.delete(tag);
      // Then the book immediately loses the tag
      expect(book.tags.get).toEqual([]);
    });

    it("hides a hard-deleted member before flush even when its type supports soft deletes", () => {
      // Given a tag whose books have already been read
      const em = newEntityManager();
      const tag = newTag(em, { books: [{}] });
      const [book] = tag.books.get;
      // When the book is deleted
      em.delete(book);
      // Then the tag immediately loses the book
      expect(tag.books.get).toEqual([]);
    });

    it("keeps soft-deleted members in getWithDeleted and hides them from get until we restore them", () => {
      // Given a tag whose books have already been read
      const tag = newTag(newEntityManager(), { books: [{}] });
      const [book] = tag.books.get;
      // When the book is soft-deleted
      book.deletedAt = jan1;
      // Then only getWithDeleted still lists it
      expect(tag.books.get).toEqual([]);
      expect(tag.books.getWithDeleted).toMatchEntity([book]);
      // When the book is restored
      book.deletedAt = undefined;
      // Then it appears in the default list again
      expect(tag.books.get).toMatchEntity([book]);
    });

    it("hides a soft-deleted member after refreshing only that member", async () => {
      // Given a tag whose books have already been read
      const em = newEntityManager();
      const tag = newTag(em, { books: [{}] });
      await em.flush();
      const [book] = tag.books.get;
      // And another writer soft-deletes the book
      await update("books", { id: 1, deleted_at: jan1 });
      // When we refresh just the book
      await em.refresh(book);
      // Then the tag no longer lists it
      expect(tag.books.get).toEqual([]);
    });

    it.each(["refresh", "forceReload"])("includes externally added members after %s", async (reload) => {
      // Given a book whose empty tag list has already been read
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      const em = newEntityManager();
      const book = await em.load(Book, "b:1", "tags");
      expect(book.tags.get).toEqual([]);
      // And another writer adds a tag
      await insertTag({ name: "t1" });
      await insertBookToTag({ book_id: 1, tag_id: 1 });
      // When we reload the book or just its tags
      if (reload === "refresh") await em.refresh(book);
      else await book.populate({ hint: "tags", forceReload: true });
      // Then the book lists the new tag
      expect(book.tags.get).toMatchEntity([{ name: "t1" }]);
    });

    it("includes imported members in an existing entity's cached collection", async () => {
      // Given a book with no tags in the receiving entity manager
      const target = newEntityManager();
      const book = newBook(target);
      await target.flush();
      expect(book.tags.get).toEqual([]);
      // And another entity manager loads the book after a tag was added
      await insertTag({ name: "t1" });
      await insertBookToTag({ book_id: 1, tag_id: 1 });
      const source = await newEntityManager().load(Book, book.id, "tags");
      // When we import the newer tags
      target.importEntity(source, "tags");
      // Then the original book lists the imported tag
      expect(book.tags.get).toMatchEntity([{ name: "t1" }]);
    });

    it("returns the fork's own instances of cached members", async () => {
      // Given a book with a cached tag
      const em = newEntityManager();
      const book = newBook(em, { tags: [{}] });
      await em.flush();
      const [tag] = book.tags.get;
      // When we fork the entity manager
      const fork = em.fork();
      const copy = await fork.load(Book, book.id, "tags");
      // Then the forked book points to the forked tag
      expect(copy.tags.get[0]).toBe(await fork.load(Tag, tag.id));
    });

    it("returns an empty array from getWithDeleted after removeAll", async () => {
      // Given a book with one tag loaded with `withDeleted: true`
      const book = newBook(newEntityManager(), { tags: [{}] });
      const tags = await book.tags.load({ withDeleted: true });
      expect(book.tags.getWithDeleted).toBe(tags);
      // When the book loses all its tags
      book.tags.removeAll();
      // Then even getWithDeleted has no members
      expect(book.tags.getWithDeleted).toEqual([]);
    });

    it("preserves a pending join row across a forced reload", async () => {
      // Given a persisted book whose tags have been loaded
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      const em = newEntityManager();
      const book = await em.load(Book, "b:1", "tags");
      // And a tag that has been added but not flushed
      const tag = newTag(em, 1);
      book.tags.add(tag);
      // When we force the collection to reload
      await book.populate({ hint: "tags", forceReload: true });
      // Then the pending tag is still present
      expect(book.tags.get).toMatchEntity([tag]);
      // When we flush the change
      await em.flush();
      // Then Joist saves the join row
      expect(await select("books_to_tags")).toMatchObject([{ book_id: 1, tag_id: 1 }]);
    });

    it("reflects soft deletes and restores even when beforeSetField reads the collection", () => {
      // Given a book with a tag
      const em = newEntityManager();
      const tag = newTag(em, { books: [{}] });
      const [book] = tag.books.get;
      // And a plugin that reads the previous membership before each change
      class ReadBooks extends Plugin {
        beforeSetField(entity: Entity, field: string): void {
          if (entity === book && field === "deletedAt") void tag.books.get;
        }
      }
      em.addPlugin(new ReadBooks());
      // When we soft-delete the book
      book.deletedAt = jan1;
      // Then the plugin's read does not keep it visible
      expect(tag.books.get).toHaveLength(0);
      // When we restore the book
      book.deletedAt = undefined;
      // Then the plugin's read does not keep it hidden
      expect(tag.books.get).toMatchEntity([book]);
    });

    it("cancels a pending addition when set replaces an unloaded collection", async () => {
      // Given a book whose tags have never been loaded
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      const em = newEntityManager();
      const book = await em.load(Book, "b:1");
      // And a pending tag assignment
      book.tags.add(newTag(em, 1));
      // When the book replaces its tags before saving
      book.tags.set([]);
      await em.flush();
      // Then Joist saves no tag assignments
      expect(await select("books_to_tags")).toEqual([]);
    });

    it("shows the member on reload when another writer adds it back after we saw it missing", async () => {
      // Given a book that has already loaded its tag
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertTag({ name: "t1" });
      await insertBookToTag({ book_id: 1, tag_id: 1 });
      const book = await newEntityManager().load(Book, "b:1", "tags");
      // When another writer removes the tag and the book reloads
      await deleteBookToTag(1);
      await book.populate({ hint: "tags", forceReload: true });
      // Then the tag disappears
      expect(book.tags.get).toEqual([]);
      // When the writer adds the same tag back
      await insertBookToTag({ book_id: 1, tag_id: 1 });
      await book.populate({ hint: "tags", forceReload: true });
      // Then the book sees the replacement assignment
      expect(book.tags.get).toMatchEntity([{ name: "t1" }]);
    });

    it("reuses the cached array when we save a link between existing entities", async () => {
      // Given an existing author and tag
      await insertAuthor({ first_name: "a1" });
      await insertTag({ name: "t1" });
      const em = newEntityManager();
      const author = await em.load(Author, "a:1", "tags");
      const tag = await em.load(Tag, "1");
      // And we assign the tag and read the author's tags
      author.tags.add(tag);
      const tags = author.tags.get;
      // When Joist saves the assignment
      await em.flush();
      // Then the author still has the same array of tags
      expect(author.tags.get).toBe(tags);
    });

    it("reuses the cached array when we first hydrate another entity with overwriteExisting enabled", async () => {
      // Given we already read the author's tags
      await insertAuthor({ first_name: "a1" });
      const em = newEntityManager();
      const author = await em.load(Author, "a:1", "tags");
      const tags = author.tags.get;
      // When hydration allows overwrites but only adds a different author
      em.hydrate(Author, [{ id: 2, first_name: "a2" }], { overwriteExisting: true });
      // Then the original author's tags still use the same array
      expect(author.tags.get).toBe(tags);
    });

    it("reuses the cached array when importing an entity into its own entity manager", async () => {
      // Given an author whose tags we already read
      await insertAuthor({ first_name: "a1" });
      const em = newEntityManager();
      const author = await em.load(Author, "a:1", "tags");
      const tags = author.tags.get;
      // When we import the author back into the same entity manager
      em.importEntity(author, "tags");
      // Then the author's tags still use the same array
      expect(author.tags.get).toBe(tags);
    });

    it("hides a hard-deleted member after refreshing only that member", async () => {
      // Given we already read the book's tags
      const em = newEntityManager();
      const book = newBook(em, { tags: [{}] });
      await em.flush();
      const [tag] = book.tags.get;
      // And another writer removes the assignment and deletes the tag
      await deleteBookToTag(1);
      await del("tags", 1);
      // When Joist refreshes only the missing tag
      await em.refresh(tag);
      // Then the book no longer lists it
      expect(book.tags.get).toEqual([]);
    });

    it("saves the link when we add a member back after reloading the collection without it", async () => {
      // Given a book with one tag
      const em = newEntityManager();
      const book = newBook(em, { tags: [{}] });
      await em.flush();
      const [tag] = book.tags.get;
      // And we reload the tags after another writer removes the assignment
      await deleteBookToTag(1);
      await book.populate({ hint: "tags", forceReload: true });
      // When we assign the same tag again
      book.tags.add(tag);
      await em.flush();
      // Then Joist saves exactly one assignment for the same book and tag
      expect(await select("books_to_tags")).toMatchObject([{ book_id: 1, tag_id: 1 }]);
    });

    it("reuses the tag's author list when it includes soft-deleted authors", () => {
      // Given a tag that includes soft-deleted authors
      const tag = newTag(newEntityManager(), { authors: [{}] });
      const authors = tag.authors.get;
      // When an author is soft-deleted
      authors[0].deletedAt = new Date();
      // Then the tag retains the same list
      expect(tag.authors.get).toBe(authors);
    });

    it("reuses a book's tags after a title change", () => {
      // Given a book with one tag
      const book = newBook(newEntityManager(), { tags: [{}] });
      const tags = book.tags.get;
      // When the book changes title
      book.title = "New title";
      // Then the book keeps its tag list
      expect(book.tags.get).toBe(tags);
    });

    it("updates getWithDeleted when we read get first after a forced reload", async () => {
      // Given a book with one tag
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertTag({ name: "t1" });
      await insertBookToTag({ book_id: 1, tag_id: 1 });
      const em = newEntityManager();
      const book = await em.load(Book, "b:1", "tags");
      // And we already read both the active and with-deleted tag lists
      expect(book.tags.get).toMatchEntity([{ name: "t1" }]);
      expect(book.tags.getWithDeleted).toMatchEntity([{ name: "t1" }]);
      // And another writer assigns a second tag in the database
      await insertTag({ name: "t2" });
      await insertBookToTag({ book_id: 1, tag_id: 2 });
      // When we force-reload the tags and read get first
      await book.populate({ hint: "tags", forceReload: true });
      expect(book.tags.get).toMatchEntity([{ name: "t1" }, { name: "t2" }]);
      // Then getWithDeleted also includes the new tag
      expect(book.tags.getWithDeleted).toMatchEntity([{ name: "t1" }, { name: "t2" }]);
    });

    it("updates get when we read getWithDeleted first after soft-deleting a member", () => {
      // Given a tag with one book, and we already read both its active and with-deleted lists
      const tag = newTag(newEntityManager(), { books: [{}] });
      const [book] = tag.books.get;
      expect(tag.books.getWithDeleted).toMatchEntity([book]);
      // When we soft-delete the book and read getWithDeleted first
      book.deletedAt = jan1;
      expect(tag.books.getWithDeleted).toMatchEntity([book]);
      // Then get hides the soft-deleted book
      expect(tag.books.get).toEqual([]);
    });

    it("cascade-deletes the reloaded members rather than a stale getWithDeleted list", async () => {
      // Given a book with t1, and we already read its with-deleted tag list
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertTag({ id: 1, name: "t1" });
      await insertTag({ id: 2, name: "t2" });
      await insertBookToTag({ id: 1, book_id: 1, tag_id: 1 });
      const em = newEntityManager();
      const book = await em.load(Book, "b:1", "tags");
      const t1 = await em.load(Tag, "t:1");
      const t2 = await em.load(Tag, "t:2");
      expect(book.tags.getWithDeleted).toMatchEntity([t1]);
      // And another writer replaces t1 with t2 before we force-reload the tags
      await deleteBookToTag(1);
      await insertBookToTag({ id: 2, book_id: 1, tag_id: 2 });
      await book.populate({ hint: "tags", forceReload: true });
      // When we enable cascade delete on tags and delete the book without re-reading getWithDeleted
      bookConfig.__data.cascadeDeleteFields.push("tags");
      try {
        em.delete(book);
      } finally {
        bookConfig.__data.cascadeDeleteFields.pop();
      }
      // Then Joist cascades the delete to t2 and leaves t1 alone
      expect(t2.isDeletedEntity).toBe(true);
      expect(t1.isDeletedEntity).toBe(false);
    });

    it("hides a soft-deleted book after we read getWithDeleted first", async () => {
      // Given a tag with an active book and a soft-deleted book
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertBook({ title: "b2", author_id: 1, deleted_at: jan1 });
      await insertTag({ name: "t1" });
      await insertBookToTag({ book_id: 1, tag_id: 1 });
      await insertBookToTag({ book_id: 2, tag_id: 1 });
      const em = newEntityManager();
      const tag = await em.load(Tag, "t:1", "books");
      // When we read getWithDeleted before reading get
      const allBooks = tag.books.getWithDeleted;
      // Then getWithDeleted returns both books in a frozen array
      expect(allBooks).toMatchEntity([{ title: "b1" }, { title: "b2" }]);
      expect(Object.isFrozen(allBooks)).toBe(true);
      // When we then read get
      const activeBooks = tag.books.get;
      // Then get returns only the active book in a frozen array
      expect(activeBooks).toMatchEntity([{ title: "b1" }]);
      expect(Object.isFrozen(activeBooks)).toBe(true);
    });

    it("keeps an earlier get snapshot frozen and unchanged after add, remove, and set", async () => {
      // Given a book with two loaded tags and a third unassigned tag
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertTag({ name: "t1" });
      await insertTag({ name: "t2" });
      await insertTag({ name: "t3" });
      await insertBookToTag({ book_id: 1, tag_id: 1 });
      await insertBookToTag({ book_id: 1, tag_id: 2 });
      const em = newEntityManager();
      const book = await em.load(Book, "b:1", "tags");
      const t3 = await em.load(Tag, "t:3");
      // And we already read the book's tags
      const snapshot = book.tags.get;
      const [t1, t2] = snapshot;
      expect(Object.isFrozen(snapshot)).toBe(true);
      // When we add a tag to the book
      book.tags.add(t3);
      // Then the earlier snapshot still contains only the original two tags
      expect(snapshot).toMatchEntity([t1, t2]);
      // When we remove a tag from the book
      book.tags.remove(t1);
      // Then the earlier snapshot still contains only the original two tags
      expect(snapshot).toMatchEntity([t1, t2]);
      // When we replace the book's tags via set
      book.tags.set([t3]);
      // Then the earlier snapshot still contains only the original two tags
      expect(snapshot).toMatchEntity([t1, t2]);
    });

    it("keeps an earlier get snapshot unchanged when the opposite side adds or removes a member", async () => {
      // Given a book with two loaded tags and a third unassigned tag
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertTag({ name: "t1" });
      await insertTag({ name: "t2" });
      await insertTag({ name: "t3" });
      await insertBookToTag({ book_id: 1, tag_id: 1 });
      await insertBookToTag({ book_id: 1, tag_id: 2 });
      const em = newEntityManager();
      const book = await em.load(Book, "b:1", "tags");
      const t3 = await em.load(Tag, "t:3");
      // And we already read the book's tags
      const snapshot = book.tags.get;
      const [t1, t2] = snapshot;
      // When t3 adds the book from the opposite side
      t3.books.add(book);
      // Then the earlier snapshot stays unchanged while the book lists t3
      expect(snapshot).toMatchEntity([t1, t2]);
      expect(book.tags.get).toMatchEntity([t1, t2, t3]);
      // When t1 removes the book from the opposite side
      t1.books.remove(book);
      // Then the earlier snapshot still contains t1 and t2
      expect(snapshot).toMatchEntity([t1, t2]);
      expect(book.tags.get).toMatchEntity([t2, t3]);
    });

    it("keeps an earlier get snapshot unchanged after we delete the owner", async () => {
      // Given a book with a loaded tag
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertTag({ name: "t1" });
      await insertBookToTag({ book_id: 1, tag_id: 1 });
      const em = newEntityManager();
      const book = await em.load(Book, "b:1", "tags");
      // And we already read the book's tags
      const snapshot = book.tags.get;
      // When we delete the book
      em.delete(book);
      // Then the earlier snapshot stays frozen and still contains the tag
      expect(snapshot).toMatchEntity([{ name: "t1" }]);
      expect(Object.isFrozen(snapshot)).toBe(true);
    });

    it("keeps another book's empty tags isolated when we add a tag to the first book", async () => {
      // Given two books with no tags
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertBook({ title: "b2", author_id: 1 });
      const em = newEntityManager();
      const [b1, b2] = await em.loadAll(Book, ["b:1", "b:2"], "tags");
      // And we already read the second book's tags
      const emptyBefore = b2.tags.get;
      // When we add a new tag to the first book
      const t1 = newTag(em, { name: "t1" });
      b1.tags.add(t1);
      // Then the second book's tags stay empty and unchanged
      expect(b1.tags.get).toMatchEntity([t1]);
      expect(b2.tags.get).toEqual([]);
      expect(emptyBefore).toEqual([]);
    });

    it.each(["forceReload", "refresh"] as const)(
      "keeps a pending tag on an empty book across %s without affecting other empty books",
      async (reload) => {
        // Given two persisted books with no tags
        await insertAuthor({ first_name: "a1" });
        await insertBook({ title: "b1", author_id: 1 });
        await insertBook({ title: "b2", author_id: 1 });
        const em = newEntityManager();
        const [b1, b2] = await em.loadAll(Book, ["b:1", "b:2"], "tags");
        const emptyBefore = b2.tags.get;
        // And we add an unsaved tag to the first book
        const t1 = newTag(em, { name: "t1" });
        b1.tags.add(t1);
        // When we reload the first book
        if (reload === "forceReload") await b1.populate({ hint: "tags", forceReload: true });
        else await em.refresh(b1);
        // Then the first book still has the pending tag while the second book stays empty
        expect(b1.tags.get).toMatchEntity([t1]);
        expect(b2.tags.get).toEqual([]);
        expect(emptyBefore).toEqual([]);
      },
    );

    it("keeps a pending-set snapshot frozen while still allowing later add and remove before load", async () => {
      // Given a book with unloaded tags and two loaded tags
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertTag({ name: "t1" });
      await insertTag({ name: "t2" });
      const em = newEntityManager();
      const book = await em.load(Book, "b:1");
      const [t1, t2] = await em.loadAll(Tag, ["t:1", "t:2"]);
      // And we replace the unloaded collection and read its pending snapshot
      book.tags.set([t1]);
      const tags = book.tags as LoadedCollection<Book, Tag>;
      const snapshot = tags.get;
      expect(Object.isFrozen(snapshot)).toBe(true);
      // When we add t2 and remove t1 before the collection loads
      book.tags.add(t2);
      book.tags.remove(t1);
      // Then the earlier snapshot stays unchanged and the collection reflects the edits
      expect(snapshot).toMatchEntity([t1]);
      expect(tags.get).toMatchEntity([t2]);
    });
  });

  it("finds locally-added new entities with preassigned ids", async () => {
    // Given an existing book with a newly added tag that has a preassigned id
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const existingBook = await em.load(Book, "b:1");
    const newT = newTag(em, { name: "t1" });
    existingBook.tags.add(newT);
    await em.assignNewIds();
    // When searching the unloaded collection by the preassigned id
    const foundTag = await existingBook.tags.find(newT.id);
    // Then the collection returns the locally-added new tag from memory
    expect(foundTag).toMatchEntity(newT);
  });

  it("leaves the target collection unloaded when importEntity fails on a dirty member", async () => {
    // Given a book with two tags where the second tag is dirty in the source EM
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertTag({ name: "t1" });
    await insertTag({ name: "t2" });
    await insertBookToTag({ book_id: 1, tag_id: 1 });
    await insertBookToTag({ book_id: 1, tag_id: 2 });
    const sourceEm = newEntityManager();
    const sourceBook = await sourceEm.load(Book, "b:1", "tags");
    sourceBook.tags.get[1].name = "dirty";
    // And the target EM already has the book with tags unloaded
    const targetEm = newEntityManager();
    const targetBook = await targetEm.load(Book, "b:1");
    // When the target EM tries to import the source book's tags
    expect(() => targetEm.importEntity(sourceBook, "tags")).toThrow("cannot import dirty entities");
    // Then the target book's tags remain unloaded and can still load from the database
    expect(targetBook.tags.isLoaded).toBe(false);
    expect(await targetBook.tags.load()).toMatchEntity([{ name: "t1" }, { name: "t2" }]);
  });

  it("clears a prior add when set replaces an unloaded collection before loading", async () => {
    // Given a book with two tags in the database and a third unassigned tag
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertTag({ name: "t1" });
    await insertTag({ name: "t2" });
    await insertTag({ name: "t3" });
    await insertBookToTag({ book_id: 1, tag_id: 1 });
    await insertBookToTag({ book_id: 1, tag_id: 2 });
    const em = newEntityManager();
    const book = await em.load(Book, "b:1");
    const [t1, t3] = await em.loadAll(Tag, ["t:1", "t:3"]);
    // When we add t3 to the unloaded collection, replace the collection with t1, and load it
    book.tags.add(t3);
    book.tags.set([t1]);
    const tags = await book.tags.load();
    // Then t3 is absent from the book's tags, its tracked changes, and t3's books
    expect(tags).toMatchEntity([t1]);
    expect(book.changes.tags.added).toEqual([]);
    expect(book.changes.tags.removed).toMatchEntity([{ name: "t2" }]);
    expect(book.changes.tags.changed).toMatchEntity([{ name: "t2" }]);
    expect(await t3.books.load()).toEqual([]);
  });

  it("returns undefined from find for a database member removed by a pending set", async () => {
    // Given a book with two tags in the database loaded without its tags collection
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertTag({ name: "t1" });
    await insertTag({ name: "t2" });
    await insertBookToTag({ book_id: 1, tag_id: 1 });
    await insertBookToTag({ book_id: 1, tag_id: 2 });
    const em = newEntityManager();
    const book = await em.load(Book, "b:1");
    const [t1, t2] = await em.loadAll(Tag, ["t:1", "t:2"]);
    // When we replace the unloaded collection with t1 and look up t2 by id
    book.tags.set([t1]);
    resetQueryCount();
    const foundRemoved = await book.tags.find(t2.id);
    const foundKept = await book.tags.find(t1.id);
    // Then find returns undefined for t2 and t1 for t1 without querying the database
    expect(foundRemoved).toBeUndefined();
    expect(foundKept).toMatchEntity(t1);
    expect(numberOfQueries).toEqual(0);
  });

  it("excludes a tag from find when a caller removes it from an unloaded collection", async () => {
    // Given a book that has the Fiction tag, while book.tags is unloaded
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ title: "Draft", author_id: 1 });
    await insertTag({ name: "Fiction" });
    await insertBookToTag({ book_id: 1, tag_id: 1 });
    const em = newEntityManager();
    const book = await em.load(Book, "b:1");
    const tag = await em.load(Tag, "t:1");
    // When the caller removes the tag before loading book.tags
    book.tags.remove(tag);
    // Then find omits the removed tag even though the join row is still in the database
    resetQueryCount();
    expect(await book.tags.find(tag.id)).toBeUndefined();
    expect(numberOfQueries).toBe(0);
  });
});
