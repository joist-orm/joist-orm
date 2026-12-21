import { getInstanceData } from "src/BaseEntity.ts";
import type { OpColumn } from "src/drivers/EntityWriter.ts";
import { type Entity, isEntity } from "src/Entity.ts";
import type { EntityManager } from "src/EntityManager.ts";
import {
  type EntityMetadata,
  type Field,
  type PolymorphicField,
  type SerdeField,
  getBaseMeta,
  getMetadata,
} from "src/EntityMetadata.ts";
import { getStoredField } from "src/fields.ts";
import { isTaggedId, keyToNumber, maybeResolveReferenceToId } from "src/keys.ts";
import type { LoadHint } from "src/loading/loadHints.ts";
import { normalizeHint } from "src/normalizeHints.ts";
import { kq, kqDot } from "src/queries/sql/keywords.ts";
import { ensureRectangularArraySizes, unnestSelect } from "src/queries/unnest.ts";
import { getRelationFromMaybePolyKey } from "src/reactivity/reactiveHints.ts";
import { PropertyImpl } from "src/relations/hasProperty.ts";
import { PojoRowData } from "src/RowData.ts";
import { DateSerde } from "src/serde/serde.ts";
import { failIfAnyRejected, groupBy } from "src/utils.ts";

/** A read-only entity changed after it was loaded; retry the unit of work in a fresh EM. */
export class ReadDriftError extends Error {
  constructor(readonly drifts: readonly ReadDrift[]) {
    super(
      `Read drift: ${drifts.map((d) => `${d.field ? `${d.id}.${d.field}` : d.id} expected ${d.expected}, actual ${d.actual ?? "deleted"}`).join("; ")}`,
    );
    this.name = "ReadDriftError";
  }
}

/**
 * One drifted row, or one drifted field of a row.
 *
 * A row assertion compares `updatedAt` versions and leaves `field` unset. A field assertion names the field
 * and shows its values as JSON, i.e. `"DRAFT"` and `"PUBLISHED"`, or `null` when the column is unset.
 * An `actual` of `undefined` means another transaction deleted the row.
 */
export type ReadDrift = { id: string; field?: string; expected: string; actual: string | undefined };

/** What an EM asserts about an entity: its whole row version, or only the values of the named fields. */
export type ReadAssertion = "row" | Set<string>;

/**
 * Locks read-only dependencies in table/id order and checks they have not changed.
 *
 * The check skips written entities, because their oplock already covers them. For the remaining entities,
 * the expected `updatedAt` or field value is the one loaded from the database or saved by an earlier
 * successful flush.
 *
 * `checked` remembers what this flush has already locked and compared. The rows stay locked `FOR SHARE`
 * until commit, so a later pass, i.e. after commit rules assert more fields, only compares what is new.
 */
export async function checkReadDrift(
  em: EntityManager,
  readSet: ReadonlyMap<Entity, ReadAssertion>,
  written: Set<Entity>,
  checked: Map<Entity, ReadAssertion>,
): Promise<void> {
  const tables = new Map<string, TableReads>();
  for (const [entity, assertion] of readSet) {
    if (entity.isNewEntity || entity.isDeletedEntity || written.has(entity)) continue;
    const done = checked.get(entity);
    if (done === "row") continue;
    const meta = getMetadata(entity);

    // A row assertion compares `updatedAt`, which the base table stores, and covers every field.
    if (assertion === "row") {
      const base = getBaseMeta(meta);
      const versionField = base.allFields[base.timestampFields!.updatedAt!] as SerdeField;
      addCheck(tables, base, entity, { field: versionField, isRow: true });
      checked.set(entity, "row");
      continue;
    }

    // A field assertion compares each column in the table that stores it, i.e. a CTI subtype's table.
    const fieldNames = done ?? new Set<string>();
    for (const fieldName of assertion) {
      const field = meta.allFields[fieldName];
      // Until this EM loads a lazy field, code can't have read it, so a later flush checks it after the load.
      if (fieldNames.has(fieldName) || !isFieldLoaded(entity, field)) continue;
      addCheck(tables, getColumnTable(meta, field), entity, { field: field as SerdeField, isRow: false });
      fieldNames.add(fieldName);
    }
    checked.set(entity, fieldNames);
  }

  // Submit in table order on the same transaction connection so pipelining preserves lock order.
  const checks = [...tables.keys()].sort().map((table) => checkTableReadDrift(em, tables.get(table)!));
  // Drain every queued query before an error can start transaction rollback.
  const drifts = failIfAnyRejected(await Promise.allSettled(checks)).flat();
  if (drifts.length > 0) throw new ReadDriftError(drifts);
}

