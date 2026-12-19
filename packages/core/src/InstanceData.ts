import { type Entity } from "src/Entity.ts";
import { type EntityManager, getEmInternalApi } from "src/EntityManager.ts";
import { type EntityMetadata } from "src/EntityMetadata.ts";
import { type RowData, emptyRowData } from "src/RowData.ts";
import { hasAnyKey } from "src/utils.ts";

/** The `#orm` metadata field we track on each instance. */
export class InstanceData {
  /** The entity this instance data belongs to. */
  readonly entity: Entity;
  /** All entities must be associated to an `EntityManager` to handle lazy loading/etc. */
  readonly em: EntityManager;
  /** A pointer to our entity type's metadata. */
  readonly metadata: EntityMetadata;
  /** A bag for our lazy-initialized relations, allocated on first relation access. */
  relations: Record<any, any> | undefined = undefined;
  /** The as-loaded database row, i.e. our `rowIndex`-th row within our query's `RowData` result. */
  rowData: RowData = emptyRowData;
  /** Our row's index within `rowData`; see {@link RowData}. */
  rowIndex: number = 0;
  /** The domain-value of fields, lazily converted (if needed) on read from the database columns. */
  data: Record<string, any>;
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
  /** Number/untagged ID conversions are cached once; assigned entity IDs never change. */
  idCache: string | number | undefined = undefined;
  /** A bag to keep the original values, allocated on first mutation (most entities are never mutated). */
  #originalData: Record<any, any> | undefined = undefined;
  /** Reference values that were set during this unit of work, allocated on first m2o/poly change. */
  #referenceHistory: Record<string, any[]> | undefined = undefined;
  /** A bag to keep the flushed-to-database values, only for AsyncReactiveField reactivity. */
  flushedData: Record<any, any> | undefined;
  /**
   * Packs new/deleted operations, touch state, and pre-write hook state into one slot.
   *
   * - Bits 0-1 hold the new `Operation`, where 0 means the entity was loaded, i.e. not new.
   * - Bits 2-3 hold the deleted `Operation`, where 0 means the entity is not deleted:
   *   - `Pending` means we've been marked for deletion via `em.delete` but not issued a `DELETE`
   *   - `Flushed` means we've flushed a `DELETE` but `em.flush` hasn't fully completed yet, likely due to AsyncReactiveField calcs
   *   - `Complete` means we've been flushed and `em.flush` has completed
   * - Bits 4-6 hold `isTouched`, `beforeCreateRan`, and `flushHooksCurrent`.
   *
   * We read and write these bits inline, instead of through `get #new`/`get #deleted` private
   * accessors, because V8 doesn't inline private accessors, and `isDeletedEntity` is called
   * on every `book.author.get`.
   */
  #flags: number = 0;
  /** Assigned at creation and never changed or persisted. */
  clientId: string | undefined;
  /** The zero-based order this entity was registered with its EntityManager. */
  entityIndex: number = -1;

