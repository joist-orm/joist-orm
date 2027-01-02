import { getInstanceData } from "src/BaseEntity.ts";
import { type Entity } from "src/Entity.ts";
import { type EntityManagerInternalApi } from "src/EntityManager.ts";
import { type ManyToManyField, type OneToManyField, type OneToOneField } from "src/EntityMetadata.ts";
import { stateOf } from "src/InstanceData.ts";
import { filterDeleted } from "src/relations/Reference.ts";
import { unloaded } from "src/relations/ReferenceSymbols.ts";
import { EMPTY_FROZEN, fail } from "src/utils.ts";

/** One entity's loaded relation targets (a 1-element array for `o2o`, or `EMPTY_FROZEN` when empty). */
export type LoadedRelationEntities = readonly Entity[];

/** The relation field kinds whose loaded results live in `EntityRelationStore`. */
export type StoredRelationField = OneToManyField | OneToOneField | ManyToManyField;

/**
 * Stores per-entity relation results by `(rootTypeIndex, relationStoreIndex, indexInType)`.
 *
 * Each root type keeps an array indexed by `field.relationStoreIndex` (avoiding string-keyed `Map` lookups),
 * with one inner array per relation field. Each inner array stores entries at `InstanceData.indexInType`
 * (`0, 1, 2, ...` per type), so batch loads pack entries contiguously and `take` never resizes a per-entity map.
 *
 * I.e. for 1,000 loaded `Author`s (`indexInType` `0..999`), the `Author.books` array stores:
 * - Author `0` with `[b1, b2]`: `values[0] = [b1, b2]`.
 * - Author `1` with no books: `values[1] = EMPTY_FROZEN`.
 * - Author `2` with `books` unloaded: `values[2]` is `undefined`.
 */
export class EntityRelationStore {
  readonly #api: EntityManagerInternalApi;
  /**
   * Stores `[rootTypeIndex][relationStoreIndex][indexInType]`, i.e. `[Author][booksIdx][0] = [b1, b2]`.
   * Joist allocates this array when it first stores a loaded relation.
   */
  #byType: Array<Array<Array<LoadedRelationEntities | undefined> | undefined> | undefined> | undefined = undefined;

  constructor(api: EntityManagerInternalApi) {
    this.#api = api;
  }

  /**
   * Returns the stored children for an uninstantiated `entity[field.fieldName]`, `EMPTY_FROZEN` for an `isOrWasNew`
   * entity with no stored entry (adding a child always materializes `__relations`), or `undefined` when not loaded.
   */
  get<U extends Entity = Entity>(entity: Entity, field: StoredRelationField): readonly U[] | undefined {
    const data = getInstanceData(entity);
    const idx = data.indexInType;
    if (idx >= 0 && this.#byType !== undefined) {
      const values = this.#byType[data.metadata.rootTypeIndex!]?.[field.relationStoreIndex!];
      if (values !== undefined && idx < values.length && values[idx] !== undefined) {
        return values[idx] as readonly U[];
      }
    }
    return data.isOrWasNew ? (EMPTY_FROZEN as readonly U[]) : undefined;
  }

  /** Returns whether `entity[field.fieldName]` is loaded, either on its wrapper or in this store. */
  isLoaded(entity: Entity, field: StoredRelationField): boolean {
    const existing = stateOf(entity).__relations?.[field.fieldName];
    return existing !== undefined ? existing.isLoaded : this.get(entity, field) !== undefined;
  }

  /**
   * Returns the loaded collection members for `entity[field.fieldName]` from its wrapper (`loadedMembers`) or this
   * store without sorting, filtering deleted rows, or freezing a `.get` view. Returns `undefined` when unloaded.
   */
  getMembers<U extends Entity = Entity>(
    entity: Entity,
    field: StoredRelationField,
  ): readonly U[] | ReadonlySet<U> | undefined {
    const existing = stateOf(entity).__relations?.[field.fieldName];
    if (existing !== undefined) {
      return existing.loadedMembers as readonly U[] | ReadonlySet<U> | undefined;
    }
    return this.get<U>(entity, field);
  }

