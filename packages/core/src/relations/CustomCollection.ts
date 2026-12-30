import type { CacheManager } from "src/CacheManager.ts";
import { ANY_WRITE_TARGET_ID } from "src/CacheTargets.ts";
import { type Entity } from "src/Entity.ts";
import { type IdOf, getEmInternalApi, hasVisibilityHook } from "src/EntityManager.ts";
import { type Collection, type LoadHint, ensureNotDeleted, fail, normalizeTaggedId } from "src/index.ts";
import { lazyField } from "src/newEntity.ts";
import { AbstractRelationImpl } from "src/relations/AbstractRelationImpl.ts";
import type { RelationT, RelationU } from "src/relations/RelationSymbols.ts";
import { VisibleMembersCache, filterVisible, reconstructFullNewValue } from "src/relations/relationVisibility.ts";
import { runInTrustedContext } from "src/trusted.ts";

export type CustomCollectionOpts<T extends Entity, U extends Entity> = {
  // `load` fetches dependencies. Joist calls `get` to compute membership from the loaded entity.
  load: (entity: T, opts: { forceReload?: boolean }) => Promise<any>;
  /** Returns the value of the custom collection; Joist caches this result until an ORM mutation or forced reload. */
  get: (entity: T) => readonly U[];
  set?: (entity: T, other: U[]) => void;
  find?: (entity: T, id: IdOf<U>) => U | undefined;
  add?: (entity: T, other: U) => void;
  remove?: (entity: T, other: U) => void;
  /** Whether the reference is loaded, even w/o an explicit `.load` call, i.e. for DeepNew test instances. */
  isLoaded: (entity: T) => boolean;
  /**
   * A load hint that can be used to speculatively traverse the dependencies of this collection.  Currently
   * only used by em.importEntity and can be omitted if the collection isn't used with it.
   */
  loadHint?: ((entity: T) => LoadHint<T>) | LoadHint<T>;
  /** Populated automatically by `hasCustomCollection` from the entity field's property key. */
  fieldName?: string;
};

export function hasCustomCollection<T extends Entity, U extends Entity>(
  opts: CustomCollectionOpts<T, U>,
): CustomCollection<T, U> {
  let sharedOpts: CustomCollectionOpts<T, U> | undefined;
  return lazyField((entity: T, fieldName: string) => {
    sharedOpts ??= { ...opts, fieldName };
    return CustomCollection.create<T, U>(entity, sharedOpts);
  });
}

/**
 * Allows user-defined collections that will work in `populate` / preload hints.
 *
 * This works because Joist's `populate`/preloading is not based on creating giant SQL joins,
 * but instead by just walking "1 dataloader per level". Given this, we don't really care
 * what happens at each "level" of resolution, as long as: a) it's a promise, and b) the
 * caller uses dataloader to be batch friendly.
 *
 * This `CustomCollection` API is fairly low-level; users should more likely prefer higher-level
 * abstractions like `hasManyThrough`, which are built on `CustomCollection`.
 */
