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
import { getPreloadedForLoad, isPreloaded } from "src/preloading/preloadedRelation.ts";
import { AbstractRelationImpl } from "src/relations/AbstractRelationImpl.ts";
import { mapEntities, selectCollectionView } from "src/relations/collectionViews.ts";
import { isCascadeDelete } from "src/relations/isCascadeDelete.ts";
import type { RelationT, RelationU } from "src/relations/RelationSymbols.ts";
import {
  VisibleMembersCache,
  checkVisibleMutation,
  filterVisible,
  replaceVisible,
} from "src/relations/relationVisibility.ts";
import { EMPTY_FROZEN, fail, remove } from "src/utils.ts";

// `#flags` holds two orthogonal bits:
//   - `0` (`!IS_LOADED && !HAS_BEEN_SET`): unloaded (edits live in `#extra`)
//   - `HAS_BEEN_SET`: pending set (`#loaded` holds the pending `Set<U>`)
//   - `IS_LOADED`: loaded (`#loaded` holds `readonly U[] | Set<U>`)
//   - `IS_LOADED | HAS_BEEN_SET`: loaded after `set()`
//
// State transitions:
//   Constructor (new entity)             → `IS_LOADED` (`EMPTY_FROZEN`)
//   Constructor (existing entity)        → `0`
//   unloaded + add/remove                → `0` (records edits in `#extra`)
//   unloaded + set                       → `HAS_BEEN_SET`
//   unloaded + load/preload              → `IS_LOADED` (merges `#extra` edits if present)
//   pending set + add/remove/set         → `HAS_BEEN_SET`
//   pending set + load/preload           → `IS_LOADED | HAS_BEEN_SET` (diffs against database rows)
//   loaded + set                         → `IS_LOADED | HAS_BEEN_SET`
//   loaded + forceReload                 → keeps current bits (replaces `#loaded` with DB rows and pending additions)
const IS_LOADED = 1;
const HAS_BEEN_SET = 2;

