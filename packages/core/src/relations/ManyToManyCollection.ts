import { getDbId } from "src/BaseEntity.ts";
import { manyToManyBatchLoader } from "src/batchloaders/manyToManyBatchLoader.ts";
import { manyToManyFindDataLoader } from "src/dataloaders/manyToManyFindDataLoader.ts";
import { hasVisibilityHook } from "src/EntityManager.ts";
import {
  type Collection,
  type DbId,
  type Entity,
  type EntityMetadata,
  type IdOf,
  type ManyToManyField,
  appendStack,
  ensureNotDeleted,
  getEmInternalApi,
  getInstanceData,
  getMetadata,
  getMetadataForField,
  toDbId,
} from "src/index.ts";
import { lazyField } from "src/newEntity.ts";
import { getPreloadedForLoad, isPreloaded } from "src/preloading/preloadedRelation.ts";
import { AbstractRelationImpl } from "src/relations/AbstractRelationImpl.ts";
import { selectCollectionView } from "src/relations/collectionViews.ts";
import { isCascadeDelete } from "src/relations/isCascadeDelete.ts";
import type { RelationT, RelationU } from "src/relations/RelationSymbols.ts";
import {
  VisibleMembersCache,
  checkVisibleMutation,
  filterVisible,
  replaceVisible,
} from "src/relations/relationVisibility.ts";
import { EMPTY_FROZEN, fail, maybeAdd, maybeRemove, remove } from "src/utils.ts";

/** An alias for creating `ManyToManyCollections`s. */
export function hasManyToMany<T extends Entity, U extends Entity>(): Collection<T, U> {
  return lazyField((entity: T, _fieldName, m2m: ManyToManyField) => {
    const Relation = hasVisibilityHook(entity) ? PluginManyToManyCollection : ManyToManyCollection;
    return new Relation<T, U>(entity, m2m);
  });
}

