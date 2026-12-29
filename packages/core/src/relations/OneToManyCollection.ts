import { getDbId } from "src/BaseEntity.ts";
import { oneToManyBatchLoader } from "src/batchloaders/oneToManyBatchLoader.ts";
import { oneToManyFindDataLoader } from "src/dataloaders/oneToManyFindDataLoader.ts";
import { hasVisibilityHook, sameEntityForField } from "src/EntityManager.ts";
import { getStoredField } from "src/fields.ts";
import {
  type Collection,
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
  toDbId,
} from "src/index.ts";
import { lazyField } from "src/newEntity.ts";
import { getPreloadedForLoad, isPreloaded } from "src/preloading/preloadedRelation.ts";
import { AbstractRelationImpl } from "src/relations/AbstractRelationImpl.ts";
import { selectCollectionView } from "src/relations/collectionViews.ts";
import { isCascadeDelete } from "src/relations/isCascadeDelete.ts";
import { type ManyToOneReferenceImpl } from "src/relations/ManyToOneReference.ts";
import type { RelationT, RelationU } from "src/relations/RelationSymbols.ts";
import { VisibleMembersCache, filterVisible, replaceVisible } from "src/relations/relationVisibility.ts";
import { runInTrustedContext } from "src/trusted.ts";
import { EMPTY_FROZEN, compareValues, fail } from "src/utils.ts";

// `#flags` holds two orthogonal bits:
//   - `0` (`!IS_LOADED && !HAS_BEEN_SET`): unloaded (edits live in `#extra`)
//   - `HAS_BEEN_SET`: pending set (`#loaded` holds the pending `Set<U>`)
//   - `IS_LOADED`: loaded (`#loaded` holds `readonly U[] | Set<U>`)
//   - `IS_LOADED | HAS_BEEN_SET`: loaded after `set()`
//
// State transitions:
//   Constructor (new entity)             → `IS_LOADED` (`EMPTY_FROZEN`)
//   Constructor (existing entity)        → `0` (copies pending percolates into `#extra`)
//   unloaded + add/remove                → `0` (records edits in `#extra`)
//   unloaded + set                       → `HAS_BEEN_SET`
//   unloaded + load/preload              → `IS_LOADED` (merges `#extra` edits if present)
//   pending set + add/remove/set         → `HAS_BEEN_SET`
//   pending set + load/preload           → `IS_LOADED | HAS_BEEN_SET` (diffs against database rows)
//   loaded + forceReload                 → `IS_LOADED` (reapplies unflushed `#extra` edits)
const IS_LOADED = 1;
const HAS_BEEN_SET = 2;

