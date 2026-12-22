import { type Entity } from "src/Entity.ts";
import { type EntityManager, getEmInternalApi } from "src/EntityManager.ts";
import type { EntityMetadata, Field } from "src/EntityMetadata.ts";
import { type RowData, emptyRowData } from "src/RowData.ts";
import { hasAnyKey } from "src/utils.ts";

/**
 * The key of each entity's `InstanceData`.
 *
 * The entity's other internal fields have plain `__` names, but an `InstanceData` points at the
 * EntityManager and the metadata, and using a symbol key hides them from `Object.keys(entity)`,
 * `for...in`, and `structuredClone`, i.e. from code that copies or logs an entity key by key.
 *
 * Jest's `toEqual` still walks symbol keys, and from an `InstanceData` it reaches the whole
 * EntityManager. Tests must install `areEntitiesEqual`, so that `toEqual` compares entities by
 * identity instead.
 */
export const instanceDataKey: unique symbol = Symbol("instanceData");

/**
 * The ORM's state that lives directly on each entity; see `InstanceData` for why each field is here.
 *
 * `BaseEntity` declares the same fields as `protected`, for generated getters. The ORM's own code
 * reads them through this type; see `stateOf`.
 */
export interface EntityState extends Record<ReadWordName, number> {
  /** The domain-value of fields, lazily converted (if needed) on read from the database columns. */
  readonly __values: Record<string, any>;
  /** A bag for our lazy-initialized relations, allocated on first relation access. */
  __relations: Record<any, any> | undefined;
  /**
   * Packs new/deleted operations, touch state, and pre-write hook state into one slot.
   *
   * - Bits 0-1 hold the new `Operation`, where 0 means the entity was loaded, i.e. not new.
   * - Bits 2-3 hold the deleted `Operation`, where 0 means the entity is not deleted:
   *   - `Pending` means we've been marked for deletion via `em.delete` but not issued a `DELETE`
   *   - `Flushed` means we've flushed a `DELETE` but `em.flush` hasn't fully completed yet, likely due
   *     to AsyncReactiveField calcs
   *   - `Complete` means we've been flushed and `em.flush` has completed
   * - Bits 4-6 hold `isTouched`, `beforeCreateRan`, and `flushHooksCurrent`.
   *
   * `InstanceData` reads and writes these bits with masks, i.e. `0b11` for the new bits and `0b1100`
   * for the deleted bits.
   */
  __flags: number;
  readonly [instanceDataKey]: InstanceData;
  /**
   * Caches the entity's number/untagged id, so the `id` getter converts the tagged id only once.
   *
   * An assigned id never changes, so the cache never goes stale.
   *
   * Only entity types without tagged ids have this field.
   */
  __untaggedId?: string | number | undefined;
}

/** Returns whether `fieldName` is one of the `EntityState` fields, i.e. `__values` or `__readFields1`. */
export function isEntityStateField(fieldName: string): boolean {
  return entityStateFields.has(fieldName) || fieldName.startsWith("__readFields");
}

/** Returns `entity` typed as the ORM state that lives on it. */
export function stateOf(entity: Entity): EntityState {
  return entity as unknown as EntityState;
}

export type ReadWordName = "__readFields" | `__readFields${number}`;

/**
 * Returns the name of an entity's `word`-th first-read word, i.e. `__readFields` and then `__readFields1`.
 *
 * Generated getters use these names as literals. The `BaseEntity` constructor and the functions
 * in `fields.ts` build them at runtime.
 */
export function readWordName(word: number): ReadWordName {
  return word === 0 ? "__readFields" : `__readFields${word}`;
}

/**
 * Returns whether `entity` is deleted, the same as `entity.isDeletedEntity`.
 *
 * ORM code that runs for every read, i.e. `book.author.get`, should call this instead of the getter,
 * because that code checks entities of every type, and V8 can't specialize a read for that many
 * types. A plain field read is then several times faster than a call to the getter.
 */
export function isDeleted(entity: Entity): boolean {
  // `0b1100` masks the deleted bits; see `EntityState.__flags`
  return (stateOf(entity).__flags & 0b1100) !== 0;
}

