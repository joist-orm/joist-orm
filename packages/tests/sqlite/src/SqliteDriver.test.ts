import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import Database from "better-sqlite3";
import { SqliteDriver } from "joist-driver-sqlite";
import { Author, EntityManager, newAuthor, newBook, newPublisher } from "src/entities";
import { db, newEntityManager } from "src/setupDbTests";

describe("SqliteDriver", () => {
  describe("transaction", () => {
    it("saves flushes from several EntityManagers that overlap", async () => {
      // Given two EntityManagers that each have a new author
      const em1 = newEntityManager();
      const em2 = newEntityManager();
      newAuthor(em1, { firstName: "a1" });
      newAuthor(em2, { firstName: "a2" });
      // And hooks that keep their transactions open for a while
      em1.beforeCommit(() => sleep(5));
      em2.beforeCommit(() => sleep(5));
      // When we flush them at the same time
      await Promise.all([em1.flush(), em2.flush()]);
      // Then both authors are saved
      expect(selectFirstNames()).toEqual(["a1", "a2"]);
    });

    it("runs the next transaction after one fails", async () => {
      // Given a transaction that fails
      const em1 = newEntityManager();
      const failed = em1.transaction(async () => {
        newAuthor(em1, { firstName: "a1" });
        await em1.flush();
        throw new Error("failed");
      });
      // And another EntityManager that is waiting for it
      const em2 = newEntityManager();
      newAuthor(em2, { firstName: "a2" });
      const flushed = em2.flush();
      // When they both finish
      await expect(failed).rejects.toThrow("failed");
      await flushed;
      // Then only the second one's author is saved
      expect(selectFirstNames()).toEqual(["a2"]);
    });

    it("keeps another EntityManager's write when an open transaction rolls back", async () => {
      // Given an author
      await flushAuthor("a1");
      // And a transaction that is still open, and will fail
      const em1 = newEntityManager();
      let failed!: Promise<void>;
      await new Promise<void>((opened) => {
        failed = em1.transaction(async () => {
          opened();
          await sleep(5);
          throw new Error("failed");
        });
      });
      // When another EntityManager writes without a transaction
      const em2 = newEntityManager();
      const updated = em2.driver.executeQuery(em2, "UPDATE authors SET first_name = ?", ["a2"]);
      await expect(failed).rejects.toThrow("failed");
      // Then its write is saved
      expect((await updated).rowCount).toBe(1);
      expect(selectFirstNames()).toEqual(["a2"]);
    });

    it("lets an afterCommit hook flush another EntityManager", async () => {
      // Given a new author
      const em1 = newEntityManager();
      newAuthor(em1, { firstName: "a1" });
      // And a hook that saves a second author once the first is saved
      em1.afterCommit(() => flushAuthor("a2"));
      // When we flush
      await em1.flush();
      // Then both authors are saved
      expect(selectFirstNames()).toEqual(["a1", "a2"]);
    });

    it("fails when another EntityManager writes inside of an open transaction", async () => {
      // Given two EntityManagers
      const em1 = newEntityManager();
      const em2 = newEntityManager();
      newAuthor(em2, { firstName: "a2" });
      // When the second one flushes inside of the first one's transaction
      const nested = em1.transaction(async () => {
        newAuthor(em1, { firstName: "a1" });
        await em1.flush();
        await em2.flush();
      });
      // Then it fails instead of waiting forever, and neither author is saved
      await expect(nested).rejects.toThrow("SqliteDriver can't write with a second EntityManager");
      expect(selectFirstNames()).toEqual([]);
    });

    it("lets work that started in a transaction write once the transaction is done", async () => {
      // Given a transaction that starts some work, but doesn't wait for it
      const em = newEntityManager();
      let work!: Promise<void>;
      await em.transaction(async () => {
        work = sleep(5).then(() => flushAuthor("a1"));
      });
      // When the work flushes another EntityManager, after the transaction has committed
      await work;
      // Then its author is saved
      expect(selectFirstNames()).toEqual(["a1"]);
    });

    it("saves nothing when the COMMIT finds a broken foreign key", async () => {
      // Given a new author
      const em = newEntityManager();
      newAuthor(em, { firstName: "a1" });
      // And a book for a missing author. Its foreign key is deferred, so SQLite checks it when we commit
      em.beforeCommit(() => {
        db.exec("INSERT INTO books (title, author_id) VALUES ('b1', 999)");
      });
      // When we flush
      await expect(em.flush()).rejects.toMatchObject({ code: "SQLITE_CONSTRAINT_FOREIGNKEY" });
      // Then the author isn't saved
      expect(selectFirstNames()).toEqual([]);
    });
  });

  describe("readDb", () => {
    let directory: string;
    let fileDb: Database.Database;
    let readDb: Database.Database;

    beforeEach(() => {
      directory = mkdtempSync(join(tmpdir(), "joist-sqlite-"));
      fileDb = new Database(join(directory, "test.db"));
      fileDb.pragma("journal_mode = WAL");
      fileDb.exec(readFileSync("./migrations/schema.sql", "utf8"));
      readDb = new Database(fileDb.name, { readonly: true });
    });

    afterEach(() => {
      readDb.close();
      fileDb.close();
      rmSync(directory, { recursive: true });
    });

    it("hides uncommitted rows from other EntityManagers", async () => {
      // Given three EntityManagers that share a driver
      const driver = new SqliteDriver(fileDb, { readDb });
      const [em1, em2, em3] = [1, 2, 3].map(() => new EntityManager({} as any, driver));
      // When the first saves an author, but hasn't committed it yet
      const [own, others] = await em1.transaction(async () => {
        newAuthor(em1, { firstName: "a1" });
        await em1.flush();
        return Promise.all([em1.find(Author, {}), em2.find(Author, {})]);
      });
      // Then only the first can find it
      expect(own).toMatchEntity([{ firstName: "a1" }]);
      expect(others).toEqual([]);
      // And once the first commits, the others can find it too
      expect(await em3.find(Author, {})).toMatchEntity([{ firstName: "a1" }]);
    });

    it("requires a readDb for database files", () => {
      // Given a database file
      // When we create a driver without a second connection
      // Then it fails, because its reads would see uncommitted rows
      expect(() => new SqliteDriver(fileDb)).toThrow("SqliteDriver needs a second connection for reads");
      // And it also fails if we pass the same connection twice
      expect(() => new SqliteDriver(fileDb, { readDb: fileDb })).toThrow("needs a second connection");
    });
  });

  describe("flush", () => {
    it("fails and names the changed rows when another request has changed them", async () => {
      // Given we've loaded two authors
      await flushAuthor("a1");
      await flushAuthor("a2");
      const em = newEntityManager();
      const [a1, a2] = await em.find(Author, {}, { orderBy: { id: "ASC" } });
      // And another request changes the second one
      db.exec("UPDATE authors SET updated_at = '2000-01-01T00:00:00.000Z' WHERE id = 2");
      // When we change both of them
      a1.firstName = "a3";
      a2.firstName = "a4";
      // Then the flush fails, and neither is saved
      await expect(em.flush()).rejects.toThrow("Oplock failure for authors rows 2");
      expect(selectFirstNames()).toEqual(["a1", "a2"]);
    });

    it("updates rows with timestamps in SQLite's own format", async () => {
      // Given an author with a timestamp in SQLite's own format, i.e. `2018-01-01 10:00:00`
      db.exec("INSERT INTO authors VALUES (1, 'a1', NULL, NULL, NULL, CURRENT_TIMESTAMP, '2018-01-01 10:00:00')");
      const em = newEntityManager();
      const a1 = await em.load(Author, "a:1");
      // And we read its timestamp as UTC
      expect(a1.updatedAt).toEqual(new Date("2018-01-01T10:00:00Z"));
      // When we change the author
      a1.firstName = "a2";
      await em.flush();
      // Then it's saved
      expect(selectFirstNames()).toEqual(["a2"]);
    });

    it("saves changes without opening a transaction for the caller", async () => {
      // Given a new author
      const em = newEntityManager();
      newAuthor(em, { firstName: "a1" });
      // When we flush with `transaction: false`
      await em.flush({ transaction: false });
      // Then the author is saved
      expect(selectFirstNames()).toEqual(["a1"]);
    });

    it("keeps every digit of bigints", async () => {
      // Given a bigint above `Number.MAX_SAFE_INTEGER`
      const numberOfAtoms = 9007199254740993n;
      const em = newEntityManager();
      newAuthor(em, { firstName: "a1", numberOfAtoms });
      await em.flush();
      // When we load the author
      const a1 = await newEntityManager().load(Author, "a:1");
      // Then the number is the same, and its other columns still have their usual types
      expect(a1.numberOfAtoms).toBe(numberOfAtoms);
      expect(a1).toMatchEntity({ id: "a:1", firstName: "a1", createdAt: expect.any(Date) });
    });
  });

  describe("find", () => {
    it("excludes ids", async () => {
      // Given two authors
      await flushAuthor("a1");
      await flushAuthor("a2");
      // When we find the authors that aren't the first
      const authors = await newEntityManager().find(Author, { id: { nin: ["a:1"] } });
      // Then we get the second
      expect(authors).toMatchEntity([{ firstName: "a2" }]);
    });

    it("returns an author once when several of its books match", async () => {
      // Given an author with two books
      const em = newEntityManager();
      const a1 = newAuthor(em, { firstName: "a1" });
      newBook(em, { title: "b1", author: a1 });
      newBook(em, { title: "b2", author: a1 });
      // And another author with one book
      newBook(em, { title: "b3", author: newAuthor(em, { firstName: "a2" }) });
      await em.flush();
      // When we find by the books' titles, and ask Joist to join to books instead of using an EXISTS
      const authors = await newEntityManager().find(
        Author,
        { books: { title: { like: "b%" } } },
        { orderBy: { firstName: "DESC" }, optimizeJoinsToExists: false },
      );
      // Then each author is returned once
      expect(authors).toMatchEntity([{ firstName: "a2" }, { firstName: "a1" }]);
    });
  });

  describe("findOrCreate", () => {
    it("creates one entity when calls with the same where overlap", async () => {
      // Given an EntityManager, and no authors
      const em = newEntityManager();
      // When two calls look for the same author, but want different last names if it's new
      const [a1, a2] = await Promise.all([
        em.findOrCreate(Author, { firstName: "a1" }, { lastName: "l1" }),
        em.findOrCreate(Author, { firstName: "a1" }, { lastName: "l2" }),
      ]);
      // Then they both return the same author
      expect(a1).toBe(a2);
    });
  });

  describe("executeQuery", () => {
    it("leaves quoted text alone when it looks like Postgres syntax", async () => {
      // Given text that looks like a cast
      const em = newEntityManager();
      // When we select it, along with an actual cast
      const { rows } = await em.driver.executeQuery(em, "SELECT 'a::int' AS text, ?::int AS number", [1]);
      // Then we only remove the actual cast
      expect(rows).toEqual([{ text: "a::int", number: 1 }]);
    });
  });

  describe("assignNewIds", () => {
    it("doesn't reuse the ids of deleted rows", async () => {
      // Given we saved an author and then deleted it
      await flushAuthor("a1");
      db.exec("DELETE FROM authors");
      // When we save another author
      const em = newEntityManager();
      const a2 = newAuthor(em);
      await em.flush();
      // Then it gets a new id
      expect(a2.id).toBe("a:2");
    });

    it("fails with the supported id columns when a table lacks AUTOINCREMENT", async () => {
      // Given a publisher, whose id column isn't AUTOINCREMENT
      const em = newEntityManager();
      newPublisher(em);
      // When we flush
      // Then the error says what to change
      await expect(em.flush()).rejects.toThrow("Joist can't assign ids for publishers");
    });
  });
});

async function flushAuthor(firstName: string): Promise<void> {
  const em = newEntityManager();
  newAuthor(em, { firstName });
  await em.flush();
}

function selectFirstNames(): string[] {
  return db.prepare("SELECT first_name FROM authors ORDER BY id").pluck().all() as string[];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