  /** Returns the loaded collection members for `entity[field.fieldName]` (see `getMembers`), or throws when unloaded. */
  getMembersOrFail<U extends Entity = Entity>(
    entity: Entity,
    field: StoredRelationField,
  ): readonly U[] | ReadonlySet<U> {
    return this.getMembers<U>(entity, field) ?? fail(`${entity}.${field.fieldName} was not loaded`);
  }

  /**
   * Returns the loaded `o2o` target for `entity[field.fieldName]`, or `unloaded` when unloaded.
   * When `includeDeleted` is false, hides hard-deleted targets (matching `OneToOneReference.get`).
   */
  getOne<U extends Entity = Entity>(
    entity: Entity,
    field: OneToOneField,
    includeDeleted: boolean,
  ): U | undefined | typeof unloaded {
    const existing = stateOf(entity).__relations?.[field.fieldName];
    if (existing !== undefined) {
      if (!existing.isLoaded) return unloaded;
      return (includeDeleted ? existing.getWithDeleted : existing.get) as U | undefined;
    }
    const loaded = this.get<U>(entity, field);
    if (loaded === undefined) return unloaded;
    return filterDeleted(loaded[0], includeDeleted);
  }

  /** Returns the loaded `o2o` target (including deleted entities) for `entity[field.fieldName]`, or throws when unloaded. */
  getOneOrFail<U extends Entity = Entity>(entity: Entity, field: OneToOneField): U | undefined {
    const value = this.getOne<U>(entity, field, true);
    if (value === unloaded) fail(`${entity}.${field.fieldName} was not loaded`);
    return value;
  }