/** Holds rarely used fields for `OneToManyCollection` so read-only collections stay small. */
type O2MExtra<U> = {
  added: Set<U> | undefined;
  removed: Set<U> | undefined;
  allSorted: U[] | undefined;
  loadPromise: Promise<void> | undefined;
};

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
  cacheTargetId?: number;
  readonly #field: OneToManyField;
  // Stores the `IS_LOADED` and `HAS_BEEN_SET` bits defined above.
  #flags: number;
  // Records `CacheManager`'s version when we cached `#getSorted` or `#extra.allSorted`, or `-1` when uncached.
  #cacheVersion = -1;
  // While loaded, holds a read-only array so `#buildView` can freeze clean results in place.
  // The first edit calls `_mutableLoaded()` to copy that array into a `Set`.
  // While pending-set, holds the pending `Set`; while unloaded, stays `undefined`.
  #loaded: readonly U[] | Set<U> | undefined;
  // Caches the `.get` view directly on the collection so read-only `.get` calls never allocate `#extra`.
  #getSorted: U[] | undefined;
  // `_getExtra()` allocates this object on demand, and `_maybeClearExtra()` clears it once all four fields are undefined.
  #extra: O2MExtra<U> | undefined;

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

  // opts is an internal parameter
  async load(opts: { withDeleted?: boolean; forceReload?: boolean } = {}): Promise<readonly U[]> {
    ensureNotDeleted(this.entity, "pending");
    if (!this.isLoaded || (opts.forceReload && !this.entity.isNewEntity)) {
      if (this.isPreloaded) {
        this.preload();
      } else {
        const loadPromise = (this._getExtra().loadPromise ??= oneToManyBatchLoader(this.entity.em, this).load(
          this.entity,
        ));
        await loadPromise
          .then(() => this.preload())
          .catch(function load(err: any) {
            throw appendStack(err as Error, new Error());
          })
          .finally(() => {
            if (this.#extra?.loadPromise === loadPromise) {
              this.#extra.loadPromise = undefined;
              this._maybeClearExtra();
            }
          });
      }
    }
    return opts?.withDeleted ? this.getWithDeleted : this.get;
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
    if (this.isLoaded) return undefined;
    const ownerId = getDbId(this.entity);
    if (ownerId === undefined) return undefined;
    return oneToManyFindDataLoader(this.entity.em, this)
      .load({ otherId, ownerId })
      .catch(function find(err) {
        throw appendStack(err, new Error());
      });
  }

  async includes(other: U): Promise<boolean> {
    return sameEntityForField(
      this.otherMeta.allFields[this.otherFieldName],
      getStoredField(other, this.otherFieldName),
      this.entity,
    );
  }

  get isLoaded(): boolean {
    return (this.#flags & IS_LOADED) !== 0;
  }

  protected resetCache(): void {
    this.#getSorted = undefined;
    if (this.#extra?.allSorted !== undefined) {
      this.#extra.allSorted = undefined;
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
      this._applyLoad(preloaded);
      getEmInternalApi(this.entity.em).cacheManager.onAnyLoad();
    }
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
    this.resetCache();
  }

  // todo: this only be a readonly U[]
  get get(): U[] {
    return this._doGet(false);
  }

  get getWithDeleted(): U[] {
    return this._doGet(true);
  }

  private _doGet(withDeleted: boolean): U[] {
    ensureNotDeleted(this.entity, "pending");
    if (this.#loaded === undefined) {
      throw new Error("get was called when not loaded");
    }
    this._maybeResetCache();
    const cached = withDeleted ? this.#extra?.allSorted : this.#getSorted;
    if (cached !== undefined) return cached;

    const sorted = this._buildView(this.#loaded, withDeleted);
    if (withDeleted) this._getExtra().allSorted = sorted;
    else this.#getSorted = sorted;
    return sorted;
  }

  /** Clears both cached views when `CacheManager` advances past `#cacheVersion`. */
  private _maybeResetCache(): void {
    const targetId = this.cacheTargetId ?? fail(`Missing cache target id for ${this.fieldName}`);
    const version = getEmInternalApi(this.entity.em).cacheManager.versionOf(targetId);
    if (this.#cacheVersion !== version) {
      this.resetCache();
      this.#cacheVersion = version;
    }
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
    this.registerAsMutated();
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
    this.percolateAdd(other);
    this.registerAsMutated();
  }

  remove(other: U, opts: { requireLoaded: boolean } = { requireLoaded: true }): void {
    ensureNotDeleted(this.entity, "pending");
    // A pending-set collection is unloaded, but `set()` already supplied its members so `remove()` can edit them.
    if (this.#loaded === undefined && opts.requireLoaded) {
      throw new Error("remove was called when not loaded");
    }
    this._removeFromState(other);
    this.percolateRemove(other);
    this.registerAsMutated();
  }

  removeAll(): void {
    ensureNotDeleted(this.entity);
    if (!this.isLoaded) {
      throw new Error("removeAll was called when not loaded");
    }
    this.set([]);
  }

  // internal impl

  /** @internal */
  percolateAdd(other: U): void {
    this._getOtherRelation(other).set(this.entity);
  }

  /** @internal */
  percolateRemove(other: U): void {
    this._getOtherRelation(other).set(undefined);
  }

  /** @internal */
  registerAsMutated(): void {
    this.resetCache();
    getEmInternalApi(this.entity.em).mutatedCollections.add(this);
  }

  setFromOpts(others: U[]): void {
    this.#flags = IS_LOADED;
    this.#loaded = EMPTY_FROZEN;
    this._clearEdits();
    this.resetCache();
    others.forEach((o) => this.add(o));
  }

  removeIfLoaded(other: U): void {
    this._removeFromState(other);
    this.registerAsMutated();
  }

  maybeCascadeDelete(): void {
    if (this._isCascadeDelete) {
      this.current({ withDeleted: true }).forEach((e) => this.entity.em.delete(e));
    }
  }

  // We already unhooked all children in our addedBeforeLoaded list; now load the full list if necessary.
  async cleanupOnEntityDeleted(): Promise<void> {
    // if we are going to delete this relation as well, then we don't need to clean it up
    if (this._isCascadeDelete) return;
    const current = await this.load({ withDeleted: true });
    const otherField = this.otherMeta.allFields[this.otherFieldName];
    current.forEach((other) => {
      const m2o = this._getOtherRelation(other);
      if (sameEntityForField(otherField, m2o.current({ withDeleted: true }), this.entity)) {
        m2o.set(undefined);
      }
    });
    this.#flags = IS_LOADED;
    this.#loaded = EMPTY_FROZEN;
    this._clearEdits();
    this.resetCache();
  }

  // These are public to our internal implementation but not exposed in the Collection API
  public get fieldName(): keyof T & string {
    return this.#field.fieldName as keyof T & string;
  }

  public get otherFieldName(): keyof U & string {
    return this.#field.otherFieldName as keyof U & string;
  }

  public get otherColumnName(): string {
    return this.#field.otherColumnName;
  }

  current(opts?: { withDeleted?: boolean }): U[] {
    const src = this.#loaded ?? this.#extra?.added ?? EMPTY_FROZEN;
    return this._buildView(src, opts?.withDeleted === true);
  }

  public get meta(): EntityMetadata {
    return getMetadataForField(getMetadata(this.entity), this.fieldName);
  }

  public get otherMeta(): EntityMetadata {
    return this.#field.otherMetadata();
  }

  public get hasBeenSet(): boolean {
    return (this.#flags & HAS_BEEN_SET) !== 0;
  }

  public toString(): string {
    return `OneToManyCollection(entity: ${this.entity}, fieldName: ${this.fieldName}, otherType: ${this.otherMeta.type}, otherFieldName: ${this.otherFieldName})`;
  }

  /** Called after `em.flush` to reset our dirty tracking. */
  public resetAddedRemoved(): void {
    this._clearEdits();
  }

  /** Returns whether `set()` populated this collection before it loaded from the database. */
  private get _isUnloadedSet(): boolean {
    return this.#flags === HAS_BEEN_SET;
  }

  /** Returns `#extra`, allocating all four fields upfront so every instance shares one V8 hidden class. */
  private _getExtra(): O2MExtra<U> {
    return (this.#extra ??= { added: undefined, removed: undefined, allSorted: undefined, loadPromise: undefined });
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
    if (extra && !extra.added && !extra.removed && !extra.allSorted && !extra.loadPromise) {
      this.#extra = undefined;
    }
  }

  /** Returns whether removing a child must delete it because the relation cascades deletes and the FK is immutable. */
  private get _shouldDeleteRemoved(): boolean {
    return this._isCascadeDelete && Boolean(this.otherMeta.allFields[this.otherFieldName].immutable);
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
      this.percolateAdd(other);
    }
    const otherField = this.otherMeta.allFields[this.otherFieldName];
    for (const other of getEmInternalApi(this.entity.em).getEntities(this.otherMeta.cstr) as readonly U[]) {
      if (pending.has(other)) continue;
      if (sameEntityForField(otherField, this._getOtherRelation(other).current(), this.entity)) {
        this.percolateRemove(other);
      }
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
      this.resetCache();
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
        this.percolateRemove(other);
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
    this.resetCache();
  }

  /** Returns a frozen view of `src`, hiding deleted members when `!withDeleted` and sorting if configured. */
  private _buildView(src: readonly U[] | Set<U>, withDeleted: boolean): U[] {
    // Relations configured with `softDeletes: "include"` keep soft-deleted members in `.get` and `.load`.
    let list = selectCollectionView(src, withDeleted, this.#field.softDeletes === "include");

    const orderBy = this.#field.orderBy;
    if (orderBy && list.length > 1) {
      const { field, direction } = orderBy;
      const sortField = this.otherMeta.allFields[field];
      const isDirectSortField =
        (sortField?.kind === "primitive" && !sortField.derived && !sortField.lazy) ||
        (sortField?.kind === "enum" && !sortField.derived);
      const compare = makeComparator<U>(field, direction, isDirectSortField);
      // When `list === src`, `list` aliases `#loaded`, so `sortView` copies it before reordering.
      const isBackingArray = list === src;
      // Reactive and reference sort keys use business getters, not just their stored column values.
      list =
        !isDirectSortField && hasVisibilityHook(this.entity)
          ? runInTrustedContext(() => sortView(list, isBackingArray, compare))
          : sortView(list, isBackingArray, compare);
    }

    return (Object.isFrozen(list) ? list : Object.freeze(list)) as U[];
  }

  /** Returns the other relation that points back at us, i.e. we're `Author.image` and this is `Image.author_id`. */
  private _getOtherRelation(other: U): ManyToOneReferenceImpl<U, T, any> {
    return (other as U)[this.otherFieldName] as any;
  }

  private get _isCascadeDelete(): boolean {
    return isCascadeDelete(this, this.fieldName);
  }

  // Exposed for changes
  added(): U[] {
    if (this._isUnloadedSet) {
      return [...(this.#loaded as Set<U>)];
    }
    return this.#extra?.added ? [...this.#extra.added] : [];
  }

  removed(): U[] {
    return this.#extra?.removed ? [...this.#extra.removed] : [];
  }

  declare [RelationT]: T;
  declare [RelationU]: U;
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

  protected override resetCache(): void {
    super.resetCache();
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

/** Maps an array or `Set` of entities into a new array using `findEntity`. */
function mapEntities<U extends Entity>(entities: readonly U[] | Set<U>, findEntity: (e: U) => U): readonly U[] {
  if (entities instanceof Set) {
    if (entities.size === 0) return EMPTY_FROZEN;
    const result = new Array<U>(entities.size);
    let i = 0;
    for (const e of entities) result[i++] = findEntity(e);
    return result;
  }
  if (entities.length === 0) return EMPTY_FROZEN;
  const result = new Array<U>(entities.length);
  for (let i = 0; i < entities.length; i++) result[i] = findEntity(entities[i]);
  return result;
}

/** Maps a `Set` of entities into a fresh `Set` using `findEntity`. */
function mapEntitySet<U extends Entity>(entities: Set<U>, findEntity: (e: U) => U): Set<U> {
  const result = new Set<U>();
  for (const e of entities) result.add(findEntity(e));
  return result;
}
