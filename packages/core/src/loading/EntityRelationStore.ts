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

/**
 * Stores per-entity relation results by `(rootTypeIndex, fieldName, indexInType)`.
 *
 * Instead of a per-entity `Map<Entity, Record<string, ...>>`, each entity type keeps one small
 * `Map<fieldName, Array<LoadedRelationEntities | undefined>>`. Inside each field's array, entries are indexed
 * by `InstanceData.indexInType` (0, 1, 2, ... per type), so batch loads pack entries contiguously and never
 * resize per-entity hash tables or shrink maps on `take`.
 *
 * I.e. for 1,000 loaded `Author`s (`indexInType` `0..999`), the `Author.books` array stores:
 * - Author `0` with `[b1, b2]`: `values[0] = [b1, b2]`.
 * - Author `1` with no books: `values[1] = EMPTY_FROZEN`.
 * - Author `2` with `books` unloaded: `values[2]` is `undefined`.
 */
export class EntityRelationStore {
  readonly #api: EntityManagerInternalApi;
  /**
   * Stores `[rootTypeIndex].get(fieldName)[indexInType]`, i.e. `[Author]["books"][0] = [b1, b2]`.
   *
   * Keys the inner `Map` by `fieldName` instead of a numeric field index because `Field` metadata has no shared
   * index across subtypes (which share one `rootTypeIndex`), and each type loads only a handful of relation fields.
   */
  readonly #byType: Array<Map<string, Array<LoadedRelationEntities | undefined>> | undefined> = [];

  constructor(api: EntityManagerInternalApi) {
    this.#api = api;
  }

  /**
   * Returns the stored children for an uninstantiated `entity[fieldName]`, `EMPTY_FROZEN` for an `isOrWasNew`
   * entity with no stored entry (adding a child always materializes `__relations`), or `undefined` when not loaded.
   */
  get<U extends Entity = Entity>(entity: Entity, fieldName: string): readonly U[] | undefined {
    const data = getInstanceData(entity);
    const idx = data.indexInType;
    if (idx >= 0) {
      const values = this.#byType[data.metadata.rootTypeIndex!]?.get(fieldName);
      if (values !== undefined && idx < values.length && values[idx] !== undefined) {
        return values[idx] as readonly U[];
      }
    }
    return data.isOrWasNew ? (EMPTY_FROZEN as readonly U[]) : undefined;
  }

  /** Returns whether `entity[fieldName]` is loaded, either on its wrapper or in this store. */
  isLoaded(entity: Entity, fieldName: string): boolean {
    const existing = stateOf(entity).__relations?.[fieldName];
    return existing !== undefined ? existing.isLoaded : this.get(entity, fieldName) !== undefined;
  }

  /**
   * Returns the loaded collection members for `entity[fieldName]` from its wrapper (`loadedMembers`) or this store
   * without sorting, filtering deleted rows, or freezing a `.get` view. Returns `undefined` when unloaded.
   */
  getMembers<U extends Entity = Entity>(entity: Entity, fieldName: string): readonly U[] | ReadonlySet<U> | undefined {
    const existing = stateOf(entity).__relations?.[fieldName];
    if (existing !== undefined) {
      return existing.loadedMembers as readonly U[] | ReadonlySet<U> | undefined;
    }
    return this.get<U>(entity, fieldName);
  }

  /** Returns the loaded collection members for `entity[fieldName]` (see `getMembers`), or throws when unloaded. */
  getMembersOrFail<U extends Entity = Entity>(entity: Entity, fieldName: string): readonly U[] | ReadonlySet<U> {
    return this.getMembers<U>(entity, fieldName) ?? fail(`${entity}.${fieldName} was not loaded`);
  }

  /**
   * Returns the loaded `o2o` target for `entity[fieldName]`, or `unloaded` when unloaded.
   * When `includeDeleted` is false, hides hard-deleted targets (matching `OneToOneReference.get`).
   */
  getOne<U extends Entity = Entity>(
    entity: Entity,
    fieldName: string,
    includeDeleted: boolean,
  ): U | undefined | typeof unloaded {
    const existing = stateOf(entity).__relations?.[fieldName];
    if (existing !== undefined) {
      if (!existing.isLoaded) return unloaded;
      return (includeDeleted ? existing.getWithDeleted : existing.get) as U | undefined;
    }
    const loaded = this.get<U>(entity, fieldName);
    if (loaded === undefined) return unloaded;
    return filterDeleted(loaded[0], includeDeleted);
  }

  /** Returns the loaded `o2o` target (including deleted entities) for `entity[fieldName]`, or throws when unloaded. */
  getOneOrFail<U extends Entity = Entity>(entity: Entity, fieldName: string): U | undefined {
    const value = this.getOne<U>(entity, fieldName, true);
    if (value === unloaded) fail(`${entity}.${fieldName} was not loaded`);
    return value;
  }