/**
 * Holds the internal state that is the same for every entity type, i.e. the EntityManager and the
 * database row.
 *
 * In effect this is the fields of our base class. They live in a separate object because V8 optimizes
 * them better there; see 2.
 *
 * An entity's state lives in three places:
 *
 * 1. On the entity itself (see `EntityState`), when the state is specific to the entity's type: the
 *    values of its fields in `__values`, its relations in `__relations`, and one bit per field in the
 *    `__readFields` words. Code that is also specific to that type reads them, i.e. the generated
 *    `book.title` getter, so V8 specializes those reads.
 *
 *    Being on the entity also keeps these reads in one place in memory. A traversal of many entities
 *    spends most of its time waiting on memory, so a repeat read of `book.title` or `book.author.get`
 *    should stay within the entity's first cache line and never visit this object.
 *
 *    Fields that only some entity types have are also there, i.e. `__untaggedId` on types without
 *    tagged ids.
 *
 * 2. In this `InstanceData`, when the state is the same for every entity type and only the ORM's
 *    shared code reads it, i.e. during cold reads, hydration, and `em.flush`. That code
 *    handles entities of every type, and V8 can't specialize a field read for that many types, so
 *    each read from an entity is slow there. Every `InstanceData` has the same fields, so these reads
 *    are fast after one hop from the entity.
 *
 *    Keep this class to one shape: assign every field in the constructor, for every entity type.
 *
 * 3. In the lazily-allocated `WriteState`, when only a new, mutated, or flushing entity uses the
 *    state. We very commonly load many entities to read and never mutate them, and those entities
 *    never allocate a `WriteState`.
 *
 * When adding a field, ask these questions in order:
 *
 * - Is it specific to the entity's type, or does a read that does no loading use it? Put it on the entity.
 * - Does only a new, mutated, or flushing entity use it? Put it in `WriteState`.
 * - Otherwise, put it here.
 *
 * The one exception is `__flags`. It is the same for every entity type, but `book.author.get` checks
 * its deleted bits on every read, so it is on the entity. The new, touched, and hook bits share its
 * slot, because a second number here would cost every entity 8 bytes.
 */
export class InstanceData {
  /** The entity this instance data belongs to. */
  readonly entity: Entity;
  /** All entities must be associated to an `EntityManager` to handle lazy loading/etc. */
  readonly em: EntityManager;
  /** A pointer to our entity type's metadata. */
  readonly metadata: EntityMetadata;
  /** The as-loaded database row, i.e. our `rowIndex`-th row within our query's `RowData` result. */
  rowData: RowData = emptyRowData;
  /** Our row's index within `rowData`; see {@link RowData}. */
  rowIndex: number = 0;
  /**
   * The entity's `__values` bag; see `EntityState.__values`.
   *
   * We keep our own pointer so that `getField` and `setField` reach it without another read from the entity.
   */
  readonly data: Record<string, any>;
  /**
   * The fields a trusted caller has read, as one bit per field read index.
   *
   * Only visibility-aware EMs set these. They are kept apart from the entity's `__readFields` words,
   * which any caller's generated getter trusts, so an approval given to trusted code never lets an
   * untrusted caller skip its read hooks.
   */
  trustedReadFields: number = 0;
  /** The bits for field read indexes 32 and above; allocated only when such a field is read. */
  trustedReadFieldsExtra: number[] | undefined = undefined;
  /**
   * The fields whose read hooks are running, as one bit per field read index.
   *
   * Reentrancy is transient, independent of whether a read may be cached. These are bits rather than a
   * Set of names because visibility-aware EMs update them on every untrusted field read.
   */
  activeReadFields: number = 0;
  /** The bits for field read indexes 32 and above; allocated only when such a field is read. */
  activeReadFieldsExtra: number[] | undefined = undefined;
  /** The state of an entity that is new, mutated, or flushing; allocated on the first such change. */
  #writes: WriteState | undefined = undefined;
  /** The zero-based order this entity was registered with its EntityManager. */
  entityIndex: number = -1;

  /** Whether our entity should flush regardless of any other changes. */
  get isTouched(): boolean {
    return (stateOf(this.entity).__flags & 0b10000) !== 0;
  }

  set isTouched(value: boolean) {
    stateOf(this.entity).__flags = value
      ? stateOf(this.entity).__flags | 0b10000
      : stateOf(this.entity).__flags & ~0b10000;
  }

