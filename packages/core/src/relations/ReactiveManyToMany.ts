import { manyToManyBatchLoader } from "src/batchloaders/manyToManyBatchLoader.ts";
import type { CacheManager } from "src/CacheManager.ts";
import { requireCacheTargetId } from "src/CacheTargets.ts";
import { isSoftDeleted } from "src/fields.ts";
import {
  type Entity,
  type EntityMetadata,
  type ManyToManyField,
  type ReadOnlyCollection,
  ensureNotDeleted,
  fail,
  getEmInternalApi,
  getInstanceData,
  getMetadata,
  getMetadataForField,
} from "src/index.ts";
import { isLoadedForRecalc } from "src/loading/loadHints.ts";
import { lazyField } from "src/newEntity.ts";
import {
  type MaybeReactedEntity,
  type Reacted,
  type ReactiveHint,
  convertToLoadHint,
} from "src/reactivity/reactiveHints.ts";
import type { Recalcable } from "src/relations/AbstractPropertyImpl.ts";
import { AbstractRelationImpl } from "src/relations/AbstractRelationImpl.ts";
import { isCascadeDelete } from "src/relations/isCascadeDelete.ts";
import type { RelationT, RelationU } from "src/relations/RelationSymbols.ts";
import { VisibleMembersCache, hasReactiveReadHook } from "src/relations/relationVisibility.ts";
import { runInTrustedContext } from "src/trusted.ts";

/**
 * A reactive, derived many-to-many collection.
 *
 * Similar to `ReactiveReference` but for collections--membership is calculated from a reactive
 * function and persisted to the underlying join table.
 */
export interface ReactiveManyToMany<T extends Entity, U extends Entity> extends ReadOnlyCollection<T, U> {
  load(opts?: { withDeleted?: boolean; forceReload?: boolean }): Promise<readonly U[]>;
}

/**
 * The opts for one reactive m2m on one entity type, i.e. `Author.bestReviews`.
 *
 * That type's entities share one opts object; see `lazyField`.
 */
interface ReactiveManyToManyOpts<T extends Entity, U extends Entity, H extends ReactiveHint<T>> {
  readonly field: ManyToManyField;
  readonly reactiveHint: H;
  readonly fn: (entity: Reacted<T, H>) => readonly MaybeReactedEntity<U>[];
}

/** Creates a `ReactiveManyToMany`. */
export function hasReactiveManyToMany<T extends Entity, U extends Entity, const H extends ReactiveHint<T>>(
  hint: H,
  fn: (entity: Reacted<T, H>) => readonly MaybeReactedEntity<U>[],
): ReactiveManyToMany<T, U> {
  let opts: ReactiveManyToManyOpts<T, U, H> | undefined;
  return lazyField((entity: T, _fieldName, m2m: ManyToManyField) => {
    opts ??= { field: m2m, reactiveHint: hint, fn };
    const Relation = hasReactiveReadHook(entity) ? PluginReactiveManyToMany : ReactiveManyToManyImpl;
    return new Relation<T, U, H>(entity, opts);
  });
}