/** Asserts each row reached by an already-populated hint, not collection membership or predicates. */
export function assertHintUnchanged<T extends Entity>(entity: T, hint: LoadHint<T>): void {
  entity.em.assertUnchanged(entity);
  for (const [key, subHint] of Object.entries(normalizeHint(hint))) {
    const relation = getRelationFromMaybePolyKey(entity, key);
    // Skip `.get` because we only need to check the property's dependencies.
    // I.e. for `author.numberOfBooks2`, follow the load hint to check each book without counting them.
    if (relation instanceof PropertyImpl) {
      assertHintUnchanged(entity, relation.loadHint);
      continue;
    }
    if (!relation || typeof relation !== "object" || !("get" in relation)) continue;
    const value: unknown = relation.get;
    const values: unknown[] = Array.isArray(value) ? value : [value];
    for (const reached of values) {
      if (isEntity(reached)) assertHintUnchanged(reached, subHint);
    }
  }
}

/** The rows to lock in one table, and what to check on each of them. */
type TableReads = {
  /** The metadata whose table this is, i.e. `SmallPublisher` for `small_publishers`. */
  meta: EntityMetadata;
  rows: Map<Entity, Check[]>;
};

/** One assertion to check on a row: its whole row version, which compares `updatedAt`, or one field's value. */
type Check = { field: SerdeField; isRow: boolean };

/**
 * One SQL comparison between a stored column and the value this EM expects, i.e. `t.first_name`.
 *
 * Most fields have one comparison. A poly field has one per base type of its components.
 */
type Comparison = {
  /** The column name, which names the expected value in the `expected` CTE and the drift flag in the results. */
  alias: string;
  /** The stored value, as SQL over the locked table `t`, i.e. `date_trunc('milliseconds', t.created_at)`. */
  expr: string;
  /** How to bind and `unnest` the expected values, including array padding. */
  column: OpColumn;
  /** Encodes the field's domain value as a db value, or `null` when it's unset. */
  expected(value: unknown): unknown;
};

/**
 * Locks one table's asserted rows, and compares their versions and field values.
 *
 * Postgres compares the values, so it applies each type's own equality, i.e. `jsonb` ignores key order,
 * and only a drift flag per column comes back. We read stored values only to report a drift.
 */
