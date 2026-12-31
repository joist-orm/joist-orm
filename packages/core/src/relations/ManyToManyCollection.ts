import { getDbId } from "src/BaseEntity.ts";
import { manyToManyBatchLoader } from "src/batchloaders/manyToManyBatchLoader.ts";
import { requireCacheTargetId } from "src/CacheTargets.ts";
import { manyToManyFindDataLoader } from "src/dataloaders/manyToManyFindDataLoader.ts";
import { hasVisibilityHook } from "src/EntityManager.ts";
import {
  type Collection,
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
import { AbstractRelationImpl } from "src/relations/AbstractRelationImpl.ts";
import { type CollectionExtra, HAS_BEEN_SET, IS_LOADED, newCollectionExtra } from "src/relations/Collection.ts";
import { mapEntities, selectCollectionView } from "src/relations/collectionViews.ts";
import { isCascadeDelete } from "src/relations/isCascadeDelete.ts";
import type { RelationT, RelationU } from "src/relations/RelationSymbols.ts";
import {
  VisibleMembersCache,
  checkVisibleMutation,
  filterVisible,
  reconstructFullNewValue,
} from "src/relations/relationVisibility.ts";
import { EMPTY_FROZEN, fail } from "src/utils.ts";

/** An alias for creating `ManyToManyCollection`s. */
export function hasManyToMany<T extends Entity, U extends Entity>(): Collection<T, U> {
  return lazyField((entity: T, _fieldName, m2m: ManyToManyField) => {
    const Relation = hasVisibilityHook(entity) ? PluginManyToManyCollection : ManyToManyCollection;
    return new Relation<T, U>(entity, m2m);
  });
}

/** Tracks one side of a many-to-many relation backed by a join table. */
export class ManyToManyCollection<T extends Entity, U extends Entity>
  extends AbstractRelationImpl<T, U[]>
  implements Collection<T, U>
{
  declare [RelationT]: T;
  declare [RelationU]: U;

  readonly #field: ManyToManyField;
  // See `Collection.ts` for the load states shared with `OneToManyCollection`.
  #flags: number;
  // Records `CacheManager`'s version from the last `_maybeResetCache()` call, or `-1` before syncing.
  #cacheVersion = -1;
  // While loaded, holds a read-only array so `_buildView` can freeze clean results in place.
  // On the first edit, `_mutableLoaded()` copies that array into a `Set`.
  // During a pending set, holds a mutable `Set` so `_buildView` copies it instead of freezing it in place.
  // While unloaded, stays `undefined`.
  #loaded: readonly U[] | Set<U> | undefined;
  // Caches the `.get` view directly on the collection so read-only `.get` calls never allocate `#extra`.
  #get: U[] | undefined;
  // `_getExtra()` allocates this on demand, and `_maybeClearExtra()` releases it once all four fields are `undefined`.
  #extra: CollectionExtra<U> | undefined;

  // I.e. when entity = Book:
  // fieldName == tags, because it's our collection to tags
  // columnName = book_id, what we use as the `where book_id = us` to find our join table rows
  // otherFieldName = books, how tags points to us
  // otherColumnName = tag_id, how the other side finds its join table rows
  constructor(entity: T, field: ManyToManyField) {
    super(entity);
    this.#field = field;
    const data = getInstanceData(entity);
    // Adopt `#loadedRelations` rows while skipping `getProperties` fake instances (see `OneToManyCollection`).
    const loaded = !data.isNewEntity
      ? getEmInternalApi(entity.em).loadedRelations.take<U>(entity, this.fieldName)
      : undefined;
    if (loaded !== undefined || data.isOrWasNew) {
      this.#flags = IS_LOADED;
      this.#loaded = loaded ?? EMPTY_FROZEN;
    } else {
      this.#flags = 0;
    }
  }

  async load(opts?: { withDeleted?: boolean; forceReload?: boolean }): Promise<readonly U[]> {
    ensureNotDeleted(this.entity, "pending");
    if (
      !this.isLoaded ||
      // TODO Clean up in em.refresh pass
      (opts?.forceReload &&
        !this.entity.isNewEntity &&
        !getEmInternalApi(this.entity.em).isRefreshed(this.entity, this.fieldName))
    ) {
      const loadPromise = (this._getExtra().loadPromise ??= manyToManyBatchLoader(this.entity.em, this)
        .load({
          columnName: this.columnName,
          entity: this.entity,
        })
        .finally(() => {
          if (this.#extra?.loadPromise === loadPromise) {
            this.#extra.loadPromise = undefined;
            this._maybeClearExtra();
          }
        }));
      await loadPromise.catch(function load(err: any) {
        throw appendStack(err as Error, new Error());
      });
    }
    return opts?.withDeleted ? this.getWithDeleted : this.get;
  }

  get isLoaded(): boolean {
    return (this.#flags & IS_LOADED) !== 0;
  }

  get get(): U[] {
    return this._doGet(false);
  }

  get getWithDeleted(): U[] {
    return this._doGet(true);
  }

  async find(id: IdOf<U>): Promise<U | undefined> {
    ensureNotDeleted(this.entity, "pending");
    const otherId = toDbId(this.otherMeta, id);
    if (otherId === undefined) return undefined;
    // Check `#loaded` for loaded and pending-set collections, or `#extra.added` for locally added members
    // on an unloaded collection.
    const inMemory = this.#loaded ?? this.#extra?.added;
    if (inMemory) {
      for (const u of inMemory) {
        if (getDbId(u) === otherId) return u;
      }
    }
    if (this.#loaded !== undefined) return undefined;
    // Return `undefined` when a caller removed this member before loading, because the database still has
    // the join row until `em.flush`.
    const removed = this.#extra?.removed;
    if (removed) {
      for (const u of removed) {
        if (getDbId(u) === otherId) return undefined;
      }
    }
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
    const inMemory = this._includesInMemory(other);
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

  set(values: readonly U[]): void {
    ensureNotDeleted(this.entity);
    if (this.isLoaded) {
      this.#flags |= HAS_BEEN_SET;
      const loaded = new Set(this.#loaded!);
      const valuesSet = new Set(values);
      // Call `_removeMember` and `_addMember` directly because `PluginManyToManyCollection.set` already
      // ran visibility hooks for this `set` call, so calling `this.remove` or `this.add` would run them
      // again for each member.
      for (const other of loaded) {
        if (!valuesSet.has(other)) {
          this._removeMember(other, false);
        }
      }
      for (const other of values) {
        if (!loaded.has(other)) {
          this._addMember(other, false);
        }
      }
    } else {
      // Switch to pending-set and clear prior unloaded edits; see `preload()` for how pending join rows
      // from prior adds are reconciled on load.
      this.#loaded = new Set(values);
      this.#flags = HAS_BEEN_SET;
      this._clearEdits();
      getEmInternalApi(this.entity.em).pendingLoads.add(this);
    }
    this._resetCache();
  }

  add(other: U, percolated = false): void {
    ensureNotDeleted(this.entity);
    this._addMember(other, percolated);
    this._resetCache();
  }

  remove(other: U, percolated = false): void {
    ensureNotDeleted(this.entity, "pending");
    this._removeMember(other, percolated);
    this._resetCache();
  }

  removeAll(): void {
    ensureNotDeleted(this.entity);
    if (!this.isLoaded) {
      throw new Error("removeAll was called when not loaded");
    }
    this.set([]);
  }

  get hasBeenSet(): boolean {
    return (this.#flags & HAS_BEEN_SET) !== 0;
  }

  // Internal API

  preload(values: readonly U[]): void {
    const api = getEmInternalApi(this.entity.em);
    // `invalidateForceReload` checks `isLoaded` and `hasBeenSet` to skip invalidating caches on a first load.
    // Call it before `_applyLoad` sets `IS_LOADED`.
    api.cacheManager.invalidateForceReload(this);
    let dbEntities: readonly U[] = values;
    // `manyToManyBatchLoader` excludes pending `JoinRows` additions so unloaded collections can merge
    // `#extra.added` without duplicates. A reload or pending set has no `#extra.added`, so merge pending
    // `JoinRows` additions here before `_applyLoad` runs.
    // I.e. after `tags.add(t)` and `tags.set([])`, merging `t` here lets `_applyLoad` diff it out and
    // cancel the pending insert.
    if (this.isLoaded || this.hasBeenSet) {
      const added = api.joinRows(this).addedFor(this, this.entity) as U[];
      if (added.length > 0) {
        // Never mutate `values`, which may be `EMPTY_FROZEN` or an already-frozen array.
        // We skip allocating a new array when `dbEntities` already contains every entity in `added`.
        // Otherwise, `[...merged]` creates an exact-sized array with no extra slots before `_buildView`
        // freezes it in place.
        const merged = new Set(dbEntities);
        for (const e of added) merged.add(e);
        if (merged.size > dbEntities.length) dbEntities = [...merged];
      }
    }
    this._applyLoad(dbEntities);
    this._resetCache();
    // TODO Clean up in em.refresh pass
    api.markRefreshed(this.entity, this.fieldName);
    api.cacheManager.onAnyLoad();
  }

  /**
   * Returns the collection's backing array or `Set` directly (zero-copy) without filtering deleted rows, running
   * visibility hooks, or freezing a view, or `undefined` when unloaded.
   */
  get loadedMembers(): readonly U[] | ReadonlySet<U> | undefined {
    return this.isLoaded ? this.#loaded : undefined;
  }

  /** Copies another EM's loaded `source` collection into this collection's state. */
  import(source: ManyToManyCollection<T, U>, findEntity: (e: U) => U): void {
    if (!source.isLoaded) fail(`${source.entity}.${source.fieldName} is not loaded`);
    // Map all source entities before mutating `this` so a throwing `findEntity` leaves this collection intact.
    const nextLoaded = mapEntities(source.#loaded!, findEntity);

    this.#flags = source.#flags;
    this.#loaded = nextLoaded;
    this._clearEdits();
    this._resetCache();
  }

  setFromOpts(others: U[]): void {
    this.#flags = IS_LOADED;
    this.#loaded = EMPTY_FROZEN;
    this._clearEdits();
    this._resetCache();
    others.forEach((o) => this.add(o));
  }

  maybeCascadeDelete(): void {
    if (this._isCascadeDelete) {
      const current = this.#loaded ?? this.#extra?.added;
      if (current) {
        // Copy `current` because deleting a member can mutate it during iteration, even before this collection loads.
        const members = [...current];
        members.forEach((e) => this.entity.em.delete(e));
      }
    }
  }

  async cleanupOnEntityDeleted(): Promise<void> {
    if (this._isCascadeDelete) return;
    const entities = await this.load({ withDeleted: true });
    entities.forEach((other) => {
      const m2m = other[this.otherFieldName] as any as ManyToManyCollection<U, T>;
      m2m.remove(this.entity);
    });
    this.#flags = IS_LOADED | (this.#flags & HAS_BEEN_SET);
    this.#loaded = EMPTY_FROZEN;
    this._clearEdits();
    this._resetCache();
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

  get meta(): EntityMetadata {
    return getMetadataForField(getMetadata(this.entity), this.fieldName);
  }

  get otherMeta(): EntityMetadata {
    return this.#field.otherMetadata();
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

  /** Clears the cached `#get` and `#extra.getWithDeleted` views without unloading the collection. */
  protected _resetCache(): void {
    this.#get = undefined;
    if (this.#extra?.getWithDeleted !== undefined) {
      this.#extra.getWithDeleted = undefined;
      this._maybeClearExtra();
    }
  }

  /** Returns a frozen view of the current members, optionally including deleted entities. */
  private _doGet(withDeleted: boolean): U[] {
    ensureNotDeleted(this.entity, "pending");
    if (this.#loaded === undefined) {
      throw new Error(`${this.entity}.${this.fieldName}.get was called when not loaded`);
    }
    this._maybeResetCache();
    const cached = withDeleted ? this.#extra?.getWithDeleted : this.#get;
    if (cached !== undefined) return cached;

    const view = this._buildView(this.#loaded, withDeleted);
    if (withDeleted) this._getExtra().getWithDeleted = view;
    else this.#get = view;
    return view;
  }

  /** Returns a frozen view of `src`, hiding deleted members when `!withDeleted`. */
  private _buildView(src: readonly U[] | Set<U>, withDeleted: boolean): U[] {
    // Relations configured with `softDeletes: "include"` keep soft-deleted members in `.get` and `.load`.
    const list = selectCollectionView(src, withDeleted, this.#field.softDeletes === "include");
    return (Object.isFrozen(list) ? list : Object.freeze(list)) as U[];
  }

  /** Clears both cached views when `CacheManager` advances past `#cacheVersion`. */
  private _maybeResetCache(): void {
    const targetId = requireCacheTargetId(this.#field, this.fieldName);
    const version = getEmInternalApi(this.entity.em).cacheManager.versionOf(targetId);
    if (this.#cacheVersion !== version) {
      this._resetCache();
      this.#cacheVersion = version;
    }
  }

  /** Merges database rows into this collection's state for initial loads, unloaded sets, and `forceReload`. */
  private _applyLoad(dbEntities: readonly U[]): void {
    if (this._isUnloadedSet) {
      this._applyLoadToUnloadedSet(dbEntities);
      return;
    }

    const added = this.#extra?.added;
    const removed = this.#extra?.removed;
    if (added || removed) {
      const dbSet = new Set(dbEntities);
      const prepended: U[] = [];
      if (added) {
        for (const e of added) {
          if (!dbSet.has(e)) {
            prepended.push(e);
            this._registerJoinRowAdd(e);
          }
        }
        // When a caller adds entities before loading, we place those entities ahead of `dbEntities`
        // in reverse order. `prepended.reverse()` keeps that order in O(n) time instead of calling
        // `unshift` on every item.
        // I.e. if a caller calls `add(t3)` then `add(t4)` before loading `[t1, t2]`, `#loaded` becomes
        // `[t4, t3, t1, t2]`.
        prepended.reverse();
      }
      // `_addMember` and `_removeMember` keep `added` and `removed` disjoint, so `removed` can only match `dbSet`.
      if (removed) {
        for (const e of removed) {
          dbSet.delete(e);
          this._registerJoinRowRemove(e);
        }
      }
      this.#flags |= IS_LOADED;
      this.#loaded = prepended.length === 0 && dbSet.size === 0 ? EMPTY_FROZEN : [...prepended, ...dbSet];
      this._clearEdits();
    } else {
      this.#flags |= IS_LOADED;
      this.#loaded = dbEntities;
    }
  }

  /** Diffs an unloaded `set()`'s desired members against `dbEntities` and queues join-row changes. */
  private _applyLoadToUnloadedSet(dbEntities: readonly U[]): void {
    // Keep matching entities from `dbEntities` in database order, then append new ones in pending order.
    const loaded = new Set(dbEntities);
    const pending = this.#loaded as Set<U>;
    for (const other of dbEntities) {
      if (!pending.has(other)) {
        loaded.delete(other);
        this._registerJoinRowRemove(other);
        this._percolateRemove(other);
      }
    }
    for (const other of pending) {
      if (!loaded.has(other)) {
        loaded.add(other);
        this._registerJoinRowAdd(other);
        this._percolateAdd(other);
      }
    }
    this.#flags = IS_LOADED | HAS_BEEN_SET;
    this.#loaded = loaded.size === 0 ? EMPTY_FROZEN : [...loaded];
  }

  /** Returns whether `set()` populated this collection and it has not yet loaded from the database. */
  private get _isUnloadedSet(): boolean {
    return this.#flags === HAS_BEEN_SET;
  }

  /** Returns `#extra`, allocating it on demand. */
  private _getExtra(): CollectionExtra<U> {
    return (this.#extra ??= newCollectionExtra<U>());
  }

  /** Clears `#extra.added` and `#extra.removed`, and releases `#extra` when its other fields are `undefined`. */
  private _clearEdits(): void {
    const extra = this.#extra;
    if (extra && (extra.added !== undefined || extra.removed !== undefined)) {
      extra.added = undefined;
      extra.removed = undefined;
      this._maybeClearExtra();
    }
  }

  /** Releases `#extra` once all four fields are undefined so read-only collections stay small. */
  private _maybeClearExtra(): void {
    const extra = this.#extra;
    if (extra && !extra.added && !extra.removed && !extra.getWithDeleted && !extra.loadPromise) {
      this.#extra = undefined;
    }
  }

  /** Returns a mutable `Set` of the loaded entities, copying a backing array on the first edit. */
  private _mutableLoaded(): Set<U> {
    const loaded = this.#loaded ?? fail(`${this.entity}.${this.fieldName} is not loaded`);
    return loaded instanceof Set ? loaded : (this.#loaded = new Set(loaded));
  }

  /** Returns whether `other` is in memory, or `undefined` when this collection is unloaded and has neither added nor removed `other`. */
  private _includesInMemory(other: U): boolean | undefined {
    if (this.#loaded !== undefined) {
      return this.#loaded instanceof Set ? this.#loaded.has(other) : this.#loaded.includes(other);
    }
    if (this.#extra?.added?.has(other)) return true;
    // Return `false` when a caller removed `other` before loading, because the database still has the join row until `em.flush`.
    if (this.#extra?.removed?.has(other)) return false;
    return undefined;
  }

  /**
   * Adds `other` in memory and, when `!percolated`, records the join row and updates the inverse side.
   *
   * Bypasses subclass visibility hooks; callers must call `_resetCache()`.
   */
  private _addMember(other: U, percolated: boolean): void {
    if (this.isLoaded) {
      if (this._includesInMemory(other)) return;
      this._mutableLoaded().add(other);
    } else if (this._isUnloadedSet) {
      (this.#loaded as Set<U>).add(other);
    } else {
      const extra = this._getExtra();
      extra.removed?.delete(other);
      (extra.added ??= new Set()).add(other);
    }
    if (!percolated) {
      this._registerJoinRowAdd(other);
      this._percolateAdd(other);
    }
  }

  /**
   * Removes `other` in memory and, when `!percolated`, records the join row and updates the inverse side.
   *
   * Bypasses subclass visibility hooks; callers must call `_resetCache()`.
   */
  private _removeMember(other: U, percolated: boolean): void {
    if (!percolated) {
      this._registerJoinRowRemove(other);
      this._percolateRemove(other);
    }
    const loaded = this.#loaded;
    if (loaded !== undefined) {
      if (loaded instanceof Set) {
        loaded.delete(other);
      } else if (loaded.includes(other)) {
        // Check `includes` first so removing an absent member does not copy a read-only array into a `Set`.
        const next = new Set(loaded);
        next.delete(other);
        this.#loaded = next;
      }
    } else {
      const extra = this._getExtra();
      extra.added?.delete(other);
      (extra.removed ??= new Set()).add(other);
    }
  }

  private _percolateAdd(other: U): void {
    (other[this.otherFieldName] as any as ManyToManyCollection<U, T>).add(this.entity, true);
  }

  private _percolateRemove(other: U): void {
    (other[this.otherFieldName] as any as ManyToManyCollection<U, T>).remove(this.entity, true);
  }

  private _registerJoinRowAdd(other: U): void {
    getEmInternalApi(this.entity.em).joinRows(this).addNew(this, this.entity, other);
  }

  private _registerJoinRowRemove(other: U): void {
    getEmInternalApi(this.entity.em).joinRows(this).addRemove(this, this.entity, other);
  }

  private get _isCascadeDelete(): boolean {
    return isCascadeDelete(this, this.fieldName);
  }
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

  override async find(id: IdOf<U>): Promise<U | undefined> {
    const value = await super.find(id);
    return this._filter(value ? [value] : [])[0];
  }

  override async includes(other: U): Promise<boolean> {
    return this._filter([other]).length > 0 && super.includes(other);
  }

  override set(values: readonly U[]): void {
    super.set(reconstructFullNewValue(this.entity, this.fieldName, values, () => super.getWithDeleted) as readonly U[]);
  }

  override add(other: U, percolated = false): void {
    if (!percolated) checkVisibleMutation(this.entity, this.fieldName, other);
    super.add(other, percolated);
  }

  override remove(other: U, percolated = false): void {
    if (!percolated) checkVisibleMutation(this.entity, this.fieldName, other);
    super.remove(other, percolated);
  }

  protected override _resetCache(): void {
    super._resetCache();
    // `_buildView` can return the same frozen backing array for `getWithDeleted` after a soft delete,
    // so reset `#visible` to force `VisibleMembersCache` to re-run `canViewEntity`.
    this.#visible.reset();
  }

  /** Projects public results without changing stored membership. */
  private _filter(values: readonly U[]): U[] {
    return filterVisible(this.entity, this.fieldName, values);
  }
}
