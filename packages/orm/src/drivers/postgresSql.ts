import {
  type DeleteOp,
  type DriverQueryResult,
  type InsertOp,
  JoinRowOperation,
  type JoinRowTodo,
  type OpColumn,
  type Todo,
  type UpdateOp,
  cleanSql,
  ensureRectangularArraySizes,
  generateOps,
  getRuntimeConfig,
  kq,
  kqDot,
  partition,
} from "joist-core";

/** A statement that saves some of a flush's changes. */
export interface Write {
  sql: string;
  bindings: unknown[];
  /** Saves data from the statement's result, i.e. the ids of new many-to-many rows. */
  onRows?: (rows: any[]) => void;
}

/**
 * Builds the statements that save a flush's entities and join rows. New entities must already have ids.
 *
 * This doesn't send anything, so that drivers can encode every value before they send the first statement (see
 * `PostgresDriver.flush`).
 */
export function buildWrites(entityTodos: Record<string, Todo>, joinRows: Record<string, JoinRowTodo>): Write[] {
  const ops = generateOps(entityTodos);
  // Deferred foreign keys let us insert the entity types in any order, i.e. books before their authors.
  //
  // Do INSERTs+UPDATEs first so that we avoid DELETE cascades invalidating oplocks
  // See https://github.com/joist-orm/joist-orm/issues/591
  return [
    ...ops.inserts.map((op) => batchInsert(op)),
    ...ops.updates.map((op) => batchUpdate(op)),
    ...ops.deletes.map((op) => batchDelete(op)),
    ...Object.entries(joinRows).flatMap(([joinTableName, todo]) => [
      ...m2mBatchInsert(joinTableName, todo),
      ...m2mBatchDelete(joinTableName, todo),
    ]),
  ];
}

/** Waits for the `sent` results of the `writes`, saves any new ids, and marks the `joinRows` as saved. */
export async function finishWrites(
  writes: Write[],
  sent: Promise<DriverQueryResult[]>,
  joinRows: Record<string, JoinRowTodo>,
): Promise<void> {
  let results: DriverQueryResult[];
  try {
    results = await sent;
  } catch (err) {
    failIfMissingOplockFunction(err);
    throw err;
  }
  writes.forEach((write, i) => write.onRows?.(results[i].rows as any[]));

  for (const { newRows, deletedRows } of Object.values(joinRows)) {
    for (const row of newRows) {
      row.op = JoinRowOperation.Flushed;
      row.persisted = true;
    }
    for (const row of deletedRows) {
      row.id = undefined;
      row.persisted = false;
      row.op = JoinRowOperation.Flushed;
    }
  }
}

/** Builds an `INSERT` for a batch of new rows, with one array per column. */
function batchInsert(op: InsertOp): Write {
  const { tableName, columns, columnValues } = op;
  const [cte, bindings] = buildUnnestCte("data", columns, columnValues);
  const sql = cleanSql(`
    ${cte}
    INSERT INTO ${kq(tableName)} (${columns.map((c) => kq(c.columnName)).join(", ")})
    SELECT * FROM data
  `);
  return { sql: toPgParams(sql), bindings };
}

/**
 * Builds an `UPDATE` that fails if another request has changed or deleted any of its rows since we loaded them.
 *
 * I.e. if another request changed author 2, this fails with `Oplock failure for authors rows 2`. For tables without an
 * `updatedAt` column, this only notices deleted rows.
 */
function batchUpdate(op: UpdateOp): Write {
  const { tableName, columns, columnValues, updatedAt } = op;

  const [cte, bindings] = buildUnnestCte("data", columns, columnValues);

  // JS Dates only have millisecond-level precision, so we may have dropped/lost accuracy when
  // reading Postgres's microsecond-level `timestamptz` values; using `date_trunc` "downgrades"
  // the pg data to match what we have in the JS Date.
  //
  // ...but Temporal's types don't have this flaw.
  const truncateToMills = !getRuntimeConfig().temporal;
  const maybeUpdatedAt =
    updatedAt && truncateToMills
      ? ` AND date_trunc('milliseconds', ${kqDot(tableName, updatedAt)}) = data.__original_updated_at`
      : updatedAt
        ? ` AND ${kqDot(tableName, updatedAt)} = data.__original_updated_at`
        : "";

  // Check the oplocks in SQL, so that a failure aborts the transaction. The driver may have already sent the `COMMIT`,
  // so it's too late to check them in JS.
  //
  // `joist_oplock_failure` raises the error (see `joist-migration-utils`). If we updated every row, `HAVING` returns no
  // rows, so Postgres doesn't call it. `$1` has the ids that we tried to update, because `id` is the 1st column.
  const ids = `$1::${columns[0].dbType}[]`;
  const sql = `
    ${cte}, updated AS (UPDATE ${kq(tableName)}
    SET ${columns
      .filter((c) => c.columnName !== "id" && c.columnName !== "__original_updated_at")
      .map((c) => `${kq(c.columnName)} = data.${kq(c.columnName)}`)
      .join(", ")}
    FROM data
    WHERE ${kq(tableName)}.id = data.id ${maybeUpdatedAt}
    RETURNING ${kq(tableName)}.id)
    SELECT joist_oplock_failure('${tableName}', ${ids}, array_agg(id)) FROM updated HAVING count(*) <> cardinality(${ids})
  `;
  return { sql: toPgParams(cleanSql(sql)), bindings };
}

