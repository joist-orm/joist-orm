import type Database from "better-sqlite3";
import {
  type DeleteOp,
  type InsertOp,
  type JoinRow,
  JoinRowOperation,
  type JoinRowTodo,
  type Todo,
  type UpdateOp,
  generateOps,
  kq,
} from "joist-core";

import { toBinding } from "./bindings.ts";

/**
 * Saves a flush's entities and join rows. New entities must already have ids, and the caller must open a transaction.
 *
 * We write one row at a time. Postgres drivers send a batch of rows per statement to save round trips, but SQLite runs
 * in this process. Binding each value on its own also keeps the types of blobs and bigints.
 */
export function writeTodos(
  db: Database.Database,
  entityTodos: Record<string, Todo>,
  joinRows: Record<string, JoinRowTodo>,
): void {
  const ops = generateOps(entityTodos);
  // Do INSERTs+UPDATEs first so that we avoid DELETE cascades invalidating oplocks
  // See https://github.com/joist-orm/joist-orm/issues/591
  for (const op of ops.inserts) insertRows(db, op);
  for (const op of ops.updates) updateRows(db, op);
  for (const op of ops.deletes) deleteRows(db, op);
  for (const [joinTableName, todo] of Object.entries(joinRows)) {
    insertJoinRows(db, joinTableName, todo);
    deleteJoinRows(db, joinTableName, todo);
  }
}

function insertRows(db: Database.Database, op: InsertOp): void {
  const { tableName, columns, columnValues } = op;
  const stmt = db.prepare(
    `INSERT INTO ${kq(tableName)} (${columns.map((c) => kq(c.columnName)).join(", ")})
     VALUES (${columns.map(() => "?").join(", ")})`,
  );
  for (let i = 0; i < columnValues[0].length; i++) {
    stmt.run(...columnValues.map((values) => toBinding(values[i])));
  }
}

/**
 * Updates each row, and fails if another request has changed or deleted any of them since we loaded them.
 *
 * For tables without an `updatedAt` column, this only notices deleted rows.
 */
function updateRows(db: Database.Database, op: UpdateOp): void {
  const { tableName, columns, columnValues, updatedAt } = op;
  // `generateOps` puts `id` first, and with an oplock, puts `__original_updated_at` last
  const [ids, ...values] = columnValues;
  const fields = columns.slice(1, updatedAt ? -1 : undefined);
  const set = fields.map((c) => `${kq(c.columnName)} = ?`).join(", ");
  // Compare the times instead of their text, because the row may have SQLite's `2018-01-01 10:00:00` format, while
  // `__original_updated_at` is always `2018-01-01T10:00:00.000Z`
  const oplock = updatedAt ? ` AND ${normalizeTime(kq(updatedAt))} = ${normalizeTime("?")}` : "";
  const stmt = db.prepare(`UPDATE ${kq(tableName)} SET ${set} WHERE id = ?${oplock}`);

  const failed: unknown[] = [];
  for (let i = 0; i < ids.length; i++) {
    const bindings = values.map((values) => toBinding(values[i]));
    // Move the id to match the SQL, i.e. `[first_name, updated_at, id, __original_updated_at]`
    bindings.splice(fields.length, 0, toBinding(ids[i]));
    if (stmt.run(...bindings).changes === 0) failed.push(ids[i]);
  }
  if (failed.length > 0) throw new Error(`Oplock failure for ${tableName} rows ${failed.join(", ")}`);
}

/** Converts a time in any of SQLite's formats to UTC milliseconds, i.e. `2018-01-01T10:00:00.000Z`. */
function normalizeTime(sql: string): string {
  return `strftime('%Y-%m-%dT%H:%M:%fZ', ${sql})`;
}

function deleteRows(db: Database.Database, op: DeleteOp): void {
  const stmt = db.prepare(`DELETE FROM ${kq(op.tableName)} WHERE id = ?`);
  for (const id of op.ids) stmt.run(id);
}

/** Inserts new join rows, and saves their new ids if the table has an id column. */
function insertJoinRows(db: Database.Database, joinTableName: string, todo: JoinRowTodo): void {
  const { m2m, newRows } = todo;
  if (newRows.length === 0) return;
  const insert = `
    INSERT INTO ${kq(joinTableName)} (${kq(m2m.columnName)}, ${kq(m2m.otherColumnName)}) VALUES (?, ?)
    ON CONFLICT (${kq(m2m.columnName)}, ${kq(m2m.otherColumnName)})`;
  // If the row already exists, keep it. `DO NOTHING` wouldn't return the existing row's id, so use a no-op `DO UPDATE`.
  const stmt = db.prepare(m2m.hasJoinTableId ? `${insert} DO UPDATE SET id = id RETURNING id` : `${insert} DO NOTHING`);
  for (const row of newRows) {
    const keys = foreignKeys(todo, row);
    if (m2m.hasJoinTableId) row.id = (stmt.get(...keys) as { id: number }).id;
    else stmt.run(...keys);
    row.op = JoinRowOperation.Flushed;
    row.persisted = true;
  }
}

/** Deletes join rows by their foreign keys, because rows from an unloaded collection don't have an id yet. */
function deleteJoinRows(db: Database.Database, joinTableName: string, todo: JoinRowTodo): void {
  const { m2m, deletedRows } = todo;
  if (deletedRows.length === 0) return;
  const stmt = db.prepare(
    `DELETE FROM ${kq(joinTableName)} WHERE ${kq(m2m.columnName)} = ? AND ${kq(m2m.otherColumnName)} = ?`,
  );
  for (const row of deletedRows) {
    // If either entity is new, then it was also deleted before we saved it, so it has no id and no join rows
    if (!todo.isNew(row, m2m.columnName) && !todo.isNew(row, m2m.otherColumnName)) stmt.run(...foreignKeys(todo, row));
    row.id = undefined;
    row.persisted = false;
    row.op = JoinRowOperation.Flushed;
  }
}

function foreignKeys(todo: JoinRowTodo, row: JoinRow): [number, number] {
  return [todo.dbValue(row, todo.m2m.columnName), todo.dbValue(row, todo.m2m.otherColumnName)];
}