async function checkTableReadDrift(em: EntityManager, reads: TableReads): Promise<ReadDrift[]> {
  const { meta, rows: checksByEntity } = reads;
  const entities = [...checksByEntity.keys()];
  const idColumn = meta.allFields.id.serde!.columns[0].columnName;

  // Collect one comparison per column. Sibling subtypes have separate field objects for a shared column,
  // i.e. a `SmallPublisher` and a `LargePublisher` both asserting `name`, so key them by column, not by field.
  const comparisons = new Map<string, Comparison>();
  for (const checks of checksByEntity.values()) {
    for (const { field } of checks) {
      for (const c of getComparisons(field)) if (!comparisons.has(c.alias)) comparisons.set(c.alias, c);
    }
  }
  const aliases = [...comparisons.keys()];

  // Bind each comparison's expected values as one array, aligned with the ids. A row that doesn't
  // assert a column binds null for it, and we ignore its flag, i.e. `[[1, 2], ["a1", null]]` checks
  // author 1's first name, and only author 2's row version.
  const columnValues: unknown[][] = [
    entities.map((e) => keyToNumber(meta, e.idTagged)),
    ...aliases.map(() => entities.map(() => null)),
  ];
  entities.forEach((entity, i) => {
    for (const { field } of checksByEntity.get(entity)!) {
      const value = getStoredField(entity, field.fieldName);
      for (const c of getComparisons(field)) columnValues[aliases.indexOf(c.alias) + 1][i] = c.expected(value);
    }
  });
  const columns = [{ columnName: "id", dbType: meta.idDbType }, ...aliases.map((a) => comparisons.get(a)!.column)];
  ensureRectangularArraySizes(columns, columnValues);

  // Unnest the expected values into a CTE, lock only `t`, the asserted table, and return a drift flag per column.
  const cte = columns.map((c, i) => `${unnestSelect(c)} AS ${kq(i === 0 ? "id" : aliases[i - 1])}`).join(", ");
  const flags = aliases.map((a) => `${comparisons.get(a)!.expr} IS DISTINCT FROM ${kqDot("expected", a)} AS ${kq(a)}`);
  const selects = [`${kqDot("t", idColumn)} AS id`, ...flags].join(", ");
  const sql = `WITH expected AS (SELECT ${cte}) SELECT ${selects} FROM ${kq(meta.tableName)} t JOIN expected ON ${kqDot("t", idColumn)} = expected.id ORDER BY ${kqDot("t", idColumn)} FOR SHARE OF t`;
  const { rows } = await em.driver.executeQuery(em, sql, columnValues);

  const rowsById = new Map<unknown, Record<string, unknown>>(rows.map((row) => [row.id, row]));
  const drifts: ReadDrift[] = [];
  // Drifted checks on rows that still exist. The query below reads their actual values for the error.
  const drifted: { entity: Entity; check: Check; drift: ReadDrift }[] = [];
  for (const [entity, checks] of checksByEntity) {
    // When another transaction deletes the row, the locking query doesn't return it, so every check on it drifted.
    const row = rowsById.get(keyToNumber(meta, entity.idTagged));
    for (const check of checks) {
      // A primary key has no comparisons, so its only drift is a deleted row.
      if (row && !getComparisons(check.field).some((c) => row[c.alias] === true)) continue;
      const expected = formatValue(check, getStoredField(entity, check.field.fieldName));
      const drift: ReadDrift = check.isRow
        ? { id: entity.idTagged, expected, actual: undefined }
        : { id: entity.idTagged, field: check.field.fieldName, expected, actual: undefined };
      drifts.push(drift);
      if (row) drifted.push({ entity, check, drift });
    }
  }

  // Drift is rare, so read the actual values only after a drift, to show them in the error. The locking
  // query already locked these rows, so the values can't change before commit.
  if (drifted.length > 0) {
    const columnNames = new Set(drifted.flatMap((d) => d.check.field.serde.columns.map((c) => c.columnName)));
    const driftedIds = [...new Set(drifted.map((d) => keyToNumber(meta, d.entity.idTagged)))];
    const { rows: actualRows } = await em.driver.executeQuery(
      em,
      `SELECT ${kq(idColumn)} AS id, ${[...columnNames].map((name) => kq(name)).join(", ")} FROM ${kq(meta.tableName)} WHERE ${kq(idColumn)} = ANY(?)`,
      [driftedIds],
    );
    // Wrap the rows so each field decodes its own columns, i.e. a poly picks whichever component is set.
    const rowData = new PojoRowData(actualRows);
    const actualIndexes = new Map<unknown, number>(actualRows.map((row, i) => [row.id, i]));
    for (const { entity, check, drift } of drifted) {
      const index = actualIndexes.get(keyToNumber(meta, entity.idTagged))!;
      drift.actual = formatValue(check, check.field.serde.fromRow(rowData, index));
    }
  }
  return drifts;
}

/** Adds `check` for `entity` to `meta`'s table, creating the table's group as needed. */
function addCheck(tables: Map<string, TableReads>, meta: EntityMetadata, entity: Entity, check: Check): void {
  let table = tables.get(meta.tableName);
  if (!table) {
    table = { meta, rows: new Map() };
    tables.set(meta.tableName, table);
  }
  const checks = table.rows.get(entity);
  if (checks) checks.push(check);
  else table.rows.set(entity, [check]);
}

/** Caches each field's comparisons, which only depend on its metadata. */
const fieldComparisons = new WeakMap<SerdeField, Comparison[]>();

/**
 * Returns the SQL comparisons that detect a change to `field`'s stored value.
 *
 * Each comparison adjusts the stored column so that Postgres equality matches what the EM considers equal.
 */