  /** Whether our entity should flush regardless of any other changes. */
  get isTouched(): boolean {
    return (this.#flags & 0b10000) !== 0;
  }

  set isTouched(value: boolean) {
    this.#flags = value ? this.#flags | 0b10000 : this.#flags & ~0b10000;
  }

  /** A validate-only flush can finish beforeCreate while the INSERT is still pending. */
  get beforeCreateRan(): boolean {
    return (this.#flags & 0b100000) !== 0;
  }

  markBeforeCreateRan(): void {
    this.#flags |= 0b100000;
  }

  /** Whether pre-write validation already ran this entity's update/flush hooks for its current changes. */
  get flushHooksCurrent(): boolean {
    return (this.#flags & 0b1000000) !== 0;
  }

  set flushHooksCurrent(value: boolean) {
    this.#flags = value ? this.#flags | 0b1000000 : this.#flags & ~0b1000000;
  }

  /** Creates the `#orm` field. */
  constructor(em: EntityManager, entity: Entity, metadata: EntityMetadata, isNew: boolean) {
    this.entity = entity;
    this.em = em;
    this.metadata = metadata;
    if (isNew) {
      // Inline setting the new bits to `Pending` because v8 doesn't inline private accessors
      this.#flags = (this.#flags & ~0b11) | Operation.Pending;
      this.data = {};
      this.flushedData = undefined;
      if (em) this.markMaybePending();
    } else {
      // Loaded entities leave the new bits as 0
      this.data = {};
      this.flushedData = undefined;
    }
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
    this.flushedData = {};
    // Inline moving the new & deleted bits from `Pending` to `Flushed` because v8 doesn't inline private accessors
    if ((this.#flags & 0b11) === Operation.Pending) {
      this.#flags = (this.#flags & ~0b11) | Operation.Flushed;
    }
    if (((this.#flags >> 2) & 0b11) === Operation.Pending) {
      this.#flags = (this.#flags & ~0b1100) | (Operation.Flushed << 2);
    }
  }

  resetAfterFlushed() {
    this.#originalData = undefined;
    this.#referenceHistory = undefined;
    this.flushedData = undefined;
    this.isTouched = false;
    this.flushHooksCurrent = false;
    // Inline moving the new & deleted bits from `Pending`/`Flushed` to `Complete` because v8 doesn't inline private accessors
    const newOp = this.#flags & 0b11;
    if (newOp === Operation.Pending || newOp === Operation.Flushed) {
      this.#flags = (this.#flags & ~0b11) | Operation.Complete;
    }
    const deletedOp = (this.#flags >> 2) & 0b11;
    if (deletedOp === Operation.Pending || deletedOp === Operation.Flushed) {
      this.#flags = (this.#flags & ~0b1100) | (Operation.Complete << 2);
    }
    this.unmarkMaybePending();
  }

  /** Our public-facing `isNewEntity`. */
  get isNewEntity(): boolean {
    // Inline reading the new bits because v8 doesn't inline private accessors
    const newOp = this.#flags & 0b11;
    // 0 means the entity was loaded, and `Complete` means it was new but has been flushed
    return newOp !== 0 && newOp !== Operation.Complete;
  }

  /** Our public-facing `isDeletedEntity`. */
  get isDeletedEntity(): boolean {
    // Inline reading the deleted bits because v8 doesn't inline private accessors
    return (this.#flags & 0b1100) !== 0;
  }

  /** The original values of mutated fields; a shared empty object until the entity is actually mutated. */
  get originalData(): Record<any, any> {
    return this.#originalData ?? emptyObject;
  }

  /** Our public-facing `isDirtyEntity`. */
  get isDirtyEntity(): boolean {
    return hasAnyKey(this.#originalData);
  }

  /** This is our internal "is pending flush", which is aware of RQF micro-flush loops. */
  get pendingOperation(): "insert" | "update" | "delete" | "none" | "created-then-deleted" {
    // Inline reading the new & deleted bits because v8 doesn't inline private accessors
    const newOp = this.#flags & 0b11;
    const deletedOp = (this.#flags >> 2) & 0b11;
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
    } else if (this.flushedData) {
      return hasAnyKey(this.flushedData) ? "update" : "none";
    } else {
      return this.isTouched || hasAnyKey(this.#originalData) ? "update" : "none";
    }
  }

  get changedFields(): string[] {
    return Object.keys(this.changedData);
  }

  /** The changed-fields bag (flushedData during RQF loops, else originalData) without allocating a keys array. */
  get changedData(): Record<any, any> {
    return this.flushedData ?? this.#originalData ?? emptyObject;
  }

  /** Called when an `em.load` tries to find the entity and it's just gone from the db. */
  markDeletedBecauseNotFound(): void {
    // Inline setting the deleted bits to `Complete` because v8 doesn't inline private accessors
    this.#flags = (this.#flags & ~0b1100) | (Operation.Complete << 2);
    getEmInternalApi(this.em).isLoadedCache.resetNaive();
  }

  /** Called by `em.delete`, returns true if this is new information. */
  markDeleted(): boolean {
    // Inline checking the deleted bits are unset because v8 doesn't inline private accessors
    if ((this.#flags & 0b1100) === 0) {
      // Let any OneToManyCollection/ReactiveField/ReactiveReference.get caches know that they should recalc
      // (i.e. their filterDeleted logic) by asserting the `deleteBook.author` field is changing.
      const api = getEmInternalApi(this.em);
      for (const field of Object.values(this.metadata.allFields)) {
        // We only do reference/collection fields and skip the primitives, b/c we assume something like
        // `{ books: "title" }` doesn't need `resetIsLoaded(..., "title")` b/c the same hint will also
        // be watching "did books change", and so get reset that way.
        if (field.kind === "m2o" || field.kind === "poly" || field.kind === "m2m" || field.kind === "m2mEnum") {
          api.isLoadedCache.resetIsLoaded(this.entity, field.fieldName);
        } else if (field.kind === "primitive" || field.kind === "enum" || field.kind === "primaryKey") {
          // Any reactable watching these fields will also be watching reference/collection
        } else if (field.kind === "o2m" || field.kind === "o2o") {
          // Any reactable watching these actually gets triggered by the primary m2o/poly side changing
        } else if (field.kind === "lo2m") {
          // Doesn't support reactivity
        } else {
          throw new Error(`Unhandled field kind ${field}`);
        }
      }
      // Inline setting the deleted bits to `Pending` because v8 doesn't inline private accessors
      this.#flags = (this.#flags & ~0b1100) | (Operation.Pending << 2);
      // If this entity has only scalar fields, the loop never calls resetIsLoaded.
      // Clear cached collections anyway so their next .get excludes the deleted entity.
      api.isLoadedCache.resetNaive();
      this.markMaybePending();
      return true;
    }
    return false;
  }

  fixupCreatedThenDeleted(): void {
    // Ideally we could do this via `resetAfterFlushed`?
    // Inline setting the deleted bits to `Complete` because v8 doesn't inline private accessors
    this.#flags = (this.#flags & ~0b1100) | (Operation.Complete << 2);
    this.unmarkMaybePending();
  }

  /** Marks this entity as needing a flush even if no fields changed. */
  markTouched(): void {
    this.isTouched = true;
    this.flushHooksCurrent = false;
    this.markMaybePending();
  }

  /** Marks a field as dirty with its pre-mutation value. */
  markFieldDirty(fieldName: string, value: any): void {
    (this.#originalData ??= {})[fieldName] = value;
    this.markMaybePending();
  }

  /** Marks a reverted field as clean again. */
  markFieldClean(fieldName: string): void {
    if (this.#originalData) delete this.#originalData[fieldName];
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
    const values = ((this.#referenceHistory ??= {})[fieldName] ??= []);
    if (!values.includes(value)) values.push(value);
  }

  /** Returns reference values that may need to be reverse-walked later. */
  getReferenceHistory(fieldName: string): readonly any[] {
    return this.#referenceHistory?.[fieldName] ?? emptyArray;
  }

  get isDeletedAndFlushed(): boolean {
    // Inline reading the deleted bits because v8 doesn't inline private accessors
    return (this.#flags & 0b1100) === Operation.Complete << 2;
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
    // Inline reading the new bits because v8 doesn't inline private accessors.
    // After a flush, they will be left as `Complete`, so any non-zero value means new or was new.
    return (this.#flags & 0b11) !== 0;
  }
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
