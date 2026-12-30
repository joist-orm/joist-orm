import { getDbId } from "src/BaseEntity.ts";
import { oneToManyBatchLoader } from "src/batchloaders/oneToManyBatchLoader.ts";
import { requireCacheTargetId } from "src/CacheTargets.ts";
import { oneToManyFindDataLoader } from "src/dataloaders/oneToManyFindDataLoader.ts";
import {
  type EntityManager,
  type EntityManagerInternalApi,
  hasVisibilityHook,
  sameEntityForField,
} from "src/EntityManager.ts";
import { getStoredField } from "src/fields.ts";
import {
  type Collection,
  type DbId,
  type Entity,
  type EntityMetadata,
  type IdOf,
  type OneToManyField,
  appendStack,
  ensureNotDeleted,
  getEmInternalApi,
  getInstanceData,
  getMetadata,
  getMetadataForField,
  isEntity,
  toDbId,
} from "src/index.ts";
import { isDeleted } from "src/InstanceData.ts";
import { lazyField } from "src/newEntity.ts";
import { getPreloadedForLoad, isPreloaded } from "src/preloading/preloadedRelation.ts";
import { AbstractRelationImpl } from "src/relations/AbstractRelationImpl.ts";
import { type CollectionExtra, HAS_BEEN_SET, IS_LOADED, newCollectionExtra } from "src/relations/Collection.ts";
import { mapEntities, selectCollectionView } from "src/relations/collectionViews.ts";
import { isCascadeDelete } from "src/relations/isCascadeDelete.ts";
import { type ManyToOneReferenceImpl } from "src/relations/ManyToOneReference.ts";
import type { RelationT, RelationU } from "src/relations/RelationSymbols.ts";
import { VisibleMembersCache, filterVisible, reconstructFullNewValue } from "src/relations/relationVisibility.ts";
import { runInTrustedContext } from "src/trusted.ts";
import { EMPTY_FROZEN, compareReferenceKeys, compareValues } from "src/utils.ts";

/** An alias for creating `OneToManyCollection`s. */
export function hasMany<T extends Entity, U extends Entity>(): Collection<T, U> {
  return lazyField((entity: T, _fieldName, field: OneToManyField) => {
    // Metadata discovery also constructs relations, using an entity without an EM.
    const Relation = hasVisibilityHook(entity) ? PluginOneToManyCollection : OneToManyCollection;
    return new Relation<T, U>(entity, field);
  });
}