  /**
   * Removes and returns the stored children for `entity[field.fieldName]`, or returns `undefined` when not loaded.
   * New relation wrappers call this to adopt previously loaded children.
   */
  take<U extends Entity = Entity>(entity: Entity, field: StoredRelationField): readonly U[] | undefined {
    if (this.#byType === undefined) return undefined;
    const data = getInstanceData(entity);
    const idx = data.indexInType;
    if (idx < 0) return undefined;
    const values = this.#byType[data.metadata.rootTypeIndex!]?.[field.relationStoreIndex!];
    if (values === undefined || idx >= values.length) return undefined;
    const value = values[idx] as readonly U[] | undefined;
    if (value !== undefined) {
      values[idx] = undefined;
    }
    return value;
  }

  /**
   * Stores `children` at `relationIndex` for `entity`.
   *
   * `em.fork` calls this to copy uninstantiated relations without looking up field metadata.
   * Do not mutate `children` afterwards because the wrapper keeps the same array.
   */
  setByIndex(entity: Entity, relationIndex: number, children: LoadedRelationEntities): void {
    const data = getInstanceData(entity);
    const idx = data.indexInType;
    if (idx < 0) fail(`Cannot store relation ${relationIndex} for unregistered entity ${entity}`);
    const values = this.getOrCreateValues(data.metadata.rootTypeIndex!, relationIndex);
    values[idx] = children.length === 0 ? EMPTY_FROZEN : children;
  }

  /** Starts a batch delivery for `field` that updates `CacheManager` once when `finish()` runs. */
  startDelivery(field: StoredRelationField): RelationDeliveryBatch {
    return new RelationDeliveryBatch(this, this.#api, field);
  }

  /**
   * Calls `fn` for each uninstantiated relation stored for `entity`.
   *
   * Used only by `em.fork` to copy uninstantiated loaded relations into a forked EM without allocating wrappers.
   * I.e. if `em` populated `a1`'s `books` (`[b1, b2]`) and `comments` (`[]`) without accessing either getter,
   * `forEachForEntity(a1, fn)` calls `fn(booksIdx, [b1, b2])` and `fn(commentsIdx, EMPTY_FROZEN)`.
   */
  forEachForEntity(entity: Entity, fn: (relationIndex: number, children: LoadedRelationEntities) => void): void {
    if (this.#byType === undefined) return;
    const data = getInstanceData(entity);
    const idx = data.indexInType;
    if (idx < 0) return;
    const byField = this.#byType[data.metadata.rootTypeIndex!];
    if (byField === undefined) return;
    for (let relIdx = 0; relIdx < byField.length; relIdx++) {
      const values = byField[relIdx];
      if (values !== undefined && idx < values.length && values[idx] !== undefined) {
        fn(relIdx, values[idx]!);
      }
    }
  }

  /** Returns the stored slot array for `(rootTypeIndex, relationIndex)`, creating it when absent. */
  getOrCreateValues(rootTypeIndex: number, relationIndex: number): Array<LoadedRelationEntities | undefined> {
    const byType = (this.#byType ??= []);
    let byField = byType[rootTypeIndex];
    if (byField === undefined) {
      byField = [];
      byType[rootTypeIndex] = byField;
    }
    let values = byField[relationIndex];
    if (values === undefined) {
      values = [];
      byField[relationIndex] = values;
    }
    return values;
  }
}

/**
 * Delivers one batchloader query's results for a single relation `field` into either existing wrappers or
 * `EntityRelationStore`, then notifies `CacheManager` once in `finish()`.
 */
export class RelationDeliveryBatch {
  readonly #store: EntityRelationStore;
  readonly #api: EntityManagerInternalApi;
  readonly #field: StoredRelationField;
  readonly #fieldName: string;
  readonly #relationIndex: number;
  readonly #checkPercolate: boolean;
  #lastRootTypeIndex = -1;
  #lastValues: Array<LoadedRelationEntities | undefined> | undefined = undefined;
  #stored = false;
  #hadReload = false;

  constructor(store: EntityRelationStore, api: EntityManagerInternalApi, field: StoredRelationField) {
    this.#store = store;
    this.#api = api;
    this.#field = field;
    this.#fieldName = field.fieldName;
    this.#relationIndex = field.relationStoreIndex!;
    // Only `o2m` relations use `pendingPercolate`, so skip per-entity checks when `pendingPercolate` is empty.
    this.#checkPercolate = field.kind === "o2m" && !api.pendingPercolate.isEmpty;
  }

  /** Delivers loaded `rows` for `entity` to its existing wrapper, or stores them in `EntityRelationStore`. */
  deliver(entity: Entity, rows: LoadedRelationEntities): void {
    const fieldName = this.#fieldName;
    let existing = stateOf(entity).__relations?.[fieldName];
    // This store holds only database rows, so nested `populate` and `isLoaded` checks would miss
    // `pendingPercolate` edits recorded before `entity` loaded. Instantiate the collection so `preload(rows)` merges them.
    if (
      existing === undefined &&
      this.#checkPercolate &&
      this.#api.pendingPercolate.get(entity, fieldName) !== undefined
    ) {
      existing = (entity as any)[fieldName];
    }
    if (existing !== undefined) {
      existing.preload(rows);
      return;
    }
    const data = getInstanceData(entity);
    const idx = data.indexInType;
    if (idx < 0) fail(`Cannot store relation ${fieldName} for unregistered entity ${entity}`);
    const values = this.#valuesFor(data.metadata.rootTypeIndex!);
    const hadEntry = idx < values.length && values[idx] !== undefined;
    values[idx] = rows.length === 0 ? EMPTY_FROZEN : rows;
    this.#stored = true;
    // A flushed new entity (`isOrWasNew`) started with an empty loaded relation and no stored entry.
    // Treat it as already loaded so `onBatchRelationLoad` invalidates caches that read the empty relation.
    if (hadEntry || data.isOrWasNew) {
      this.#hadReload = true;
    }
  }

  /** Updates `CacheManager` once if this batch stored any uninstantiated relation results. */
  finish(): void {
    if (this.#stored) {
      this.#api.cacheManager.onBatchRelationLoad(this.#field, this.#hadReload);
    }
  }

  #valuesFor(rootTypeIndex: number): Array<LoadedRelationEntities | undefined> {
    if (rootTypeIndex === this.#lastRootTypeIndex) {
      return this.#lastValues!;
    }
    const values = this.#store.getOrCreateValues(rootTypeIndex, this.#relationIndex);
    this.#lastRootTypeIndex = rootTypeIndex;
    this.#lastValues = values;
    return values;
  }
}
