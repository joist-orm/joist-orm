import { getDbId } from "src/BaseEntity.ts";
import type { Entity } from "src/Entity.ts";
import { type EntityManager, getEmInternalApi } from "src/EntityManager.ts";
import {
  type EntityMetadata,
  type ManyToManyEnumField,
  type ManyToManyField,
  getBaseAndSelfMetas,
  getMetadata,
} from "src/EntityMetadata.ts";
import type { EnumMetadata } from "src/EnumMetadata.ts";
import type { JoinRowTodo } from "src/flush/Todo.ts";
import { type DbId } from "src/keys.ts";
import type { ReactionsManager } from "src/reactivity/ReactionsManager.ts";
import { EMPTY_FROZEN } from "src/utils.ts";

/**
 * A simplified interface for ManyToManyCollection-like relations.
 *
 * Specifically lets ReactiveManyToMany & ReactiveManyToManyOtherSide use JoinRows
 * as if they were full-fledged m2m relations.
 *
 * The "other" side of the join table is usually a second entity, but for `EnumCollection`s
 * (i.e. `Publisher.logoColors`) it is an enum table; in that case `otherEnum` is set and the
 * other column's value is the enum's numeric id rather than an `Entity` (there is also no
 * `otherMeta`/`otherFieldName`, since enums have no reverse collection to keep in sync).
 */
export type ManyToManyLike = {
  joinTableName: string;
  columnName: string;
  otherColumnName: string;
  fieldName: string;
  meta: EntityMetadata;
  /** Undefined when the other side is an enum. */
  otherFieldName?: string;
  /** Undefined when the other side is an enum. */
  otherMeta?: EntityMetadata;
  /** Set when the other side is an enum table, for mapping enum codes <-> their numeric ids. */
  otherEnum?: EnumMetadata<any, any, number>;
  /** Whether the join table has a surrogate `id` PK; if false the FK pair is the composite PK. */
  hasJoinTableId: boolean;
};

/** Only collections that change join rows need the owner's field to trigger reactions. */
type WritableManyToMany = ManyToManyLike & { readonly field: ManyToManyField | ManyToManyEnumField };

/** Only `importRows` needs the owning entity instance on both source and destination collections. */
type ManyToManyWithEntity = ManyToManyLike & { readonly entity: Entity };

/** The value of a join row's column: an `Entity`, or an enum's numeric id for `EnumCollection`s. */
export type JoinColumnValue = Entity | number;

/** Whether a join column points at a not-yet-inserted entity (enum ids are never "new"). */
function isNewColumn(value: JoinColumnValue): boolean {
  return typeof value !== "number" && value.isNewEntity;
}

/** A small holder around m2m join rows, which we treat as psuedo-entities. */
export class JoinRows {
  // Tracks the number of rows currently stored in `#index` so `size` and `isEmpty` stay O(1) without a `Set`.
  #rowCount = 0;
  // Tracks rows whose `op` is `Pending` or `Flushed` so change checks and flush helpers skip
  // scanning completed join rows.
  readonly #pendingRows = new Set<JoinRow>();
  readonly #index: ManyToManyIndex;
  readonly #em: EntityManager;
  readonly #rm: ReactionsManager;

  constructor(
    em: EntityManager,
    // This could be either side of the m2m relation, depending on which is accessed first.
    // Regardless of which m2m side, we still have a single `JoinRows` instance in memory per m2m table.
    readonly m2m: ManyToManyLike,
    rm: ReactionsManager,
  ) {
    this.#em = em;
    this.#rm = rm;
    this.#index = new ManyToManyIndex(m2m);
  }

  /** Returns the number of loaded and pending join rows held in memory for this table. */
  get size(): number {
    return this.#rowCount;
  }

  /** Returns true when this table holds no loaded or pending join rows in memory. */
  get isEmpty(): boolean {
    return this.#rowCount === 0;
  }

