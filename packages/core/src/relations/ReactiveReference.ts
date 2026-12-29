import { getDbId } from "src/BaseEntity.ts";
import type { CacheManager } from "src/CacheManager.ts";
import { requireCacheTargetId } from "src/CacheTargets.ts";
import { type Entity } from "src/Entity.ts";
import type { IdOf } from "src/EntityManager.ts";
import { checkBeforeGetField, getFieldByMetadata, isFieldSet, setField } from "src/fields.ts";
import {
  type DbId,
  type EntityMetadata,
  type ManyToOneField,
  type TaggedId,
  dbIdToIdOf,
  ensureNotDeleted,
  fail,
  getEmInternalApi,
  getMetadata,
  isEntity,
  keyToTaggedId,
  maybeResolveToDbId,
  sameEntityOrDbId,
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
import { failIfNewEntity, failNoId } from "src/relations/ManyToOneReference.ts";
import { type Reference } from "src/relations/Reference.ts";
import type { ReferenceN } from "src/relations/ReferenceSymbols.ts";
import type { RelationT, RelationU } from "src/relations/RelationSymbols.ts";
import { checkVisibleTarget, hasReactiveReadHook } from "src/relations/relationVisibility.ts";
import { isInTrustedContext, runInTrustedContext } from "src/trusted.ts";

export interface ReactiveReference<T extends Entity, U extends Entity, N extends never | undefined> extends Reference<
  T,
  U,
  N
> {
  isLoaded: boolean;
  isSet: boolean;

  load(opts?: { withDeleted?: boolean; forceReload?: true }): Promise<U | N>;

  /**
   * Returns the as-of-last-flush previously-calculated entity.
   *
   * This is useful if you have to purposefully avoid using the lambda to calc the latest entity,
   * i.e. if you're in a test and want to watch a calculated entity change from some dummy entity
   * to the new derived entity.
   * */
  fieldValue: U | N;

  /** Returns the id of the current assigned entity, or a runtime error if either 1) unset or 2) set to a new entity that doesn't have an `id` yet. */
  id: IdOf<U>;

  /** Returns the id of the current assigned entity, undefined if unset, or a runtime error if set to a new entity. */
  idIfSet: IdOf<U> | undefined;

  idUntagged: string;

  idUntaggedIfSet: string | undefined;
}

/**
 * The opts for one reactive reference on one entity type, i.e. `Author.favoriteBook`.
 *
 * That type's entities share one opts object; see `lazyField`.
 */
export interface ReactiveReferenceOpts<
  T extends Entity,
  U extends Entity,
  H extends ReactiveHint<T>,
  N extends never | undefined,
> {
  readonly field: ManyToOneField;
  readonly reactiveHint: H;
  /** Calculates the target synchronously. An `AsyncReactiveReference` omits it and sets `asyncFn`. */
  readonly fn?: (entity: Reacted<T, H>) => MaybeReactedEntity<U> | N;
}

export function hasReactiveReference<T extends Entity, U extends Entity, const H extends ReactiveHint<T>>(
  hint: H,
  fn: (entity: Reacted<T, H>) => MaybeReactedEntity<U>,
): ReactiveReference<T, U, never>;
export function hasReactiveReference<T extends Entity, U extends Entity, const H extends ReactiveHint<T>>(
  hint: H,
  fn: (entity: Reacted<T, H>) => MaybeReactedEntity<U> | undefined,
): ReactiveReference<T, U, undefined>;
/** Creates a `ReactiveReference`. */
export function hasReactiveReference<
  T extends Entity,
  U extends Entity,
  const H extends ReactiveHint<T>,
  N extends never | undefined,
>(hint: H, fn: (entity: Reacted<T, H>) => MaybeReactedEntity<U> | N): ReactiveReference<T, U, N> {
  let opts: ReactiveReferenceOpts<T, U, H, N> | undefined;
  return lazyField((entity: T, _fieldName, m2o: ManyToOneField) => {
    opts ??= { field: m2o, reactiveHint: hint, fn };
    const Relation = hasReactiveReadHook(entity) ? PluginReactiveReference : ReactiveReferenceImpl;
    return new Relation<T, U, H, N>(entity, opts);
  });
}

/**
 * Implements ReactiveReferences.
 *
 * This is a bit trickier than ReactiveFields, because we have to differentiate our loaded
 * between:
 *
 * - our load hint is loaded, and we can directly calculate the referenced entity, or
 * - we've fetched the calculated/stored entity from the database, but not purposefully
 *   not re-calculating it (which would require fetching the load hint, which might be
 *   expensive, and defeat the point of having our field materialized in the database)
 *
 * Further, want to support all of:
 *
 * - Merely having `loadHint` loaded in memory does not trigger a recalculation: when unchanged, `.get`
 *   returns the stored entity (from `#loaded` or the identity map) without running `fn` or dirtying the entity.
 *
 * - When loaded & `.get` has been called, we cache the value
 *
 * - When a WIP mutation happens, Joist clears `#hintLoaded` and `#cacheState`. If `loadHint` still has fresh
 *   values in memory, `.get` recalculates and returns the updated entity without an `await`.
 *
 * - If `loadHint` doesn't have fresh values after a WIP mutation, `isLoadedForRecalc` becomes `false`. When we
 *   already hold a stored entity, `.isLoaded` stays `true` and `.get` keeps returning that entity.
 *   The next `load` populates `loadHint` and recalculates, while `em.populate` only loads the stored entity
 *   (see `loadStored`). If the caller loads `loadHint` another way, i.e. with `author.books.load()`, the next
 *   `.get` also recalculates.
 */
/** Sentinel for `#loaded` before the reference has loaded or calculated a value (which itself may be `undefined`). */
const notLoaded = Symbol("notLoaded");

export class ReactiveReferenceImpl<
  T extends Entity,
  U extends Entity,
  H extends ReactiveHint<T>,
  N extends never | undefined,
>
  extends AbstractRelationImpl<T, U>
  implements ReactiveReference<T, U, N>, Recalcable
{
  protected readonly opts: ReactiveReferenceOpts<T, U, H, N>;
  #loaded: U | N | typeof notLoaded = notLoaded;
  // Stores `true` when `loadHint` has fresh values, `cacheManager.loadVersion` when not, or `undefined` before checking.
  #hintLoaded: true | number | undefined = undefined;
  // Tracks whether `#loaded` holds a cached `"stored"` or `"calculated"` entity; see `ReactiveFieldImpl.#cacheState`.
  #cacheState: false | "stored" | "calculated" = false;
  // Stores `CacheManager`'s version for `cacheTargetId` when we last synced `#hintLoaded`, `#cacheState`,
  // and subclass state (`AsyncReactiveReferenceImpl.#isRecalced`), or -1 before the first sync.
  #cacheVersion = -1;
  #loadPromise: Promise<U | N> | undefined;
  // Separate from `#loadPromise`, so a recalc doesn't reuse an in-flight load of our stored value.
  // `AsyncReactiveReferenceImpl` shares this slot so it doesn't allocate a second promise field.
  protected _recalcPromise: Promise<U | N> | undefined;

  constructor(entity: T, opts: ReactiveReferenceOpts<T, U, H, N>) {
    super(entity);
    this.opts = opts;
  }

  /**
   * Returns our latest entity, recalculating it if a mutation might have changed it.
   *
   * If nothing might have changed it, we only load our previously-calculated/materialized entity,
   * instead of loading our full load hint.
   */
  async load(opts?: { withDeleted?: boolean; forceReload?: true }): Promise<U | N> {
    // Check `needsAsyncRecalc` first because an `em.populate` after the mutation might have loaded our stored entity.
    // Otherwise, `loadStored` would see `isLoaded` is true and return that stale entity.
    return opts?.forceReload || this.needsAsyncRecalc ? this.recalc(opts) : this.loadStored(opts);
  }

  /**
   * Returns our stored entity without recalculating it, even if a mutation might have changed it.
   *
   * `em.populate` calls this. If we've never been calculated, i.e. on a new entity before its first flush,
   * we calculate ourselves.
   */
  async loadStored(opts?: { withDeleted?: boolean }): Promise<U | N> {
    ensureNotDeleted(this.entity, "pending");
    if (!isFieldSet(this.entity, this.fieldName)) return this.recalc(opts);
    if (this.isLoaded) return this._doGet(opts?.withDeleted === true);
    return this._loadStoredEntity();
  }

  /** Loads our previously-calculated/materialized entity into memory. */
  private _loadStoredEntity(): Promise<U | N> {
    const current = this.current();
    if (isEntity(current) || current === undefined) {
      this.markLoaded(current as U | N);
      return Promise.resolve(current as U | N);
    }
    return (this.#loadPromise ??= getEmInternalApi(this.entity.em)
      .loadByDbId(this.otherMeta.cstr, current)
      .then((loaded) => {
        this.markLoaded(loaded);
        return loaded;
      })
      .finally(() => {
        this.#loadPromise = undefined;
      }));
  }

  /**
   * Recalculates and stores the latest entity synchronously when `loadHint` is in memory,
   * or delegates to `recalc()` to populate `loadHint` asynchronously.
   */
  recalcSyncOrAsync(): Promise<U | N> | undefined {
    ensureNotDeleted(this.entity, "pending");
    if (this._isHintLoaded()) {
      if (this.#cacheState !== "calculated") this._doGet(false, true);
      return undefined;
    }
    return this.recalc();
  }

  /**
   * Loads our full load hint, and recalculates and stores the latest entity.
   *
   * `em.recalc` calls this with `forceReload`, and `load()` calls it when our target may be stale.
   */
  async recalc(opts?: { withDeleted?: boolean; forceReload?: true }): Promise<U | N> {
    ensureNotDeleted(this.entity, "pending");
    // If `loadHint` already has fresh values, skip `populate`.
    // Tell `_doGet` to recalculate unless `#cacheState` is `"calculated"`, so it doesn't reuse a stored entity.
    if (!opts?.forceReload && this._isHintLoaded()) {
      return this._doGet(opts?.withDeleted === true, this.#cacheState !== "calculated");
    }
    return (this._recalcPromise ??= this.entity.em
      .populate(this.entity, { hint: this.loadHint, forceReload: opts?.forceReload })
      .then(() => {
        // Sync before setting `#hintLoaded = true` because `populate`'s `onAnyLoad` calls can advance our version.
        // Otherwise `_doGet`'s `maybeResetCache()` would see the mismatch and clear `#hintLoaded`.
        const cacheManager = this.maybeResetCache();
        this.#hintLoaded = true;
        // Go through `_doGet` so `setField` stores our latest value before `onAnyLoad()` notifies waiting caches.
        const result = this._doGet(opts?.withDeleted === true, true);
        // Run `onAnyLoad()` last so stale-read resets can still advance this target's version.
        cacheManager.onAnyLoad();
        return result;
      })
      .finally(() => {
        this._recalcPromise = undefined;
      }));
  }

  /**
   * Whether `.get` can return an entity without throwing, either from a loaded entity or because `loadHint`
   * is in memory (with either a pending recalculation, an unset field, or the stored target already in memory).
   */
  get isLoaded(): boolean {
    if (this.#loaded !== notLoaded) return true;
    if (!this._isHintLoaded()) return false;
    return !isFieldSet(this.entity, this.fieldName) || this.isPendingRecalc || this._findStoredInMemory() !== notLoaded;
  }

  /** Whether `.get` will return a fresh (non-stale) entity, so a downstream derived field can recalculate from us. */
  get isLoadedForRecalc(): boolean {
    if (this.isPendingRecalc || !isFieldSet(this.entity, this.fieldName)) {
      return this._isHintLoaded();
    }
    return this.#loaded !== notLoaded || (this._isHintLoaded() && this._findStoredInMemory() !== notLoaded);
  }

  /** Whether `loadHint` is loaded with fresh values so we can recalculate synchronously. */
  private _isHintLoaded(): boolean {
    if (!this._canRecalcSynchronously) return false;
    const cacheManager = this.maybeResetCache();
    if (this.#hintLoaded === true) return true;
    if (this.#hintLoaded === cacheManager.loadVersion) return false;
    if (isLoadedForRecalc(this.entity, this.loadHint)) {
      this.#hintLoaded = true;
      return true;
    }
    this.#hintLoaded = cacheManager.loadVersion;
    return false;
  }

  protected get targetId(): number {
    return requireCacheTargetId(this.opts.field, this.fieldName);
  }

  /** Clears `#hintLoaded`, `#cacheState`, and subclass caches when `CacheManager` advances past `#cacheVersion`. */
  protected maybeResetCache(): CacheManager {
    const { cacheManager } = getEmInternalApi(this.entity.em);
    const version = cacheManager.versionOf(this.targetId);
    if (this.#cacheVersion !== version) {
      this.resetCache();
      this.#cacheVersion = version;
    }
    return cacheManager;
  }

  protected resetCache(): void {
    this.#hintLoaded = undefined;
    this.#cacheState = false;
  }

  /** Whether `load` should recalculate, b/c a mutation might have made our stored entity stale. */
  protected get needsAsyncRecalc(): boolean {
    return getEmInternalApi(this.entity.em).rm.isMaybePendingRecalc(this.entity, this.fieldName);
  }

  /**
   * Whether any mutation since the last flush might have changed our target, directly or transitively.
   *
   * Synchronous `.get` and `isLoadedForRecalc` checks use `CacheManager` here because `needsAsyncRecalc`
   * only sees direct `ReactionsManager` queues, not transitive upstream mutations or read-only inputs.
   */
  protected get isPendingRecalc(): boolean {
    return getEmInternalApi(this.entity.em).cacheManager.isPendingRecalc(this.targetId);
  }

  /**
   * Whether `.get` can rerun `fn` synchronously when `loadHint` has fresh values.
   *
   * An `AsyncReactiveReference` has no synchronous `fn`, so `.get` always serves the stored entity
   * and `isLoaded`/`isLoadedForRecalc` don't check `loadHint`.
   */
  private get _canRecalcSynchronously(): boolean {
    return this.opts.fn !== undefined;
  }

  /** Records `value` as our loaded entity and notifies `CacheManager` so waiting caches can recalculate. */
  protected markLoaded(value: U | N): void {
    this.#loaded = value;
    this.#cacheState = false;
    getEmInternalApi(this.entity.em).cacheManager.onAnyLoad();
  }

  /**
   * Returns our cached or recalculated value.
   *
   * This takes a `withDeleted` boolean instead of an opts object because V8 doesn't inline
   * this method, so an opts object would be allocated on every `.get`.
   */
  private _doGet(withDeleted: boolean, forceRecalc = false): U | N {
    ensureNotDeleted(this.entity, "pending");
    const cacheManager = this.maybeResetCache();
    // Reuse the cached value until `CacheManager` advances our target version.
    if (this.#cacheState && !forceRecalc) {
      return this._filterDeleted(this.#loaded as U | N, withDeleted);
    }
    // Merely having `loadHint` loaded in memory does not trigger a recalculation: only recalculate when
    // `forceRecalc` is true, when this field is unset on a new entity, or when a mutation might have changed
    // our target.
    const shouldRecalc = forceRecalc || !isFieldSet(this.entity, this.fieldName) || this.isPendingRecalc;
    if (shouldRecalc && this._isHintLoaded()) {
      return this._calculate(withDeleted);
    } else {
      if (this.#loaded === notLoaded && this._isHintLoaded()) {
        // On a clean persisted reference whose `loadHint` is already in memory, reuse the stored target
        // from the identity map without running `fn` or dirtying the entity.
        this.#loaded = this._findStoredInMemory();
      }
      if (this.#loaded !== notLoaded) {
        // Keep the stored entity when dependencies haven't changed or we can't recalculate synchronously yet.
        // Record a stale read only when `.get` can recalculate synchronously once more data loads.
        // `AsyncReactiveReference` never recalculates from `.get`, so `onAnyLoad` shouldn't invalidate it.
        this.#cacheState = "stored";
        if (this._canRecalcSynchronously) {
          cacheManager.recordStaleRead(this.targetId, this.opts.field);
        }
      } else {
        const noun = this.entity.isNewEntity ? "derived" : "loaded";
        throw new Error(`${this.entity}.${this.fieldName} has not been ${noun} yet`);
      }
    }
    return this._filterDeleted(this.#loaded as U | N, withDeleted);
  }

  /**
   * Returns the stored target entity from the identity map, `undefined` if the reference is unset,
   * or `notLoaded` if the target entity isn't in memory.
   */
  private _findStoredInMemory(): U | N | typeof notLoaded {
    const current = this.current({ withDeleted: true });
    if (current === undefined || isEntity(current)) return current as U | N;
    return getEmInternalApi(this.entity.em).getEntityByDbId<U>(this.otherMeta, current) ?? notLoaded;
  }

  private _calculate(withDeleted: boolean): U | N {
    const { cacheManager, isValidating } = getEmInternalApi(this.entity.em);
    // `_doGet` calls us only when `_isHintLoaded()` is true, which requires `fn`
    const fn = this.opts.fn!;
    const newValue = this._filterDeleted(fn(this.entity as any) as any, withDeleted);
    // It's cheap to set this every time we're called, i.e. even if it's not the
    // official "being called during em.flush" update (...unless we're accessing it
    // during the validate phase of `em.flush`, then skip it to avoid tripping up
    // the "cannot change entities during flush" logic.)
    if (!isValidating) {
      this.setImpl(newValue);
      this.#loaded = newValue;
      // Sync after `setImpl` because an upstream reactive field recalculated inside `fn` (or a self-referential
      // write) can bump our target version while computing this fresh value.
      this.#cacheVersion = cacheManager.versionOf(this.targetId);
      this.#cacheState = "calculated";
    }
    return newValue;
  }

  get fieldValue(): U | N {
    return getFieldByMetadata(this.entity, this.opts.field);
  }

  get getWithDeleted(): U | N {
    return this._doGet(true);
  }

  get get(): U | N {
    return this._doGet(false);
  }

  set(_: U | N): void {
    fail(`Cannot set ${this.entity}.${this.fieldName} ReactiveReference directly.`);
  }

  get isSet(): boolean {
    return this.current() !== undefined;
  }

  // Internal method used by OneToManyCollection
  setImpl(entity: U | N): void {
    ensureNotDeleted(this.entity, "pending");
    if (sameEntityOrDbId(entity, this.current({ withDeleted: true }))) {
      return;
    }
    // Store the target's `DbId` in `data`, or the entity itself if it is new and has no ID yet.
    setField(this.entity, this.fieldName, isEntity(entity) ? (getDbId(entity) ?? entity) : entity);
  }

  get isPreloaded(): boolean {
    return !!this.maybeFindEntity();
  }

  preload(): void {
    this.markLoaded(this.maybeFindEntity() as U | N);
  }

  unload(): void {
    this.#loaded = notLoaded;
    this.resetCache();
    this.#cacheVersion = -1;
    this.#loadPromise = undefined;
    this._recalcPromise = undefined;
  }

  import(other: ReactiveReferenceImpl<T, U, H, N>, findEntity: (e: U) => U): void {
    this.#loaded = isEntity(other.#loaded) ? findEntity(other.#loaded) : other.#loaded;
    // Re-check `loadHint` in the receiving EM; the first read syncs with its `CacheManager`.
    this.resetCache();
    this.#cacheVersion = -1;
  }

  /** Returns the target's `DbId`, or `undefined` if the reference is unset or points to a new entity. */
  get idDbMaybe(): DbId | undefined {
    return maybeResolveToDbId(this.current());
  }

  /** Returns the tagged id of the current value. */
  get idTaggedMaybe(): TaggedId | N {
    ensureNotDeleted(this.entity, "pending");
    const dbId = maybeResolveToDbId(this.current());
    return (dbId === undefined ? undefined : keyToTaggedId(this.otherMeta, dbId)) as TaggedId | N;
  }

  get id(): IdOf<U> {
    return this.idMaybe ?? failNoId(this.entity, this.fieldName, this.current());
  }

  get idUntagged(): string {
    return this._idUntaggedMaybe || failNoId(this.entity, this.fieldName, this.current());
  }

  /** Returns the target's id, or `undefined` if the reference is unset or points to a new entity. */
  get idMaybe(): IdOf<U> | undefined {
    ensureNotDeleted(this.entity, "pending");
    return dbIdToIdOf(this.otherMeta, maybeResolveToDbId(this.current()));
  }

  get idIfSet(): IdOf<U> | N | undefined {
    return this.idMaybe ?? failIfNewEntity(this.entity, this.fieldName, this.current());
  }

  get idUntaggedIfSet(): string | undefined {
    return this._idUntaggedMaybe || failIfNewEntity(this.entity, this.fieldName, this.current());
  }

  get loadHint(): any {
    const meta = getMetadata(this.entity);
    return (meta.config.__data.cachedReactiveLoadHints[this.fieldName] ??= convertToLoadHint(meta, this.reactiveHint));
  }

  // private impl

  private get _idUntaggedMaybe(): string | undefined {
    ensureNotDeleted(this.entity, "pending");
    const dbId = maybeResolveToDbId(this.current());
    return dbId === undefined ? undefined : String(dbId);
  }

  setFromOpts(_: U | IdOf<U> | N): void {
    throw new Error(`ReactiveReference ${this.entity}.${this.fieldName} cannot be set via opts`);
  }

  maybeCascadeDelete(): void {
    if (this._isCascadeDelete) {
      const current = this.current({ withDeleted: true });
      if (isEntity(current)) {
        this.entity.em.delete(current as U);
      }
    }
  }

  async cleanupOnEntityDeleted(): Promise<void> {
    // if we are going to delete this relation as well, then we don't need to clean it up
    if (this._isCascadeDelete) return;
    setField(this.entity, this.fieldName, undefined);
    this.unload();
  }

  // We need to keep U in data[fieldName] to handle entities without an id assigned yet.
  current(opts?: { withDeleted?: boolean }): U | DbId | N {
    const current = getFieldByMetadata(this.entity, this.opts.field);
    if (current !== undefined && isEntity(current)) {
      return this._filterDeleted(current as U, opts?.withDeleted === true);
    }
    return current;
  }

  get reactiveHint(): H {
    return this.opts.reactiveHint;
  }

  get fieldName(): string {
    return this.opts.field.fieldName;
  }

  public get otherMeta(): EntityMetadata<U> {
    return this.opts.field.otherMetadata();
  }

  public get hasBeenSet(): boolean {
    return true;
  }

  public toString(): string {
    return `ReactiveReference(entity: ${this.entity}, hint: ${this.loadHint}, fieldName: ${this.fieldName}, otherMeta: {
      this.otherMeta.type
    }, id: ${this.id})`;
  }

  /**
   * Removes pending-hard-delete (but not soft-deleted), unless explicitly asked for.
   *
   * Note that we leave soft-deleted entities b/c the call signature of a `book.author.get`
   * very likely does not expect a soft-deleted entity to result in `undefined`.
   *
   * (Contrasted with `author.books.get` which is more intuitive to have soft-deleted
   * entities filtered out, i.e. it doesn't fundamentally change the return type.)
   */
  private _filterDeleted(entity: U | N, withDeleted: boolean): U | N {
    if (entity && !withDeleted && entity.isDeletedEntity) {
      return undefined!;
    }
    return entity;
  }

  private get _isCascadeDelete(): boolean {
    return isCascadeDelete(this, this.fieldName);
  }

  /**
   * Looks for an entity in `EntityManager`, b/c we may have it in memory even if
   * our reference is not specifically loaded.
   */
  maybeFindEntity(): U | N {
    // Check `#loaded` first b/c a new entity won't have an id yet
    if (this.#loaded !== notLoaded && this.#loaded !== undefined) {
      return this.#loaded;
    }
    const dbId = maybeResolveToDbId(this.current());
    return dbId !== undefined
      ? (getEmInternalApi(this.entity.em).getEntityByDbId<U>(this.otherMeta, dbId) as U | N)
      : (undefined as N);
  }

  declare [RelationT]: T;
  declare [RelationU]: U;
  declare [ReferenceN]: N;
}

/** Type guard utility for determining if an entity field is a ReactiveReference. */
export function isReactiveReference(maybeReactiveRef: any): maybeReactiveRef is ReactiveReference<any, any, any> {
  return maybeReactiveRef instanceof ReactiveReferenceImpl;
}

/** Applies policy to derived targets after business logic has evaluated complete dependencies. */
class PluginReactiveReference<
  T extends Entity,
  U extends Entity,
  H extends ReactiveHint<T>,
  N extends never | undefined,
> extends ReactiveReferenceImpl<T, U, H, N> {
  /**
   * A cached reference returns its target without reading the stored field, so its hooks would never run.
   * Check access to the reference before resolving it, then check the target's visibility for the caller.
   */
  override get get(): U | N {
    checkBeforeGetField(this.entity, this.fieldName);
    const target = runInTrustedContext(() => super.get);
    return this._check(target);
  }

  override get getWithDeleted(): U | N {
    checkBeforeGetField(this.entity, this.fieldName);
    const target = runInTrustedContext(() => super.getWithDeleted);
    return this._check(target);
  }

  override async load(opts?: { withDeleted?: boolean; forceReload?: true }): Promise<U | N> {
    checkBeforeGetField(this.entity, this.fieldName);
    const target = await runInTrustedContext(() => super.load(opts));
    return this._check(target);
  }

  override recalcSyncOrAsync(): Promise<U | N> | undefined {
    checkBeforeGetField(this.entity, this.fieldName);
    return super.recalcSyncOrAsync();
  }

  override async recalc(opts?: { withDeleted?: boolean; forceReload?: true }): Promise<U | N> {
    checkBeforeGetField(this.entity, this.fieldName);
    const target = await runInTrustedContext(() => super.recalc(opts));
    return this._check(target);
  }

  override get isLoaded(): boolean {
    return runInTrustedContext(() => super.isLoaded);
  }

  override get isLoadedForRecalc(): boolean {
    return runInTrustedContext(() => super.isLoadedForRecalc);
  }

  /** Checks visibility when returning the target entity. */
  private _check<V extends Entity | undefined>(value: V): V {
    if (value !== undefined && !isInTrustedContext()) checkVisibleTarget(this.entity, this.fieldName, value);
    return value;
  }
}