export class CustomCollection<T extends Entity, U extends Entity>
  extends AbstractRelationImpl<T, readonly U[]>
  implements Collection<T, U>
{
  declare [RelationT]: T;
  declare [RelationU]: U;

  readonly #opts: CustomCollectionOpts<T, U>;
  #loadPromise: Promise<void> | undefined;
  #hasBeenSet = false;
  // Stores `true` when loaded, `cacheManager.loadVersion` when unloaded, or `undefined` when unchecked.
  #isLoaded: true | number | undefined;
  #get: readonly U[] | undefined;
  #getWithDeleted: readonly U[] | undefined;
  // Stores the `ANY_WRITE_TARGET_ID` version when we last synced `#isLoaded`, `#get`, and `#getWithDeleted` (-1 before the first sync).
  #cacheVersion = -1;

  /** Creates a custom, derived, or through collection with visibility checks when the entity uses them. */
  static create<T extends Entity, U extends Entity>(
    entity: T,
    opts: CustomCollectionOpts<T, U>,
  ): CustomCollection<T, U> {
    const Relation = hasVisibilityHook(entity) ? PluginCustomCollection : CustomCollection;
    return new Relation<T, U>(entity, opts);
  }

  constructor(entity: T, opts: CustomCollectionOpts<T, U>) {
    super(entity);
    this.#opts = opts;
  }

  async load(opts: { withDeleted?: boolean; forceReload?: boolean } = {}): Promise<readonly U[]> {
    ensureNotDeleted(this.entity, "pending");
    const wasLoaded = this.isLoaded;
    if (!wasLoaded || opts.forceReload) {
      await (this.#loadPromise ??= this.#opts
        .load(this.entity, opts)
        .then(() => {
          const { cacheManager } = getEmInternalApi(this.entity.em);
          // Other custom collections can read this one, even when its data comes from outside Joist.
          // Skip the reset when this collection was neither loaded nor set, because other caches
          // could not have read it yet. Reactive caches stay intact (see `_resetAfterMutation`).
          if (opts.forceReload && (wasLoaded || this.#hasBeenSet)) {
            cacheManager.invalidateAnyWrite();
          }
          // Drop snapshots cached before or during `opts.load`, since `_maybeResetCache` skips resetting when the version is unchanged.
          // Run `onAnyLoad` before `_maybeResetCache` because pending stale reads bump `ANY_WRITE_TARGET_ID`, and the next read
          // would otherwise clear `#isLoaded`.
          this._resetCache();
          cacheManager.onAnyLoad();
          this._maybeResetCache();
          this.#isLoaded = true;
        })
        .finally(() => {
          this.#loadPromise = undefined;
        }));
    }
    return this._doGet(opts.withDeleted === true);
  }

  get isLoaded(): boolean {
    const cacheManager = this._maybeResetCache();
    if (this.#isLoaded === true) return true;
    if (this.#isLoaded === cacheManager.loadVersion) return false;
    if (!this.#opts.isLoaded(this.entity)) {
      this.#isLoaded = cacheManager.loadVersion;
      return false;
    }
    this.#isLoaded = true;
    return true;
  }

  get get(): readonly U[] {
    return this._doGet(false);
  }

  get getWithDeleted(): readonly U[] {
    return this._doGet(true);
  }

  async find(id: IdOf<U>): Promise<U | undefined> {
    id = normalizeTaggedId(id) as IdOf<U>;
    if (!this.isLoaded) {
      await this.load();
    }
    const { find } = this.#opts;
    if (find === undefined) {
      return this._doGet(false).find((other) => other.id === id);
    } else {
      return find(this.entity, id);
    }
  }

  async includes(other: U): Promise<boolean> {
    throw new Error("Not implemented");
  }

  set(values: U[]): void {
    this._ensureLoaded();
    const { set, add, remove } = this.#opts;
    if (set !== undefined) {
      set(this.entity, values);
      this._resetAfterMutation();
      this.#hasBeenSet = true;
    } else if (add !== undefined && remove !== undefined) {
      const current = this.get;
      const currentSet = new Set(current);
      const valuesSet = new Set(values);
      for (const value of current) {
        if (!valuesSet.has(value)) this.remove(value);
      }
      for (const value of values) {
        if (!currentSet.has(value)) this.add(value);
      }
      this.#hasBeenSet = true;
    } else {
      fail(`'set' not implemented and not inferrable from 'add'/'remove' on ${this}`);
    }
  }

  add(other: U): void {
    this._ensureLoaded();
    const { add } = this.#opts;
    if (add === undefined) {
      fail(`'add' not implemented on ${this}`);
    }
    add(this.entity, other);
    this._resetAfterMutation();
  }

  remove(other: U): void {
    this._ensureLoaded();
    const { remove } = this.#opts;
    if (remove === undefined) {
      fail(`'add' not implemented on ${this}`);
    }
    remove(this.entity, other);
    this._resetAfterMutation();
  }

  get hasBeenSet(): boolean {
    return this.#hasBeenSet;
  }

  // Internal API

  get isPreloaded(): boolean {
    return false;
  }

  preload(): void {
    throw new Error("Not implemented");
  }

  setFromOpts(values: U[]): void {
    this.set(values);
  }

  // these callbacks should be no-ops as they ought to be handled by the underlying relations
  maybeCascadeDelete(): void {}

  async cleanupOnEntityDeleted(): Promise<void> {}

  get fieldName(): string {
    return this.#opts.fieldName ?? "custom";
  }

  get loadHint(): LoadHint<T> | undefined {
    const { loadHint } = this.#opts;
    return typeof loadHint === "function" ? loadHint(this.entity) : loadHint;
  }

  private _doGet(withDeleted: boolean): readonly U[] {
    ensureNotDeleted(this.entity, "pending");
    const cacheManager = this._maybeResetCache();
    if (!this.#getWithDeleted) {
      this._ensureLoaded();
      const version = this.#cacheVersion;
      // The callback owns its array. Take one snapshot for both getters, even if it returns a mutable list.
      const snapshot = Object.freeze([...this.#opts.get(this.entity)]);
      // A custom getter can mutate entities while running and trigger a re-entrant read that updates `#cacheVersion`.
      // Skip caching if the version changed so we never keep a stale snapshot.
      if (cacheManager.versionOf(ANY_WRITE_TARGET_ID) !== version) {
        return withDeleted ? snapshot : Object.freeze(snapshot.filter((entity) => !entity.isDeletedEntity));
      }
      this.#getWithDeleted = snapshot;
    }
    if (withDeleted) return this.#getWithDeleted;
    // Custom getters decide which soft-deleted entities belong in their result.
    return (this.#get ??= Object.freeze(this.#getWithDeleted.filter((entity) => !entity.isDeletedEntity)));
  }

  private _ensureLoaded(): void {
    // This should only be callable in the type system if we've already resolved this to an instance
    if (this.isLoaded) {
      return;
    }
    fail(`${this.entity}.${this.fieldName} was not loaded`);
  }

  /** Clears `#isLoaded` and both cached snapshots when `CacheManager` advances past `#cacheVersion`. */
  private _maybeResetCache(): CacheManager {
    const { cacheManager } = getEmInternalApi(this.entity.em);
    const version = cacheManager.versionOf(ANY_WRITE_TARGET_ID);
    if (this.#cacheVersion !== version) {
      this._resetCache();
      this.#cacheVersion = version;
    }
    return cacheManager;
  }

  private _resetCache(): void {
    this.#isLoaded = undefined;
    this.#get = undefined;
    this.#getWithDeleted = undefined;
  }

  /**
   * Clears any-write caches because custom callbacks can change membership without writing a Joist field.
   *
   * When a callback writes a Joist field or reloads a relation, Joist clears its reactive caches.
   * Reactive hints cannot watch a custom collection directly, so other reactive caches stay intact.
   */
  private _resetAfterMutation(): void {
    getEmInternalApi(this.entity.em).cacheManager.invalidateAnyWrite();
  }
}

/** Intercepts the custom relation result after its business callbacks have run. */
class PluginCustomCollection<T extends Entity, U extends Entity> extends CustomCollection<T, U> {
  readonly #visible = new VisibleMembersCache<U>(this);

  override async load(opts: { withDeleted?: boolean; forceReload?: boolean } = {}): Promise<readonly U[]> {
    const members = await runInTrustedContext(() => super.load(opts));
    return this.#visible.read(members, opts.withDeleted);
  }

  override get isLoaded(): boolean {
    return runInTrustedContext(() => super.isLoaded);
  }

  override get get(): readonly U[] {
    // Custom business logic needs complete dependencies, so it runs in trusted context.
    // Then `#visible` applies the caller's access checks to the result.
    const members = runInTrustedContext(() => super.get);
    return this.#visible.read(members, false);
  }

  override get getWithDeleted(): readonly U[] {
    const members = runInTrustedContext(() => super.getWithDeleted);
    return this.#visible.read(members, true);
  }

  override async find(id: IdOf<U>): Promise<U | undefined> {
    const value = await runInTrustedContext(() => super.find(id));
    return this._filter(value ? [value] : [])[0];
  }

  override set(values: U[]): void {
    const complete = reconstructFullNewValue(this.entity, this.fieldName, values, () =>
      runInTrustedContext(() => this.get),
    );
    runInTrustedContext(() => super.set([...complete]));
  }

  /** Projects public results without changing the business getter's complete result. */
  private _filter(values: readonly U[]): readonly U[] {
    return filterVisible(this.entity, this.fieldName, values);
  }
}