/** Builds a `DELETE` for a batch of ids. */
function batchDelete(op: DeleteOp): Write {
  const { tableName, ids } = op;
  return { sql: toPgParams(`DELETE FROM ${kq(tableName)} WHERE id = ANY(?)`), bindings: [ids] };
}

/** Creates a CTE named `tableName` that bulk-injects the `columnValues` into a SQL query. */
function buildUnnestCte(tableName: string, columns: OpColumn[], columnValues: any[][]): [string, any[][]] {
  ensureRectangularArraySizes(columns, columnValues);
  const selects = columns.map((c) => {
    if (c.dbType.endsWith("[]")) {
      if (c.isNullableArray) {
        return `unnest_arrays(?::${c.dbType}[], true) as ${kq(c.columnName)}`;
      } else {
        return `unnest_arrays(?::${c.dbType}[]) as ${kq(c.columnName)}`;
      }
    } else {
      return `unnest(?::${c.dbType}[]) as ${kq(c.columnName)}`;
    }
  });
  const sql = `WITH ${tableName} AS (SELECT ${selects.join(", ")})`;
  return [sql, columnValues];
}

/**
 * Builds the `INSERT` for new join rows, or returns an empty array if there aren't any.
 *
 * If the table has an id column, `onRows` saves the new ids. If a row already exists, the `INSERT` keeps it.
 */
function m2mBatchInsert(joinTableName: string, todo: JoinRowTodo): Write[] {
  const { m2m, newRows } = todo;
  if (newRows.length === 0) return [];
  const bindings = [
    newRows.map((row) => todo.dbValue(row, m2m.columnName)),
    newRows.map((row) => todo.dbValue(row, m2m.otherColumnName)),
  ];
  if (m2m.hasJoinTableId) {
    const sql = cleanSql(`
      WITH data AS (SELECT unnest(?::int[]) as ${kq(m2m.columnName)}, unnest(?::int[]) as ${kq(m2m.otherColumnName)})
      INSERT INTO ${kq(joinTableName)} (${kq(m2m.columnName)}, ${kq(m2m.otherColumnName)})
      SELECT * FROM data
      ON CONFLICT (${kq(m2m.columnName)}, ${kq(m2m.otherColumnName)}) DO UPDATE SET id = ${kq(joinTableName)}.id
      RETURNING id;
    `);
    // We rely on `RETURNING` to return a row for each of the `newRows`, in the same order. The SQL uses `DO UPDATE`,
    // because `DO NOTHING` wouldn't return the rows that already existed.
    function onRows(rows: any[]): void {
      rows.forEach((row, i) => (newRows[i].id = row.id));
    }
    return [{ sql: toPgParams(sql), bindings, onRows }];
  } else {
    // Id-less join tables have no surrogate id to return; the FK pair is the PK, so just
    // insert and let any duplicate be a no-op.
    const sql = cleanSql(`
      WITH data AS (SELECT unnest(?::int[]) as ${kq(m2m.columnName)}, unnest(?::int[]) as ${kq(m2m.otherColumnName)})
      INSERT INTO ${kq(joinTableName)} (${kq(m2m.columnName)}, ${kq(m2m.otherColumnName)})
      SELECT * FROM data
      ON CONFLICT (${kq(m2m.columnName)}, ${kq(m2m.otherColumnName)}) DO NOTHING;
    `);
    return [{ sql: toPgParams(sql), bindings }];
  }
}

/**
 * Builds up to two `DELETE`s for join rows: one by id, and one by foreign-key pair.
 *
 * Unloaded collections may only know the pair, while loaded rows can use their surrogate IDs.
 */