function getComparisons(field: SerdeField): Comparison[] {
  let comparisons = fieldComparisons.get(field);
  if (comparisons) return comparisons;

  if (field.kind === "primaryKey") {
    // The id can't change, so its only drift is a deleted row, which the locking query's join detects.
    comparisons = [];
  } else if (field.kind === "poly") {
    comparisons = getPolyComparisons(field);
  } else {
    const column = field.serde.columns[0];
    const alias = column.columnName;
    let expr = kqDot("t", alias);
    let bindAs: OpColumn = column;
    if (column.dbType === "json") {
      // `json` has no equality operator, so compare as `jsonb`, which also ignores key order.
      expr = `${expr}::jsonb`;
      bindAs = { columnName: alias, dbType: "jsonb" };
    } else if (column.codec instanceof DateSerde && column.dbType.startsWith("timestamp")) {
      // JS Dates only have milliseconds, so drop the stored microseconds, as the oplock check does.
      expr = `date_trunc('milliseconds', ${expr})`;
    } else if (field.kind === "enum" && column.isArray) {
      // Enum arrays load a null column as `[]`, and write an unset value as `[]`.
      expr = `COALESCE(${expr}, '{}')`;
    }
    comparisons = [
      {
        alias,
        expr,
        column: bindAs,
        // Array columns encode an unset value themselves, i.e. an enum array writes `[]`. An unset scalar binds null.
        expected: (value) => (value === undefined && !column.isArray ? null : (column.mapToDbValue(value) ?? null)),
      },
    ];
  }
  fieldComparisons.set(field, comparisons);
  return comparisons;
}

/**
 * Returns one comparison per base type of a poly's components.
 *
 * Components of the same base type draw ids from the base table, i.e. a user's `favorite_publisher_large_id`
 * and `favorite_publisher_small_id` both point at `publishers`. The EM may only know the tagged id `p:1`,
 * not which subtype it is, so compare `COALESCE(large, small)` with 1. That's still exact, because
 * id 1 can't be both a large and a small publisher.
 */
function getPolyComparisons(field: PolymorphicField): Comparison[] {
  const groups = groupBy(field.components, (component) => getBaseMeta(component.otherMetadata()));
  return [...groups.entries()].map(([base, components]) => {
    const columns = components.map((c) => kqDot("t", c.columnName));
    return {
      alias: components[0].columnName,
      expr: columns.length === 1 ? columns[0] : `COALESCE(${columns.join(", ")})`,
      column: components[0].column,
      // Only the group whose base type matches the id's tag expects it; the other groups expect null.
      expected: (value) => {
        const id = maybeResolveReferenceToId(value as string | Entity | undefined);
        return id && isTaggedId(base, id) ? keyToNumber(base, id) : null;
      },
    };
  });
}

/**
 * Returns the metadata whose table stores `field`'s column.
 *
 * I.e. `SmallPublisher.city` is stored in `small_publishers`. But `SmallPublisher.name` and the specialized
 * `SmallPublisher.group` are base fields, with an `aliasSuffix` of `_b0`, so `publishers` stores them.
 * STI subtypes share their base type's table.
 */
function getColumnTable(meta: EntityMetadata, field: Field & { aliasSuffix: string }): EntityMetadata {
  return field.aliasSuffix === "_b0" || meta.inheritanceType === "sti" ? getBaseMeta(meta) : meta;
}

/** Whether this EM has a value for `field` to compare; only a never-loaded lazy field does not. */
function isFieldLoaded(entity: Entity, field: Field): boolean {
  if (field.kind !== "primitive" || !field.lazy) return true;
  // `LazyField.set` before a load stores the new value in data, and the flush writes that entity anyway.
  return field.fieldName in getInstanceData(entity).data;
}

/**
 * Shows a value in a drift error.
 *
 * A row check shows its `updatedAt` as the column encodes it, i.e. `2050-01-01T00:00:00.000Z`. A field
 * check shows JSON, i.e. `"DRAFT"`, `"a:1"`, `{"a":1}`, or `null`.
 */
function formatValue(check: Check, value: unknown): string {
  if (check.isRow) return String(check.field.serde.columns[0].mapToDbValue(value));
  if (value === undefined || value === null) return "null";
  if (isEntity(value)) return JSON.stringify(value.idTaggedMaybe ?? String(value));
  // `JSON.stringify` throws on bigint, so show it as `1n`.
  return JSON.stringify(value, (_, v) => (typeof v === "bigint" ? `${v}n` : v)) ?? String(value);
}
