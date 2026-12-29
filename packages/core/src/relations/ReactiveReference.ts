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
import { type LoadHint, isLoadedForRecalc } from "src/loading/loadHints.ts";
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
import { type Reference, failIfNewEntity, failNoId, filterDeleted } from "src/relations/Reference.ts";
import { type ReferenceN, unloaded } from "src/relations/ReferenceSymbols.ts";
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
 * This is a bit trickier than ReactiveFields, because a reference can be loaded in two ways:
 *
 * - our load hint is loaded, and we can directly calculate the referenced entity, or
 * - we've fetched the stored entity from the database without recalculating it. Fetching the full load hint
 *   could be expensive and defeat the point of having our field materialized in the database.
 *
 * Further, we want to support all of:
 *
 * - Merely having `loadHint` loaded in memory does not trigger a recalculation: when unchanged, `.get`
 *   returns the stored entity (from `#value` or the identity map) without running `fn` or dirtying the entity.
 *
 * - Once `.get` has been called, we cache the value unless we calculated it during validation.
 *
 * - After a WIP mutation affects our dependencies, Joist clears `#hintLoaded` and `#cacheState` on the next
 *   check. If `loadHint` still has fresh values in memory, `.get` recalculates and returns the updated entity
 *   without an `await`.
 *
 * - If `loadHint` doesn't have fresh values after a WIP mutation, `isLoadedForRecalc` becomes `false`. When we
 *   already hold a stored entity, `.isLoaded` stays `true` and `.get` keeps returning that entity.
 *   The next `load` populates `loadHint` and recalculates if Joist queued a recalculation, while `em.populate`
 *   only loads the stored entity (see `loadStored`). If the caller loads `loadHint` another way, the next
 *   `.get` also recalculates.
 *
 * I.e. if an author gains a higher-rated book, `author.favoriteBook.get` can still return the stored favorite.
 * If the caller loads the missing data with `await author.populate({ books: "reviews" })`, the next `.get`
 * recalculates the favorite. An `AsyncReactiveReference` always needs an async call to recalculate.
 */
export class ReactiveReferenceImpl<
  T extends Entity,
  U extends Entity,
  H extends ReactiveHint<T>,
  N extends never | undefined,
