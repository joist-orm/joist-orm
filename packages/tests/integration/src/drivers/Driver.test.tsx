import { getMetadata, setField } from "joist-orm";
import { PostgresDriver } from "joist-orm/pg";
import pg from "pg";
import { Author, Book, Tag, newAuthor, newBook, newTag } from "src/entities";
import { insertAuthor, insertBook, insertBookToTag, insertTag, select } from "src/entities/inserts";
import { newEntityManager } from "src/testEm";

// This will test whatever driver the test suite is currently being run against
describe("Driver", () => {
  it("enables pipelining for consumer pools", async () => {
    const pool = new pg.Pool({
      connectionString: process.env.DATABASE_URL ?? "postgres://joist:local@localhost/joist",
    });
    try {
      new PostgresDriver(pool);
      expect(pool.options.pipeline).toBe(true);
      const client = await pool.connect();
      try {
        expect(client.pipeline).toBe(true);
      } finally {
        client.release();
      }
    } finally {
      await pool.end();
    }
  });

  describe("flush", () => {
    it("can insert", async () => {
      // Given an author with the derived fields normally prepared by EntityManager.flush
      const em = newEntityManager();
      const author = em.create(Author, { firstName: "a1" });
      // Pretend EntityManager.flush ran
      setField(author, "initials", "a");
      setField(author, "numberOfBooks", 0);
      setField(author, "tagsOfAllBooks", "");
      // When the selected driver inserts it within its own native transaction
      await em.driver.transaction(em, async () => {
        await em.driver.flush(
          em,
          {
            Author: {
              metadata: getMetadata(Author),
              inserts: [author],
              deletes: [],
              updates: [],
            },
          },
          {},
        );
      });
      // Then the author is committed with its generated identifier and database defaults
      const authors = await select("authors");
      expect(authors.length).toEqual(1);
      expect(authors[0].id).toEqual(1);
      expect(authors[0].first_name).toEqual("a1");
      expect(authors[0].graduated).toEqual(null);
    });

    it("keeps text unchanged when it contains Postgres array syntax", async () => {
      // Given tags with names that need quotes in an array literal, i.e. Postgres reads an unquoted `NULL` as a null
      const em = newEntityManager();
      for (const name of ["b,c", "{d}", "NULL"]) newTag(em, { name });
      // When we insert them together
      await em.flush();
      // Then each tag keeps its exact name
      const tags = await select("tags");
      expect(tags).toMatchObject([{ name: "b,c" }, { name: "{d}" }, { name: "NULL" }]);
    });

    it("keeps quotes and backslashes in text", async () => {
      // Given tags with quotes or backslashes in their names
      const em = newEntityManager();
      for (const name of ['say "hi"', "c:\\temp", "plain"]) newTag(em, { name });
      // When we insert them together
      await em.flush();
      // Then each tag keeps its exact name
      const tags = await select("tags");
      expect(tags).toMatchObject([{ name: 'say "hi"' }, { name: "c:\\temp" }, { name: "plain" }]);
    });

    it("can insert nulls and booleans in the same column as other values", async () => {
      // Given authors where some columns are only set for some authors
      const em = newEntityManager();
      newAuthor(em, { firstName: "a1", lastName: "l1", age: 30, isPopular: true });
      newAuthor(em, { firstName: "a2", lastName: undefined, age: undefined, isPopular: false });
      newAuthor(em, { firstName: "a3", lastName: "NULL", age: 40, isPopular: undefined });
      // When we insert them together
      await em.flush();
      // Then each author keeps its values
      const authors = await select("authors");
      expect(authors).toMatchObject([
        { last_name: "l1", age: 30, is_popular: true },
        { last_name: null, age: null, is_popular: false },
        { last_name: "NULL", age: 40, is_popular: null },
      ]);
    });

    // This is currently not passing in the main pg driver tests due to an op-lock error
    it.skip("can update", async () => {
      const jan1 = new Date(2000, 0, 1);
      await insertAuthor({ first_name: "a1", updated_at: jan1 });

      const em = newEntityManager();
      const author = em.create(Author, { firstName: "a1" });
      // author.__orm.data.updated_at = jan1;
      // author.__orm.data.id = "a:1";
      // author.firstName = "changed";
      // await em.driver.flush(em, {
      //   Author: {
      //     metadata: getMetadata(Author),
      //     inserts: [],
      //     deletes: [],
      //     updates: [author],
      //   },
      // });
      //
      // const authors = await select("authors");
      // expect(authors.length).toEqual(1);
      // expect(authors[0].id).toEqual(1);
      // expect(authors[0].first_name).toEqual("changed");
    });
  });

  describe("flushJoinTables", () => {
    it("can add rows", async () => {
      const em = newEntityManager();
      const b1 = newBook(em);
      const t1 = newTag(em, 1);
      b1.tags.add(t1);
      await em.flush();
      const rows = await select("books_to_tags");
      expect(rows).toMatchObject([{ id: 1, book_id: 1, tag_id: 1 }]);
    });

    it("can remove loaded rows", async () => {
      const em = newEntityManager();
      const b1 = newBook(em);
      const t1 = newTag(em, 1);
      b1.tags.add(t1);
      await em.flush();
      b1.tags.remove(t1);
      await em.flush();
      const rows = await select("books_to_tags");
      expect(rows).toMatchObject([]);
    });

    it("can remove unloaded rows", async () => {
      // Given an existing books_to_tags
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertTag({ name: "t1 " });
      await insertBookToTag({ book_id: 1, tag_id: 1 });
      // And we load the book & tag
      const em = newEntityManager();
      const b1 = await em.load(Book, "b:1");
      const t1 = await em.load(Tag, "t:1");
      // And we remove t1 against the unloaded collection
      b1.tags.remove(t1);
      // When we flush
      await em.flush();
      // Then the row is deleted
      const rows = await select("books_to_tags");
      expect(rows).toMatchObject([]);
    });
  });
});
