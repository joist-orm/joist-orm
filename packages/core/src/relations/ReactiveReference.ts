import { getDbId } from "src/BaseEntity.ts";
import type { ReactiveCacheable } from "src/CacheManager.ts";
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
  isLoaded,
  keyToTaggedId,
  maybeResolveToDbId,
  sameEntityOrDbId,
} from "src/index.ts";
import { stateOf } from "src/InstanceData.ts";
import { lazyField } from "src/newEntity.ts";
import {
  type MaybeReactedEntity,
  type Reacted,
  type ReactiveHint,
  convertToLoadHint,
} from "src/reactivity/reactiveHints.ts";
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
  return lazyField((entity: T, _fieldName, m2o: ManyToOneField) => {
    const Relation = hasReactiveReadHook(entity) ? PluginReactiveReference : ReactiveReferenceImpl;
    return new Relation<T, U, H, N>(entity, m2o, hint, fn);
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
 * - When loaded & `.get` has been called, we cache the value
 *
 * - If a WIP mutation happens, we invalidate `.get` *but* if we check `.isLoaded`,
 *   we can return the live/updated value, without an `await`.
 *
 * - If a WIP mutation happens, we invalidate `.isLoaded`, and if we're *no longer loaded*,
 *   we want to keep returning the stale value (as asserted by the tests), but the next
 *   `load` should load the graph & recalculate the value. `em.populate` doesn't recalculate; it only
 *   loads our stored entity (see `loadStored`). If the caller loads the graph another way, i.e. with
 *   `author.books.load()`, the next `.get` also recalculates the value.
 */
export class ReactiveReferenceImpl<
  T extends Entity,
  U extends Entity,
  H extends ReactiveHint<T>,
  N extends never | undefined,
>
  extends AbstractRelationImpl<T, U>
  implements ReactiveReference<T, U, N>, ReactiveCacheable
{
  readonly #field: ManyToOneField;
  #state: RRState<U, N>;
  // Stores `true` when loaded, `cacheManager.epoch` when unloaded, or `undefined` when unchecked.
  #isLoaded: true | number | undefined = undefined;
  #isCached: boolean = false;
  #loadPromise: Promise<U | N> | undefined;
  // Separate from `#loadPromise`, so a recalc doesn't reuse an in-flight load of our stored value
  #recalcPromise: Promise<U | N> | undefined;

  constructor(
    entity: T,
    field: ManyToOneField,
    public reactiveHint: H,
    private fn: (entity: Reacted<T, H>) => MaybeReactedEntity<U> | N,
  ) {
    super(entity);
    this.#field = field;
    this.#state = new RRUnloadedState<U, N>(this);
    // We can be initialized with [entity | id | undefined], and if it's entity or id, then setImpl
    // will set loaded appropriately; but if we're initialized undefined, then mark loaded here
    if (entity.isNewEntity) {
      // const isLoaded = isEntity(this.current()) ? true : undefined;
    }
    // If the property transformer is not enabled, then the RR will not be in the relations map because they are
    // defined in the implementation file and not the codegen file.  So we should insert ourselves regardless.
    (stateOf(entity).__relations ??= {})[field.fieldName] = this;
  }

  /**
   * Returns our latest entity, recalculating it if a mutation might have changed it.
   *
   * If nothing might have changed it, we only load our previously-calculated/materialized entity,
   * instead of loading our full load hint.
   */
  async load(opts?: { withDeleted?: boolean; forceReload?: true }): Promise<U | N> {
    // Check `needsRecalc` first, b/c an `em.populate` after the mutation might have loaded our stored entity,
    // and then `loadStored` would see `isLoaded` and return it
    return opts?.forceReload || this.needsRecalc ? this.recalc(opts) : this.loadStored(opts);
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
    // Reuse the already-loaded stored entity even when dirty (`isLoaded` is false while `loadHint` is unloaded).
    if (this.isLoaded || this.hasStoredValue) return this._doGet(opts?.withDeleted === true);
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
   * Loads our full load hint, and recalculates and stores the latest entity.
   *
   * `ReactionsManager` calls this during `em.flush`, and `em.recalc` calls it with `forceReload`.
   */
  async recalc(opts?: { withDeleted?: boolean; forceReload?: true }): Promise<U | N> {
    ensureNotDeleted(this.entity, "pending");
    // If our load hint is already loaded, i.e. from an earlier recalc this flush, skip another populate
    if (!opts?.forceReload && this.isLoaded && this.#state.kind === "full") {
      return this._doGet(opts?.withDeleted === true);
    }
    return (this.#recalcPromise ??= this.entity.em
      .populate(this.entity, { hint: this.loadHint, forceReload: opts?.forceReload })
      .then(() => {
        this.#state = this.#state.enterRecalcMode(this);
        this.#isLoaded = true;
        const { cacheManager } = getEmInternalApi(this.entity.em);
        cacheManager.register(this);
        // Go through `_doGet` so that `setField` stores our latest value before notifying waiting caches
        this.#isCached = false;
        const result = this._doGet(opts?.withDeleted === true);
        cacheManager.onAnyLoad();
        return result;
      })
      .finally(() => {
        this.#recalcPromise = undefined;
      }));
  }

  get isLoaded(): boolean {
    if (this.#isLoaded === true) return true;
    const { cacheManager, rm } = getEmInternalApi(this.entity.em);
    if (this.#isLoaded === cacheManager.epoch) return false;
    // If a WIP mutation has marked our field as potentially dirty, we need to be "full" loaded
    if (this.canRecalcSynchronously && rm.isMaybePendingRecalc(this.entity, this.fieldName)) {
      // Only enter recalc ("full") mode once `loadHint` is in memory; otherwise a no-op flush clearing `rm`
      // would leave us in `"full"` mode with an unloaded `loadHint` and crash `.get`.
      if (isLoaded(this.entity, this.loadHint)) {
        this.#state = this.#state.enterRecalcMode(this);
        this.#isLoaded = true;
        this.#isCached = false;
        cacheManager.register(this);
        return true;
      }
      this.#isLoaded = cacheManager.epoch;
      return false;
    } else {
      // Clean: if `loadHint` is no longer loaded, downgrade from `"full"` mode so `.get` does not crash running `fn`.
      // If we entered full mode from unloaded without reading `.get`, revert to unloaded instead of storing `undefined`.
      if (this.#state.kind === "full" && !isLoaded(this.entity, this.loadHint)) {
        this.#state = this.hasStoredValue
          ? new RRRefState<U, N>(this, this.#state.doGet())
          : new RRUnloadedState<U, N>(this);
      }
      if (this.#state.canReturnValue) {
        this.#isLoaded = true;
        cacheManager.register(this);
        return true;
      }
      this.#isLoaded = cacheManager.epoch;
      return false;
    }
  }

  /** Whether `.get` can return our stored entity, even if it's stale (see `allowStored` in `isLoaded`). */
  get hasStoredValue(): boolean {
    if (!this.#state.canReturnValue || !isFieldSet(this.entity, this.fieldName)) return false;
    // After a mutation, `isLoaded` enters recalc mode even if we never loaded our stored entity, and `.get` would
    // return undefined. So check that we have the entity, unless our stored reference is itself undefined.
    return this.#state.doGet() !== undefined || this.current() === undefined;
  }

  resetCache(): void {
    this.#isLoaded = undefined;
    this.#isCached = false;
  }

  /** Whether `load` should recalculate, b/c a mutation might have made our stored entity stale. */
  protected get needsRecalc(): boolean {
    return getEmInternalApi(this.entity.em).rm.isMaybePendingRecalc(this.entity, this.fieldName);
  }

  /**
   * Whether `.get` and `isLoaded` can rerun `fn` synchronously, from an already-loaded load hint.
   *
   * AsyncReactiveReferences can't, b/c their `fn` is async, so they always serve their stored entity.
   */
  protected get canRecalcSynchronously(): boolean {
    return true;
  }

  /** Records `value` as our loaded entity and notifies `CacheManager` so waiting caches can recalculate. */
  protected markLoaded(value: U | N): void {
    const { cacheManager, rm } = getEmInternalApi(this.entity.em);
    this.#state = new RRRefState<U, N>(this, value);
    this.#isCached = false;
    if (this.canRecalcSynchronously && rm.isMaybePendingRecalc(this.entity, this.fieldName)) {
      // Leave `#isLoaded` unchecked when dirty so the next read checks `loadHint` and recalculates once it loads.
      this.#isLoaded = undefined;
    } else {
      this.#isLoaded = true;
      cacheManager.register(this);
    }
    cacheManager.onAnyLoad();
  }

  /**
   * Returns our cached or recalculated value.
   *
   * This takes a `withDeleted` boolean instead of an opts object because V8 doesn't inline
   * this method, so an opts object would be allocated on every `.get`.
   */
  private _doGet(withDeleted: boolean): U | N {
    const { fn } = this;
    ensureNotDeleted(this.entity, "pending");
    // Reuse the cached value because `CacheManager` calls `resetCache()` when a watched field changes.
    if (this.#isCached) {
      return this._filterDeleted(this.#state.doGet() as U | N, withDeleted);
    }
    // Call isLoaded to probe the load hint, and get `#isLoaded` set, but still have
    // our `if` check the raw `#isLoaded` to know if we should eval-latest or return `loaded`.
    if (this.isLoaded && this.#state.kind === "full") {
      const newValue = this._filterDeleted(fn(this.entity as any) as any, withDeleted);
      // It's cheap to set this every time we're called, i.e. even if it's not the
      // official "being called during em.flush" update (...unless we're accessing it
      // during the validate phase of `em.flush`, then skip it to avoid tripping up
      // the "cannot change entities during flush" logic.)
      if (!getEmInternalApi(this.entity.em).isValidating) {
        this.setImpl(newValue);
      }
      this.#state = new RRFullState<U, N>(this, newValue);
      this.#isCached = true;
      getEmInternalApi(this.entity.em).cacheManager.register(this);
    } else if (this.#state.canReturnValue) {
      // We're either in ref mode, or in full mode with an incomplete `loadHint`, so return the stored entity.
      this.#isCached = true;
      getEmInternalApi(this.entity.em).cacheManager.register(
        this,
        this.canRecalcSynchronously ? this.#field : undefined,
      );
    } else {
      const noun = this.entity.isNewEntity ? "derived" : "loaded";
      throw new Error(`${this.entity}.${this.fieldName} has not been ${noun} yet`);
    }
    return this._filterDeleted(this.#state.doGet() as U | N, withDeleted);
  }

  get fieldValue(): U | N {
    return getFieldByMetadata(this.entity, this.#field);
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
    this.#state = new RRUnloadedState<U, N>(this);
    this.#isLoaded = undefined;
    this.#isCached = false;
    this.#loadPromise = undefined;
    this.#recalcPromise = undefined;
  }

  import(other: ReactiveReferenceImpl<T, U, H, N>, findEntity: (e: U) => U): void {
    this.#state = other.#state.import(this, findEntity);
    this.#isLoaded = true;
    this.#isCached = true;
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
    this.#state = new RRUnloadedState<U, N>(this);
    this.#isLoaded = undefined;
    this.#isCached = false;
    this.#loadPromise = undefined;
    this.#recalcPromise = undefined;
  }

  // We need to keep U in data[fieldName] to handle entities without an id assigned yet.
  current(opts?: { withDeleted?: boolean }): U | DbId | N {
    const current = getFieldByMetadata(this.entity, this.#field);
    if (current !== undefined && isEntity(current)) {
      return this._filterDeleted(current as U, opts?.withDeleted === true);
    }
    return current;
  }

  get fieldName(): string {
    return this.#field.fieldName;
  }

  public get otherMeta(): EntityMetadata<U> {
    return this.#field.otherMetadata();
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
    // Check this.loaded first b/c a new entity won't have an id yet
    if (this.#state.canReturnValue) {
      const loaded = this.#state.doGet();
      if (loaded !== undefined) {
        return loaded;
      }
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

  override async recalc(opts?: { withDeleted?: boolean; forceReload?: true }): Promise<U | N> {
    checkBeforeGetField(this.entity, this.fieldName);
    const target = await runInTrustedContext(() => super.recalc(opts));
    return this._check(target);
  }

  override get isLoaded(): boolean {
    return runInTrustedContext(() => super.isLoaded);
  }

  /** Checks visibility when returning the target entity. */
  private _check<V extends Entity | undefined>(value: V): V {
    if (value !== undefined && !isInTrustedContext()) checkVisibleTarget(this.entity, this.fieldName, value);
    return value;
  }
}

interface RRState<U extends Entity, N extends never | undefined> {
  readonly kind: "unloaded" | "ref" | "full";
  readonly canReturnValue: boolean;
  doGet(): U | N | undefined;
  /**
   * Returns an `RRFullState` so `_doGet` recalculates from the reactive graph once `loadHint`
   * is in memory.
   *
   * This method is synchronous because it does not populate `loadHint`. If `isLoaded` later
   * finds `loadHint` in memory, `_doGet` recalculates with `fn(...)`. Until a caller loads
   * `loadHint`, `_doGet` keeps returning the last stored value.
   */
  enterRecalcMode(target: ReactiveReferenceImpl<any, any, any, any>): RRFullState<U, N>;
  import(target: ReactiveReferenceImpl<any, any, any, any>, findEntity: (e: U) => U): RRState<U, N>;
}

class RRUnloadedState<U extends Entity, N extends never | undefined> implements RRState<U, N> {
  readonly kind = "unloaded";
  readonly canReturnValue = false;
  #rr: ReactiveReferenceImpl<any, any, any, any>;

  constructor(rr: ReactiveReferenceImpl<any, any, any, any>) {
    this.#rr = rr;
  }

  doGet(): U | N | undefined {
    throw new Error(`${this.#rr.entity}.${this.#rr.fieldName} was not loaded`);
  }

  enterRecalcMode(target: ReactiveReferenceImpl<any, any, any, any>): RRFullState<U, N> {
    return new RRFullState<U, N>(target, undefined);
  }

  import(target: ReactiveReferenceImpl<any, any, any, any>, _findEntity: (e: U) => U): RRState<U, N> {
    return new RRUnloadedState<U, N>(target);
  }
}

class RRRefState<U extends Entity, N extends never | undefined> implements RRState<U, N> {
  readonly kind = "ref";
  readonly canReturnValue = true;
  #loaded: U | N | undefined;

  constructor(_rr: ReactiveReferenceImpl<any, any, any, any>, loaded: U | N | undefined) {
    this.#loaded = loaded;
  }

  doGet(): U | N | undefined {
    return this.#loaded;
  }

  enterRecalcMode(target: ReactiveReferenceImpl<any, any, any, any>): RRFullState<U, N> {
    return new RRFullState<U, N>(target, this.#loaded);
  }

  import(target: ReactiveReferenceImpl<any, any, any, any>, findEntity: (e: U) => U): RRState<U, N> {
    return new RRRefState<U, N>(target, mapReactiveReferenceEntity(this.#loaded, findEntity));
  }
}

class RRFullState<U extends Entity, N extends never | undefined> implements RRState<U, N> {
  readonly kind = "full";
  readonly canReturnValue = true;
  #loaded: U | N | undefined;

  constructor(_rr: ReactiveReferenceImpl<any, any, any, any>, loaded: U | N | undefined) {
    this.#loaded = loaded;
  }

  doGet(): U | N | undefined {
    return this.#loaded;
  }

  enterRecalcMode(_target: ReactiveReferenceImpl<any, any, any, any>): RRFullState<U, N> {
    return this;
  }

  import(target: ReactiveReferenceImpl<any, any, any, any>, findEntity: (e: U) => U): RRState<U, N> {
    return new RRRefState<U, N>(target, mapReactiveReferenceEntity(this.#loaded, findEntity));
  }
}

function mapReactiveReferenceEntity<U extends Entity, N extends never | undefined>(
  entity: U | N | undefined,
  findEntity: (e: U) => U,
): U | N | undefined {
  return isEntity(entity) ? findEntity(entity) : entity;
}
