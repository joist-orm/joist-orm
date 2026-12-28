import { manyToManyBatchLoader } from "src/batchloaders/manyToManyBatchLoader.ts";
import type { Cacheable, ReactiveCacheable } from "src/CacheManager.ts";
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
  isLoaded,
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

/** Creates a `ReactiveManyToMany`. */
export function hasReactiveManyToMany<T extends Entity, U extends Entity, const H extends ReactiveHint<T>>(
  hint: H,
  fn: (entity: Reacted<T, H>) => readonly MaybeReactedEntity<U>[],
): ReactiveManyToMany<T, U> {
  return lazyField((entity: T, _fieldName, m2m: ManyToManyField) => {
    const Relation = hasReactiveReadHook(entity) ? PluginReactiveManyToMany : ReactiveManyToManyImpl;
    return new Relation<T, U, H>(entity, m2m, hint, fn);
  });
}

/** Implements ReactiveManyToMany, initially a copy/paste of ReactiveReference but for m2m. */
export class ReactiveManyToManyImpl<T extends Entity, U extends Entity, H extends ReactiveHint<T>>
  extends AbstractRelationImpl<T, U[]>
  implements ReactiveManyToMany<T, U>, ReactiveCacheable
{
  readonly #field: ManyToManyField;

  // Could be either the ref-loaded stored array, or full-loaded calculated array
  #loaded: U[] | undefined;
  // Recalculation needs the old membership even when the derivation hint is already loaded.
  #isJoinTableLoaded: boolean;
  // In ref-mode, we use our materialized FK value (which might be undefined)
  // If full-mode, we calculate the FK value from the subgraph
  #loadedMode: "ref" | "full" | undefined = undefined;
  // Stores `true` when loaded, `cacheManager.epoch` when unloaded, or `undefined` when unchecked.
  #isLoaded: true | number | undefined = undefined;
  // Can we reuse the stored or calculated members in `#loaded`?
  // Joist clears `#isCached` when a reactive dependency changes.
  #isCached: boolean = false;
  #loadPromise: Promise<void> | undefined;
  #recalcPromise: Promise<void> | undefined;
  // Can we reuse the frozen `.get` and `.getWithDeleted` arrays? Joist clears `#views` on any mutation in this EM.
  //
  // `.get` must hide a soft-deleted member even if `reactiveHint` doesn't include `deletedAt`.
  // So we register `this` with `cacheManager.register` and `#views` with `registerAnyWrite`.
  // If we passed `this` to `registerAnyWrite`, Joist would clear `#isCached` even after an unrelated edit.
  // In full mode, Joist would then recalculate membership on the next read.
  readonly #views = new MembershipViews<U>();

  constructor(
    entity: T,
    field: ManyToManyField,
    public reactiveHint: H,
    private fn: (entity: Reacted<T, H>) => readonly MaybeReactedEntity<U>[],
  ) {
    super(entity);
    this.#field = field;
    this.#isJoinTableLoaded = getInstanceData(entity).isOrWasNew;
    (stateOf(entity).__relations ??= {})[this.fieldName] = this;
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
    const needsRecalc = rm.isMaybePendingRecalc(this.entity, this.fieldName);
    return opts?.forceReload || needsRecalc ? this.recalc(opts) : this.loadStored(opts);
  }

  /**
   * Returns our stored members without recalculating them, even if a mutation might have changed them.
   *
   * `em.populate` calls this. A new entity has no join rows to load, so we calculate its members instead.
   */
  async loadStored(opts?: { withDeleted?: boolean }): Promise<ReadonlyArray<U>> {
    ensureNotDeleted(this.entity, "pending");
    if (this.entity.isNewEntity) return this.recalc(opts);
    // Reuse already-loaded join rows even when dirty (`isLoaded` is false while `loadHint` is unloaded).
    if (this.isLoaded || (this.#isJoinTableLoaded && this.hasStoredValue)) {
      return this._doGet(opts?.withDeleted === true);
    }
    await (this.#loadPromise ??= this._loadFromJoinTable()
      .then((loaded) => {
        this.#loaded = loaded;
        this._markLoaded("ref");
      })
      .finally(() => {
        this.#loadPromise = undefined;
      }));
    return this._doGet(opts?.withDeleted === true);
  }

  /**
   * Loads our full load hint and old join rows, and recalculates and stores the latest members.
   *
   * `ReactionsManager` calls this during `em.flush`, and `em.recalc` calls it with `forceReload`.
   */
  async recalc(opts?: { withDeleted?: boolean; forceReload?: boolean }): Promise<ReadonlyArray<U>> {
    ensureNotDeleted(this.entity, "pending");
    // If our load hint and join rows are already loaded, i.e. from an earlier recalc this flush, skip another populate
    if (!opts?.forceReload && this.isLoaded && this.#loadedMode === "full") {
      return this._doGet(opts?.withDeleted === true);
    }
    const { em } = this.entity;
    // Separate from `#loadPromise`, so a recalc doesn't reuse an in-flight load of our join rows
    await (this.#recalcPromise ??= Promise.all([
      em.populate(this.entity, { hint: this.loadHint, forceReload: opts?.forceReload }),
      !this.#isJoinTableLoaded || opts?.forceReload ? this._loadFromJoinTable() : undefined,
    ])
      .then(() => {
        this._markLoaded("full");
      })
      .finally(() => {
        this.#recalcPromise = undefined;
      }));
    // Concurrent callers share the recalculation, but each can request a different `withDeleted` value.
    return this._doGet(opts?.withDeleted === true);
  }

  get isLoaded(): boolean {
    if (this.#isLoaded === true) return true;
    const { cacheManager, rm } = getEmInternalApi(this.entity.em);
    if (this.#isLoaded === cacheManager.epoch) return false;
    // If a WIP mutation has marked our field as potentially dirty, we need to be "full" loaded
    const maybeDirty = rm.isMaybePendingRecalc(this.entity, this.fieldName);
    if (maybeDirty) {
      // ReactiveReferences can mark themselves isLoaded when merely their
      // loadHint is loaded, but for ReactiveManyToMany we need to also have
      // our old join rows loaded, to tell who needs to be removed.
      // Only switch to `"full"` mode once both are loaded so a no-op flush doesn't leave us in `"full"` mode.
      if (this.#isJoinTableLoaded && isLoaded(this.entity, this.loadHint)) {
        this.#loadedMode = "full";
        this.#isLoaded = true;
        this.#isCached = false;
        cacheManager.register(this);
        return true;
      }
      this.#isLoaded = cacheManager.epoch;
      return false;
    } else {
      // Clean: if `loadHint` is no longer loaded, downgrade from `"full"` mode so `.get` does not crash running `fn`.
      // If we entered full mode without loading stored members, revert to unloaded.
      if (this.#loadedMode === "full" && !isLoaded(this.entity, this.loadHint)) {
        this.#loadedMode = this.hasStoredValue ? "ref" : undefined;
      }
      if (this.#loadedMode) {
        this.#isLoaded = true;
        cacheManager.register(this);
        return true;
      }
      this.#isLoaded = cacheManager.epoch;
      return false;
    }
  }

  /** Whether `.get` can return our stored members, even if they're stale (see `allowStored` in `isLoaded`). */
  get hasStoredValue(): boolean {
    // Don't check `#loadedMode`. After a mutation, `isLoaded` sets it to "full" even if we never loaded our members,
    // and `.get` would return `[]`.
    return this.#loaded !== undefined;
  }

  resetCache(): void {
    this.#isLoaded = undefined;
    this.#isCached = false;
    this.#views.resetCache();
  }

  /**
   * Returns our cached or recalculated members.
   *
   * This takes a `withDeleted` boolean instead of an opts object because V8 doesn't inline
   * this method, so an opts object would be allocated on every `.get`.
   */
  private _doGet(withDeleted: boolean): U[] {
    ensureNotDeleted(this.entity, "pending");
    if (!this.#isCached) this._calculate();
    return this.#views.read(this.entity, this.#loaded ?? [], withDeleted);
  }

  /**
   * Calculate membership when both the hint and previous join rows are loaded.
   *
   * Otherwise, keep the stored members until we can calculate the full result.
   */
  private _calculate(): void {
    const { fn } = this;
    let recalculated = false;
    // Checking isLoaded also sets the mode when a mutation invalidates the hint.
    if (this.isLoaded && this.#loadedMode === "full") {
      recalculated = true;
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
      // Skip join-row changes during validation because Joist can't flush them in this pass.
      if (!getEmInternalApi(this.entity.em).isValidating) {
        this._syncJoinTableRows(newSet);
      }
      this.#loaded = newValue;
    } else if (!this.#loadedMode) {
      const noun = this.entity.isNewEntity ? "derived" : "loaded";
      throw new Error(`${this.entity}.${this.fieldName} has not been ${noun} yet`);
    }
    // In ref mode or with only part of the hint loaded, keep the last materialized members.
    this.#isCached = true;
    getEmInternalApi(this.entity.em).cacheManager.register(this, recalculated ? undefined : this.#field);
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
      this.#loaded ?? (getEmInternalApi(this.entity.em).joinRows(this).getOthers(this.columnName, this.entity) as U[])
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
      (jr.getOthers(this.columnName, this.entity) as U[]).forEach((e) => this.entity.em.delete(e));
    }
  }

  async cleanupOnEntityDeleted(): Promise<void> {
    // Required relations may already be detached, so remove stored/pending rows without deriving.
    if (!this.#isJoinTableLoaded) await this._loadFromJoinTable();
    const jr = getEmInternalApi(this.entity.em).joinRows(this);
    const existing = jr.getOthers(this.columnName, this.entity) as U[];
    for (const entity of existing) jr.addRemove(this, this.entity, entity);
    this.#loaded = [];
    this.#loadedMode = undefined;
    this.resetCache();
  }

  // Properties needed for JoinRows/ManyToManyCollection compatibility
  get meta(): EntityMetadata {
    return getMetadataForField(getMetadata(this.entity), this.fieldName);
  }

  get field(): ManyToManyField {
    return this.#field;
  }

  get fieldName(): string {
    return this.#field.fieldName;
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

  get otherFieldName(): string {
    return this.#field.otherFieldName;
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
    const preloaded = api.getPreloadedRelation<U>(this.entity, this.fieldName);
    if (preloaded) {
      this.#loaded = preloaded;
      this.#isJoinTableLoaded = true;
      this._markLoaded("ref");
    }
  }

  import(
    other: ReactiveManyToManyImpl<T, U, H>,
    _: unknown,
    mapEntities: (e: U[] | undefined) => U[] | undefined,
  ): void {
    this.#loaded = mapEntities(other.#loaded);
    // A fork copies members, not JoinRows; treat the snapshot as ref-mode until its own rows are loaded.
    this.#isJoinTableLoaded = this.entity.isNewEntity;
    this.#loadedMode = other.#loadedMode ? "ref" : undefined;
    // The first read registers the imported membership with the receiving entity manager.
    this.resetCache();
  }

  public toString(): string {
    return `ReactiveManyToMany(entity: ${this.entity}, fieldName: ${this.fieldName}, otherMeta: ${this.otherMeta.type})`;
  }

  private get _isCascadeDelete(): boolean {
    return isCascadeDelete(this, this.#field.fieldName);
  }

  /** Records loaded membership for `mode` and notifies `CacheManager` so dependent caches can recalculate. */
  private _markLoaded(mode: "ref" | "full"): void {
    const { cacheManager, rm } = getEmInternalApi(this.entity.em);
    this.#loadedMode = mode;
    this.#isCached = false;
    this.#views.resetCache();
    if (mode === "ref" && rm.isMaybePendingRecalc(this.entity, this.fieldName)) {
      // Leave `#isLoaded` unchecked when dirty so the next read checks `loadHint` and recalculates once it loads.
      this.#isLoaded = undefined;
    } else {
      this.#isLoaded = true;
      cacheManager.register(this);
    }
    // Recalculate and sync `JoinRows` before notifying waiting caches so `onInvalidate` sees the new members.
    if (mode === "full") this._calculate();
    cacheManager.onAnyLoad();
  }

  /** Loads the previous membership so recalculation and deletion can remove its join rows. */
  private async _loadFromJoinTable(): Promise<U[]> {
    const { em } = this.entity;
    if (!this.entity.isNewEntity) {
      // Use the existing m2m loader by creating a compatible collection-like object
      await manyToManyBatchLoader(em, this).load({ columnName: this.columnName, entity: this.entity });
    }
    this.#isJoinTableLoaded = true;
    return getEmInternalApi(em).joinRows(this).getOthers(this.columnName, this.entity) as U[];
  }

  // This is like calling `setField` but for a m2m relation...
  private _syncJoinTableRows(newSet: ReadonlySet<U>): void {
    const jr = getEmInternalApi(this.entity.em).joinRows(this);
    const oldSet = new Set(jr.getOthers(this.columnName, this.entity) as U[]);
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

/** Caches the frozen arrays for `.get` and `.getWithDeleted` so repeated reads can reuse them. */
class MembershipViews<U extends Entity> implements Cacheable {
  #get: U[] | undefined;
  #getWithDeleted: U[] | undefined;

  read(entity: Entity, members: readonly U[], withDeleted: boolean): U[] {
    const cached = withDeleted ? this.#getWithDeleted : this.#get;
    if (cached) return cached;
    getEmInternalApi(entity.em).cacheManager.registerAnyWrite(this);
    if (withDeleted) return (this.#getWithDeleted = Object.freeze([...members]) as U[]);
    return (this.#get = Object.freeze(members.filter((e) => !e.isDeletedEntity && !isSoftDeleted(e))) as U[]);
  }

  resetCache(): void {
    this.#get = undefined;
    this.#getWithDeleted = undefined;
  }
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
}

/** Type guard utility for determining if an entity field is a ReactiveManyToMany. */
export function isReactiveManyToMany(
  maybeReactiveManyToMany: any,
): maybeReactiveManyToMany is ReactiveManyToMany<any, any> {
  return maybeReactiveManyToMany instanceof ReactiveManyToManyImpl;
}
