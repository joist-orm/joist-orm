import Database from "better-sqlite3";

import { loadSqliteSchema } from "./loadSqliteSchema.ts";

describe("loadSqliteSchema", () => {
  it("links a foreign key to both tables", () => {
    // Given books.author_id references authors
    const db = newDb();
    // When we load the schema
    const { tables } = loadSqliteSchema(db);
    // Then authors has an o2m to books
    expect(tables.get("authors").o2mRelations.map((r) => r.targetTable.name)).toEqual(["books"]);
  });

  it("marks an integer primary key as not null", () => {
    // Given SQLite reports `INTEGER PRIMARY KEY` columns as nullable
    const db = newDb();
    // When we load the schema
    const { tables } = loadSqliteSchema(db);
    // Then the id is a not null primary key, the same as in PostgreSQL
    expect(tables.get("authors").columns.get("id")).toMatchObject({ isPrimaryKey: true, notNull: true });
  });

  it("finds unique constraints", () => {
    // Given authors.email is UNIQUE
    const db = newDb();
    // When we load the schema
    const { tables } = loadSqliteSchema(db);
    // Then we read the unique constraint on email from SQLite's auto index
    expect(tables.get("authors").uniqueConstraints.map((u) => u.columns.map((c) => c.name))).toEqual([["email"]]);
  });

  it("doesn't treat a column as unique when its unique index also has an expression", () => {
    // Given an author's books must have different titles
    const db = newDb();
    db.exec("ALTER TABLE books ADD COLUMN title TEXT");
    db.exec("CREATE UNIQUE INDEX books_title ON books (author_id, lower(title))");
    // When we load the schema
    const { tables } = loadSqliteSchema(db);
    // Then an author can still have several books
    expect(tables.get("books").columns.get("author_id").uniqueIndexes).toEqual([]);
  });

  it("ignores full-text search tables", () => {
    // Given a search index on authors, so SQLite creates several extra tables for the index's data
    const db = newDb();
    db.exec("CREATE VIRTUAL TABLE authors_fts USING fts5(email)");
    // When we load the schema
    const { tables } = loadSqliteSchema(db);
    // Then we only have the user's own tables
    expect(tables.map((t) => t.name)).toEqual(["authors", "books"]);
  });

  it("reads each foreign key's own deferral", () => {
    // Given book_reviews has foreign keys on its columns and on the table, and only some of them are deferred
    const db = newDb();
    // And its SQL has comments and strings with commas, parentheses, and keywords in them
    db.exec(`
      CREATE TABLE book_reviews (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        book_id INTEGER REFERENCES books DEFERRABLE INITIALLY DEFERRED, -- the book, i.e. not its REFERENCES :)
        author_id INTEGER REFERENCES Authors (id) ON DELETE SET NULL, /* ) */
        rating TEXT DEFAULT 'a, REFERENCES (b' CHECK (rating IN ('1', '2')),
        editor_id INTEGER,
        critic_id INTEGER,
        CONSTRAINT critic_fk FOREIGN KEY (critic_id) REFERENCES authors (id) DEFERRABLE INITIALLY DEFERRED,
        FOREIGN KEY (editor_id) REFERENCES authors (id) NOT DEFERRABLE
      )`);
    // When we load the schema
    const { tables } = loadSqliteSchema(db);
    // Then each foreign key has its own deferral and delete action
    const fks = tables.get("book_reviews").foreignKeys;
    expect(fks.map((fk) => [fk.columns[0].name, fk.referencedTable.name, fk.isDeferred, fk.onDelete])).toEqual([
      ["book_id", "books", true, "NO ACTION"],
      ["author_id", "authors", false, "SET NULL"],
      ["critic_id", "authors", true, "NO ACTION"],
      ["editor_id", "authors", false, "NO ACTION"],
    ]);
  });
});

function newDb(): Database.Database {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE authors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email VARCHAR(255) UNIQUE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE books (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      author_id INTEGER NOT NULL REFERENCES authors(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  return db;
}
