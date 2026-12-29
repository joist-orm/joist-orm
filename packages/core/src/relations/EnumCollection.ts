import { enumCollectionBatchLoader } from "src/batchloaders/enumCollectionBatchLoader.ts";
import { requireCacheTargetId } from "src/CacheTargets.ts";
import { type EnumMetadata } from "src/EnumMetadata.ts";
import {
  type Entity,
  type EntityMetadata,
  type ManyToManyEnumField,
  type ManyToManyLike,
  appendStack,
  ensureNotDeleted,
  getEmInternalApi,
  getInstanceData,
  getMetadata,
  getMetadataForField,
} from "src/index.ts";
import { lazyField } from "src/newEntity.ts";
import { getPreloadedForLoad, isPreloaded } from "src/preloading/preloadedRelation.ts";
import { AbstractRelationImpl } from "src/relations/AbstractRelationImpl.ts";
import type { RelationT, RelationU } from "src/relations/RelationSymbols.ts";
import { remove } from "src/utils.ts";

/** A nominal brand so `EnumCollection` is not structurally confused with a regular `Collection`. */
declare const enumCollectionTag: unique symbol;

/**
 * A collection of enum codes `E` within `T`, backed by a m2m join table to an enum "table".
 *
 * To the user it looks like an array of enum codes (e.g. `Color[]`), but unlike an enum-array
 * column it is lazy and so needs a load hint, like any other relation.
 */
export interface EnumCollection<T extends Entity, E> {
  [enumCollectionTag]: true;
  [RelationT]: T;
  [RelationU]: E;

  load(opts?: { forceReload?: boolean }): Promise<ReadonlyArray<E>>;

  add(code: E): void;

  remove(code: E): void;

  /**
   * Sets the collection to `codes`.
   *
   * Can be called on unloaded collections - the diff will be resolved at load or flush time.
   */
  set(codes: readonly E[]): void;

  includes(code: E): Promise<boolean>;

  readonly isLoaded: boolean;
  readonly entity: Entity;
  readonly hasBeenSet: boolean;
}

/** Adds a known-safe `get` accessor. */
export interface LoadedEnumCollection<T extends Entity, E> extends EnumCollection<T, E> {
  get: ReadonlyArray<E>;

  removeAll(): void;
}

/** An alias for creating `EnumCollection`s. */
export function hasEnumCollection<T extends Entity, E>(): EnumCollection<T, E> {
  return lazyField((entity: T, _fieldName, field: ManyToManyEnumField) => {
    return new EnumCollectionImpl<T, E>(entity, field);
  });
}