  /** A validate-only flush can finish beforeCreate while the INSERT is still pending. */
  get beforeCreateRan(): boolean {
    return (stateOf(this.entity).__flags & 0b100000) !== 0;
  }

  markBeforeCreateRan(): void {
    stateOf(this.entity).__flags |= 0b100000;
  }

  /** Whether pre-write validation already ran this entity's update/flush hooks for its current changes. */
  get flushHooksCurrent(): boolean {
    return (stateOf(this.entity).__flags & 0b1000000) !== 0;
  }

  set flushHooksCurrent(value: boolean) {
    stateOf(this.entity).__flags = value
      ? stateOf(this.entity).__flags | 0b1000000
      : stateOf(this.entity).__flags & ~0b1000000;
  }

  /** Creates the `InstanceData` for `entity`, whose `__values` bag is `data`. */
  constructor(em: EntityManager, entity: Entity, metadata: EntityMetadata, data: Record<string, any>, isNew: boolean) {
    this.entity = entity;
    this.em = em;
    this.metadata = metadata;
    this.data = data;
    if (isNew) {
      // The `BaseEntity` constructor already set `__flags` to 0, so we assign the new bits without
      // masking. Loaded entities keep the new bits as 0.
      stateOf(entity).__flags = Operation.Pending;
      if (em) this.markMaybePending();
    }
  }

  /** See `WriteState.flushedData`. */
  get flushedData(): Record<any, any> | undefined {
    return this.#writes?.flushedData;
  }

  /** See `WriteState.clientId`. */
  get clientId(): string | undefined {
    return this.#writes?.clientId;
  }

