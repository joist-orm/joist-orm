import { getDbId } from "src/BaseEntity.ts";
import { oneToManyBatchLoader } from "src/batchloaders/oneToManyBatchLoader.ts";
import { oneToManyFindDataLoader } from "src/dataloaders/oneToManyFindDataLoader.ts";
import { hasVisibilityHook, sameEntityForField } from "src/EntityManager.ts";
import { getStoredField, isSoftDeleted } from "src/fields.ts";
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
  toDbId,
} from "src/index.ts";
import { lazyField } from "src/newEntity.ts";
import { getPreloadedForLoad, isPreloaded } from "src/preloading/preloadedRelation.ts";
import { AbstractRelationImpl } from "src/relations/AbstractRelationImpl.ts";
import { isCascadeDelete } from "src/relations/isCascadeDelete.ts";
import { type ManyToOneReferenceImpl } from "src/relations/ManyToOneReference.ts";
import type { RelationT, RelationU } from "src/relations/RelationSymbols.ts";
import { VisibleMembersCache, filterVisible, replaceVisible } from "src/relations/relationVisibility.ts";
import { runInTrustedContext } from "src/trusted.ts";
import { EMPTY_FROZEN, compareValues, fail } from "src/utils.ts";

/** An alias for creating `OneToManyCollection`s. */
export function hasMany<T extends Entity, U extends Entity>(): Collection<T, U> {
  return lazyField((entity: T, _fieldName, field: OneToManyField) => {
    // Metadata discovery also constructs relations, using an entity without an EM.
    const Relation = hasVisibilityHook(entity) ? PluginOneToManyCollection : OneToManyCollection;
    return new Relation<T, U>(entity, field);
  });
}

