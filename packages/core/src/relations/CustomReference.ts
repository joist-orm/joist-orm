import type { CacheManager } from "src/CacheManager.ts";
import { ANY_WRITE_TARGET_ID } from "src/CacheTargets.ts";
import { type Entity } from "src/Entity.ts";
import { type IdOf, type TaggedId, getEmInternalApi, hasVisibilityHook } from "src/EntityManager.ts";
import { type LoadHint, type Reference, ensureNotDeleted, fail, getMetadata, getProperties } from "src/index.ts";
import { lazyField } from "src/newEntity.ts";
import { AbstractRelationImpl } from "src/relations/AbstractRelationImpl.ts";
import type { ReferenceN } from "src/relations/ReferenceSymbols.ts";
import type { RelationT, RelationU } from "src/relations/RelationSymbols.ts";
import { checkVisibleReference } from "src/relations/relationVisibility.ts";
import { runInTrustedContext } from "src/trusted.ts";

/** An alias for creating `CustomReference`s. */
export function hasCustomReference<T extends Entity, U extends Entity, N extends never | undefined>(
  opts: CustomReferenceOpts<T, U, N>,
): CustomReference<T, U, N> {
  return lazyField((entity: T) => {
    return CustomReference.create<T, U, N>(entity, opts);
  });
}

export type CustomReferenceOpts<T extends Entity, U extends Entity, N extends never | undefined> = {
  // We purposefully don't capture the return value of `load` b/c we want `get` to re-calc from `entity`
  // each time it's invoked so that it reflects any changed values.
  load: (entity: T, opts: { forceReload?: boolean }) => Promise<unknown>;
  get: (entity: T) => U | N;
  set?: (entity: T, other: U) => void;
  /** Whether the reference is loaded, even w/o an explicit `.load` call, i.e. for DeepNew test instances. */
  isLoaded: (entity: T) => boolean;
  /**
   * A load hint that can be used to speculatively traverse the dependencies of this reference.  Currently
   * only used by em.importEntity and can be omitted if the reference isn't used with it.
   */
  loadHint?: ((entity: T) => LoadHint<T>) | LoadHint<T>;
};

/**
 * Allows user-defined references that will work in `populate` / preload hints.
 *
 * This works because Joist's `populate`/preloading is not based on creating giant SQL joins,
 * but instead by just walking "1 dataloader per level". Given this, we don't really care
 * what happens at each "level" of resolution, as long as: a) it's a promise, and b) the
 * caller uses dataloader to be batch friendly.
 *
 * This `CustomReference` API is fairly low-level; users should more likely prefer higher-level
 * abstractions like `hasOneThrough`, which are built on `CustomReference.
 */