  set clientId(value: string | undefined) {
    (this.#writes ??= new WriteState()).clientId = value;
  }

  /**
   * Returns the as-loaded value of `columnName`, i.e. `getColumn("rank")`.
   *
   * This saves callers from knowing that `rowData`/`rowIndex` are a pair, but note it is
   * a snapshot of the query that loaded us, and specifically:
   *
   * - The value is driver-level, i.e. numeric enum ids, untagged foreign keys, and temporals
   *   as strings; use `getField` if you want the domain value, and
   * - The value is not updated by `em.flush`, so after a flush it is the pre-flush value, and
   * - New entities have no row, so every column is `undefined`.
   */
  getColumn(columnName: string): any {
    return this.rowData.get(this.rowIndex, columnName);
  }

  /** If `em.flush` has detected a dirty RQF, reset our internal dirty state, w/o reseting our external-dirty state. */
  resetForRqfLoop() {
    (this.#writes ??= new WriteState()).flushedData = {};
    // Move the new & deleted bits from `Pending` to `Flushed`
    if ((stateOf(this.entity).__flags & 0b11) === Operation.Pending) {
      stateOf(this.entity).__flags = (stateOf(this.entity).__flags & ~0b11) | Operation.Flushed;
    }
    if (((stateOf(this.entity).__flags >> 2) & 0b11) === Operation.Pending) {
      stateOf(this.entity).__flags = (stateOf(this.entity).__flags & ~0b1100) | (Operation.Flushed << 2);
    }
  }

  resetAfterFlushed() {
    if (this.#writes !== undefined) {
      this.#writes.originalData = undefined;
      this.#writes.dirtyFields = 0;
      this.#writes.dirtyFieldsExtra = 0n;
      this.#writes.referenceHistory = undefined;
      this.#writes.flushedData = undefined;
    }
    this.isTouched = false;
    this.flushHooksCurrent = false;
    // Move the new & deleted bits from `Pending`/`Flushed` to `Complete`
    const newOp = stateOf(this.entity).__flags & 0b11;
    if (newOp === Operation.Pending || newOp === Operation.Flushed) {
      stateOf(this.entity).__flags = (stateOf(this.entity).__flags & ~0b11) | Operation.Complete;
    }
    const deletedOp = (stateOf(this.entity).__flags >> 2) & 0b11;
    if (deletedOp === Operation.Pending || deletedOp === Operation.Flushed) {
      stateOf(this.entity).__flags = (stateOf(this.entity).__flags & ~0b1100) | (Operation.Complete << 2);
    }
    this.unmarkMaybePending();
  }

  /** Our public-facing `isNewEntity`. */
  get isNewEntity(): boolean {
    const newOp = stateOf(this.entity).__flags & 0b11;
    // 0 means the entity was loaded, and `Complete` means it was new but has been flushed
    return newOp !== 0 && newOp !== Operation.Complete;
  }

  /** The original values of mutated fields; a shared empty object until the entity is actually mutated. */
  get originalData(): Record<any, any> {
    return this.#writes?.originalData ?? emptyObject;
  }

  /** Our public-facing `isDirtyEntity`. */
  get isDirtyEntity(): boolean {
    const writes = this.#writes;
    return writes !== undefined && (writes.dirtyFields !== 0 || writes.dirtyFieldsExtra !== 0n);
  }

  /** Does this stored field have an original value, even if that value is undefined? */
  isFieldDirty(index: number): boolean {
    const writes = this.#writes;
    if (!writes) return false;
    if (index < 32) return (writes.dirtyFields & (1 << index)) !== 0;
    return (writes.dirtyFieldsExtra & extraDirtyBit(index)) !== 0n;
  }

  /** This is our internal "is pending flush", which is aware of RQF micro-flush loops. */
  get pendingOperation(): "insert" | "update" | "delete" | "none" | "created-then-deleted" {
    const newOp = stateOf(this.entity).__flags & 0b11;
    const deletedOp = (stateOf(this.entity).__flags >> 2) & 0b11;
    if (deletedOp !== 0) {
      // Mark entities that were created and them immediately `em.delete`-d; granted this is
      // probably rare, but we shouldn't run hooks or have the driver try and delete these.
      // Note that we return them, instead of skipping entirely, so that fixupCreatedThenDeleted
      // can later be called.
      return deletedOp === Operation.Pending && newOp === Operation.Pending
        ? "created-then-deleted"
        : deletedOp === Operation.Pending
          ? "delete"
          : "none";
    } else if (newOp === Operation.Pending) {
      // Per ^, if `newOp === Flushed`, we fall through to check if micro-flush UPDATEs are required
      return "insert";
    } else if (this.#writes?.flushedData) {
      // A micro-flush only needs changes since the last SQL write. The dirty bits cover the whole flush.
      return hasAnyKey(this.#writes.flushedData) ? "update" : "none";
    } else {
      return this.isTouched || this.isDirtyEntity ? "update" : "none";
    }
  }

  get changedFields(): string[] {
    return Object.keys(this.changedData);
  }

  /** The changed-fields bag (flushedData during RQF loops, else originalData) without allocating a keys array. */
  get changedData(): Record<any, any> {
    return this.#writes?.flushedData ?? this.#writes?.originalData ?? emptyObject;
  }

  /** Called when an `em.load` tries to find the entity and it's just gone from the db. */
  markDeletedBecauseNotFound(): void {
    // Set the deleted bits to `Complete`
    stateOf(this.entity).__flags = (stateOf(this.entity).__flags & ~0b1100) | (Operation.Complete << 2);
    getEmInternalApi(this.em).isLoadedCache.resetOnDelete(this.metadata);
  }

  /** Called by `em.delete`, returns true if this is new information. */
  markDeleted(): boolean {
    if ((stateOf(this.entity).__flags & 0b1100) === 0) {
      // Set the deleted bits to `Pending`
      stateOf(this.entity).__flags = (stateOf(this.entity).__flags & ~0b1100) | (Operation.Pending << 2);
      getEmInternalApi(this.em).isLoadedCache.resetOnDelete(this.metadata);
      this.markMaybePending();
      return true;
    }
    return false;
  }

  fixupCreatedThenDeleted(): void {
    // Ideally we could do this via `resetAfterFlushed`?
    // Set the deleted bits to `Complete`
    stateOf(this.entity).__flags = (stateOf(this.entity).__flags & ~0b1100) | (Operation.Complete << 2);
    this.unmarkMaybePending();
  }

  /** Marks this entity as needing a flush even if no fields changed. */
  markTouched(): void {
    this.isTouched = true;
    this.flushHooksCurrent = false;
    this.markMaybePending();
  }

  /** Marks a field as dirty with its pre-mutation value. */
  markFieldDirty(field: Field, value: any): void {
    const writes = (this.#writes ??= new WriteState());
    (writes.originalData ??= {})[field.fieldName] = value;
    const index = field.readIndex!;
    if (index < 32) writes.dirtyFields |= 1 << index;
    else writes.dirtyFieldsExtra |= extraDirtyBit(index);
    this.markMaybePending();
  }

  /** Marks a reverted field as clean again. */
  markFieldClean(field: Field): void {
    if (this.#writes?.originalData) {
      delete this.#writes.originalData[field.fieldName];
      const index = field.readIndex!;
      if (index < 32) this.#writes.dirtyFields &= ~(1 << index);
      else this.#writes.dirtyFieldsExtra &= ~extraDirtyBit(index);
    }
    this.markMaybePending();
  }

  /** Marks this entity as a possible flush candidate. */
  markMaybePending(): void {
    getEmInternalApi(this.em).markMaybePending(this.entity);
  }

  /** Removes this entity from the possible flush candidate set. */
  private unmarkMaybePending(): void {
    getEmInternalApi(this.em).unmarkMaybePending(this.entity);
  }

  /** Remembers a reference value that may need to be reverse-walked later. */
  rememberReferenceValue(fieldName: string, value: any): void {
    if (value === undefined) return;
    const values = (((this.#writes ??= new WriteState()).referenceHistory ??= {})[fieldName] ??= []);
    if (!values.includes(value)) values.push(value);
  }

  /** Returns reference values that may need to be reverse-walked later. */
  getReferenceHistory(fieldName: string): readonly any[] {
    return this.#writes?.referenceHistory?.[fieldName] ?? emptyArray;
  }

  get isDeletedAndFlushed(): boolean {
    return (stateOf(this.entity).__flags & 0b1100) === Operation.Complete << 2;
  }

  /**
   * Returns true if the entity is new or was new in this EM.
   *
   * This is primarily used for lazy-initializing relations, i.e. if:
   *
   * - A new `Author` is created
   * - We `em.flush` the author to the database
   * - Then `a1.books` is accessed for the first time
   *
   * We can have a high-confidence that `a1` has no books, because we just
   * created it, so we can set the OneToManyCollection to loaded.
   */
  get isOrWasNew(): boolean {
    // After a flush, the new bits will be left as `Complete`, so any non-zero value means new or was new.
    return (stateOf(this.entity).__flags & 0b11) !== 0;
  }
}

/** The state that only new, mutated, or flushing entities use; see `InstanceData` for why it is separate. */
class WriteState {
  /** Tracks which fields at indexes 0–31 have an entry in originalData. */
  dirtyFields = 0;
  /** Tracks indexes 32 and above without growing an array just to mark one field like updatedAt. */
  dirtyFieldsExtra = 0n;
  /** A bag to keep the original values, allocated on first mutation (most entities are never mutated). */
  originalData: Record<any, any> | undefined = undefined;
  /** Reference values that were set during this unit of work, allocated on first m2o/poly change. */
  referenceHistory: Record<string, any[]> | undefined = undefined;
  /** A bag to keep the flushed-to-database values, only for AsyncReactiveField reactivity. */
  flushedData: Record<any, any> | undefined = undefined;
  /**
   * `em.create` assigns each new entity a client id, and `em.fork` copies it to that entity's copy.
   *
   * A client id never changes, and Joist never writes it to the database, so entities loaded from the
   * database have none.
   */
  clientId: string | undefined = undefined;
}

/** Returns the dirty mask for a field at index 32 or higher. */
function extraDirtyBit(index: number): bigint {
  // JavaScript number shifts wrap after 32 bits. Start the bigint at index 32 to avoid collisions.
  // I.e. Author.ssn at index 33 uses bit 1 here, while Author.age uses bit 1 in dirtyFields.
  return 1n << BigInt(index - 32);
}

/** An enum to track our insert/delete state progression. */
enum Operation {
  Pending = 1,
  Flushed = 2,
  Complete = 3,
}

/** A shared frozen bag for un-mutated entities; strict mode makes accidental writes throw. */
const emptyObject: Record<any, any> = Object.freeze({});

/** A shared frozen array for fields with no remembered reference values. */
const emptyArray: readonly any[] = Object.freeze([]);

/** The `EntityState` fields with fixed names; `isEntityStateField` matches the numbered read words by prefix. */
const entityStateFields = new Set(["__values", "__relations", "__flags", "__untaggedId"]);
