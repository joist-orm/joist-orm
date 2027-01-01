import type Database from "better-sqlite3";
import { type IdAssigner, type Todo, getInstanceData } from "joist-core";

/**
 * Reserves ids from the `sqlite_sequence` table, where SQLite keeps the highest id of each AUTOINCREMENT table.
 *
 * Joist needs ids before it INSERTs, so that new entities can refer to each other. This is SQLite's version of
 * {@link SequenceIdAssigner}.
 */
export class SqliteIdAssigner implements IdAssigner {
  readonly #db: Database.Database;

  constructor(db: Database.Database) {
    this.#db = db;
  }

  async assignNewIds(todos: Record<string, Todo>): Promise<void> {
    for (const { metadata, inserts } of Object.values(todos)) {
      const needsIds = inserts.filter((e) => e.idMaybe === undefined);
      if (needsIds.length === 0) continue;
      // I.e. after authors 1-3 we reserve two more ids, so `last` is 5, and we assign 4 and 5
      const last = this.#reserve(metadata.tableName, needsIds.length);
      const first = last - needsIds.length + 1;
      needsIds.forEach((entity, i) => {
        // Use the column's canonical `DbId` type (see `Driver.executeFind`)
        getInstanceData(entity).data["id"] = metadata.idDbType === "int" ? first + i : String(first + i);
      });
    }
  }

  /** Reserves `count` ids in `tableName`, and returns the last one. */
  #reserve(tableName: string, count: number): number {
    this.#failIfNotAutoIncrement(tableName);
    // Lock the database between the UPDATE and the INSERT. Otherwise, for a new table, two processes could both find no
    // row to update, and both reserve ids from 1. If we're already in a transaction, this only adds a savepoint.
    return this.#db
      .transaction(() => {
        const row = this.#db
          .prepare("UPDATE sqlite_sequence SET seq = seq + ? WHERE name = ? RETURNING seq")
          .get(count, tableName) as { seq: number } | undefined;
        if (row) return row.seq;
        // SQLite adds a table to `sqlite_sequence` on its first INSERT, so until then, add it ourselves
        this.#db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)").run(tableName, count);
        return count;
      })
      .immediate();
  }

  /**
   * Fails if SQLite doesn't keep the table's highest id in `sqlite_sequence`.
   *
   * Otherwise we'd start from 1, even if the table already had rows. Or if the database has no AUTOINCREMENT tables, it
   * has no `sqlite_sequence` either.
   */
  #failIfNotAutoIncrement(tableName: string): void {
    const table = this.#db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(tableName) as
      | { sql: string }
      | undefined;
    if (table && /\bAUTOINCREMENT\b/i.test(table.sql)) return;
    throw new Error(
      `Joist can't assign ids for ${tableName}, because its id column isn't \`INTEGER PRIMARY KEY AUTOINCREMENT\`. ` +
        "Either change the column, or pass an `idAssigner` to `SqliteDriver`, i.e. `RandomUuidAssigner` for uuids.",
    );
  }
}