export class OneToManyCollection<T extends Entity, U extends Entity>
  extends AbstractRelationImpl<T, U[]>
  implements Collection<T, U>
{
  cacheTargetId?: number;
  readonly #field: OneToManyField;
  #state: O2MState<T, U>;
  #loadPromise: any;
  // Constantly filtering+sorting our `.get` values can be surprisingly expensive if called
  // when processing many entities/writing code that calls it repeatedly, so we cache
  // both the "without deleted" default (`getSorted`) and "with deleted" (`allSorted`).
  #getSorted: U[] | undefined;
  #allSorted: U[] | undefined;
  // Matches CacheManager's version when we cached `#getSorted` and `#allSorted` (-1 before the first sync).
  #cacheVersion = -1;

  constructor(entity: T, field: OneToManyField) {
    super(entity);
    this.#field = field;
    if (getInstanceData(entity).isOrWasNew) {
      this.#state = new O2MLoadedState<T, U>(this, EMPTY_FROZEN, false);
    } else {
      const pending = getEmInternalApi(entity.em).pendingPercolate.take(entity, this.fieldName);
      if (pending) {
        this.#state = new O2MUnloadedAddedRemovedState<T, U>(this, pending.adds as U[], pending.removes as U[]);
      } else {
        this.#state = new O2MUnloadedPristineState<T, U>(this);
      }
    }
  }

  // opts is an internal parameter
  async load(opts: { withDeleted?: boolean; forceReload?: boolean } = {}): Promise<readonly U[]> {
    ensureNotDeleted(this.entity, "pending");
    if (!this.#state.isLoaded || (opts.forceReload && !this.entity.isNewEntity)) {
      if (this.isPreloaded) {
        this.preload();
      } else {
        await (this.#loadPromise ??= oneToManyBatchLoader(this.entity.em, this).load(this.entity))
          .then(() => this.preload())
          .catch(function load(err: any) {
            throw appendStack(err as Error, new Error());
          })
          .finally(() => {
            this.#loadPromise = undefined;
          });
      }
    }
    return opts?.withDeleted ? this.getWithDeleted : this.get;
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
    return this.#state.isLoaded;
  }

  protected resetCache(): void {
    this.#getSorted = undefined;
    this.#allSorted = undefined;
  }

  get isPreloaded(): boolean {
    return isPreloaded(this);
  }

  preload(): void {
    const preloaded = getPreloadedForLoad<U>(this);
    if (preloaded) {
      this.#state = this.#state.applyLoad(preloaded);
      getEmInternalApi(this.entity.em).cacheManager.onAnyLoad();
    }
  }

  /** Copy another em's `source` collection into our state. */
  import(source: OneToManyCollection<T, U>, findEntity: (e: U) => U): void {
    this.#state = source.#state.import(this, findEntity);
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
    this._maybeResetCache();
    const cached = withDeleted ? this.#allSorted : this.#getSorted;
    if (cached !== undefined) return cached;

    const sorted = this._buildView(this.#state.doGet(), withDeleted);
    if (withDeleted) this.#allSorted = sorted;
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
    this.#state = this.#state.set(values);
    this.registerAsMutated();
  }

  add(other: U): void {
    ensureNotDeleted(this.entity);
    this.#state = this.#state.add(other);
    this.percolateAdd(other);
    this.registerAsMutated();
  }

  remove(other: U, opts: { requireLoaded: boolean } = { requireLoaded: true }) {
    ensureNotDeleted(this.entity, "pending");
    this.#state = this.#state.remove(other, opts);
    this.percolateRemove(other);
    this.registerAsMutated();
  }

  removeAll(): void {
    ensureNotDeleted(this.entity);
    if (!this.#state.isLoaded) {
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
    this.#state = new O2MLoadedState<T, U>(this, EMPTY_FROZEN, false);
    others.forEach((o) => this.add(o));
  }

  removeIfLoaded(other: U) {
    this.#state = this.#state.removeIfLoaded(other);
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
    this.#state = new O2MLoadedState<T, U>(this, EMPTY_FROZEN, false);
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
    return this._buildView(this.#state.current(), opts?.withDeleted === true);
  }

  public get meta(): EntityMetadata {
    return getMetadataForField(getMetadata(this.entity), this.fieldName);
  }

  public get otherMeta(): EntityMetadata {
    return this.#field.otherMetadata();
  }

  public get hasBeenSet(): boolean {
    return this.#state.hasBeenSet;
  }

  public toString(): string {
    return `OneToManyCollection(entity: ${this.entity}, fieldName: ${this.fieldName}, otherType: ${this.otherMeta.type}, otherFieldName: ${this.otherFieldName})`;
  }

  /** Called after `em.flush` to reset our dirty tracking. */
  public resetAddedRemoved(): void {
    this.#state.resetAddedRemoved();
  }

  /** Returns a frozen view of `src`, hiding deleted members when `!withDeleted` and sorting if configured. */
  private _buildView(src: readonly U[] | Set<U>, withDeleted: boolean): U[] {
    // Relations configured with `softDeletes: "include"` keep soft-deleted members in `.get` and `.load`.
    const includeSoftDeleted = this.#field.softDeletes === "include";
    let list: U[];
    // True when `list` aliases `O2MLoadedState.#loaded` directly, so `sortView` copies before reordering.
    let isBackingArray = false;

    if (src instanceof Set) {
      if (src.size === 0) return EMPTY_FROZEN as unknown as U[];
      list = withDeleted ? [...src] : filterDeletedSet(src, includeSoftDeleted);
    } else {
      if (src.length === 0) return EMPTY_FROZEN as unknown as U[];
      if (withDeleted) {
        list = src as U[];
        isBackingArray = true;
      } else {
        const filtered = filterDeletedArray(src, includeSoftDeleted);
        if (filtered === undefined) {
          list = src as U[];
          isBackingArray = true;
        } else {
          list = filtered;
        }
      }
    }

    const orderBy = this.#field.orderBy;
    if (orderBy && list.length > 1) {
      const { field, direction } = orderBy;
      const sortField = this.otherMeta.allFields[field];
      const isDirectSortField =
        (sortField?.kind === "primitive" && !sortField.derived && !sortField.lazy) ||
        (sortField?.kind === "enum" && !sortField.derived);
      const compare = makeComparator<U>(field, direction, isDirectSortField);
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
    return this.#state.added();
  }

  removed(): U[] {
    return this.#state.removed();
  }

  declare [RelationT]: T;
  declare [RelationU]: U;
}

/**
 * State interface for OneToManyCollection state machine.
 *
 * States handle only data tracking — side effects (percolation, mutation registration)
 * are handled by the collection methods that call into these states.
 *
 * State transitions:
 * ```
 * Constructor (new entity)      → Loaded (empty [])
 * Constructor (existing entity) → UnloadedPristine
 *
 * UnloadedPristine + add/remove    → UnloadedAddedRemoved
 * UnloadedPristine + set           → PendingSet
 * UnloadedPristine + load/preload  → Loaded
 *
 * UnloadedAddedRemoved + set          → PendingSet
 * UnloadedAddedRemoved + load/preload → Loaded (merges adds/removes)
 *
 * PendingSet + add/remove  → PendingSet (self)
 * PendingSet + set          → PendingSet (self, replace)
 * PendingSet + load/preload → Loaded (diffs pending vs DB)
 *
 * Loaded + forceReload → Loaded (refreshed, re-merges pending)
 * ```
 */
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

interface O2MState<T extends Entity, U extends Entity> {
  add(other: U): O2MState<T, U>;
  remove(other: U, opts: { requireLoaded: boolean }): O2MState<T, U>;
  removeIfLoaded(other: U): O2MState<T, U>;
  set(values: readonly U[]): O2MState<T, U>;
  /** Returns this state's shared backing array or `Set` (which may be frozen); callers must not mutate it. */
  doGet(): readonly U[] | Set<U>;
  find(otherId: DbId): U | undefined;
  applyLoad(dbEntities: readonly U[]): O2MLoadedState<T, U>;
  current(): readonly U[] | Set<U>;
  import(target: OneToManyCollection<T, U>, findEntity: (e: U) => U): O2MState<T, U>;
  readonly isLoaded: boolean;
  readonly hasBeenSet: boolean;
  added(): U[];
  removed(): U[];
  resetAddedRemoved(): void;
}

/** Initial state for existing entities - no data loaded yet. */
class O2MUnloadedPristineState<T extends Entity, U extends Entity> implements O2MState<T, U> {
  readonly isLoaded = false;
  readonly hasBeenSet = false;
  #o2m: OneToManyCollection<T, U>;

  constructor(o2m: OneToManyCollection<T, U>) {
    this.#o2m = o2m;
  }

  add(other: U): O2MState<T, U> {
    return new O2MUnloadedAddedRemovedState<T, U>(this.#o2m, [other], []);
  }

  remove(_other: U, opts: { requireLoaded: boolean }): O2MState<T, U> {
    if (opts.requireLoaded) {
      throw new Error("remove was called when not loaded");
    }
    return new O2MUnloadedAddedRemovedState<T, U>(this.#o2m, [], [_other]);
  }

  removeIfLoaded(other: U): O2MState<T, U> {
    return new O2MUnloadedAddedRemovedState<T, U>(this.#o2m, [], [other]);
  }

  set(values: readonly U[]): O2MState<T, U> {
    return new O2MPendingSetState<T, U>(this.#o2m, values);
  }

  doGet(): U[] {
    throw new Error("get was called when not loaded");
  }

  find(_otherId: DbId): U | undefined {
    return undefined;
  }

  applyLoad(dbEntities: readonly U[]): O2MLoadedState<T, U> {
    return new O2MLoadedState<T, U>(this.#o2m, dbEntities, false);
  }

  current(): readonly U[] {
    return EMPTY_FROZEN;
  }

  import(target: OneToManyCollection<T, U>, _findEntity: (e: U) => U): O2MState<T, U> {
    return new O2MUnloadedPristineState<T, U>(target);
  }

  added(): U[] {
    return [];
  }

  removed(): U[] {
    return [];
  }

  resetAddedRemoved(): void {}
}

/** State when add/remove called before load - tracks changes to merge later. */
class O2MUnloadedAddedRemovedState<T extends Entity, U extends Entity> implements O2MState<T, U> {
  readonly isLoaded = false;
  readonly hasBeenSet = false;
  #o2m: OneToManyCollection<T, U>;
  #added: Set<U>;
  #removed: Set<U>;

  constructor(o2m: OneToManyCollection<T, U>, added: U[], removed: U[]) {
    this.#o2m = o2m;
    this.#added = new Set(added);
    this.#removed = new Set(removed);
  }

  add(other: U): O2MState<T, U> {
    this.#added.add(other);
    this.#removed.delete(other);
    return this;
  }

  remove(other: U, opts: { requireLoaded: boolean }): O2MState<T, U> {
    if (opts.requireLoaded) {
      throw new Error("remove was called when not loaded");
    }
    this.#removed.add(other);
    this.#added.delete(other);
    return this;
  }

  removeIfLoaded(other: U): O2MState<T, U> {
    this.#added.delete(other);
    this.#removed.add(other);
    return this;
  }

  set(values: readonly U[]): O2MState<T, U> {
    // We should do the implicit deletion check?
    // Should we keep #added/#removed?
    return new O2MPendingSetState<T, U>(this.#o2m, values);
  }

  doGet(): U[] {
    throw new Error("get was called when not loaded");
  }

  find(otherId: DbId): U | undefined {
    for (const u of this.#added) {
      if (getDbId(u) === otherId) return u;
    }
    return undefined;
  }

  applyLoad(dbEntities: readonly U[]): O2MLoadedState<T, U> {
    // Push added entities on the end to better match the db order of "newer things come last"
    const loaded = new Set(dbEntities);
    for (const e of this.#added) loaded.add(e);
    for (const e of this.#removed) loaded.delete(e);
    return new O2MLoadedState<T, U>(
      this.#o2m,
      loaded.size === 0 ? EMPTY_FROZEN : [...loaded],
      false,
      [...this.#added],
      [...this.#removed],
    );
  }

  current(): Set<U> {
    return this.#added;
  }

  import(target: OneToManyCollection<T, U>, findEntity: (e: U) => U): O2MState<T, U> {
    return new O2MUnloadedAddedRemovedState<T, U>(
      target,
      mapEntities([...this.#added], findEntity),
      mapEntities([...this.#removed], findEntity),
    );
  }

  added(): U[] {
    return [...this.#added];
  }

  removed(): U[] {
    return [...this.#removed];
  }

  resetAddedRemoved(): void {
    // This is called after em.flush, so these changes have been pushed into the db; we don't
    // need to track them anymore b/c any future `o2m.load` will see up.
    this.#added = new Set();
    this.#removed = new Set();
  }
}

/** State when set() called before load - holds pending values to diff on load. */
class O2MPendingSetState<T extends Entity, U extends Entity> implements O2MState<T, U> {
  readonly isLoaded = false;
  readonly hasBeenSet = true;
  #o2m: OneToManyCollection<T, U>;
  #pendingValues: Set<U>;

  constructor(o2m: OneToManyCollection<T, U>, pendingValues: readonly U[], skipPercolate = false) {
    this.#o2m = o2m;
    this.#pendingValues = new Set(pendingValues);
    // We percolate on normal set() calls to immediately update the other side's m2o references.
    // We skip percolation on import() because those entities already have correct references
    // in the cloned EntityManager.
    if (!skipPercolate) this._percolate();
    getEmInternalApi(o2m.entity.em).pendingLoads.add(o2m);
  }

  add(other: U): O2MState<T, U> {
    this.#pendingValues.add(other);
    return this;
  }

  remove(other: U, _opts: { requireLoaded: boolean }): O2MState<T, U> {
    this.#pendingValues.delete(other);
    return this;
  }

  removeIfLoaded(other: U): O2MState<T, U> {
    this.#pendingValues.delete(other);
    return this;
  }

  set(values: readonly U[]): O2MState<T, U> {
    this.#pendingValues = new Set(values);
    this._percolate();
    return this;
  }

  doGet(): Set<U> {
    return this.#pendingValues;
  }

  find(otherId: DbId): U | undefined {
    for (const u of this.#pendingValues) {
      if (getDbId(u) === otherId) return u;
    }
    return undefined;
  }

  applyLoad(dbEntities: readonly U[]): O2MLoadedState<T, U> {
    const o2m = this.#o2m;
    const entity = o2m.entity;
    // Handle cascade delete + immutable: entities removed from the collection that
    // cannot have their FK changed should be deleted instead
    const otherCannotChange = o2m.otherMeta.allFields[o2m.otherFieldName].immutable;
    const isCascade = isCascadeDelete(o2m, o2m.fieldName);
    // Calc our added/removed so that `.changes` in the new loaded state are correct
    const dbSet = new Set(dbEntities);
    const added: U[] = [];
    for (const other of this.#pendingValues) {
      if (!dbSet.has(other)) added.push(other);
    }
    const removed: U[] = [];
    for (const other of dbEntities) {
      if (!this.#pendingValues.has(other)) {
        removed.push(other);
        if (isCascade && otherCannotChange) {
          entity.em.delete(other);
        } else {
          o2m.percolateRemove(other);
        }
      }
    }
    return new O2MLoadedState<T, U>(
      o2m,
      this.#pendingValues.size === 0 ? EMPTY_FROZEN : [...this.#pendingValues],
      true,
      added,
      removed,
    );
  }

  current(): Set<U> {
    return this.#pendingValues;
  }

  import(target: OneToManyCollection<T, U>, findEntity: (e: U) => U): O2MState<T, U> {
    return new O2MPendingSetState<T, U>(target, mapEntities([...this.#pendingValues], findEntity), true);
  }

  added(): U[] {
    return [...this.#pendingValues];
  }

  removed(): U[] {
    return [];
  }

  resetAddedRemoved(): void {}

  private _percolate(): void {
    const o2m = this.#o2m;
    // All new values, we immediately tell them we're their new parent
    for (const other of this.#pendingValues) {
      o2m.percolateAdd(other);
    }
    // If we're an existing entity, we can scan for any in-memory entities that were previously
    // pointing to us, but now should not
    if (!o2m.entity.isNewEntity) {
      const otherField = o2m.otherMeta.allFields[o2m.otherFieldName];
      for (const other of getEmInternalApi(o2m.entity.em).getEntities(o2m.otherMeta.cstr) as readonly U[]) {
        if (this.#pendingValues.has(other)) continue;
        if (sameEntityForField(otherField, (other as any)[o2m.otherFieldName].current(), o2m.entity)) {
          o2m.percolateRemove(other);
        }
      }
    }
  }
}

/** State when collection is loaded - all operations work directly on loaded entities. */
class O2MLoadedState<T extends Entity, U extends Entity> implements O2MState<T, U> {
  readonly isLoaded = true;
  #o2m: OneToManyCollection<T, U>;
  // Holds the loader's array until the first mutation, when `_mutableLoaded` copies it into a `Set`.
  // Most collections are read-only and never need a `Set`.
  // `_buildView` freezes clean, ordered arrays in place, so `_mutableLoaded` copies `#loaded` before mutating it.
  #loaded: readonly U[] | Set<U>;
  // Undefined until there are unflushed adds or removes
  #added: Set<U> | undefined;
  #removed: Set<U> | undefined;
  #hasBeenSet: boolean;

  constructor(o2m: OneToManyCollection<T, U>, loaded: readonly U[], hasBeenSet: boolean, added?: U[], removed?: U[]) {
    this.#o2m = o2m;
    this.#loaded = loaded;
    this.#added = added && added.length > 0 ? new Set(added) : undefined;
    this.#removed = removed && removed.length > 0 ? new Set(removed) : undefined;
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

  add(other: U): O2MState<T, U> {
    (this.#added ??= new Set()).add(other);
    this.#removed?.delete(other);
    this._mutableLoaded().add(other);
    return this;
  }

  remove(other: U, _opts: { requireLoaded: boolean }): O2MState<T, U> {
    return this.removeIfLoaded(other);
  }

  removeIfLoaded(other: U): O2MState<T, U> {
    this.#added?.delete(other);
    (this.#removed ??= new Set()).add(other);
    this._mutableLoaded().delete(other);
    return this;
  }

  set(values: readonly U[]): O2MState<T, U> {
    this.#hasBeenSet = true;
    let valuesSet = new Set(values);

    const o2m = this.#o2m;
    const otherCannotChange = o2m.otherMeta.allFields[o2m.otherFieldName].immutable;
    const isCascade = isCascadeDelete(o2m, o2m.fieldName);
    if (isCascade && otherCannotChange) {
      const implicitlyDeleted = [...this.#loaded].filter((e) => !valuesSet.has(e));
      implicitlyDeleted.forEach((e) => o2m.entity.em.delete(e));
      // ...we restore the implicitlyDeleted for getWithDeleted
      values = [...values, ...implicitlyDeleted];
      valuesSet = new Set(values);
    }

    const loaded = new Set(this.#loaded);
    for (const other of loaded) {
      if (!valuesSet.has(other)) o2m.remove(other);
    }
    for (const other of values) {
      if (!loaded.has(other)) o2m.add(other);
    }
    return this;
  }

  doGet(): readonly U[] | Set<U> {
    return this.#loaded;
  }

  find(otherId: DbId): U | undefined {
    for (const other of this.#loaded) {
      if (getDbId(other) === otherId) return other;
    }
    return undefined;
  }

  applyLoad(dbEntities: readonly U[]): O2MLoadedState<T, U> {
    // On forceReload, use the latest rows, but keep unflushed adds and removes. I.e. if the user removed `b1` but hasn't
    // flushed, the database still returns `b1`.
    this.#loaded = dbEntities;
    this.#added?.forEach((e) => this._mutableLoaded().add(e));
    this.#removed?.forEach((e) => this._mutableLoaded().delete(e));
    return this;
  }

  current(): readonly U[] | Set<U> {
    return this.#loaded;
  }

  import(target: OneToManyCollection<T, U>, findEntity: (e: U) => U): O2MState<T, U> {
    const isEmpty = this.#loaded instanceof Set ? this.#loaded.size === 0 : this.#loaded.length === 0;
    return new O2MLoadedState<T, U>(
      target,
      isEmpty ? EMPTY_FROZEN : mapEntities([...this.#loaded], findEntity),
      this.#hasBeenSet,
      this.#added && mapEntities([...this.#added], findEntity),
      this.#removed && mapEntities([...this.#removed], findEntity),
    );
  }

  added(): U[] {
    return this.#added ? [...this.#added] : [];
  }

  removed(): U[] {
    return this.#removed ? [...this.#removed] : [];
  }

  resetAddedRemoved(): void {
    this.#added = undefined;
    this.#removed = undefined;
  }
}

/**
 * Copies non-deleted members from `src` into an exact-sized array, or returns `undefined` when every member stays.
 *
 * Returning `undefined` lets `_buildView` freeze and return `src` directly without allocating a copy.
 */
function filterDeletedArray<U extends Entity>(src: readonly U[], includeSoftDeleted: boolean): U[] | undefined {
  const len = src.length;
  for (let i = 0; i < len; i++) {
    if (isHidden(src[i], includeSoftDeleted)) {
      // Every member before `i` stays. I.e. for `[b1, b2, deletedB3, b4]`, `i = 2` so `kept` starts at 2.
      // Count remaining kept members first so we allocate an exact-sized array instead of a V8 `.push()` buffer.
      let kept = i;
      for (let j = i + 1; j < len; j++) {
        if (!isHidden(src[j], includeSoftDeleted)) kept++;
      }
      if (kept === 0) return EMPTY_FROZEN as unknown as U[];
      const result = new Array<U>(kept);
      for (let j = 0; j < i; j++) result[j] = src[j];
      let out = i;
      for (let j = i + 1; j < len; j++) {
        if (!isHidden(src[j], includeSoftDeleted)) result[out++] = src[j];
      }
      return result;
    }
  }
  return undefined;
}

/** Copies non-deleted members from `src` into an exact-sized array, or returns `EMPTY_FROZEN` when none remain. */
function filterDeletedSet<U extends Entity>(src: ReadonlySet<U>, includeSoftDeleted: boolean): U[] {
  let kept = 0;
  for (const e of src) {
    if (!isHidden(e, includeSoftDeleted)) kept++;
  }
  if (kept === 0) return EMPTY_FROZEN as unknown as U[];
  if (kept === src.size) return [...src];
  const result = new Array<U>(kept);
  let i = 0;
  for (const e of src) {
    if (!isHidden(e, includeSoftDeleted)) result[i++] = e;
  }
  return result;
}

/** Returns whether a non-`withDeleted` view omits `entity`. */
function isHidden(entity: Entity, includeSoftDeleted: boolean): boolean {
  return entity.isDeletedEntity || (!includeSoftDeleted && isSoftDeleted(entity));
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
function sortView<U>(list: U[], isBackingArray: boolean, compare: (a: U, b: U) => number): U[] {
  if (isBackingArray) {
    // `list` aliases `O2MLoadedState.#loaded`, which may be frozen or shared across views.
    // Return it as-is when already ordered, or copy before sorting so we never mutate `#loaded`.
    if (isSorted(list, compare)) return list;
    list = [...list];
  }
  return list.sort(compare);
}

/** Returns whether `list` is already ordered according to `compare`. */
function isSorted<U>(list: readonly U[], compare: (a: U, b: U) => number): boolean {
  for (let i = 1; i < list.length; i++) {
    if (compare(list[i - 1], list[i]) > 0) return false;
  }
  return true;
}

function mapEntities<U extends Entity>(entities: U[], findEntity: (e: U) => U): U[] {
  const result = new Array<U>(entities.length);
  for (let i = 0; i < entities.length; i++) result[i] = findEntity(entities[i]);
  return result;
}