export class EnumCollectionImpl<T extends Entity, E>
  extends AbstractRelationImpl<T, E[]>
  implements EnumCollection<T, E>, LoadedEnumCollection<T, E>, ManyToManyLike
{
  declare [enumCollectionTag]: true;
  declare [RelationT]: T;
  declare [RelationU]: E;

  readonly #field: ManyToManyEnumField;
  #isLoaded: boolean;
  #get: E[] | undefined;
  // Matches CacheManager's version when we cached `#get` (-1 before the first sync).
  #cacheVersion = -1;
  #loadPromise: Promise<void> | undefined;
  #hasBeenSet = false;
  /** Holds a pending `set()` when called on an unloaded collection, resolved at load. */
  #pendingSet: E[] | undefined;

  constructor(entity: T, field: ManyToManyEnumField) {
    super(entity);
    this.#field = field;
    this.#isLoaded = getInstanceData(entity).isOrWasNew;
  }

  async load(opts?: { forceReload?: boolean }): Promise<readonly E[]> {
    ensureNotDeleted(this.entity, "pending");
    if (!this.isLoaded || (opts?.forceReload && !this.entity.isNewEntity)) {
      if (this.isPreloaded) {
        this.preload();
      } else {
        const loadPromise = (this.#loadPromise ??= enumCollectionBatchLoader(this.entity.em, this)
          .load(this.entity)
          .then(() => this.preload())
          .finally(() => {
            if (this.#loadPromise === loadPromise) this.#loadPromise = undefined;
          }));
        await loadPromise.catch(function load(err: any) {
          throw appendStack(err, new Error());
        });
      }
      if (this.#pendingSet) {
        const pending = this.#pendingSet;
        this.#pendingSet = undefined;
        this._applySet(pending);
      }
    }
    return this.get;
  }

  get isLoaded(): boolean {
    return this.#isLoaded;
  }

  get get(): E[] {
    ensureNotDeleted(this.entity, "pending");
    if (!this.#isLoaded) {
      throw new Error(`${this.entity}.${this.fieldName}.get was called when not loaded`);
    }
    this._maybeResetCache();
    if (!this.#get) {
      this.#get = Object.freeze(this._codesFor(this.entity)) as E[];
    }
    return this.#get;
  }

  async includes(code: E): Promise<boolean> {
    ensureNotDeleted(this.entity, "pending");
    if (this.#pendingSet) return this.#pendingSet.includes(code);
    if (this.#isLoaded) return this.get.includes(code);
    if (this.entity.isNewEntity) return false;
    await this.load();
    return this.get.includes(code);
  }

  set(codes: readonly E[]): void {
    ensureNotDeleted(this.entity);
    this.#hasBeenSet = true;
    if (!this.#isLoaded) {
      this.#pendingSet = [...codes];
      getEmInternalApi(this.entity.em).pendingLoads.add(this as any);
      return;
    }
    this._applySet(codes);
  }

  add(code: E): void {
    ensureNotDeleted(this.entity);
    if (this.#pendingSet) {
      if (!this.#pendingSet.includes(code)) this.#pendingSet.push(code);
      return;
    }
    if (this.#isLoaded && this.get.includes(code)) return;
    this._joinRows.addNew(this, this.entity, this._idOf(code));
  }

  remove(code: E): void {
    ensureNotDeleted(this.entity, "pending");
    if (this.#pendingSet) {
      remove(this.#pendingSet, code);
      return;
    }
    this._joinRows.addRemove(this, this.entity, this._idOf(code));
  }

  removeAll(): void {
    ensureNotDeleted(this.entity);
    if (!this.#isLoaded) throw new Error("removeAll was called when not loaded");
    for (const code of this.get) this.remove(code);
  }

  get hasBeenSet(): boolean {
    return this.#hasBeenSet;
  }

  toString(): string {
    return `EnumCollection(entity: ${this.entity}, fieldName: ${this.fieldName}, enum: ${this.#field.enumDetailType.name})`;
  }

  // Internal API

  get isPreloaded(): boolean {
    return isPreloaded(this);
  }

  preload(): void {
    if (getPreloadedForLoad(this)) {
      this.#isLoaded = true;
      getEmInternalApi(this.entity.em).cacheManager.onAnyLoad();
    }
  }

  /**
   * Mirrors `other`'s codes into us for `em.fork`/`importEntity`.
   *
   * Enum codes have no entity identity to remap, and we copy them as already-persisted rows (not
   * pending adds) so the receiving em doesn't think it has spurious inserts to flush.
   */
  import(other: EnumCollectionImpl<T, E>, mapEntity: (entity: Entity) => Entity): void {
    if (!other.isLoaded) return;
    this.#isLoaded = true;
    this._joinRows.importRows(this, other, mapEntity);
  }

  setFromOpts(codes: E[]): void {
    this.#isLoaded = true;
    this.#get = undefined;
    for (const code of codes ?? []) this.add(code);
  }

  maybeCascadeDelete(): void {
    // The join table FK cascades on the db side, so there's nothing to cascade in memory.
  }

  async cleanupOnEntityDeleted(): Promise<void> {
    // The db cascade-deletes our join rows, so just drop any pending in-memory changes for us.
    this._joinRows.removeAllFor(this.columnName, this.entity);
    this.#get = undefined;
  }

  get field(): ManyToManyEnumField {
    return this.#field;
  }

  get fieldName(): string {
    return this.#field.fieldName;
  }

  // `JoinRows` and the batch loaders use the `ManyToManyLike` interface.
  // `otherMeta` and `otherFieldName` return `undefined` because the join points to an enum table.
  get otherFieldName(): undefined {
    return undefined;
  }

  get meta(): EntityMetadata {
    return getMetadataForField(getMetadata(this.entity), this.#field.fieldName);
  }

  get otherMeta(): undefined {
    return undefined;
  }

  get otherEnum(): EnumMetadata<any, any, number> {
    return this.#field.enumDetailType;
  }

  get joinTableName(): string {
    return this.#field.joinTableName;
  }

  get columnName(): string {
    return this.#field.columnNames[0];
  }

  get otherColumnName(): string {
    return this.#field.columnNames[1];
  }

  get hasJoinTableId(): boolean {
    return this.#field.hasJoinTableId;
  }

  /** Clears the cached codes array when `CacheManager` advances past `#cacheVersion`. */
  private _maybeResetCache(): void {
    const targetId = requireCacheTargetId(this.#field, this.fieldName);
    const version = getEmInternalApi(this.entity.em).cacheManager.versionOf(targetId);
    if (this.#cacheVersion !== version) {
      this.#get = undefined;
      this.#cacheVersion = version;
    }
  }

  private _applySet(codes: readonly E[]): void {
    const current = this.get;
    for (const code of current) if (!codes.includes(code)) this.remove(code);
    for (const code of codes) if (!current.includes(code)) this.add(code);
  }

  /** The current (non-deleted) codes for `entity`, sorted by enum id for a stable order. */
  private _codesFor(entity: Entity): E[] {
    const ids = this._joinRows.getOthers(this.columnName, entity) as readonly number[];
    if (ids.length === 0) return [];
    return [...ids].sort((a, b) => a - b).map((id) => this.#field.enumDetailType.findById(id)!.code as E);
  }

  private _idOf(code: E): number {
    return this.#field.enumDetailType.getByCode(code).id;
  }

  private get _joinRows() {
    return getEmInternalApi(this.entity.em).joinRows(this);
  }
}
