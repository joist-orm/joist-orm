CREATE TABLE authors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  first_name TEXT NOT NULL,
  last_name TEXT,
  "delete" INTEGER,
  number_of_atoms BIGINT(20),
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE books (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  author_id INTEGER NOT NULL REFERENCES authors(id) DEFERRABLE INITIALLY DEFERRED
);

-- Without AUTOINCREMENT, SQLite doesn't keep the table's highest id in `sqlite_sequence`
CREATE TABLE publishers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL
);