/** Implements ReactiveManyToMany, initially a copy/paste of ReactiveReference but for m2m. */
export class ReactiveManyToManyImpl<T extends Entity, U extends Entity, H extends ReactiveHint<T>>
  extends AbstractRelationImpl<T, U[]>
  implements ReactiveManyToMany<T, U>, Recalcable
{
  readonly #opts: ReactiveManyToManyOpts<T, U, H>;

  // Stores either the loaded join-table members or the last calculated members, or `undefined` before either runs.
  #loaded: readonly U[] | undefined;
  // Recalculation needs the old membership even when the derivation hint is already loaded.
  #isJoinTableLoaded: boolean;
  // Stores `true` when join rows are loaded and `loadHint` has fresh values, `cacheManager.loadVersion` when not,
  // or `undefined` before checking.
  #hintLoaded: true | number | undefined = undefined;
  // Tracks whether `#loaded` holds cached `"stored"` or `"calculated"` members; see `ReactiveFieldImpl.#cacheState`.
  #cacheState: false | "stored" | "calculated" = false;
  // Stores `CacheManager`'s version for `cacheTargetId` when we last synced `#hintLoaded` and `#cacheState`
  // (-1 before the first sync).
  #cacheVersion = -1;
  #loadStoredPromise: Promise<void> | undefined;
  #recalcPromise: Promise<void> | undefined;
  // Frozen `.get` and `.getWithDeleted` snapshots. Unlike `#cacheState`, these track `viewCacheTargetId`
  // so `.get` hides or restores a deleted member even when `reactiveHint` doesn't include `deletedAt`.
  // Keeping them separate avoids clearing `#cacheState` and recalculating membership when a caller deletes a member.
  #get: U[] | undefined;
  #getWithDeleted: U[] | undefined;
  // Stores `CacheManager`'s version for `viewCacheTargetId` when we last synced `#get` and `#getWithDeleted`
  // (-1 before the first sync).
  #viewsVersion = -1;

  constructor(entity: T, opts: ReactiveManyToManyOpts<T, U, H>) {
    super(entity);
    this.#opts = opts;
    this.#isJoinTableLoaded = getInstanceData(entity).isOrWasNew;
  }

  /**
   * Returns our latest members, recalculating them if a mutation might have changed them.
   *
   * If nothing might have changed them, we only load our previously-calculated/materialized join rows,
   * instead of loading our full load hint.
   */
  async load(opts?: { withDeleted?: boolean; forceReload?: boolean }): Promise<ReadonlyArray<U>> {
    const { rm } = getEmInternalApi(this.entity.em);
    // Check this first, b/c an `em.populate` after the mutation might have loaded our join rows,
    // and then `loadStored` would see `isLoaded` and return them
    const needsAsyncRecalc = rm.isMaybePendingRecalc(this.entity, this.fieldName);
    return opts?.forceReload || needsAsyncRecalc ? this.recalc(opts) : this.loadStored(opts);
  }

  /**
   * Returns our stored members without recalculating them, even if a mutation might have changed them.
   *
   * `em.populate` calls this. A new entity has no join rows to load, so we calculate its members instead.
   */
  async loadStored(opts?: { withDeleted?: boolean }): Promise<ReadonlyArray<U>> {
    ensureNotDeleted(this.entity, "pending");
    if (this.entity.isNewEntity) return this.recalc(opts);
    if (this.isLoaded) return this._doGet(opts?.withDeleted === true);
    await (this.#loadStoredPromise ??= this._loadFromJoinTable()
      .then((loaded) => {
        this._markLoaded(loaded);
      })
      .finally(() => {
        this.#loadStoredPromise = undefined;
      }));
    return this._doGet(opts?.withDeleted === true);
  }

  /**
   * Recalculates and stores the latest members synchronously when join rows and `loadHint` are in memory,
   * or delegates to `recalc()` to populate them asynchronously.
   */
  recalcSyncOrAsync(): Promise<ReadonlyArray<U>> | undefined {
    ensureNotDeleted(this.entity, "pending");
    if (this._isHintLoaded()) {
      if (this.#cacheState !== "calculated") this._calculate(true);
      return undefined;
    }
    return this.recalc();
  }

  /**
   * Loads our full load hint and old join rows, and recalculates and stores the latest members.
   *
   * `em.recalc` calls this with `forceReload`, and `load()` calls it when our members may be stale.
   */
  async recalc(opts?: { withDeleted?: boolean; forceReload?: boolean }): Promise<ReadonlyArray<U>> {
    ensureNotDeleted(this.entity, "pending");
    // If join rows are loaded and `loadHint` already has fresh values, skip `populate`.
    // Tell `_doGet` to recalculate unless `#cacheState` is `"calculated"`, so it doesn't reuse stored members.
    if (!opts?.forceReload && this._isHintLoaded()) {
      return this._doGet(opts?.withDeleted === true, this.#cacheState !== "calculated");
    }
    const { em } = this.entity;
    // Separate from `#loadStoredPromise`, so a recalc doesn't reuse an in-flight load of our join rows
    await (this.#recalcPromise ??= Promise.all([
      em.populate(this.entity, { hint: this.loadHint, forceReload: opts?.forceReload }),
      !this.#isJoinTableLoaded || opts?.forceReload ? this._loadFromJoinTable() : undefined,
    ])
      .then(() => {
        // Sync before marking `#hintLoaded` and run `onAnyLoad()` last; see `ReactiveReferenceImpl.recalc`.
        const cacheManager = this._maybeResetCache();
        this.#hintLoaded = true;
        this.#cacheState = false;
        this._resetViews();
        // Recalculate and sync `JoinRows` before `onAnyLoad()` so the inverse collection and stale-read resets see the new members.
        this._calculate(true);
        cacheManager.onAnyLoad();
      })
      .finally(() => {
        this.#recalcPromise = undefined;
      }));
    // Concurrent callers share the recalculation, but each can request a different `withDeleted` value.
    return this._doGet(opts?.withDeleted === true);
  }

  /**
   * Whether `.get` can return members without throwing, either from loaded members or by calculating a new
   * entity's members from `loadHint`.
   */
  get isLoaded(): boolean {
    return this.#loaded !== undefined || this._isHintLoaded();
  }

  /** Whether `.get` will return fresh (non-stale) members, so a downstream derived field can recalculate from us. */
  get isLoadedForRecalc(): boolean {
    if (getEmInternalApi(this.entity.em).cacheManager.isPendingRecalc(this._targetId)) {
      return this._isHintLoaded();
    }
    return this.#loaded !== undefined || this._isHintLoaded();
  }

  /** Whether join rows and `loadHint` are loaded with fresh values so we can recalculate synchronously. */
  private _isHintLoaded(): boolean {
    if (!this.#isJoinTableLoaded) return false;
    const cacheManager = this._maybeResetCache();
    if (this.#hintLoaded === true) return true;
    if (this.#hintLoaded === cacheManager.loadVersion) return false;
    if (isLoadedForRecalc(this.entity, this.loadHint)) {
      this.#hintLoaded = true;
      return true;
    }
    this.#hintLoaded = cacheManager.loadVersion;
    return false;
  }

  private get _targetId(): number {
    return requireCacheTargetId(this.#opts.field, this.fieldName);
  }

  /** Clears `#hintLoaded`, `#cacheState`, and frozen views when `CacheManager` advances past `#cacheVersion`. */
  private _maybeResetCache(): CacheManager {
    const { cacheManager } = getEmInternalApi(this.entity.em);
    const version = cacheManager.versionOf(this._targetId);
    if (this.#cacheVersion !== version) {
      this._resetCache();
      this.#cacheVersion = version;
    }
    return cacheManager;
  }

  private _resetCache(): void {
    this.#hintLoaded = undefined;
    this.#cacheState = false;
    this._resetViews();
  }

  /**
   * Returns our cached or recalculated members.
   *
   * This takes a `withDeleted` boolean instead of an opts object because V8 doesn't inline
   * this method, so an opts object would be allocated on every `.get`.
   */
  private _doGet(withDeleted: boolean, forceRecalc = false): U[] {
    ensureNotDeleted(this.entity, "pending");
    this._maybeResetCache();
    if (!this.#cacheState || forceRecalc) {
      const unpersisted = this._calculate(forceRecalc);
      // During validation, `_calculate` leaves `#loaded` and the cached views untouched, so return a fresh view directly.
      if (unpersisted) return freezeMembersView(unpersisted, withDeleted);
    }
    return this._readViews(this.#loaded ?? [], withDeleted);
  }

  /**
   * Calculate membership when both the hint and previous join rows are loaded.
   *
   * Otherwise, keep the stored members until we can calculate the full result.
   * Returns the unpersisted members during validation instead of mutating `#loaded`.
   */
  private _calculate(forceRecalc = false): U[] | undefined {
    const { fn } = this.#opts;
    const { cacheManager, isValidating } = getEmInternalApi(this.entity.em);
    // Merely having `loadHint` loaded in memory does not trigger a recalculation: only recalculate when
    // `forceRecalc` is true, when `#loaded` is unset on a new entity, or when a mutation might have changed
    // our members.
    const shouldRecalc = forceRecalc || this.#loaded === undefined || cacheManager.isPendingRecalc(this._targetId);
    if (shouldRecalc && this._isHintLoaded()) {
      const members = fn(this.entity as any) as unknown as U[];
      // Use one set to check membership here and compare it with the join rows below.
      // Scanning the array for each deleted member would make a bulk deletion quadratic.
      const newSet = new Set(members);
      let newValue = members;
      // Keep deleted members for `.getWithDeleted` because the callback may read `.get` on another
      // collection that already hides them. I.e. after we delete a five-star review, `book.reviews.get`
      // omits it, but `author.bestReviews.getWithDeleted` should still include it.
      //
      // Append only the missing deleted members, in their previous order.
      // I.e. if we delete C and then A from [A, B, C], the callback returns [B] and getWithDeleted returns [B, A, C].
      for (const entity of this.#loaded ?? []) {
        if (entity.isDeletedEntity && !newSet.has(entity)) {
          // The callback can return a frozen collection. Copy it only when we need to append a member.
          if (newValue === members) newValue = [...members];
          newValue.push(entity);
          // Add the member to newSet so we skip later copies and _syncJoinTableRows doesn't queue its removal.
          newSet.add(entity);
        }
      }
      // Validation rules can read this collection after Joist has decided which changes to flush.
      // Skip join-row changes and caching during validation because Joist can't flush them in this pass.
      if (isValidating) {
        return newValue;
      }
      this._syncJoinTableRows(newSet);
      this.#loaded = newValue;
      // Sync after `_syncJoinTableRows` because an upstream reactive field recalculated inside `fn`
      // (or a self-referential m2m) can bump our target version while computing these fresh members.
      this.#cacheVersion = cacheManager.versionOf(this._targetId);
      this.#cacheState = "calculated";
      this._resetViews();
    } else if (this.#loaded === undefined) {
      const noun = this.entity.isNewEntity ? "derived" : "loaded";
      throw new Error(`${this.entity}.${this.fieldName} has not been ${noun} yet`);
    } else {
      // Keep the stored members when dependencies haven't changed or when join rows or `loadHint` aren't in memory yet.
      // Record a stale read so `cacheManager.onAnyLoad()` resets this cache if a pending mutation made these stored
      // members stale.
      this.#cacheState = "stored";
      cacheManager.recordStaleRead(this._targetId, this.#opts.field);
    }
    return undefined;
  }

  get getWithDeleted(): U[] {
    return this._doGet(true);
  }

  get get(): U[] {
    return this._doGet(false);
  }

  /** Returns the stored membership without deriving or queuing join-row changes. */
  current(): readonly U[] {
    return (
      this.#loaded ??
      (getEmInternalApi(this.entity.em).joinRows(this).getOthers(this.columnName, this.entity) as readonly U[])
    );
  }

  set(): void {
    fail(`Cannot set ${this.entity}.${this.fieldName} ReactiveManyToMany directly.`);
  }

  get loadHint(): any {
    const meta = getMetadata(this.entity);
    return (meta.config.__data.cachedReactiveLoadHints[this.fieldName] ??= convertToLoadHint(meta, this.reactiveHint));
  }

  setFromOpts(_others: U[]): void {
    throw new Error(`ReactiveManyToMany ${this.entity}.${this.fieldName} cannot be set via opts`);
  }

  maybeCascadeDelete(): void {
    if (this._isCascadeDelete) {
      const jr = getEmInternalApi(this.entity.em).joinRows(this);
      (jr.getOthers(this.columnName, this.entity) as readonly U[]).forEach((e) => this.entity.em.delete(e));
    }
  }

  async cleanupOnEntityDeleted(): Promise<void> {
    // Required relations may already be detached, so remove stored/pending rows without deriving.
    if (!this.#isJoinTableLoaded) await this._loadFromJoinTable();
    const jr = getEmInternalApi(this.entity.em).joinRows(this);
    const existing = jr.getOthers(this.columnName, this.entity) as readonly U[];
    for (const entity of existing) jr.addRemove(this, this.entity, entity);
    this.#loaded = [];
    this._resetCache();
  }

  get reactiveHint(): H {
    return this.#opts.reactiveHint;
  }

  // Properties needed for JoinRows/ManyToManyCollection compatibility
  get meta(): EntityMetadata {
    return getMetadataForField(getMetadata(this.entity), this.fieldName);
  }

  get field(): ManyToManyField {
    return this.#opts.field;
  }

  get fieldName(): string {
    return this.#opts.field.fieldName;
  }

  get otherMeta(): EntityMetadata {
    return this.#opts.field.otherMetadata();
  }

  get joinTableName(): string {
    return this.#opts.field.joinTableName;
  }

  get columnName(): string {
    return this.#opts.field.columnNames[0];
  }

  get otherColumnName(): string {
    return this.#opts.field.columnNames[1];
  }

  get hasJoinTableId(): boolean {
    return this.#opts.field.hasJoinTableId;
  }

  get otherFieldName(): string {
    return this.#opts.field.otherFieldName;
  }

  get hasBeenSet(): boolean {
    return true;
  }

  get isPreloaded(): boolean {
    // isPreloaded lets populate skip load(), but stored rows alone cannot satisfy a pending derivation.
    // Keep that shortcut disabled. RunPlugin calls preload() explicitly with already-derived membership.
    return false;
  }

  /** Installs materialized membership without deriving, e.g. when RunPlugin mirrors a flush. */
  preload(): void {
    if (this.entity.isNewEntity) return;
    const api = getEmInternalApi(this.entity.em);
    const preloaded = api.takePreloadedRelation<U>(this.entity, this.fieldName);
    if (preloaded) {
      this.#isJoinTableLoaded = true;
      this._markLoaded(preloaded);
    }
  }

  import(
    other: ReactiveManyToManyImpl<T, U, H>,
    _: unknown,
    mapEntities: (e: readonly U[] | undefined) => U[] | undefined,
  ): void {
    this.#loaded = mapEntities(other.#loaded);
    // A fork copies members, not `JoinRows`. New entities have no join rows in the DB, while persisted
    // entities must load their own join rows in this EM before recalculating.
    this.#isJoinTableLoaded = this.entity.isNewEntity;
    // The first read syncs with the receiving entity manager's `CacheManager`.
    this._resetCache();
    this.#cacheVersion = -1;
    this.#viewsVersion = -1;
  }

  public toString(): string {
    return `ReactiveManyToMany(entity: ${this.entity}, fieldName: ${this.fieldName}, otherMeta: ${this.otherMeta.type})`;
  }

  private get _isCascadeDelete(): boolean {
    return isCascadeDelete(this, this.#opts.field.fieldName);
  }

  /** Records loaded join-table members and notifies `CacheManager` so dependent caches can recalculate. */
  private _markLoaded(loaded: readonly U[]): void {
    this.#loaded = loaded;
    this.#cacheState = false;
    this._resetViews();
    getEmInternalApi(this.entity.em).cacheManager.onAnyLoad();
  }

  /** Returns a cached frozen view of `members`, clearing both views when `CacheManager` advances past `#viewsVersion`. */
  private _readViews(members: readonly U[], withDeleted: boolean): U[] {
    const viewTargetId =
      this.#opts.field.viewCacheTargetId ?? fail(`Missing view cache target id for ${this.fieldName}`);
    const version = getEmInternalApi(this.entity.em).cacheManager.versionOf(viewTargetId);
    if (this.#viewsVersion !== version) {
      this._resetViews();
      this.#viewsVersion = version;
    }
    const cached = withDeleted ? this.#getWithDeleted : this.#get;
    if (cached) return cached;
    const view = freezeMembersView(members, withDeleted);
    if (withDeleted) return (this.#getWithDeleted = view);
    return (this.#get = view);
  }

  /** Clears both frozen member views without changing `#cacheState`. */
  private _resetViews(): void {
    this.#get = undefined;
    this.#getWithDeleted = undefined;
  }

  /** Loads the previous membership so recalculation and deletion can remove its join rows. */
  private async _loadFromJoinTable(): Promise<readonly U[]> {
    const { em } = this.entity;
    const api = getEmInternalApi(em);
    if (!this.entity.isNewEntity) {
      // Skip writing to the preload cache because we read the loaded rows straight from `joinRows` below.
      await manyToManyBatchLoader(em, this).load({
        columnName: this.columnName,
        entity: this.entity,
        skipPreload: true,
      });
    }
    this.#isJoinTableLoaded = true;
    return api.joinRows(this).getOthers(this.columnName, this.entity) as readonly U[];
  }

  // This is like calling `setField` but for a m2m relation...
  private _syncJoinTableRows(newSet: ReadonlySet<U>): void {
    const jr = getEmInternalApi(this.entity.em).joinRows(this);
    const oldSet = new Set(jr.getOthers(this.columnName, this.entity) as readonly U[]);
    // Find entities to add (in new but not in old)
    for (const entity of newSet) {
      if (!oldSet.has(entity)) {
        jr.addNew(this, this.entity, entity);
      }
    }
    // Find entities to remove (in old but not in new)
    for (const entity of oldSet) {
      if (!newSet.has(entity)) {
        jr.addRemove(this, this.entity, entity);
      }
    }
  }

  declare [RelationT]: T;
  declare [RelationU]: U;
}

/** Projects derived membership after business logic has evaluated its complete dependencies. */
class PluginReactiveManyToMany<
  T extends Entity,
  U extends Entity,
  H extends ReactiveHint<T>,
> extends ReactiveManyToManyImpl<T, U, H> {
  readonly #visible = new VisibleMembersCache<U>(this);

  override get get(): U[] {
    const members = runInTrustedContext(() => super.get);
    return this.#visible.read(members, false);
  }

  override get getWithDeleted(): U[] {
    const members = runInTrustedContext(() => super.getWithDeleted);
    return this.#visible.read(members, true);
  }

  override async load(opts?: { withDeleted?: boolean; forceReload?: boolean }): Promise<readonly U[]> {
    const members = await runInTrustedContext(() => super.load(opts));
    return this.#visible.read(members, opts?.withDeleted);
  }

  override async recalc(opts?: { withDeleted?: boolean; forceReload?: boolean }): Promise<readonly U[]> {
    const members = await runInTrustedContext(() => super.recalc(opts));
    return this.#visible.read(members, opts?.withDeleted);
  }

  override get isLoaded(): boolean {
    return runInTrustedContext(() => super.isLoaded);
  }

  override get isLoadedForRecalc(): boolean {
    return runInTrustedContext(() => super.isLoadedForRecalc);
  }
}

/** Type guard utility for determining if an entity field is a ReactiveManyToMany. */
export function isReactiveManyToMany(
  maybeReactiveManyToMany: any,
): maybeReactiveManyToMany is ReactiveManyToMany<any, any> {
  return maybeReactiveManyToMany instanceof ReactiveManyToManyImpl;
}

/** Returns a frozen copy of `members`, hiding deleted entities unless `withDeleted` is true. */
function freezeMembersView<U extends Entity>(members: readonly U[], withDeleted: boolean): U[] {
  return withDeleted
    ? (Object.freeze([...members]) as U[])
    : (Object.freeze(members.filter((e) => !e.isDeletedEntity && !isSoftDeleted(e))) as U[]);
}