/** Holds rarely used fields for `ManyToManyCollection` so read-only collections stay small. */
type M2MExtra<U> = {
  added: Set<U> | undefined;
  removed: Set<U> | undefined;
  getWithDeleted: U[] | undefined;
  loadPromise: Promise<void> | undefined;
};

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
  readonly #field: ManyToManyField;
  // Stores the `IS_LOADED` and `HAS_BEEN_SET` bits defined above.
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
  #extra: M2MExtra<U> | undefined;

  // I.e. when entity = Book:
  // fieldName == tags, because it's our collection to tags
  // columnName = book_id, what we use as the `where book_id = us` to find our join table rows
  // otherFieldName = books, how tags points to us
  // otherColumnName = tag_id, how the other side finds its join table rows
  constructor(entity: T, field: ManyToManyField) {
    super(entity);
    this.#field = field;
    if (getInstanceData(entity).isOrWasNew) {
      this.#flags = IS_LOADED;
      this.#loaded = EMPTY_FROZEN;
    } else {
      this.#flags = 0;
    }
  }

  async load(opts: { withDeleted?: boolean; forceReload?: boolean } = {}): Promise<ReadonlyArray<U>> {
    ensureNotDeleted(this.entity, "pending");
    if (!this.isLoaded || (opts.forceReload && !this.entity.isNewEntity)) {
      if (this.isPreloaded) {
        this.preload();
      } else {
        const loadPromise = (this._getExtra().loadPromise ??= manyToManyBatchLoader(this.entity.em, this)
          .load({
            columnName: this.columnName,
            entity: this.entity,
          })
          .then(() => this.preload())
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
    }
    return opts.withDeleted ? this.getWithDeleted : this.get;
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

  add(other: U, percolated = false): void {
    ensureNotDeleted(this.entity);
    this._addMember(other, percolated);
    this.resetCache();
  }

  remove(other: U, percolated = false): void {
    ensureNotDeleted(this.entity, "pending");
    this._removeMember(other, percolated);
    this.resetCache();
  }

  get isLoaded(): boolean {
    return (this.#flags & IS_LOADED) !== 0;
  }

  /** Clears the cached `#get` and `#extra.getWithDeleted` views without unloading the collection. */
  protected resetCache(): void {
    this.#get = undefined;
    if (this.#extra?.getWithDeleted !== undefined) {
      this.#extra.getWithDeleted = undefined;
      this._maybeClearExtra();
    }
  }

  get isPreloaded(): boolean {
    return isPreloaded(this);
  }

  preload(): void {
    // `getPreloadedForLoad` checks `isLoaded` and `hasBeenSet` to skip invalidating caches on a first load.
    // Call it before `_applyLoad` sets `IS_LOADED`.
    const preloaded = getPreloadedForLoad<U>(this);
    if (preloaded) {
      let dbEntities: readonly U[] = preloaded;
      // `manyToManyBatchLoader` excludes pending `JoinRows` additions so unloaded collections can merge
      // `#extra.added` without duplicates. A reload or pending set has no `#extra.added`, so merge pending
      // `JoinRows` additions here before `_applyLoad` runs.
      // I.e. after `tags.add(t)` and `tags.set([])`, merging `t` here lets `_applyLoad` diff it out and
      // cancel the pending insert.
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
      this._applyLoad(dbEntities);
      this.resetCache();
      getEmInternalApi(this.entity.em).cacheManager.onAnyLoad();
    }
  }

  /** Copies another EM's loaded `source` collection into this collection's state. */
  import(source: ManyToManyCollection<T, U>, findEntity: (e: U) => U): void {
    if (!source.isLoaded) fail(`${source.entity}.${source.fieldName} is not loaded`);
    // Map all source entities before mutating `this` so a throwing `findEntity` leaves this collection intact.
    const nextLoaded = mapEntities(source.#loaded!, findEntity);

    this.#flags = source.#flags;
    this.#loaded = nextLoaded;
    this._clearEdits();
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

  /** Clears both cached views when `CacheManager` advances past `#cacheVersion`. */
  private _maybeResetCache(): void {
    const targetId = requireCacheTargetId(this.#field, this.fieldName);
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
    this.resetCache();
  }

  removeAll(): void {
    ensureNotDeleted(this.entity);
    if (!this.isLoaded) {
      throw new Error("removeAll was called when not loaded");
    }
    this.set([]);
  }

  // impl details

  setFromOpts(others: U[]): void {
    this.#flags = IS_LOADED;
    this.#loaded = EMPTY_FROZEN;
    this._clearEdits();
    this.resetCache();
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
    return (this.#flags & HAS_BEEN_SET) !== 0;
  }

  toString(): string {
    return `OneToManyCollection(entity: ${this.entity}, fieldName: ${this.fieldName}, otherType: ${this.otherMeta.type}, otherFieldName: ${this.otherFieldName})`;
  }

  /** Returns whether `set()` populated this collection and it has not yet loaded from the database. */
  private get _isUnloadedSet(): boolean {
    return this.#flags === HAS_BEEN_SET;
  }

  /** Returns `#extra`, allocating it on demand. */
  private _getExtra(): M2MExtra<U> {
    // Initialize all four fields upfront so every `M2MExtra` object shares one V8 hidden class.
    return (this.#extra ??= {
      added: undefined,
      removed: undefined,
      getWithDeleted: undefined,
      loadPromise: undefined,
    });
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

  /** Returns whether `other` is in memory, or `undefined` when this collection is unloaded and has not added `other`. */
  private _includesInMemory(other: U): boolean | undefined {
    if (this.#loaded !== undefined) {
      return this.#loaded instanceof Set ? this.#loaded.has(other) : this.#loaded.includes(other);
    }
    return this.#extra?.added?.has(other) ? true : undefined;
  }

  /**
   * Adds `other` in memory and, when `!percolated`, records the join row and updates the inverse side.
   *
   * Bypasses subclass visibility hooks; callers must call `resetCache()`.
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
   * Bypasses subclass visibility hooks; callers must call `resetCache()`.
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

  /** Merges database rows into this collection's state for initial loads, unloaded sets, and `forceReload`. */
  private _applyLoad(dbEntities: readonly U[]): void {
    if (this._isUnloadedSet) {
      this._applyLoadToUnloadedSet(dbEntities);
      return;
    }

    const added = this.#extra?.added;
    const removed = this.#extra?.removed;
    if (added || removed) {
      const loaded = [...dbEntities];
      if (added) {
        for (const e of added) {
          if (!loaded.includes(e)) {
            loaded.unshift(e);
            this._registerJoinRowAdd(e);
          }
        }
      }
      if (removed) {
        for (const e of removed) {
          remove(loaded, e);
          this._registerJoinRowRemove(e);
        }
      }
      // Copy `loaded` via spread to trim growth slack before `_buildView` freezes it; see `preload`.
      this.#flags |= IS_LOADED;
      this.#loaded = loaded.length === 0 ? EMPTY_FROZEN : [...loaded];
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