/** Tracks the "many" side of a one-to-many relation. */
export class OneToManyCollection<T extends Entity, U extends Entity>
  extends AbstractRelationImpl<T, U[]>
  implements Collection<T, U>
{
  declare [RelationT]: T;
  declare [RelationU]: U;

  readonly #field: OneToManyField;
  // See `Collection.ts` for the load states shared with `ManyToManyCollection`.
  #flags: number;
  // Records `CacheManager`'s version from the last `_maybeResetCache()` call, or `-1` before syncing.
  #cacheVersion = -1;
  // While loaded, holds a read-only array so `_buildView` can freeze clean results in place.
  // The first edit calls `_mutableLoaded()` to copy that array into a `Set`.
  // While pending-set, holds the pending `Set`; while unloaded, stays `undefined`.
  #loaded: readonly U[] | Set<U> | undefined;
  // Caches the `.get` view directly on the collection so read-only `.get` calls never allocate `#extra`.
  #get: U[] | undefined;
  // `_getExtra()` allocates this on demand, and `_maybeClearExtra()` releases it once all four fields are `undefined`.
  #extra: CollectionExtra<U> | undefined;

  constructor(entity: T, field: OneToManyField) {
    super(entity);
    this.#field = field;
    if (getInstanceData(entity).isOrWasNew) {
      this.#flags = IS_LOADED;
      this.#loaded = EMPTY_FROZEN;
    } else {
      this.#flags = 0;
      const pending = getEmInternalApi(entity.em).pendingPercolate.take(entity, this.fieldName);
      if (pending && (pending.adds.length > 0 || pending.removes.length > 0)) {
        const extra = this._getExtra();
        if (pending.adds.length > 0) extra.added = new Set(pending.adds as U[]);
        if (pending.removes.length > 0) extra.removed = new Set(pending.removes as U[]);
      }
    }
  }

  async load(opts?: { withDeleted?: boolean; forceReload?: boolean }): Promise<readonly U[]> {
    ensureNotDeleted(this.entity, "pending");
    if (!this.isLoaded || (opts?.forceReload && !this.entity.isNewEntity)) {
      if (this.isPreloaded) {
        this.preload();
      } else {
        const loadPromise = (this._getExtra().loadPromise ??= oneToManyBatchLoader(this.entity.em, this)
          .load(this.entity)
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
    // Loaded and pending-set collections store members in `#loaded`; unloaded collections only know `#extra.added`.
    const inMemory = this.#loaded ?? this.#extra?.added;
    if (inMemory) {
      for (const u of inMemory) {
        if (getDbId(u) === otherId) return u;
      }
    }
    // A pending `set()` already defines the full membership, even before Joist diffs it against the database.
    if (this.#loaded !== undefined) return undefined;
    // Return `undefined` when a caller removed this child before loading, because the database still has
    // the old foreign key until `em.flush`.
    const removed = this.#extra?.removed;
    if (removed) {
      for (const u of removed) {
        if (getDbId(u) === otherId) return undefined;
      }
    }
    const ownerId = getDbId(this.entity);
    if (ownerId === undefined) return undefined;
    return oneToManyFindDataLoader(this.entity.em, this)
      .load({ otherId, ownerId })
      .catch(function find(err) {
        throw appendStack(err, new Error());
      });
  }

  async includes(other: U): Promise<boolean> {
    // A child loaded after `set()` still points at its old parent until Joist reconciles the pending set.
    if (this._isUnloadedSet) return (this.#loaded as Set<U>).has(other);
    return sameEntityForField(
      this.otherMeta.allFields[this.otherFieldName],
      getStoredField(other, this.otherFieldName),
      this.entity,
    );
  }

  set(values: readonly U[]): void {
    ensureNotDeleted(this.entity);
    if (this.isLoaded) {
      this.#flags |= HAS_BEEN_SET;
      let valuesSet = new Set(values);

      if (this._shouldDeleteRemoved) {
        const implicitlyDeleted = [...this.#loaded!].filter((e) => !valuesSet.has(e));
        implicitlyDeleted.forEach((e) => this.entity.em.delete(e));
        // Keep implicitly deleted children in `#loaded` so `getWithDeleted` still includes them.
        values = [...values, ...implicitlyDeleted];
        valuesSet = new Set(values);
      }

      const loaded = new Set(this.#loaded!);
      for (const other of loaded) {
        if (!valuesSet.has(other)) this.remove(other);
      }
      for (const other of values) {
        if (!loaded.has(other)) this.add(other);
      }
    } else {
      // Switch to pending-set and clear prior unloaded edits before percolating.
      // That way, nested `add` or `removeIfLoaded` calls update the pending set instead of leaving stale `#extra` entries.
      const pending = new Set(values);
      this.#loaded = pending;
      this.#flags = HAS_BEEN_SET;
      this._clearEdits();
      getEmInternalApi(this.entity.em).pendingLoads.add(this);
      this._percolatePendingSet(pending);
    }
    this._registerAsMutated();
  }

  add(other: U): void {
    ensureNotDeleted(this.entity);
    if (this._isUnloadedSet) {
      (this.#loaded as Set<U>).add(other);
    } else {
      if (this.isLoaded) {
        this._mutableLoaded().add(other);
      }
      const extra = this._getExtra();
      (extra.added ??= new Set()).add(other);
      extra.removed?.delete(other);
    }
    this._percolateAdd(other);
    this._registerAsMutated();
  }

  remove(other: U, opts: { requireLoaded: boolean } = { requireLoaded: true }): void {
    ensureNotDeleted(this.entity, "pending");
    // A pending-set collection is unloaded, but `set()` already supplied its members so `remove()` can edit them.
    if (this.#loaded === undefined && opts.requireLoaded) {
      throw new Error("remove was called when not loaded");
    }
    this._removeFromState(other);
    this._percolateRemove(other);
    this._registerAsMutated();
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

  get isPreloaded(): boolean {
    return isPreloaded(this);
  }

  preload(): void {
    // `getPreloadedForLoad` checks `isLoaded` and `hasBeenSet` to skip invalidating caches on a first load.
    // Call it before `_applyLoad` sets `IS_LOADED`.
    const preloaded = getPreloadedForLoad<U>(this);
    if (preloaded) {
      this._applyLoad(preloaded);
      getEmInternalApi(this.entity.em).cacheManager.onAnyLoad();
    }
  }

  /**
   * Returns the collection's backing array or `Set` directly (zero-copy) without sorting, filtering deleted rows,
   * running visibility hooks, or freezing a view, or `undefined` when unloaded.
   */
  get loadedMembers(): readonly U[] | ReadonlySet<U> | undefined {
    return this.isLoaded ? this.#loaded : undefined;
  }

  /** Copies another EM's `source` collection into this collection's state. */
  import(source: OneToManyCollection<T, U>, findEntity: (e: U) => U): void {
    const srcExtra = source.#extra;
    let nextLoaded: readonly U[] | Set<U> | undefined;
    let nextAdded: Set<U> | undefined;
    let nextRemoved: Set<U> | undefined;

    // Map all source entities before mutating `this` so a throwing `findEntity` leaves this collection intact.
    if (source._isUnloadedSet) {
      nextLoaded = mapEntitySet(source.#loaded as Set<U>, findEntity);
    } else {
      if (source.isLoaded) {
        nextLoaded = mapEntities(source.#loaded!, findEntity);
      }
      if (srcExtra?.added && srcExtra.added.size > 0) {
        nextAdded = mapEntitySet(srcExtra.added, findEntity);
      }
      if (srcExtra?.removed && srcExtra.removed.size > 0) {
        nextRemoved = mapEntitySet(srcExtra.removed, findEntity);
      }
    }

    this.#flags = source.#flags;
    this.#loaded = nextLoaded;
    if (nextAdded || nextRemoved) {
      const extra = this._getExtra();
      extra.added = nextAdded;
      extra.removed = nextRemoved;
    } else {
      this._clearEdits();
    }
    if (source._isUnloadedSet) {
      // Add to `pendingLoads` so `em.flush()` diffs the pending set against the database.
      // Skip percolation because the imported children already point to this entity.
      getEmInternalApi(this.entity.em).pendingLoads.add(this);
    }
    this._resetCache();
  }

  setFromOpts(others: U[]): void {
    this.#flags = IS_LOADED;
    this.#loaded = EMPTY_FROZEN;
    this._clearEdits();
    this._resetCache();
    others.forEach((o) => this.add(o));
  }

  removeIfLoaded(other: U): void {
    this._removeFromState(other);
    this._registerAsMutated();
  }

  // `entity.changes` reads these edits before flush. A pending `set()` supplies all proposed additions.
  added(): U[] {
    if (this._isUnloadedSet) {
      return [...(this.#loaded as Set<U>)];
    }
    return this.#extra?.added ? [...this.#extra.added] : [];
  }

  removed(): U[] {
    return this.#extra?.removed ? [...this.#extra.removed] : [];
  }

  /** Clears tracked additions and removals after `em.flush` saves them. */
  resetAddedRemoved(): void {
    this._clearEdits();
  }

  maybeCascadeDelete(): void {
    if (this._isCascadeDelete) {
      const current = this.#loaded ?? this.#extra?.added;
      if (current) {
        // Copy `current` because deleting a child can mutate `#loaded` or `#extra.added` during iteration.
        for (const e of [...current]) this.entity.em.delete(e);
      }
    }
  }

  // We already unhooked all children in our addedBeforeLoaded list; now load the full list if necessary.
  async cleanupOnEntityDeleted(): Promise<void> {
    // if we are going to delete this relation as well, then we don't need to clean it up
    if (this._isCascadeDelete) return;
    const current = await this.load({ withDeleted: true });
    const otherField = this.otherMeta.allFields[this.otherFieldName];
    for (const other of current) {
      if (sameEntityForField(otherField, getStoredField(other, this.otherFieldName), this.entity)) {
        this._getOtherRelation(other).set(undefined);
      }
    }
    this.#flags = IS_LOADED;
    this.#loaded = EMPTY_FROZEN;
    this._clearEdits();
    this._resetCache();
  }

  get fieldName(): keyof T & string {
    return this.#field.fieldName as keyof T & string;
  }

  get otherFieldName(): keyof U & string {
    return this.#field.otherFieldName as keyof U & string;
  }

  get meta(): EntityMetadata {
    return getMetadataForField(getMetadata(this.entity), this.fieldName);
  }

  get otherMeta(): EntityMetadata {
    return this.#field.otherMetadata();
  }

  get otherColumnName(): string {
    return this.#field.otherColumnName;
  }

  protected _resetCache(): void {
    this.#get = undefined;
    if (this.#extra?.getWithDeleted !== undefined) {
      this.#extra.getWithDeleted = undefined;
      this._maybeClearExtra();
    }
  }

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

  /** Returns a frozen view of `src`, hiding deleted members when `!withDeleted` and sorting if configured. */
  private _buildView(src: readonly U[] | Set<U>, withDeleted: boolean): U[] {
    // Relations configured with `softDeletes: "include"` keep soft-deleted members in `.get` and `.load`.
    let list = selectCollectionView(src, withDeleted, this.#field.softDeletes === "include");

    const orderBy = this.#field.orderBy;
    if (orderBy && list.length > 1) {
      const { field, direction } = orderBy;
      const sortField = this.otherMeta.allFields[field];
      // A "direct" sort field is a stored, non-derived, non-lazy column we can read straight from `getStoredField`
      // without invoking public getters, warming `__values`, running visibility hooks, or allocating relation wrappers.
      const isDirectPrimitiveOrEnum =
        (sortField?.kind === "primitive" && !sortField.derived && !sortField.lazy) ||
        (sortField?.kind === "enum" && !sortField.derived);
      const isDirectM2o = sortField?.kind === "m2o" && !sortField.derived;
      const isDirectSortField = isDirectPrimitiveOrEnum || isDirectM2o;
      const compare = isDirectM2o
        ? makeM2oComparator<U>(this.entity.em, field, sortField.otherMetadata(), direction)
        : makeComparator<U>(field, direction, isDirectPrimitiveOrEnum);
      // When `list === src`, `list` aliases `#loaded`, so `sortView` copies it before reordering.
      const isBackingArray = list === src;
      // Direct sort fields read stored values and already bypass visibility hooks.
      // Run other sort keys (reactive, lazy, or non-direct references) in trusted context so visibility rules cannot
      // change the order.
      list =
        !isDirectSortField && hasVisibilityHook(this.entity)
          ? runInTrustedContext(() => sortView(list, isBackingArray, compare))
          : sortView(list, isBackingArray, compare);
    }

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

    const wasLoaded = this.isLoaded;
    this.#flags |= IS_LOADED;
    const added = this.#extra?.added;
    const removed = this.#extra?.removed;
    if ((added && added.size > 0) || (removed && removed.size > 0)) {
      // Start from `dbEntities` without mutating it, then append unflushed adds and drop unflushed removes.
      // I.e., if the database returns `[b1, b2]` while `b3` is added and `b1` is removed, the result is `[b2, b3]`.
      const merged = new Set(dbEntities);
      if (added) {
        for (const other of added) merged.add(other);
      }
      if (removed) {
        for (const other of removed) merged.delete(other);
      }
      this.#loaded = merged.size === 0 ? EMPTY_FROZEN : [...merged];
    } else {
      this.#loaded = dbEntities;
    }
    if (wasLoaded) {
      this._resetCache();
    }
  }

  /** Diffs an unloaded `set()`'s desired members against `dbEntities`, detaching or deleting removed rows. */
  private _applyLoadToUnloadedSet(dbEntities: readonly U[]): void {
    const pending = this.#loaded as Set<U>;
    let added: Set<U> | undefined;
    if (pending.size > 0) {
      const dbSet = new Set(dbEntities);
      for (const other of pending) {
        if (!dbSet.has(other)) (added ??= new Set()).add(other);
      }
    }
    let removed: Set<U> | undefined;
    for (const other of dbEntities) {
      if (!pending.has(other)) (removed ??= new Set()).add(other);
    }

    const deleteRemoved = removed !== undefined && this._shouldDeleteRemoved;
    if (removed && !deleteRemoved) {
      // Detach removed children while still in unloaded-set so re-entrant `removeIfLoaded` hits O(1) `Set.delete`.
      for (const other of removed) {
        this._percolateRemove(other);
      }
    }

    this.#flags = IS_LOADED | HAS_BEEN_SET;
    this.#loaded = pending.size === 0 ? EMPTY_FROZEN : [...pending];
    if (added || removed) {
      const extra = this._getExtra();
      extra.added = added;
      extra.removed = removed;
    }

    if (removed && deleteRemoved) {
      // Delete removed children after committing `#loaded` and `#extra` so `beforeDelete` hooks see the final state.
      for (const other of removed) {
        this.entity.em.delete(other);
      }
    }
    this._resetCache();
  }

  /** Returns whether `set()` populated this collection before it loaded from the database. */
  private get _isUnloadedSet(): boolean {
    return this.#flags === HAS_BEEN_SET;
  }

  /** Returns `#extra`, allocating it on demand. */
  private _getExtra(): CollectionExtra<U> {
    return (this.#extra ??= newCollectionExtra<U>());
  }

  /** Clears tracked adds and removes on `#extra` and releases `#extra` when no other fields remain. */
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
    const loaded = this.#loaded!;
    return loaded instanceof Set ? loaded : (this.#loaded = new Set(loaded));
  }

  /** Removes `other` from our in-memory collection state without percolating to the inverse side. */
  private _removeFromState(other: U): void {
    if (this._isUnloadedSet) {
      (this.#loaded as Set<U>).delete(other);
    } else {
      if (this.isLoaded) {
        if (this.#loaded instanceof Set) {
          this.#loaded.delete(other);
        } else if (this.#loaded!.includes(other)) {
          // Check `includes` first so removing an absent child does not copy a read-only array into a `Set`.
          this._mutableLoaded().delete(other);
        }
      }
      const extra = this._getExtra();
      extra.added?.delete(other);
      (extra.removed ??= new Set()).add(other);
    }
  }

  /** Updates inverse m2o references for a pending `set()`, adding new members and detaching prior in-memory members. */
  private _percolatePendingSet(pending: Set<U>): void {
    for (const other of pending) {
      this._percolateAdd(other);
    }
    const otherField = this.otherMeta.allFields[this.otherFieldName];
    for (const other of getEmInternalApi(this.entity.em).getEntities(this.otherMeta.cstr) as readonly U[]) {
      if (pending.has(other)) continue;
      // Read the stored foreign key directly so we don't instantiate a reference on every unrelated entity in memory.
      if (sameEntityForField(otherField, getStoredField(other, this.otherFieldName), this.entity)) {
        this._percolateRemove(other);
      }
    }
  }

  private _percolateAdd(other: U): void {
    this._getOtherRelation(other).set(this.entity);
  }

  private _percolateRemove(other: U): void {
    this._getOtherRelation(other).set(undefined);
  }

  private _registerAsMutated(): void {
    this._resetCache();
    getEmInternalApi(this.entity.em).mutatedCollections.add(this);
  }

  /** Returns whether removing a child must delete it because the relation cascades deletes and the FK is immutable. */
  private get _shouldDeleteRemoved(): boolean {
    return this._isCascadeDelete && Boolean(this.otherMeta.allFields[this.otherFieldName].immutable);
  }

  /** Returns the other relation that points back at us, i.e. we're `Author.image` and this is `Image.author_id`. */
  private _getOtherRelation(other: U): ManyToOneReferenceImpl<U, T, any> {
    return (other as U)[this.otherFieldName] as any;
  }

  private get _isCascadeDelete(): boolean {
    return isCascadeDelete(this, this.fieldName);
  }
}

/** Selected once, when a relation is first accessed; late plugins do not upgrade existing relations. */
class PluginOneToManyCollection<T extends Entity, U extends Entity> extends OneToManyCollection<T, U> {
  readonly #visible = new VisibleMembersCache<U>(this);

  override get get(): U[] {
    return this.#visible.read(super.get);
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

  protected override _resetCache(): void {
    super._resetCache();
    this.#visible.reset();
  }

  /** Projects public results without changing the collection's complete state. */
  private _filter(values: readonly U[]): U[] {
    return filterVisible(this.entity, this.fieldName, values);
  }
}

/** Builds the `orderBy` comparator once per sort so each comparison skips checking the field kind. */
function makeComparator<U extends Entity>(
  field: string,
  direction: "ASC" | "DESC",
  isDirect: boolean,
): (a: U, b: U) => number {
  return isDirect
    ? (a, b) => compareValues(getStoredField(a, field), getStoredField(b, field), direction)
    : (a, b) => compareValues((a as any)[field], (b as any)[field], direction);
}

/**
 * Builds an `orderBy` comparator for a non-derived `m2o` field. The comparator reads stored foreign keys directly,
 * matching `compareValues` without instantiating `ManyToOneReference`.
 */
function makeM2oComparator<U extends Entity>(
  em: EntityManager,
  field: string,
  targetMeta: EntityMetadata,
  direction: "ASC" | "DESC",
): (a: U, b: U) => number {
  const api = getEmInternalApi(em);
  const d = direction === "ASC" ? 1 : -1;
  return (a, b) => compareStoredM2o(getStoredField(a, field), getStoredField(b, field), d, api, targetMeta);
}

/**
 * Compares two stored `m2o` values (`DbId | Entity | undefined`) in the same order as `compareValues` on
 * `ManyToOneReference` (see `compareReferenceKeys`).
 */
function compareStoredM2o(
  rawA: unknown,
  rawB: unknown,
  d: number,
  api: EntityManagerInternalApi,
  targetMeta: EntityMetadata,
): number {
  let aIsNew = false;
  let aHasDbId = false;
  let aKey: DbId | string | undefined;
  if (rawA !== undefined) {
    if (isEntity(rawA)) {
      // Match `ManyToOneReference._current(false)`, which hides a target entity pending a hard delete as `undefined`.
      if (!isDeleted(rawA)) {
        aIsNew = rawA.isNewEntity;
        const dbId = getDbId(rawA);
        aHasDbId = dbId !== undefined;
        aKey = dbId ?? rawA.$clientId;
      }
    } else {
      // A field can hold a preassigned `DbId` for a new entity, so look up `entity` to detect `isNewEntity`.
      // Keep `aHasDbId`/`aKey` even when `entity` is deleted, matching `ManyToOneReference.idDbMaybe`.
      const entity = api.getEntityByDbId(targetMeta, rawA as DbId);
      aIsNew = entity !== undefined && !isDeleted(entity) && entity.isNewEntity;
      aHasDbId = true;
      aKey = rawA as DbId;
    }
  }

  let bIsNew = false;
  let bHasDbId = false;
  let bKey: DbId | string | undefined;
  if (rawB !== undefined) {
    if (isEntity(rawB)) {
      if (!isDeleted(rawB)) {
        bIsNew = rawB.isNewEntity;
        const dbId = getDbId(rawB);
        bHasDbId = dbId !== undefined;
        bKey = dbId ?? rawB.$clientId;
      }
    } else {
      const entity = api.getEntityByDbId(targetMeta, rawB as DbId);
      bIsNew = entity !== undefined && !isDeleted(entity) && entity.isNewEntity;
      bHasDbId = true;
      bKey = rawB as DbId;
    }
  }

  return compareReferenceKeys(aIsNew, aHasDbId, aKey, bIsNew, bHasDbId, bKey, d);
}

/** Returns `list` sorted by `compare`. */
function sortView<U>(list: readonly U[], isBackingArray: boolean, compare: (a: U, b: U) => number): readonly U[] {
  if (isBackingArray) {
    // `list` aliases `#loaded`, which may be frozen or shared across views.
    // Return it as-is when already ordered, or copy before sorting so we never mutate `#loaded`.
    if (isSorted(list, compare)) return list;
    return [...list].sort(compare);
  }
  return (list as U[]).sort(compare);
}

/** Returns whether `list` is already ordered according to `compare`. */
function isSorted<U>(list: readonly U[], compare: (a: U, b: U) => number): boolean {
  for (let i = 1; i < list.length; i++) {
    if (compare(list[i - 1], list[i]) > 0) return false;
  }
  return true;
}

/** Maps a `Set` of entities into a fresh `Set` using `findEntity`. */
function mapEntitySet<U extends Entity>(entities: Set<U>, findEntity: (e: U) => U): Set<U> {
  const result = new Set<U>();
  for (const e of entities) result.add(findEntity(e));
  return result;
}