  /** Adds a new join row to this table. */
  addNew(m2m: WritableManyToMany, e1: Entity, e2: JoinColumnValue): void {
    getEmInternalApi(this.#em).checkWritesAllowed();
    if (!e1) throw new Error(`Cannot add a m2m row with an entity that is ${e1}`);
    if (!e2) throw new Error(`Cannot add a m2m row with an entity that is ${e2}`);
    const existing = this.#index.get(m2m, e1, e2);
    if (existing) {
      existing.deleted = false;
      existing.op = JoinRowOperation.Pending;
      this.#pendingRows.add(existing);
    } else {
      const row = {
        op: JoinRowOperation.Pending,
        id: undefined,
        persisted: false,
        columns: { [m2m.columnName]: e1, [m2m.otherColumnName]: e2 },
      } satisfies JoinRow;
      this.#rowCount++;
      this.#pendingRows.add(row);
      this.#index.add(m2m, e1, e2, row);
    }
    this.#reactToChange(m2m, e1, e2);
  }

  /** Adds a new remove to this table. */
  addRemove(m2m: WritableManyToMany, e1: Entity, e2: JoinColumnValue): void {
    getEmInternalApi(this.#em).checkWritesAllowed();
    const existing = this.#index.get(m2m, e1, e2);
    if (existing) {
      if (!existing.persisted) {
        // It was only added in-memory and never persisted, so just drop it
        this.#rowCount--;
        this.#pendingRows.delete(existing);
        this.#index.remove(existing);
      } else {
        existing.deleted = true;
        existing.op = JoinRowOperation.Pending;
        this.#pendingRows.add(existing);
      }
    } else {
      // We're removing against an unloaded collection, so assume the row exists in the database
      // (persisted: true) and queue a delete; the delete keys off the (col1, col2) composite.
      const row = {
        op: JoinRowOperation.Pending,
        id: undefined,
        persisted: true,
        columns: { [m2m.columnName]: e1, [m2m.otherColumnName]: e2 },
        deleted: true,
      } satisfies JoinRow;
      this.#rowCount++;
      this.#pendingRows.add(row);
      this.#index.add(m2m, e1, e2, row);
    }
    this.#reactToChange(m2m, e1, e2);
  }

  /** Return any "old values" for a m2m collection that might need reactivity checks. */
  removedFor(m2m: ManyToManyLike, e1: Entity): readonly JoinColumnValue[] {
    // I.e. if we did `t1.books.remove(b1)` find all join rows that have
    // `tag_id=t1`, are marked for deletion, and then map them to the removed book.
    return this.#matchingOthers(m2m, e1, isRemovedRow);
  }

  addedFor(m2m: ManyToManyLike, e1: Entity): readonly JoinColumnValue[] {
    return this.#matchingOthers(m2m, e1, isAddedRow);
  }

  /** Returns whether `entity` has any added or removed join rows on `columnName`. */
  hasChangesFor(columnName: string, entity: Entity): boolean {
    // Every added or removed row stays in `#pendingRows` until `resetAfterFlushed` marks it `Completed`.
    if (this.#pendingRows.size === 0) return false;
    const map = this.#index.getRowMap(columnName, entity);
    if (!map) return false;
    // Scan the smaller collection. An entity with many rows (i.e. a popular tag) stays fast when
    // only a few rows changed. An entity with few rows stays fast during bulk edits.
    const rows = this.#pendingRows.size < map.size ? this.#pendingRows : map.values();
    for (const row of rows) {
      if (row.columns[columnName] === entity && (isAddedRow(row) || isRemovedRow(row))) return true;
    }
    return false;
  }

  /** Adds an existing join row to this table. */
  addPreloadedRow(m2m: ManyToManyLike, id: number | undefined, e1: Entity, e2: JoinColumnValue): void {
    const existing = this.#index.get(m2m, e1, e2);
    if (existing) {
      // Treat any existing WIP change as source-of-truth, so leave it alone
    } else {
      const row = {
        op: JoinRowOperation.Completed,
        id,
        persisted: true,
        columns: { [m2m.columnName]: e1, [m2m.otherColumnName]: e2 },
      } satisfies JoinRow;
      this.#rowCount++;
      this.#index.add(m2m, e1, e2, row);
    }
  }

  /**
   * Replace the stored members when importing a collection, keeping any edits in this EntityManager.
   *
   * I.e. if another writer removed red and we just added blue, importing their empty list
   * drops red but leaves our pending insert for blue.
   */
  importRows(m2m: ManyToManyWithEntity, source: ManyToManyWithEntity, mapEntity: (entity: Entity) => Entity): void {
    const { entity, columnName, otherColumnName } = m2m;
    const sourceRows = getEmInternalApi(source.entity.em).joinRows(source);

    // Map each member of the source collection to its join row ID or `undefined` if the row has no ID.
    // Check `incoming.has(other)` for membership because `incoming.get(other)` also returns `undefined`
    // when the source collection doesn't include that member.
    //
    // Use the complete map to remove stored rows that no longer match the source, then add missing rows.
    // addPreloadedRow skips existing rows, so importing a member can't undo a pending local delete.
    //
    // If the join table has no `id` column, `getOthers` sorts by the other entity's ID or the enum ID.
    // Otherwise, `getOthers` sorts by join row ID and puts rows without IDs (like pending inserts) last.
    // I.e. we already have the second mentor's join row with ID 2.
    // Without ID 1, the imported first mentor would sort after the second.
    const incoming = new Map<JoinColumnValue, number | undefined>();
    for (const row of sourceRows.#index.getOthers(columnName, source.entity)) {
      if (row.deleted) continue;
      const other = row.columns[otherColumnName];
      // Enum IDs are the same in both managers. Entities need their local counterparts.
      incoming.set(typeof other === "number" ? other : mapEntity(other), row.id);
    }

    for (const row of this.#index.getOthers(columnName, entity)) {
      // Leave local inserts and deletes alone, even if the imported list disagrees.
      if (row.op !== JoinRowOperation.Completed) continue;
      const other = row.columns[otherColumnName];
      // Another writer may have restored the same pair with a new join ID.
      // On tables without join IDs, the source can contain the pair again and both IDs will still be `undefined`.
      // If a reload marked our row deleted, remove it first or `addPreloadedRow` will skip the restored pair.
      if (!incoming.has(other) || row.id !== incoming.get(other) || row.deleted) {
        this.removePreloadedRow(m2m, entity, other);
      }
    }
    incoming.forEach((id, other) => this.addPreloadedRow(m2m, id, entity, other));
  }

  /**
   * Syncs `dbRows` from a join-table query into this cache and marks missing persisted links as deleted.
   *
   * `dbRows` holds only the links currently in the database, while `batchKeys` lists the queried collections.
   * `loadRows` needs both to reconcile empty results. When the query returns zero rows for an entity in
   * `batchKeys`, `loadRows` marks its persisted links deleted and leaves unqueried entities untouched. Each
   * batch key names an `entity` and its FK `columnName` because one batch can load both sides of the same
   * join table.
   *
   * `loadRows` checks only persisted links against `dbRows`. Pending additions stay in memory because they are
   * not in the database yet. Pending deletes stay deleted even when `dbRows` still returns the row.
   *
   * I.e. `b1` has persisted tag `t1` and pending tag `t2` in memory, and `b2` has persisted tag `t3`. Another
   * writer removes `t1` from `b1.tags`, and we reload `b1.tags` with
   * `batchKeys = [{ columnName: "book_id", entity: b1 }]` and `dbRows = []`. `loadRows` uses `batchKeys` to
   * mark the link from `b1` to `t1` deleted, keeps the pending link to `t2`, and leaves `b2`'s link to `t3` alone.
   */
  async loadRows(batchKeys: readonly { columnName: string; entity: Entity }[], dbRows: any[]): Promise<void> {
    const api = getEmInternalApi(this.#em);
    const { columnName: column1, otherColumnName: column2, meta: meta1, otherMeta: meta2, otherEnum } = this.m2m;

    const oneIds = new Array<DbId>(dbRows.length);
    const twoIds = otherEnum ? undefined : new Array<DbId>(dbRows.length);
    for (let i = 0; i < dbRows.length; i++) {
      const dbRow = dbRows[i];
      oneIds[i] = dbRow[column1] as DbId;
      if (twoIds) twoIds[i] = dbRow[column2] as DbId;
    }

    // Make sure we have entities in memory for all the joined-to tables. The enum side has no
    // entities to load; the entity sides do.
    await Promise.all([
      api.loadAllByDbId(meta1.cstr, oneIds),
      otherEnum ? Promise.resolve([]) : api.loadAllByDbId(meta2!.cstr, twoIds!),
    ]);

    // If we're doing an em.refresh or reload, we need to watch for rows that are no longer here.
    // For both entity and enum collections, only check persisted rows because pending additions
    // won't show up in the database until we flush.
    const existingRows = new Set<JoinRow>();
    for (let i = 0; i < batchKeys.length; i++) {
      const { columnName, entity } = batchKeys[i];
      const others = this.#index.getOthers(columnName, entity);
      for (let j = 0; j < others.length; j++) {
        const row = others[j];
        if (row.persisted) existingRows.add(row);
      }
    }

    for (let i = 0; i < dbRows.length; i++) {
      const dbRow = dbRows[i];
      const e1 = api.getEntityByDbId(meta1, oneIds[i])!;
      const e2 = otherEnum ? (dbRow[column2] as number) : api.getEntityByDbId(meta2!, twoIds![i])!;
      let row = this.#index.get(this.m2m, e1, e2);
      if (!row) {
        row = {
          op: JoinRowOperation.Completed,
          id: dbRow.id,
          persisted: true,
          columns: { [column1]: e1, [column2]: e2 },
          created_at: dbRow.created_at,
        };
        this.#rowCount++;
        this.#index.add(this.m2m, e1, e2, row);
      } else {
        // If a placeholder row was created while a ManyToManyCollection was unloaded, and we find it during
        // a subsequent load/query, update its id to be what is in the database and mark it persisted.
        row.id = dbRow.id;
        row.persisted = true;
        // If a previous reload marked this row deleted and another writer added it back,
        // clear the flag. Only do this for Completed rows because the query can still
        // return a row we've marked for deletion but haven't flushed yet.
        if (row.op === JoinRowOperation.Completed) row.deleted = false;
        // Mark this row as still valid
        existingRows.delete(row);
      }
    }

    // Mark all no-longer-there rows as deleted
    for (const row of existingRows) {
      if (!row.deleted) {
        // A missing preloaded row is already gone from the database. We owe no DELETE for it.
        row.deleted = true;
        row.op = JoinRowOperation.Completed;
        this.#pendingRows.delete(row);
        // If we add the same pair again, Joist must insert a new row.
        row.persisted = false;
        row.id = undefined;
      }
    }
  }

  /**
   * Returns `entity`'s non-deleted joined values in stable order; pass `persistedOnly` to skip unflushed adds.
   *
   * Returns `EMPTY_FROZEN` when empty, or a fresh exact-sized array otherwise.
   */
  getOthers(columnName: string, entity: Entity, persistedOnly = false): readonly JoinColumnValue[] {
    const others = this.#index.getOthers(columnName, entity);
    if (others.length === 0) return EMPTY_FROZEN;
    const otherColumn = columnName === this.m2m.columnName ? this.m2m.otherColumnName : this.m2m.columnName;
    // Count matching rows first so we allocate an exact-sized array without an intermediate `.filter()` copy.
    let count = 0;
    for (let i = 0; i < others.length; i++) {
      const o = others[i];
      if (!o.deleted && (!persistedOnly || o.persisted)) count++;
    }
    if (count === 0) return EMPTY_FROZEN;
    const result = new Array<JoinColumnValue>(count);
    let out = 0;
    for (let i = 0; i < others.length; i++) {
      const o = others[i];
      if (!o.deleted && (!persistedOnly || o.persisted)) result[out++] = o.columns[otherColumn];
    }
    return result;
  }

  /** Drops all in-memory rows where `entity` is on `columnName`, e.g. when it is being deleted. */
  removeAllFor(columnName: string, entity: Entity): void {
    this.#rowCount -= this.#index.removeAllFor(columnName, entity, this.#pendingRows);
  }

  /** Drops a single `(e1, e2)` row without queuing a flush, e.g. when mirroring another em's removal. */
  removePreloadedRow(m2m: ManyToManyLike, e1: Entity, e2: JoinColumnValue): void {
    const row = this.#index.get(m2m, e1, e2);
    if (row) {
      this.#rowCount--;
      this.#pendingRows.delete(row);
      this.#index.remove(row);
    }
  }

  /** Returns true when this table has at least one pending `INSERT` or `DELETE` waiting to flush. */
  get hasPendingTodo(): boolean {
    for (const r of this.#pendingRows) {
      if (needsWrite(r)) return true;
    }
    return false;
  }

  /** Scans our pending rows for newly-added/newly-deleted rows that need `INSERT`s/`DELETE`s. */
  toTodo(): JoinRowTodo | undefined {
    if (this.#pendingRows.size === 0) return undefined;
    const newRows: JoinRow[] = [];
    const deletedRows: JoinRow[] = [];
    for (const r of this.#pendingRows) {
      if (!needsWrite(r)) continue;
      (r.deleted ? deletedRows : newRows).push(r);
    }
    if (newRows.length === 0 && deletedRows.length === 0) {
      return undefined;
    }
    return {
      m2m: this.m2m,
      newRows,
      deletedRows,
      // The driver flushes pure (int, int) FK pairs; resolve them here so it never has to know
      // whether a column points at an entity (use its id) or an enum (its value is already the id).
      dbValue: (row, columnName) => this.#dbValue(row, columnName),
      isNew: (row, columnName) => isNewColumn(row.columns[columnName]),
    };
  }

  /** Marks pending and flushed join rows as `Completed` so `changes` stops reporting them after a flush. */
  resetAfterFlushed(): void {
    for (const row of this.#pendingRows) {
      row.op = JoinRowOperation.Completed;
    }
    this.#pendingRows.clear();
  }

  get hasChanges(): boolean {
    for (const { op } of this.#pendingRows) {
      if (op === JoinRowOperation.Pending || op === JoinRowOperation.Flushed) return true;
    }
    return false;
  }

  /** Returns matching joined values for `e1` without copying or sorting unchanged rows. */
  #matchingOthers(m2m: ManyToManyLike, e1: Entity, predicate: (row: JoinRow) => boolean): readonly JoinColumnValue[] {
    if (this.#pendingRows.size === 0) return EMPTY_FROZEN;
    const map = this.#index.getRowMap(m2m.columnName, e1);
    if (!map) return EMPTY_FROZEN;
    const { columnName, otherColumnName } = m2m;
    // Scan the smaller collection so we never copy or sort `e1`'s unchanged rows.
    const rows = this.#pendingRows.size < map.size ? this.#pendingRows : map.values();
    let matched: JoinRow[] | undefined;
    for (const row of rows) {
      if (row.columns[columnName] === e1 && predicate(row)) {
        (matched ??= []).push(row);
      }
    }
    if (!matched) return EMPTY_FROZEN;
    if (matched.length > 1) this.#index.sortRows(columnName, matched);
    return matched.map((r) => r.columns[otherColumnName]);
  }

  /** Returns the `DbId` for `row`'s `columnName`: an entity's `DbId`, or the enum's numeric ID. */
  #dbValue(row: JoinRow, columnName: string): number {
    const value = row.columns[columnName];
    if (typeof value === "number") return value;
    return getDbId(value)! as number;
  }

  /**
   * Invalidates caches & queues reactivity for a join-row change.
   *
   * The owning entity (`e1`) always reacts; the "other" side only reacts when it is an entity,
   * since enum other-sides have no `em`/reverse-field to keep in sync.
   */
  #reactToChange(m2m: WritableManyToMany, e1: Entity, e2: JoinColumnValue): void {
    const em = this.#em;
    const api = getEmInternalApi(e1.em);
    const { field } = m2m;
    api.cacheManager.invalidateField(field);
    this.#rm.queueDownstreamReactables(e1, field);
    if (getBaseAndSelfMetas(e1).some((meta) => meta.config.__data.touchOnChange.has(field.fieldName))) {
      em.touch(e1);
    }
    if (!m2m.otherEnum) {
      const other = e2 as Entity;
      const otherFieldName = m2m.otherFieldName!;
      const otherField = getMetadata(other).allFields[otherFieldName];
      api.cacheManager.invalidateField(otherField);
      this.#rm.queueDownstreamReactables(other, otherField);
      if (getBaseAndSelfMetas(other).some((meta) => meta.config.__data.touchOnChange.has(otherFieldName))) {
        em.touch(other);
      }
    }
  }
}

/**
 * A "psuedo-entity" for a join row.
 *
 * We treat this as a special entity, i.e. it has two "relations" to each entity for the current
 * row, an optional surrogate `id` primary key, and an optional `created_at` column.
 *
 * These rows are immutable, i.e. once created we don't change either FK, and instead make
 * collection changes only by inserting new rows and deleting old rows.
 *
 * This makes the column1+column2 combination a composite key. For id-less join tables, that
 * composite is the actual primary key and `id` is always undefined.
 */
export interface JoinRow {
  /**
   * Whether our relation has been processed or not.
   *
   * - `pending` means we've not flushed it to the Database
   * - `flushed` means we've flushed but `em.flush` hasn't fully completed yet, likely due to AsyncReactiveField calcs
   * - `completed` means Joist has no remaining database write for this row
   */
  op: JoinRowOperation;
  /** The surrogate key for id-ful join tables; always undefined for id-less tables. */
  id: number | undefined;
  /**
   * Whether this row exists (or is assumed to exist) in the database.
   *
   * This is orthogonal to `op` (the flush lifecycle) and is what distinguishes a pending insert
   * from a pending delete: a `pending` row that is `!persisted` is a pending INSERT (added in
   * memory, not yet in the db), while a `pending` row that is `persisted` is a pending DELETE
   * (in the db, marked `deleted`). `op` alone cannot tell these apart, because both inserts and
   * deletes walk the same `pending -> flushed -> completed` progression.
   *
   * We track this as its own flag rather than inferring it from `id` being set/unset, because
   * id-less join tables (whose PK is just the composite of the two FKs) never have an `id` — so
   * `id === undefined` would be ambiguous. `persisted` is the id-agnostic generalization of the
   * `id`-is-set check that id-ful tables historically relied on.
   *
   * It must survive add/remove/re-add sequences: e.g. loading a row (persisted), removing it
   * (pending delete), then re-adding it (`deleted` flipped back to false, `op` back to `pending`)
   * leaves a `pending && !deleted` row that looks identical to a fresh insert — but it is still in
   * the db, so a subsequent remove must issue a DELETE, which only `persisted` can tell us.
   */
  persisted: boolean;
  /** Maps each FK column to its value: an `Entity`, or (for `EnumCollection`s) an enum's numeric id. */
  columns: Record<string, JoinColumnValue>;
  created_at?: Date;
  deleted?: boolean;
}

/** An enum to track our insert/delete state progression. */
export enum JoinRowOperation {
  Pending = "pending",
  Flushed = "flushed",
  Completed = "completed",
}

/** Keeps a two-way in-memory index of join rows by both FK columns. */
class ManyToManyIndex {
  readonly #indexes: Record<string, Map<JoinColumnValue, Map<JoinColumnValue, JoinRow>>> = {};
  readonly #m2m: ManyToManyLike;

  constructor(m2m: ManyToManyLike) {
    this.#m2m = m2m;
    this.#indexes[m2m.columnName] = new Map();
    this.#indexes[m2m.otherColumnName] = new Map();
  }

  add(m2m: ManyToManyLike, e1: JoinColumnValue, e2: JoinColumnValue, value: JoinRow): void {
    // Store both e1+e2 => value and e2+e1 => value so we can do lookups from either side
    this.#doAdd(this.#indexes[m2m.columnName], e1, e2, value);
    this.#doAdd(this.#indexes[m2m.otherColumnName], e2, e1, value);
  }

  remove(value: JoinRow): void {
    const [[column1, e1], [column2, e2]] = Object.entries(value.columns);
    this.#doRemove(this.#indexes[column1], e1, e2);
    this.#doRemove(this.#indexes[column2], e2, e1);
  }

  /** Removes every row indexed under `(columnName, entity)` without copying or sorting them, returning the count removed. */
  removeAllFor(columnName: string, entity: JoinColumnValue, pendingRows: Set<JoinRow>): number {
    const byColumn = this.#indexes[columnName];
    const map = byColumn.get(entity);
    if (!map) return 0;
    const removed = map.size;
    const otherColumn = columnName === this.#m2m.columnName ? this.#m2m.otherColumnName : this.#m2m.columnName;
    const byOtherColumn = this.#indexes[otherColumn];
    map.forEach((row, other) => {
      pendingRows.delete(row);
      this.#doRemove(byOtherColumn, other, entity);
    });
    byColumn.delete(entity);
    return removed;
  }

  get(m2m: ManyToManyLike, e1: JoinColumnValue, e2: JoinColumnValue): JoinRow | undefined {
    return this.#indexes[m2m.columnName].get(e1)?.get(e2);
  }

  /** Returns the join-row map for `(columnName, entity)`, or `undefined` if `entity` has no entry (may be empty). */
  getRowMap(columnName: string, entity: JoinColumnValue): ReadonlyMap<JoinColumnValue, JoinRow> | undefined {
    return this.#indexes[columnName].get(entity);
  }

  /** Cheat and use the index to return "the other entities" for `entity`. */
  getOthers(columnName: string, entity: JoinColumnValue): readonly JoinRow[] {
    // It's empty m2m collection won't have any other entities, and so no index entries
    const map = this.#indexes[columnName].get(entity);
    if (!map || map.size === 0) return EMPTY_FROZEN;
    return this.sortRows(columnName, Array.from(map.values()));
  }

  /** Sorts `rows` in place in stable join-row-id (or target-id) order. */
  sortRows(columnName: string, rows: JoinRow[]): JoinRow[] {
    // Sort for a stable order regardless of how many batches contributed rows — the underlying
    // Map preserves insertion order, which depends on DataLoader timing and is non-deterministic
    // across processes. New rows (no key yet) sort last.
    if (this.#m2m.hasJoinTableId) {
      // Sort by join-row id.
      return rows.sort((a, b) => (a.id ?? Infinity) - (b.id ?? Infinity));
    }
    // Id-less tables have no surrogate id, so sort by the other side's id.
    const otherColumn = columnName === this.#m2m.columnName ? this.#m2m.otherColumnName : this.#m2m.columnName;
    if (this.#m2m.otherEnum && otherColumn === this.#m2m.otherColumnName) {
      // The other side is an enum, so its column value is already its numeric id.
      return rows.sort((a, b) => (a.columns[otherColumn] as number) - (b.columns[otherColumn] as number));
    }
    const key = (r: JoinRow) => {
      const other = r.columns[otherColumn] as Entity;
      return other.isNewEntity ? Infinity : (getDbId(other)! as number);
    };
    return rows.sort((a, b) => key(a) - key(b));
  }

  #doAdd(
    index: Map<JoinColumnValue, Map<JoinColumnValue, JoinRow>>,
    e1: JoinColumnValue,
    e2: JoinColumnValue,
    value: JoinRow,
  ): void {
    const map = index.get(e1) ?? new Map();
    if (map.size === 0) index.set(e1, map);
    map.set(e2, value);
  }

  #doRemove(
    index: Map<JoinColumnValue, Map<JoinColumnValue, JoinRow>>,
    e1: JoinColumnValue,
    e2: JoinColumnValue,
  ): void {
    index.get(e1)?.delete(e2);
  }
}

/** Returns whether `row` represents a removed join-table link that has not finished flushing. */
function isRemovedRow(row: JoinRow): boolean {
  // Exclude `Completed` rows. Deleted rows keep `deleted = true` after a flush or an external
  // delete on reload, so they would otherwise report as local changes.
  return row.deleted === true && row.op !== JoinRowOperation.Completed;
}

/** Returns whether `row` represents a newly added join-table link that has not finished flushing. */
function isAddedRow(row: JoinRow): boolean {
  // Pending rows require `!persisted` so removing and re-adding a persisted row does not count
  // as an add. Flushed inserts already have `persisted = true`, so `Flushed` matches any
  // non-deleted row until `resetAfterFlushed` marks it `Completed`.
  return (
    ((!row.persisted && row.op === JoinRowOperation.Pending) || row.op === JoinRowOperation.Flushed) &&
    row.deleted !== true
  );
}

/** Returns whether `row` needs an `INSERT` or `DELETE` on the next flush. */
function needsWrite(row: JoinRow): boolean {
  // Pending unpersisted, non-deleted rows need an `INSERT`; pending persisted, deleted rows need a `DELETE`.
  return row.op === JoinRowOperation.Pending && row.persisted === (row.deleted === true);
}