function m2mBatchDelete(joinTableName: string, todo: JoinRowTodo): Write[] {
  const { m2m, deletedRows } = todo;
  const writes: Write[] = [];
  // Rows with a surrogate id are deleted by id; rows without one — id-less tables, or `remove`s
  // done against an unloaded ManyToManyCollection — are deleted by their (col1, col2) composite.
  const [haveIds, noIds] = partition(deletedRows, (r) => {
    // We used to use `id !== -1` as a marker for "row is/is-not persisted in the db" -- but when adding support
    // for id-column-less m2m tables, we couldn't use `id === -1` as this marker anymore, so now rely on a dedicated
    // `persisted` key instead.
    //
    // So, ideally, this `id !== -1` could go away _except_ that our internal verisoning plugin leverages this "m2m rows
    // with an id=-1 delete by their FK values" to handle our versioned m2m tables. And for now it's easier to
    // keep/restore this `id !== -1` than refactor that.
    return r.id !== undefined && r.id !== -1;
  });
  if (haveIds.length > 0) {
    const sql = toPgParams(`DELETE FROM ${kq(joinTableName)} WHERE id = ANY(?)`);
    writes.push({ sql, bindings: [haveIds.map((r) => r.id!)] });
  }
  if (noIds.length > 0) {
    const data = noIds
      // Watch for m2m rows that got added-then-removed to entities that were themselves added-then-removed,
      // as the deTagId will be undefined for those, as we're skipping adding them to the database.
      .filter((row) => !todo.isNew(row, m2m.columnName) && !todo.isNew(row, m2m.otherColumnName))
      .map((row) => [todo.dbValue(row, m2m.columnName), todo.dbValue(row, m2m.otherColumnName)] as any);
    if (data.length > 0) {
      const sql = toPgParams(`
        DELETE FROM ${kq(joinTableName)}
        WHERE (${kq(m2m.columnName)}, ${kq(m2m.otherColumnName)}) IN (
          SELECT (data->>0)::int, (data->>1)::int FROM jsonb_array_elements(?) data
        )`);
      writes.push({ sql, bindings: [JSON.stringify(data)] });
    }
  }
  return writes;
}

/**
 * Throws if we sent a `COMMIT`, but Postgres rolled back instead.
 *
 * Postgres replies to each statement with the command that it ran, which drivers return as `result.command`. If an
 * earlier statement in the transaction failed, Postgres replies to our `COMMIT` with `ROLLBACK`, and not with an error.
 *
 * We usually throw the failed statement's own error first. But if a hook or an `em.transaction` callback caught that
 * error, `em.flush` would report success even though Postgres saved nothing.
 *
 * @param command the `result.command` of our `COMMIT`, i.e. `COMMIT` or `ROLLBACK`
 */
export function failIfRolledBack(command: string | undefined): void {
  if (command !== "ROLLBACK") return;
  throw new Error(
    "Postgres rolled back the transaction instead of committing it, because one of its statements failed. " +
      "Check for a hook or an `em.transaction` callback that catches SQL errors.",
  );
}

/**
 * Converts our knex-style `?` placeholders to pg-native `$1, $2, ...` numbered parameters.
 *
 * Skips JSON path operators in Postgres like `@?`.
 */
export function toPgParams(sql: string): string {
  let idx = sql.indexOf("?");
  if (idx === -1) return sql;
  let out = "";
  let last = 0;
  let i = 0;
  while (idx !== -1) {
    if (idx === 0 || sql.charCodeAt(idx - 1) !== 64 /* '@' */) {
      out += sql.slice(last, idx) + "$" + ++i;
      last = idx + 1;
    }
    idx = sql.indexOf("?", idx + 1);
  }
  return last === 0 ? sql : out + sql.slice(last);
}

/** Tells the user how to install `joist_oplock_failure`, if `err` is Postgres saying that it doesn't exist. */
function failIfMissingOplockFunction(err: any): void {
  // I.e. `function joist_oplock_failure(unknown, integer[], integer[]) does not exist`
  const undefinedFunction = "42883";
  // Include `(unknown`, because PostgreJS adds our SQL to its message, and every `UPDATE` has this function's name in it
  if (err?.code !== undefinedFunction || !err.message.includes("joist_oplock_failure(unknown")) return;
  throw new Error(
    "Joist can't update entities, because it can't find the `joist_oplock_failure` Postgres function. " +
      "To install it, add a migration that calls `createOplockFailureFunction(b)` from `joist-migration-utils`, " +
      "or see https://joist-orm.io/getting-started/schema-assumptions/#oplock-function for the SQL.",
    { cause: err },
  );
}