export class CustomReference<T extends Entity, U extends Entity, N extends never | undefined>
  extends AbstractRelationImpl<T, U>
  implements Reference<T, U, N>
{
  declare [RelationT]: T;
  declare [RelationU]: U;
  declare [ReferenceN]: N;

  // We keep both a promise+loaded flag and not an actual `this.loaded = await load` because
  // the value can become stale; we want to each `.get` call to repeatedly evaluate the latest value.
  private loadPromise: Promise<unknown> | undefined;
  #hasBeenSet = false;
  // Stores `true` when loaded, `cacheManager.loadVersion` when unloaded, or `undefined` when unchecked.
  #isLoaded: true | number | undefined;
  // Stores the `ANY_WRITE_TARGET_ID` version when we last synced `#isLoaded` (-1 before the first sync).
  #cacheVersion = -1;

  /** Selects public interception once for custom, derived, and through references. */
  static create<T extends Entity, U extends Entity, N extends never | undefined>(
    entity: T,
    opts: CustomReferenceOpts<T, U, N>,
  ): CustomReference<T, U, N> {
    const Relation = hasVisibilityHook(entity) ? PluginCustomReference : CustomReference;
    return new Relation<T, U, N>(entity, opts);
  }

  constructor(
    entity: T,
    private opts: CustomReferenceOpts<T, U, N>,
  ) {
    super(entity);
  }

  async load(opts: { withDeleted?: boolean; forceReload?: boolean } = {}): Promise<U | N> {
    ensureNotDeleted(this.entity, "pending");
    if (!this.isLoaded || opts.forceReload) {
      if (this.loadPromise === undefined) {
        this.loadPromise = this.opts.load(this.entity, opts);
        await this.loadPromise;
        this.loadPromise = undefined;
        const { cacheManager } = getEmInternalApi(this.entity.em);
        // Sync `#cacheVersion` after `onAnyLoad`. When stale reads are pending, `onAnyLoad` bumps
        // `ANY_WRITE_TARGET_ID`, and the next read would otherwise clear `#isLoaded`.
        cacheManager.onAnyLoad();
        this._maybeResetCache();
        this.#isLoaded = true;
      } else {
        await this.loadPromise;
      }
    }
    return this._doGet(opts.withDeleted === true);
  }

  get isLoaded(): boolean {
    const cacheManager = this._maybeResetCache();
    if (this.#isLoaded === true) return true;
    if (this.#isLoaded === cacheManager.loadVersion) return false;
    if (!this.opts.isLoaded(this.entity)) {
      this.#isLoaded = cacheManager.loadVersion;
      return false;
    }
    this.#isLoaded = true;
    return true;
  }

  get get(): U | N {
    return this._doGet(false);
  }

  get getWithDeleted(): U | N {
    return this._doGet(true);
  }

  get isSet(): boolean {
    this._ensureNewOrLoaded();
    const { get } = this.opts;
    return get(this.entity) !== undefined;
  }

  get id(): IdOf<U> {
    return fail(`CustomReference cannot resolve 'id'`);
  }

  get idMaybe(): IdOf<U> | undefined {
    return fail(`CustomReference cannot resolve 'idMaybe'`);
  }

  get idUntagged(): string {
    return fail(`CustomReference cannot resolve 'idUntagged'`);
  }

  get idUntaggedMaybe(): string | undefined {
    return fail(`CustomReference cannot resolve 'idUntaggedMaybe'`);
  }

  get idTaggedMaybe(): TaggedId | undefined {
    return fail(`CustomReference cannot resolve 'idTaggedMaybe'`);
  }

  set(value: U): void {
    // We allow setting CustomReferences on new entities w/o being loaded
    if (!this.entity.isNewEntity) {
      this._ensureNewOrLoaded();
    }
    const { set } = this.opts;
    if (set === undefined) {
      throw new Error(`'set' not implemented on ${this}`);
    }
    set(this.entity, value);
    this.#hasBeenSet = true;
  }

  get hasBeenSet() {
    return this.#hasBeenSet;
  }

  toString(): string {
    return `CustomReference(entity: ${this.entity}, fieldName: ${this.fieldName})`;
  }

  get isPreloaded(): boolean {
    return false;
  }

  preload(): void {
    throw new Error("Not implemented");
  }

  setFromOpts(value: U): void {
    this.set(value);
  }

  // these callbacks should be no-ops as they ought to be handled by the underlying relations
  maybeCascadeDelete(): void {}

  async cleanupOnEntityDeleted(): Promise<void> {}

  /** Finds this CustomReferences field name by looking in the entity for the key that we're assigned to. */
  get fieldName(): string {
    return Object.entries(getProperties(getMetadata(this.entity))).filter(
      ([key]) => (this.entity as any)[key] === this,
    )[0][0];
  }

  get loadHint(): LoadHint<T> | undefined {
    const { loadHint } = this.opts;
    return typeof loadHint === "function" ? loadHint(this.entity) : loadHint;
  }

  private _doGet(withDeleted: boolean): U | N {
    ensureNotDeleted(this.entity, "pending");
    this._ensureNewOrLoaded();
    return this._filterDeleted(this.opts.get(this.entity), withDeleted);
  }

  private _filterDeleted(entity: U | N, withDeleted: boolean): U | N {
    return withDeleted || entity === undefined || !entity.isDeletedEntity ? entity : (undefined as N);
  }

  private _ensureNewOrLoaded() {
    // This should only be callable in the type system if we've already resolved this to an instance
    if (this.isLoaded) {
      return;
    }
    fail(`${this.entity}.${this.fieldName} was not loaded`);
  }

  /** Clears `#isLoaded` when `CacheManager` advances past `#cacheVersion`. */
  private _maybeResetCache(): CacheManager {
    const { cacheManager } = getEmInternalApi(this.entity.em);
    const version = cacheManager.versionOf(ANY_WRITE_TARGET_ID);
    if (this.#cacheVersion !== version) {
      this.#isLoaded = undefined;
      this.#cacheVersion = version;
    }
    return cacheManager;
  }
}

/** Checks custom results without changing required-reference nullability. */
class PluginCustomReference<T extends Entity, U extends Entity, N extends never | undefined> extends CustomReference<
  T,
  U,
  N
> {
  override async load(opts: { withDeleted?: boolean; forceReload?: boolean } = {}): Promise<U | N> {
    return this._check(await runInTrustedContext(() => super.load(opts)));
  }

  override get isLoaded(): boolean {
    return runInTrustedContext(() => super.isLoaded);
  }

  override get get(): U | N {
    // Custom business logic needs complete dependencies, so `_check` verifies access back in the caller's context.
    return this._check(runInTrustedContext(() => super.get));
  }

  override get getWithDeleted(): U | N {
    return this._check(runInTrustedContext(() => super.getWithDeleted));
  }

  override get isSet(): boolean {
    checkVisibleReference(this.entity, this.fieldName, undefined);
    return runInTrustedContext(() => super.isSet);
  }

  /** Keeps the plugin call in the caller's context, outside the business callback. */
  private _check(value: U | N): U | N {
    return checkVisibleReference(this.entity, this.fieldName, value);
  }
}