  /**
   * Removes and returns the stored children for `entity[fieldName]`, or returns `undefined` when not loaded.
   * New relation wrappers call this to adopt previously loaded children.
   */
  take<U extends Entity = Entity>(entity: Entity, fieldName: string): readonly U[] | undefined {
    const data = getInstanceData(entity);
    const idx = data.indexInType;
    if (idx < 0) return undefined;
    const values = this.#byType[data.metadata.rootTypeIndex!]?.get(fieldName);
    if (values === undefined || idx >= values.length) return undefined;
    const value = values[idx] as readonly U[] | undefined;
    if (value !== undefined) {
      values[idx] = undefined;
    }
    return value;
  }

  /**
   * Stores `children` for `entity[fieldName]` and returns whether it overwrote an earlier entry.
   *
   * Normally writes into an empty slot on the first populate (`false`). Overwriting (`true`) is rare and
   * benign: it happens only when a `forceReload: true` populate reloads an uninstantiated relation, and
   * tells `RelationDeliveryBatch` to invalidate `CacheManager` entries that read the earlier rows.
   * Do not mutate `children` afterwards because the wrapper keeps the same array.
   */
  set(entity: Entity, fieldName: string, children: LoadedRelationEntities): boolean {
    const data = getInstanceData(entity);
    const idx = data.indexInType;
    if (idx < 0) fail(`Cannot store relation ${fieldName} for unregistered entity ${entity}`);
    const values = this.#getOrCreateValues(data.metadata.rootTypeIndex!, fieldName);
    const hadEntry = idx < values.length && values[idx] !== undefined;
    values[idx] = children.length === 0 ? EMPTY_FROZEN : children;
    return hadEntry;
  }

  /** Starts a batch delivery for `field` that updates `CacheManager` once when `finish()` runs. */
  startDelivery(field: OneToManyField | OneToOneField | ManyToManyField): RelationDeliveryBatch {
    return new RelationDeliveryBatch(this, this.#api, field);
  }

  /**
   * Calls `fn` for each uninstantiated relation stored for `entity`.
   *
   * Used only by `em.fork` to copy uninstantiated loaded relations into a forked EM without allocating wrappers.
   * I.e. if `em` populated `a1`'s `books` (`[b1, b2]`) and `comments` (`[]`) without accessing either getter,
   * `forEachForEntity(a1, fn)` calls `fn("books", [b1, b2])` and `fn("comments", EMPTY_FROZEN)`.
   */
  forEachForEntity(entity: Entity, fn: (fieldName: string, children: LoadedRelationEntities) => void): void {
    const data = getInstanceData(entity);
    const idx = data.indexInType;
    if (idx < 0) return;
    const byField = this.#byType[data.metadata.rootTypeIndex!];
    if (byField === undefined) return;
    byField.forEach((values, fieldName) => {
      if (idx < values.length && values[idx] !== undefined) fn(fieldName, values[idx]!);
    });
  }

  #getOrCreateValues(rootTypeIndex: number, fieldName: string): Array<LoadedRelationEntities | undefined> {
    let byField = this.#byType[rootTypeIndex];
    if (byField === undefined) {
      byField = new Map();
      this.#byType[rootTypeIndex] = byField;
    }
    let values = byField.get(fieldName);
    if (values === undefined) {
      values = [];
      byField.set(fieldName, values);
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
  readonly #field: OneToManyField | OneToOneField | ManyToManyField;
  #stored = false;
  #hadReload = false;

  constructor(
    store: EntityRelationStore,
    api: EntityManagerInternalApi,
    field: OneToManyField | OneToOneField | ManyToManyField,
  ) {
    this.#store = store;
    this.#api = api;
    this.#field = field;
  }

  /** Delivers loaded `rows` for `entity` to its existing wrapper, or stores them in `EntityRelationStore`. */
  deliver(entity: Entity, rows: LoadedRelationEntities): void {
    const { fieldName } = this.#field;
    let existing = stateOf(entity).__relations?.[fieldName];
    // This store holds only database rows, so nested `populate` and `isLoaded` checks would miss
    // `pendingPercolate` edits recorded before `entity` loaded. Instantiate the collection so `preload(rows)` merges them.
    if (
      existing === undefined &&
      this.#field.kind === "o2m" &&
      this.#api.pendingPercolate.get(entity, fieldName) !== undefined
    ) {
      existing = (entity as any)[fieldName];
    }
    if (existing !== undefined) {
      existing.preload(rows);
      return;
    }
    const hadEntry = this.#store.set(entity, fieldName, rows);
    // TODO Clean up in em.refresh pass
    this.#api.markRefreshed(entity, fieldName);
    this.#stored = true;
    // A flushed new entity (`isOrWasNew`) started with an empty loaded relation and no stored entry.
    // Treat it as already loaded so `onBatchRelationLoad` invalidates caches that read the empty relation.
    if (hadEntry || getInstanceData(entity).isOrWasNew) {
      this.#hadReload = true;
    }
  }

  /** Updates `CacheManager` once if this batch stored any uninstantiated relation results. */
  finish(): void {
    if (this.#stored) {
      this.#api.cacheManager.onBatchRelationLoad(this.#field, this.#hadReload);
    }
  }
}