export class ManyToManyCollection<T extends Entity, U extends Entity>
  extends AbstractRelationImpl<T, U[]>
  implements Collection<T, U>
{
  cacheTargetId?: number;
  readonly #field: ManyToManyField;
  #loadPromise: any;
  #state: M2MState<T, U>;
  #get: U[] | undefined;
  #getWithDeleted: U[] | undefined;
  // Matches CacheManager's version when we cached `#get` and `#getWithDeleted` (-1 before the first sync).
  #cacheVersion = -1;

  // I.e. when entity = Book:
  // fieldName == tags, because it's our collection to tags
  // columnName = book_id, what we use as the `where book_id = us` to find our join table rows
  // otherFieldName = books, how tags points to us
  // otherColumnName = tag_id, how the other side finds its join table rows
  constructor(entity: T, field: ManyToManyField) {
    super(entity);
    this.#field = field;
    if (getInstanceData(entity).isOrWasNew) {
      this.#state = new LoadedState<T, U>(this, EMPTY_FROZEN, false);
    } else {
      this.#state = new UnloadedPristineState<T, U>(this);
    }
  }

  /** @internal */
  percolateAdd(other: U): void {
    (other[this.otherFieldName] as any as ManyToManyCollection<U, T>).add(this.entity, true);
  }

  /** @internal */
  percolateRemove(other: U): void {
    (other[this.otherFieldName] as any as ManyToManyCollection<U, T>).remove(this.entity, true);
  }

  /** @internal */
  registerJoinRowAdd(other: U): void {
    getEmInternalApi(this.entity.em).joinRows(this).addNew(this, this.entity, other);
  }

  /** @internal */
  registerJoinRowRemove(other: U): void {
    getEmInternalApi(this.entity.em).joinRows(this).addRemove(this, this.entity, other);
  }

  async load(opts: { withDeleted?: boolean; forceReload?: boolean } = {}): Promise<ReadonlyArray<U>> {
    ensureNotDeleted(this.entity, "pending");
    if (!this.#state.isLoaded || (opts.forceReload && !this.entity.isNewEntity)) {
      if (!this.isPreloaded) {
        await (this.#loadPromise ??= manyToManyBatchLoader(this.entity.em, this).load({
          columnName: this.columnName,
          entity: this.entity,
        }))
          .catch(function load(err: any) {
            throw appendStack(err, new Error());
          })
          .finally(() => {
            this.#loadPromise = undefined;
          });
      }
      this.preload();
    }
    return opts.withDeleted ? this.getWithDeleted : this.get;
  }

  async find(id: IdOf<U>): Promise<U | undefined> {
    ensureNotDeleted(this.entity, "pending");
    const otherId = toDbId(this.otherMeta, id);
    if (otherId === undefined) return undefined;
    const inMemory = this.#state.find(otherId);
    if (inMemory) return inMemory;
    if (this.#state.isLoaded) return undefined;
    const ownerId = getDbId(this.entity);
    if (ownerId === undefined) return undefined;
    const includes = await manyToManyFindDataLoader(this.entity.em, this)
      .load({ column1: this.columnName, id1: ownerId, column2: this.otherColumnName, id2: otherId })
      .catch(function load(err) {
        throw appendStack(err, new Error());
      });
    return includes
      ? (getEmInternalApi(this.entity.em).loadByDbId(this.otherMeta.cstr, otherId) as Promise<U>)
      : undefined;
  }

  async includes(other: U): Promise<boolean> {
    ensureNotDeleted(this.entity, "pending");
    const inMemory = this.#state.includesInMemory(other);
    if (inMemory !== undefined) return inMemory;
    const ownerId = getDbId(this.entity);
    const otherId = getDbId(other);
    if (ownerId === undefined || otherId === undefined) return false;
    return manyToManyFindDataLoader(this.entity.em, this)
      .load({ column1: this.columnName, id1: ownerId, column2: this.otherColumnName, id2: otherId })
      .catch(function includes(err) {
        throw appendStack(err, new Error());
      });
  }

  add(other: U, percolated = false): void {
    ensureNotDeleted(this.entity);
    this.#state = this.#state.add(other, percolated);
    this.resetCache();
  }

  remove(other: U, percolated = false): void {
    ensureNotDeleted(this.entity, "pending");
    this.#state = this.#state.remove(other, percolated);
    this.resetCache();
  }

  get isLoaded(): boolean {
    return this.#state.isLoaded;
  }

  /** Clears the cached `#get` and `#getWithDeleted` views without unloading the collection. */
  protected resetCache(): void {
    this.#get = undefined;
    this.#getWithDeleted = undefined;
  }

  get isPreloaded(): boolean {
    return isPreloaded(this);
  }

  preload(): void {
    const preloaded = getPreloadedForLoad<U>(this);
    if (preloaded) {
      let dbEntities: readonly U[] = preloaded;
      // UnloadedAddedRemovedState merges its own edits. A reload or a pending set needs
      // the join rows too, e.g. tags.add(t) followed by tags.set([]) must cancel the insert.
      if (this.isLoaded || this.hasBeenSet) {
        const added = getEmInternalApi(this.entity.em).joinRows(this).addedFor(this, this.entity) as U[];
        if (added.length > 0) {
          // Never mutate `preloaded`, which may be `EMPTY_FROZEN` or an already-frozen array.
          let merged: U[] | undefined;
          for (const e of added) {
            if (!(merged ?? dbEntities).includes(e)) {
              (merged ??= [...dbEntities]).push(e);
            }
          }
          // Copy `merged` via spread so V8 allocates an exact-sized array without `.push()` slack
          // before `_buildView` freezes it in place.
          if (merged) dbEntities = [...merged];
        }
      }
      this.#state = this.#state.applyLoad(dbEntities);
      this.resetCache();
      getEmInternalApi(this.entity.em).cacheManager.onAnyLoad();
    }
  }

  import(
    other: ManyToManyCollection<T, U>,
    _: unknown,
    mapEntities: (e: readonly U[] | undefined) => U[] | undefined,
  ): void {
    this.#state = other.#state.import(this, mapEntities);
    this.resetCache();
  }

  get get(): U[] {
    return this._doGet(false);
  }

  get getWithDeleted(): U[] {
    return this._doGet(true);
  }

  /** Returns the cached frozen view, rebuilding it via `_buildView` after any version bump or mutation. */
  private _doGet(withDeleted: boolean): U[] {
    ensureNotDeleted(this.entity, "pending");
    this._maybeResetCache();
    const cached = withDeleted ? this.#getWithDeleted : this.#get;
    if (cached !== undefined) return cached;

    const view = this._buildView(this.#state.doGet(), withDeleted);
    if (withDeleted) this.#getWithDeleted = view;
    else this.#get = view;
    return view;
  }

  /** Clears both cached snapshots when `CacheManager` advances past `#cacheVersion`. */
  private _maybeResetCache(): void {
    const targetId = this.cacheTargetId ?? fail(`Missing cache target id for ${this.fieldName}`);
    const version = getEmInternalApi(this.entity.em).cacheManager.versionOf(targetId);
    if (this.#cacheVersion !== version) {
      this.resetCache();
      this.#cacheVersion = version;
    }
  }

  /** Returns a frozen view of `src`, hiding deleted members when `!withDeleted`. */
  private _buildView(src: readonly U[] | Set<U>, withDeleted: boolean): U[] {
    // Relations configured with `softDeletes: "include"` keep soft-deleted members in `.get` and `.load`.
    const list = selectCollectionView(src, withDeleted, this.#field.softDeletes === "include");
    return (Object.isFrozen(list) ? list : Object.freeze(list)) as U[];
  }

  set(values: readonly U[]): void {
    ensureNotDeleted(this.entity);
    this.#state = this.#state.set(values);
    this.resetCache();
  }

  removeAll(): void {
    ensureNotDeleted(this.entity);
    if (!this.#state.isLoaded) {
      throw new Error("removeAll was called when not loaded");
    }
    this.set([]);
  }

  // impl details

  setFromOpts(others: U[]): void {
    this.#state = new LoadedState<T, U>(this, EMPTY_FROZEN, false);
    this.resetCache();
    others.forEach((o) => this.add(o));
  }

  maybeCascadeDelete() {
    if (this._isCascadeDelete) {
      // Cascading can change membership during iteration, even before the collection is loaded.
      const members = [...this.#state.current()];
      members.forEach((e) => this.entity.em.delete(e));
    }
  }

  async cleanupOnEntityDeleted(): Promise<void> {
    if (this._isCascadeDelete) return;
    const entities = await this.load({ withDeleted: true });
    entities.forEach((other) => {
      const m2m = other[this.otherFieldName] as any as ManyToManyCollection<U, T>;
      m2m.remove(this.entity);
    });
    this.#state = new LoadedState<T, U>(this, EMPTY_FROZEN, this.hasBeenSet);
    this.resetCache();
  }

  get meta(): EntityMetadata {
    return getMetadataForField(getMetadata(this.entity), this.fieldName);
  }

  get otherMeta(): EntityMetadata {
    return this.#field.otherMetadata();
  }

  get joinTableName(): string {
    return this.#field.joinTableName;
  }

  get field(): ManyToManyField {
    return this.#field;
  }

  get fieldName(): string {
    return this.#field.fieldName;
  }

  get otherFieldName(): string & keyof U {
    return this.#field.otherFieldName as string & keyof U;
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

  private get _isCascadeDelete(): boolean {
    return isCascadeDelete(this, this.fieldName);
  }

  get hasBeenSet(): boolean {
    return this.#state.hasBeenSet;
  }

  toString(): string {
    return `OneToManyCollection(entity: ${this.entity}, fieldName: ${this.fieldName}, otherType: ${this.otherMeta.type}, otherFieldName: ${this.otherFieldName})`;
  }

  declare [RelationT]: T;
  declare [RelationU]: U;
}

/** Intercepts public access while inverse percolation continues to use complete membership. */
class PluginManyToManyCollection<T extends Entity, U extends Entity> extends ManyToManyCollection<T, U> {
  readonly #visible = new VisibleMembersCache<U>(this);

  override get get(): U[] {
    return this.#visible.read(super.get, false);
  }

  override get getWithDeleted(): U[] {
    return this.#visible.read(super.getWithDeleted, true);
  }

  protected override resetCache(): void {
    super.resetCache();
    // `_buildView` can return the same frozen backing array for `getWithDeleted` after a soft delete,
    // so reset `#visible` to force `VisibleMembersCache` to re-run `canViewEntity`.
    this.#visible.reset();
  }

  override async find(id: IdOf<U>): Promise<U | undefined> {
    const value = await super.find(id);
    return this._filter(value ? [value] : [])[0];
  }

  override async includes(other: U): Promise<boolean> {
    return this._filter([other]).length > 0 && super.includes(other);
  }

  override set(values: readonly U[]): void {
    super.set(replaceVisible(this.entity, this.fieldName, values, () => super.getWithDeleted) as readonly U[]);
  }

  override add(other: U, percolated = false): void {
    if (!percolated) checkVisibleMutation(this.entity, this.fieldName, other);
    super.add(other, percolated);
  }

  override remove(other: U, percolated = false): void {
    if (!percolated) checkVisibleMutation(this.entity, this.fieldName, other);
    super.remove(other, percolated);
  }

  /** Projects public results without changing stored membership. */
  private _filter(values: readonly U[]): U[] {
    return filterVisible(this.entity, this.fieldName, values);
  }
}

/**
 * State interface for ManyToManyCollection state machine.
 *
 * State transitions:
 * ```
 * Constructor (existing entity) → UnloadedPristine
 * Constructor (new entity)      → Loaded
 *
 * UnloadedPristine + add/remove → UnloadedAddedRemoved
 * UnloadedPristine + set        → PendingSet
 * UnloadedPristine + applyLoad  → Loaded
 *
 * UnloadedAddedRemoved + set       → PendingSet
 * UnloadedAddedRemoved + applyLoad → Loaded (merges tracked adds/removes)
 *
 * PendingSet + applyLoad → Loaded (diffs pending values against DB)
 *
 * Loaded + applyLoad (forceReload) → Loaded (refreshed)
 * ```
 */
interface M2MState<T extends Entity, U extends Entity> {
  /** Adds an entity; may transition UnloadedPristine → UnloadedAddedRemoved. */
  add(other: U, percolated: boolean): M2MState<T, U>;
  /** Removes an entity; may transition UnloadedPristine → UnloadedAddedRemoved. */
  remove(other: U, percolated: boolean): M2MState<T, U>;
  /** Sets the collection; transitions UnloadedPristine/UnloadedAddedRemoved → PendingSet. */
  set(values: readonly U[]): M2MState<T, U>;
  /**
   * Returns this state's backing array (which may be frozen) or `Set`; throws when the collection is unloaded,
   * except in `PendingSetState`.
   */
  doGet(): readonly U[] | Set<U>;
  /** Finds an entity in memory by `DbId`, or returns `undefined` if this state doesn't hold it. */
  find(otherId: DbId): U | undefined;
  /** Checks if entity is in memory; returns undefined if async lookup needed. */
  includesInMemory(other: U): boolean | undefined;
  /** Applies loaded DB entities; always transitions to Loaded. */
  applyLoad(dbEntities: readonly U[]): LoadedState<T, U>;
  /** Returns current entities for cascade delete (works in any state). */
  current(): readonly U[] | Set<U>;
  /** Creates a copy of this state for a different collection (used by em.clone). */
  import(
    m2m: ManyToManyCollection<T, U>,
    mapEntities: (e: readonly U[] | undefined) => U[] | undefined,
  ): M2MState<T, U>;
  readonly isLoaded: boolean;
  readonly hasBeenSet: boolean;
}

/** Initial state for existing entities - no data loaded yet. */
class UnloadedPristineState<T extends Entity, U extends Entity> implements M2MState<T, U> {
  readonly isLoaded = false;
  readonly hasBeenSet = false;
  #m2m: ManyToManyCollection<T, U>;

  constructor(m2m: ManyToManyCollection<T, U>) {
    this.#m2m = m2m;
  }

  add(other: U, percolated: boolean): M2MState<T, U> {
    const newState = new UnloadedAddedRemovedState<T, U>(this.#m2m, [other], []);
    if (!percolated) {
      this.#m2m.registerJoinRowAdd(other);
      this.#m2m.percolateAdd(other);
    }
    return newState;
  }

  remove(other: U, percolated: boolean): M2MState<T, U> {
    if (!percolated) {
      this.#m2m.registerJoinRowRemove(other);
      this.#m2m.percolateRemove(other);
    }
    return new UnloadedAddedRemovedState<T, U>(this.#m2m, [], [other]);
  }

  set(values: readonly U[]): M2MState<T, U> {
    return new PendingSetState<T, U>(this.#m2m, values);
  }

  doGet(): readonly U[] {
    throw new Error(`${this.#m2m.entity}.${this.#m2m.fieldName}.get was called when not loaded`);
  }

  find(_otherId: DbId): U | undefined {
    return undefined;
  }

  includesInMemory(_other: U): boolean | undefined {
    return undefined;
  }

  applyLoad(dbEntities: readonly U[]): LoadedState<T, U> {
    return new LoadedState<T, U>(this.#m2m, dbEntities, false);
  }

  current(): readonly U[] {
    return EMPTY_FROZEN;
  }

  import(
    m2m: ManyToManyCollection<T, U>,
    _mapEntities: (e: readonly U[] | undefined) => U[] | undefined,
  ): M2MState<T, U> {
    return new UnloadedPristineState<T, U>(m2m);
  }
}

/** State when add/remove called before load - tracks changes to merge later. */
class UnloadedAddedRemovedState<T extends Entity, U extends Entity> implements M2MState<T, U> {
  readonly isLoaded = false;
  readonly hasBeenSet = false;
  #m2m: ManyToManyCollection<T, U>;
  #added: U[];
  #removed: U[];

  constructor(m2m: ManyToManyCollection<T, U>, added: U[], removed: U[]) {
    this.#m2m = m2m;
    this.#added = added;
    this.#removed = removed;
  }

  add(other: U, percolated: boolean): M2MState<T, U> {
    maybeRemove(this.#removed, other);
    if (!this.#added.includes(other)) {
      this.#added.push(other);
    }
    if (!percolated) {
      this.#m2m.registerJoinRowAdd(other);
      this.#m2m.percolateAdd(other);
    }
    return this;
  }

  remove(other: U, percolated: boolean): M2MState<T, U> {
    if (!percolated) {
      this.#m2m.registerJoinRowRemove(other);
      this.#m2m.percolateRemove(other);
    }
    maybeRemove(this.#added, other);
    maybeAdd(this.#removed, other);
    return this;
  }

  set(values: readonly U[]): M2MState<T, U> {
    return new PendingSetState<T, U>(this.#m2m, values);
  }

  doGet(): readonly U[] {
    throw new Error(`${this.#m2m.entity}.${this.#m2m.fieldName}.get was called when not loaded`);
  }

  find(otherId: DbId): U | undefined {
    return this.#added.find((u) => getDbId(u) === otherId);
  }

  includesInMemory(other: U): boolean | undefined {
    if (this.#added.includes(other)) return true;
    return undefined;
  }

  applyLoad(dbEntities: readonly U[]): LoadedState<T, U> {
    const loaded = [...dbEntities];
    for (const e of this.#added) {
      if (!loaded.includes(e)) {
        loaded.unshift(e);
        this.#m2m.registerJoinRowAdd(e);
      }
    }
    for (const e of this.#removed) {
      remove(loaded, e);
      this.#m2m.registerJoinRowRemove(e);
    }
    // Copy `loaded` via spread to trim growth slack before `_buildView` freezes it; see `preload`.
    return new LoadedState<T, U>(this.#m2m, loaded.length === 0 ? EMPTY_FROZEN : [...loaded], false);
  }

  current(): readonly U[] {
    return this.#added;
  }

  import(
    m2m: ManyToManyCollection<T, U>,
    mapEntities: (e: readonly U[] | undefined) => U[] | undefined,
  ): M2MState<T, U> {
    const added = mapEntities(this.#added);
    const removed = mapEntities(this.#removed);
    return new UnloadedAddedRemovedState<T, U>(m2m, added ?? [], removed ?? []);
  }
}

/** State when set() called before load - holds pending values to diff on load. */
class PendingSetState<T extends Entity, U extends Entity> implements M2MState<T, U> {
  readonly isLoaded = false;
  readonly hasBeenSet = true;
  #m2m: ManyToManyCollection<T, U>;
  // Store pending values in a `Set` so `_buildView` copies them instead of freezing them in place
  // while `add` and `remove` can still mutate this state.
  #pendingSet: Set<U>;

  constructor(m2m: ManyToManyCollection<T, U>, pendingSet: readonly U[]) {
    this.#m2m = m2m;
    this.#pendingSet = new Set(pendingSet);
    getEmInternalApi(m2m.entity.em).pendingLoads.add(m2m);
  }

  add(other: U, percolated: boolean): M2MState<T, U> {
    this.#pendingSet.add(other);
    if (!percolated) {
      this.#m2m.registerJoinRowAdd(other);
      this.#m2m.percolateAdd(other);
    }
    return this;
  }

  remove(other: U, percolated: boolean): M2MState<T, U> {
    if (!percolated) {
      this.#m2m.registerJoinRowRemove(other);
      this.#m2m.percolateRemove(other);
    }
    this.#pendingSet.delete(other);
    return this;
  }

  set(values: readonly U[]): M2MState<T, U> {
    this.#pendingSet = new Set(values);
    return this;
  }

  doGet(): Set<U> {
    return this.#pendingSet;
  }

  find(otherId: DbId): U | undefined {
    for (const u of this.#pendingSet) {
      if (getDbId(u) === otherId) return u;
    }
    return undefined;
  }

  includesInMemory(other: U): boolean {
    return this.#pendingSet.has(other);
  }

  applyLoad(dbEntities: readonly U[]): LoadedState<T, U> {
    // Keep matching entities from `dbEntities` in database order, then append new ones in `#pendingSet` order.
    const loaded = new Set(dbEntities);
    const pending = this.#pendingSet;
    for (const other of dbEntities) {
      if (!pending.has(other)) {
        loaded.delete(other);
        this.#m2m.registerJoinRowRemove(other);
        this.#m2m.percolateRemove(other);
      }
    }
    for (const other of pending) {
      if (!loaded.has(other)) {
        loaded.add(other);
        this.#m2m.registerJoinRowAdd(other);
        this.#m2m.percolateAdd(other);
      }
    }
    return new LoadedState<T, U>(this.#m2m, loaded.size === 0 ? EMPTY_FROZEN : [...loaded], true);
  }

  current(): Set<U> {
    return this.#pendingSet;
  }

  import(
    m2m: ManyToManyCollection<T, U>,
    mapEntities: (e: readonly U[] | undefined) => U[] | undefined,
  ): M2MState<T, U> {
    const pendingSet = mapEntities([...this.#pendingSet]);
    return new PendingSetState<T, U>(m2m, pendingSet ?? EMPTY_FROZEN);
  }
}

/** State for a loaded collection, where all operations work directly on the loaded entities. */
class LoadedState<T extends Entity, U extends Entity> implements M2MState<T, U> {
  readonly isLoaded = true;
  #m2m: ManyToManyCollection<T, U>;
  // `#loaded` holds the loader's array until the first mutation, since most collections are read-only and never
  // need a `Set`. Because `_buildView` can freeze that array in place, `_mutableLoaded` copies it into a mutable `Set`.
  #loaded: readonly U[] | Set<U>;
  #hasBeenSet: boolean;

  constructor(m2m: ManyToManyCollection<T, U>, loaded: readonly U[], hasBeenSet: boolean) {
    this.#m2m = m2m;
    this.#loaded = loaded;
    this.#hasBeenSet = hasBeenSet;
  }

  get hasBeenSet(): boolean {
    return this.#hasBeenSet;
  }

  /** Returns our own `Set` of the loaded entities, for callers that will change it. */
  private _mutableLoaded(): Set<U> {
    const loaded = this.#loaded;
    return loaded instanceof Set ? loaded : (this.#loaded = new Set(loaded));
  }

  add(other: U, percolated: boolean): M2MState<T, U> {
    if (this.includesInMemory(other)) return this;
    this._mutableLoaded().add(other);
    if (!percolated) {
      this.#m2m.registerJoinRowAdd(other);
      this.#m2m.percolateAdd(other);
    }
    return this;
  }

  remove(other: U, percolated: boolean): M2MState<T, U> {
    if (!percolated) {
      this.#m2m.registerJoinRowRemove(other);
      this.#m2m.percolateRemove(other);
    }
    if (this.includesInMemory(other)) {
      this._mutableLoaded().delete(other);
    }
    return this;
  }

  set(values: readonly U[]): M2MState<T, U> {
    this.#hasBeenSet = true;
    const loaded = new Set(this.#loaded);
    const valuesSet = new Set(values);
    // Call `this.remove` and `this.add` on the state (not on `#m2m`), because `PluginManyToManyCollection.set`
    // already ran visibility hooks for the whole `set` call.
    for (const other of loaded) {
      if (!valuesSet.has(other)) {
        this.remove(other, false);
      }
    }
    for (const other of values) {
      if (!loaded.has(other)) {
        this.add(other, false);
      }
    }
    return this;
  }

  doGet(): readonly U[] | Set<U> {
    return this.#loaded;
  }

  find(otherId: DbId): U | undefined {
    for (const u of this.#loaded) {
      if (getDbId(u) === otherId) return u;
    }
    return undefined;
  }

  includesInMemory(other: U): boolean {
    return this.#loaded instanceof Set ? this.#loaded.has(other) : this.#loaded.includes(other);
  }

  applyLoad(dbEntities: readonly U[]): LoadedState<T, U> {
    this.#loaded = dbEntities;
    return this;
  }

  current(): readonly U[] | Set<U> {
    return this.#loaded;
  }

  import(
    m2m: ManyToManyCollection<T, U>,
    mapEntities: (e: readonly U[] | undefined) => U[] | undefined,
  ): M2MState<T, U> {
    const isEmpty = this.#loaded instanceof Set ? this.#loaded.size === 0 : this.#loaded.length === 0;
    const loaded = isEmpty
      ? EMPTY_FROZEN
      : (mapEntities(this.#loaded instanceof Set ? [...this.#loaded] : this.#loaded) ?? EMPTY_FROZEN);
    return new LoadedState<T, U>(m2m, loaded, this.#hasBeenSet);
  }
}