>
  extends AbstractRelationImpl<T, U>
  implements ReactiveReference<T, U, N>, Recalcable
{
  declare [RelationT]: T;
  declare [RelationU]: U;
  declare [ReferenceN]: N;

  protected readonly opts: ReactiveReferenceOpts<T, U, H, N>;
  #value: U | N | typeof unloaded = unloaded;
  // Stores `true` when `loadHint` has fresh values, `cacheManager.loadVersion` when not, or `undefined` before checking.
  #hintLoaded: true | number | undefined;
  // Tracks whether `#value` holds a cached `"stored"` or `"calculated"` entity; see `ReactiveFieldImpl.#cacheState`.
  #cacheState: false | "stored" | "calculated" = false;
  // Stores `CacheManager`'s version for `cacheTargetId` when we last synced `#hintLoaded`, `#cacheState`,
  // and subclass state (`AsyncReactiveReferenceImpl.#isRecalced`), or -1 before the first sync.
  #cacheVersion = -1;
  #loadStoredPromise: Promise<void> | undefined;
  // Separate from `#loadStoredPromise`, so a recalc doesn't reuse an in-flight load of our stored value.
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
   * Whether `.get` can return an entity without throwing, either from a loaded entity or because `loadHint`
   * is in memory (with either a pending recalculation, an unset field, or the stored target already in memory).
   */
  get isLoaded(): boolean {
    if (this.#value !== unloaded) return true;
    if (!this._isHintLoaded()) return false;
    return !isFieldSet(this.entity, this.fieldName) || this.isPendingRecalc || this._findStoredInMemory() !== unloaded;
  }

  get get(): U | N {
    return this._doGet(false);
  }

  get getWithDeleted(): U | N {
    return this._doGet(true);
  }

  get fieldValue(): U | N {
    return getFieldByMetadata(this.entity, this.opts.field);
  }

  get isSet(): boolean {
    return this._current(false) !== undefined;
  }

  get id(): IdOf<U> {
    return this.idMaybe ?? failNoId(this.entity, this.fieldName, this._current(false));
  }

  get idIfSet(): IdOf<U> | N | undefined {
    return this.idMaybe ?? failIfNewEntity(this.entity, this.fieldName, this._current(false));
  }

  get idUntagged(): string {
    return this._idUntaggedMaybe ?? failNoId(this.entity, this.fieldName, this._current(false));
  }

  get idUntaggedIfSet(): string | undefined {
    return this._idUntaggedMaybe ?? failIfNewEntity(this.entity, this.fieldName, this._current(false));
  }

  /** Returns the tagged id of the current value. */
  get idTaggedMaybe(): TaggedId | N {
    ensureNotDeleted(this.entity, "pending");
    const dbId = maybeResolveToDbId(this._current(false));
    return (dbId === undefined ? undefined : keyToTaggedId(this.otherMeta, dbId)) as TaggedId | N;
  }

  set(_: U | N): void {
    fail(`Cannot set ${this.entity}.${this.fieldName} ReactiveReference directly.`);
  }

  get hasBeenSet(): boolean {
    return true;
  }

  toString(): string {
    return `ReactiveReference(entity: ${this.entity}, fieldName: ${this.fieldName}, otherType: ${this.otherMeta.type}, id: ${this.idMaybe})`;
  }

  // Internal API

  /**
   * Lets `em.populate` load the stored target without loading the full hint.
   * If the reference has no stored value yet, calculate it first.
   */
  async loadStored(opts?: { withDeleted?: boolean }): Promise<U | N> {
    ensureNotDeleted(this.entity, "pending");
    if (!isFieldSet(this.entity, this.fieldName)) return this.recalc(opts);
    if (!this.isLoaded) {
      const current = this._current(true);
      if (isEntity(current) || current === undefined) {
        this._markLoaded(current as U | N);
      } else {
        await (this.#loadStoredPromise ??= getEmInternalApi(this.entity.em)
          .loadByDbId(this.otherMeta.cstr, current)
          .then((value) => this._markLoaded(value))
          .finally(() => {
            this.#loadStoredPromise = undefined;
          }));
      }
    }
    // Share the load, but let each caller choose whether to include a deleted target.
    return this._doGet(opts?.withDeleted === true);
  }

  /** Whether `.get` will return a fresh (non-stale) entity, so a downstream derived field can recalculate from us. */
  get isLoadedForRecalc(): boolean {
    if (this.isPendingRecalc || !isFieldSet(this.entity, this.fieldName)) {
      return this._isHintLoaded();
    }
    return this.#value !== unloaded || (this._isHintLoaded() && this._findStoredInMemory() !== unloaded);
  }

  /**
   * Recalculates and stores the latest entity synchronously when `loadHint` is in memory,
   * or delegates to `recalc()` to populate `loadHint` asynchronously.
   */
  recalcSyncOrAsync(): Promise<U | N> | undefined {
    ensureNotDeleted(this.entity, "pending");
    if (!this._isHintLoaded()) return this.recalc();
    if (this.#cacheState !== "calculated") this._calculate();
    return undefined;
  }

  /**
   * Loads our full load hint, and recalculates and stores the latest entity.
   *
   * `em.recalc` calls this with `forceReload`, and `load()` calls it when our target may be stale.
   */
  async recalc(opts?: { withDeleted?: boolean; forceReload?: true }): Promise<U | N> {
    ensureNotDeleted(this.entity, "pending");
    if (!opts?.forceReload && this._isHintLoaded()) {
      if (this.#cacheState === "calculated") return this._doGet(opts?.withDeleted === true);
      return filterDeleted(this._calculate(), opts?.withDeleted === true);
    }
    const value = await (this._recalcPromise ??= this.entity.em
      .populate(this.entity, { hint: this.loadHint, forceReload: opts?.forceReload })
      .then(() => {
        // Sync after `populate` because its `onAnyLoad` calls can advance our target version.
        const cacheManager = this._maybeResetCache();
        this.#hintLoaded = true;
        // Store the new target before notifying downstream caches that used the previous target.
        const result = this._calculate();
        cacheManager.onAnyLoad();
        return result;
      })
      .finally(() => {
        this._recalcPromise = undefined;
      }));
    return filterDeleted(value, opts?.withDeleted === true);
  }

  get isPreloaded(): boolean {
    return !!this.maybeFindEntity();
  }

  preload(): void {
    this._markLoaded(this.maybeFindEntity() as U | N);
  }

  unload(): void {
    this.#value = unloaded;
    this._resetCache();
    this.#cacheVersion = -1;
    this.#loadStoredPromise = undefined;
    this._recalcPromise = undefined;
  }

  import(source: ReactiveReferenceImpl<T, U, H, N>, findEntity: (e: U) => U): void {
    const value = source.#value;
    this.#value = value === unloaded || value === undefined ? value : findEntity(value);
    // Re-check `loadHint` in the receiving EM; the first read syncs with its `CacheManager`.
    this._resetCache();
    this.#cacheVersion = -1;
  }

  current(opts?: { withDeleted?: boolean }): U | DbId | N {
    return this._current(opts?.withDeleted === true);
  }

  /** Returns the target's ID, or `undefined` if the reference is unset or the target has no ID yet. */
  get idMaybe(): IdOf<U> | undefined {
    ensureNotDeleted(this.entity, "pending");
    return dbIdToIdOf(this.otherMeta, maybeResolveToDbId(this._current(false)));
  }

  /** Returns the target's `DbId`, or `undefined` if the reference is unset or the target has no ID yet. */
  get idDbMaybe(): DbId | undefined {
    return maybeResolveToDbId(this._current(false));
  }

  /** Finds the target in memory even when the reference hasn't loaded it yet. */
  maybeFindEntity(): U | N {
    // Check `#value` first because a new target may still need an ID.
    if (this.#value !== unloaded && this.#value !== undefined) {
      return this.#value;
    }
    const dbId = maybeResolveToDbId(this._current(false));
    return dbId !== undefined
      ? (getEmInternalApi(this.entity.em).getEntityByDbId<U>(this.otherMeta, dbId) as U | N)
      : (undefined as N);
  }

  setFromOpts(_: U | IdOf<U> | N): void {
    throw new Error(`ReactiveReference ${this.entity}.${this.fieldName} cannot be set via opts`);
  }

  /** Stores a target calculated by a synchronous or asynchronous reference. */
  setImpl(entity: U | N): void {
    ensureNotDeleted(this.entity, "pending");
    if (sameEntityOrDbId(entity, this._current(true))) {
      return;
    }
    // Store the target's `DbId` in `data`, or the entity itself if it is new and has no ID yet.
    setField(this.entity, this.fieldName, isEntity(entity) ? (getDbId(entity) ?? entity) : entity);
  }

  maybeCascadeDelete(): void {
    if (!this._isCascadeDelete) return;
    // Cascade only to a target already in memory; `em.flush` loads unloaded ones
    // (see `AbstractRelationImpl.maybeCascadeDelete`).
    const other = this._findStoredInMemory();
    if (other !== unloaded && other !== undefined) this.entity.em.delete(other);
  }

  async cleanupOnEntityDeleted(): Promise<void> {
    // if we are going to delete this relation as well, then we don't need to clean it up
    if (this._isCascadeDelete) return;
    setField(this.entity, this.fieldName, undefined);
    this.unload();
  }

  get fieldName(): string {
    return this.opts.field.fieldName;
  }

  get otherMeta(): EntityMetadata<U> {
    return this.opts.field.otherMetadata();
  }

  get reactiveHint(): H {
    return this.opts.reactiveHint;
  }

  get loadHint(): LoadHint<T> {
    const meta = getMetadata(this.entity);
    return (meta.config.__data.cachedReactiveLoadHints[this.fieldName] ??= convertToLoadHint(meta, this.reactiveHint));
  }

  /** Whether `.load()` needs to recalculate because a mutation may have changed the target. */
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
    return getEmInternalApi(this.entity.em).cacheManager.isPendingRecalc(this.cacheTargetId);
  }

  /** Records `value` as our loaded entity and notifies `CacheManager` so waiting caches can recalculate. */
  protected _markLoaded(value: U | N): void {
    this.#value = value;
    this.#cacheState = false;
    getEmInternalApi(this.entity.em).cacheManager.onAnyLoad();
  }

  protected get cacheTargetId(): number {
    return requireCacheTargetId(this.opts.field, this.fieldName);
  }

  /** Clears `#hintLoaded`, `#cacheState`, and subclass caches when `CacheManager` advances past `#cacheVersion`. */
  protected _maybeResetCache(): CacheManager {
    const { cacheManager } = getEmInternalApi(this.entity.em);
    const version = cacheManager.versionOf(this.cacheTargetId);
    if (this.#cacheVersion !== version) {
      this._resetCache();
      this.#cacheVersion = version;
    }
    return cacheManager;
  }

  protected _resetCache(): void {
    this.#hintLoaded = undefined;
    this.#cacheState = false;
  }

  /** Returns the cached target or recalculates it when its dependencies have changed and are loaded. */
  private _doGet(withDeleted: boolean): U | N {
    ensureNotDeleted(this.entity, "pending");
    const cacheManager = this._maybeResetCache();
    if (this.#cacheState) return filterDeleted(this.#value as U | N, withDeleted);

    const shouldRecalc = !isFieldSet(this.entity, this.fieldName) || this.isPendingRecalc;
    if (shouldRecalc && this._isHintLoaded()) {
      return filterDeleted(this._calculate(), withDeleted);
    }

    // A clean reference can reuse its stored target from memory without running `fn` or dirtying the entity.
    if (this.#value === unloaded && this._isHintLoaded()) this.#value = this._findStoredInMemory();
    if (this.#value === unloaded) {
      const noun = this.entity.isNewEntity ? "derived" : "loaded";
      throw new Error(`${this.entity}.${this.fieldName} has not been ${noun} yet`);
    }

    // Async references cannot recalculate from `.get` when more dependencies load.
    this.#cacheState = "stored";
    if (this._canRecalcSynchronously) cacheManager.recordStaleRead(this.cacheTargetId, this.opts.field);
    return filterDeleted(this.#value, withDeleted);
  }

  /** Returns the database ID, a new entity awaiting an ID, or `undefined` if unset. */
  private _current(withDeleted: boolean): U | DbId | N {
    const current = getFieldByMetadata(this.entity, this.opts.field);
    if (current !== undefined && isEntity(current)) {
      return filterDeleted(current as U, withDeleted);
    }
    return current;
  }

  private get _idUntaggedMaybe(): string | undefined {
    ensureNotDeleted(this.entity, "pending");
    const dbId = maybeResolveToDbId(this._current(false));
    return dbId === undefined ? undefined : String(dbId);
  }

  /**
   * Returns the stored target entity from the identity map, `undefined` if the reference is unset,
   * or `unloaded` if the target entity isn't in memory.
   */
  private _findStoredInMemory(): U | N | typeof unloaded {
    const current = this._current(true);
    if (current === undefined || isEntity(current)) return current as U | N;
    return getEmInternalApi(this.entity.em).getEntityByDbId<U>(this.otherMeta, current) ?? unloaded;
  }

  /** Whether `loadHint` is loaded with fresh values so we can recalculate synchronously. */
  private _isHintLoaded(): boolean {
    if (!this._canRecalcSynchronously) return false;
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

  /**
   * Whether `.get` can rerun `fn` synchronously when `loadHint` has fresh values.
   *
   * An `AsyncReactiveReference` has no synchronous `fn`, so `.get` always serves the stored entity
   * and `isLoaded`/`isLoadedForRecalc` don't check `loadHint`.
   */
  private get _canRecalcSynchronously(): boolean {
    return this.opts.fn !== undefined;
  }

  /** Calculates the target from the loaded hint and stores it outside validation. */
  private _calculate(): U | N {
    const { cacheManager, isValidating } = getEmInternalApi(this.entity.em);
    // Async references override both recalc methods and never calculate from `.get`.
    const fn = this.opts.fn!;
    const newValue = fn(this.entity as Reacted<T, H>) as U | N;
    if (!isValidating) {
      this.setImpl(newValue);
      this.#value = newValue;
      // Sync after `setImpl` because an upstream reactive field recalculated inside `fn` (or a self-referential
      // write) can bump our target version while computing this fresh value.
      this.#cacheVersion = cacheManager.versionOf(this.cacheTargetId);
      this.#cacheState = "calculated";
    }
    return newValue;
  }

  private get _isCascadeDelete(): boolean {
    return isCascadeDelete(this, this.fieldName);
  }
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
  override async load(opts?: { withDeleted?: boolean; forceReload?: true }): Promise<U | N> {
    checkBeforeGetField(this.entity, this.fieldName);
    const target = await runInTrustedContext(() => super.load(opts));
    return this._check(target);
  }

  override get isLoaded(): boolean {
    return runInTrustedContext(() => super.isLoaded);
  }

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

  override get isLoadedForRecalc(): boolean {
    return runInTrustedContext(() => super.isLoadedForRecalc);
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

  /** Checks visibility when returning the target entity. */
  private _check<V extends Entity | undefined>(value: V): V {
    if (value !== undefined && !isInTrustedContext()) checkVisibleTarget(this.entity, this.fieldName, value);
    return value;
  }
}
