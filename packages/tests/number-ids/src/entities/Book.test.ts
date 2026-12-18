import { Book, newAuthor, newBook } from "src/entities";
import { insertAuthor } from "src/entities/inserts";
import { knex, newEntityManager, select } from "src/setupDbTests";

describe("Book", () => {
  it("can save a book", async () => {
    const em1 = newEntityManager();
    const b1 = newBook(em1, { title: "b1", author: { firstName: "a1" } });
    await em1.flush();

    const em2 = newEntityManager();
    const b2 = await em2.load(Book, b1.id, "author");
    expect(b2.id).toBe(1);
    expect(b2.title).toEqual("b1");
    expect(b2.author.get.firstName).toEqual("a1");
    expect(b2.author.get.id).toBe(1);
  });

  it("can update a book", async () => {
    const em = newEntityManager();
    const a1 = newAuthor(em);
    const b1 = newBook(em, { author: a1 });
    await em.flush();

    const a2 = newAuthor(em);
    b1.author.set(a2);
    await em.flush();

    expect(await select("books")).toMatchObject([{ id: "1", author_id: 2 }]);
  });

  it("loads the target after assigning a numeric ID to a reference", async () => {
    // Given Ann is in the database but the book's EntityManager hasn't loaded her
    await insertAuthor({ first_name: "Ann" });
    const em = newEntityManager();
    const book = newBook(em);
    // When we assign Ann's ID and load the book's author
    book.author.id = 1;
    const author = await book.author.load();
    // Then the reference returns Ann
    expect(author.firstName).toBe("Ann");
  });

  it("keeps bigint database keys as strings even with numeric entity IDs", async () => {
    // Given a book with a database key beyond JavaScript's safe integer range
    const tooBigId = "9007199254740993";
    const em = newEntityManager();
    const book = newBook(em);
    await em.flush();
    await knex("books").where({ id: book.id }).update({ id: tooBigId });
    // When the book is loaded
    const loaded = await newEntityManager().findOneOrFail(Book, {});
    // Then its database key is the original decimal string
    expect(loaded.idDb).toEqual(tooBigId);
  });
});
