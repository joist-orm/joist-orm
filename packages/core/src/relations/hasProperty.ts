import type { CacheManager } from "src/CacheManager.ts";
import { ANY_WRITE_TARGET_ID, requireCacheTargetId } from "src/CacheTargets.ts";
import { type Entity } from "src/Entity.ts";
import { getEmInternalApi } from "src/EntityManager.ts";
import { getMetadata } from "src/EntityMetadata.ts";
import { type LoadHint, type Loaded, isLoaded } from "src/loading/loadHints.ts";
import { type LazyRelation, lazyField } from "src/newEntity.ts";
import {
  type MaybeReactedPropertyEntity,
  type Reacted,
  type ReactiveHint,
  convertToLoadHint,
} from "src/reactivity/reactiveHints.ts";
import { AbstractPropertyImpl, type PopulateLoadable } from "src/relations/AbstractPropertyImpl.ts";
import { PropertyT } from "src/relations/PropertySymbols.ts";
import { RecursiveCycleError } from "src/relations/RecursiveCycleError.ts";
import { checkVisiblePropertyValue, hasReactiveReadHook } from "src/relations/relationVisibility.ts";
import { isInTrustedContext, runInTrustedContext } from "src/trusted.ts";
import { tryResolve } from "src/utils.ts";

export { PropertyT };

const notCached = Symbol("notCached");

export interface Property<T extends Entity, V> {
  // Differentiate from AsyncMethod
  [PropertyT]: T;
  /**
   * Whether `.get` can return a value without loading more data.
   *
   * A mutation can make this false, if the property now reads entities that we haven't loaded.
   *
   * Reading a stale ReactiveField doesn't make this false, because we can still read its stored value. We use that
   * value when the data to recalculate it isn't loaded, and `em.flush` will eventually recalculate it.
   */
  isLoaded: boolean;
  load(): Promise<V>;
}

export interface LoadedProperty<T extends Entity, V> {
  get: V;
}

/**
 * The opts for one property on one entity type, i.e. `Author.numberOfBooks2`.
 *
 * That type's entities share one opts object; see `lazyField`.
 */
interface BasePropertyOpts<T extends Entity, H extends LoadHint<T>, V> {
  readonly fieldName: string;
  readonly fn: (entity: Loaded<T, H>) => V;
}

/** Adds the load hint to the opts for a `hasProperty`. */
interface PropertyOpts<T extends Entity, H extends LoadHint<T>, V> extends BasePropertyOpts<T, H, V> {
  readonly loadHint: H;
}

/** Adds the reactive hint and the `LazyRelation` to the opts for a `hasReactiveProperty`. */
interface ReactivePropertyOpts<T extends Entity, H extends ReactiveHint<T>, V> extends BasePropertyOpts<
  T,
  LoadHint<T>,
  V
> {
  readonly reactiveHint: H;
  /** Holds our target id; see `LazyRelation.cacheTargetId`. */
  readonly lazy: LazyRelation<T>;
}

/**
 * Creates a calculated derived value from a load hint + lambda.
 *
 * The property can be accessed by default as a promise, with `someProperty.load()`.
 *
 * But if `someProperty` is used as a populate hint, then it can be accessed synchronously,
 * with `someProperty.get`.
 */
export function hasProperty<T extends Entity, const H extends LoadHint<T>, V>(
  loadHint: H,
  fn: (entity: Loaded<T, H>) => V,
): Property<T, V> {
  let opts: PropertyOpts<T, H, V> | undefined;
  return lazyField((entity: T, fieldName) => {
    opts ??= { fieldName, loadHint, fn };
    const Property = hasReactiveReadHook(entity) ? PluginPropertyImpl : PropertyImpl;
    return new Property(entity, opts);
  });
}

/**
 * Defines a calculated property and declares which fields affect its value.
 *
 * Call `someProperty.load()` to load the dependencies and calculate the value.
 * `em.populate` loads the dependencies so you can calculate the value later with `someProperty.get`.
 *
 * Only changes to fields in `reactiveHint` invalidate the cached value: include `"id"` if the callback reads
 * `id`/`idMaybe`, include a collection's `orderBy` field if the result depends on sort order, and use
 * `hasProperty` instead if it depends on lifecycle state like `isNewEntity`.
 */
export function hasReactiveProperty<T extends Entity, const H extends ReactiveHint<T>, V>(
  reactiveHint: H,
  fn: (entity: Reacted<T, H>) => MaybeReactedPropertyEntity<V>,
): Property<T, V> {
  let opts: ReactivePropertyOpts<T, H, V> | undefined;
  return lazyField((entity: T, fieldName, _field, lazy) => {
    opts ??= { fieldName, reactiveHint, fn: fn as (entity: Loaded<T, LoadHint<T>>) => V, lazy };
    const Property = hasReactiveReadHook(entity) ? PluginReactivePropertyImpl : ReactivePropertyImpl;
    return new Property(entity, opts);
  });
}

/** Loads dependencies and caches `.get` values for `hasProperty` and `hasReactiveProperty`. */
export abstract class BasePropertyImpl<T extends Entity, H extends LoadHint<T>, V>
  extends AbstractPropertyImpl<T>
  implements Property<T, V>, PopulateLoadable
{
  declare [PropertyT]: T;

  // Stores `true` when loaded, `cacheManager.loadVersion` when unloaded, or `undefined` when unchecked.
  #hintLoaded: true | number | undefined;
  #isCheckingLoaded = false;
  #loadPromise: Promise<V> | undefined;
  #value: V | typeof notCached = notCached;
  // Stores `CacheManager`'s version for `cacheTargetId` when we last synced `#hintLoaded` and `#value` (-1 before the first sync).
  #cacheVersion = -1;
  protected readonly opts: BasePropertyOpts<T, H, V>;

  constructor(entity: T, opts: BasePropertyOpts<T, H, V>) {
    super(entity);
    this.opts = opts;
  }

  load(): Promise<V> {
    if (this.isLoaded) return tryResolve(() => this.get);
    // Share only the pending load. A later call may need different dependencies after a relation changes.
    return (this.#loadPromise ??= this.loadDependencies()
      .then(() => this.get)
      .finally(() => {
        this.#loadPromise = undefined;
      }));
  }

  get isLoaded(): boolean {
    const cacheManager = this._maybeResetCache();
    if (this.#hintLoaded === true) return true;
    if (this.#hintLoaded === cacheManager.loadVersion) return false;
    return this._isHintLoaded(cacheManager);
  }

  get get(): V {
    const cacheManager = this._maybeResetCache();
    if (this.#value !== notCached) return this.#value;
    return this._calculate(cacheManager);
  }

  // Internal API

  /** Loads this property's dependencies without running its callback (see `PopulateLoadable`). */
  loadForPopulate(opts?: { forceReload?: boolean }): Promise<void> {
    return this.loadDependencies(opts?.forceReload);
  }

  /** Loads this property's dependencies without running its callback. */
  async loadDependencies(forceReload?: boolean): Promise<void> {
    if (forceReload) this._resetCache();
    await this.entity.em.populate(this.entity, { hint: this.loadHint, forceReload });
    // Clear `#value` in case `.get` cached a result while `populate` ran. Sync `#cacheVersion` after `populate`,
    // because its `onAnyLoad` calls can advance our target version, and the next read would otherwise clear `#hintLoaded`.
    this._resetCache();
    this._maybeResetCache();
    this.#hintLoaded = true;
  }

  get fieldName(): string {
    return this.opts.fieldName;
  }

  abstract get loadHint(): H;

  /** Returns the `CacheManager` target id that invalidates `#hintLoaded` and `#value`. */
  protected abstract get cacheTargetId(): number;

  /** Walks `loadHint` and caches `true` or `cacheManager.loadVersion` to avoid repeated traversals. */
  protected _isHintLoaded(cacheManager: CacheManager): boolean {
    if (this.#isCheckingLoaded) {
      throw new RecursiveCycleError({ entity: this.entity, fieldName: this.fieldName }, [this.entity]);
    }
    this.#isCheckingLoaded = true;
    try {
      // When a mutation advances our target version, `_maybeResetCache` clears `#hintLoaded`, so we check our load hint again.
      // Derived fields report `isLoaded === true` when their stored value is readable. I.e. `commentParentInfo`
      // reads `numberOfBooks` and stays loaded even after the author gains a book while `books` is unloaded.
      if (isLoaded(this.entity, this.loadHint)) {
        this.#hintLoaded = true;
        return true;
      }
      // Store `cacheManager.loadVersion` so repeated checks stay O(1) until a load or mutation increments it.
      this.#hintLoaded = cacheManager.loadVersion;
      return false;
    } finally {
      this.#isCheckingLoaded = false;
    }
  }

  /** Computes and caches `#value` unless the callback mutates a watched field while running. */
  protected _calculate(cacheManager: CacheManager): V {
    const version = this.#cacheVersion;
    const value = this.opts.fn(this.entity as Loaded<T, H>);
    // A property callback can mutate entities while running and trigger a re-entrant read that updates `#cacheVersion`.
    // Skip caching if our target version changed so we never keep a stale value.
    if (cacheManager.versionOf(this.cacheTargetId) === version) {
      this.#value = value;
    }
    return value;
  }

  /** Clears `#hintLoaded` and `#value` when `CacheManager` advances past `#cacheVersion`. */
  private _maybeResetCache(): CacheManager {
    const { cacheManager } = getEmInternalApi(this.entity.em);
    const version = cacheManager.versionOf(this.cacheTargetId);
    if (this.#cacheVersion !== version) {
      this._resetCache();
      this.#cacheVersion = version;
    }
    return cacheManager;
  }

  private _resetCache(): void {
    this.#hintLoaded = undefined;
    this.#value = notCached;
  }
}

/** Implements `hasProperty` and clears its cache on any mutation because load hints don't list primitive fields. */
export class PropertyImpl<T extends Entity, H extends LoadHint<T>, V> extends BasePropertyImpl<T, H, V> {
  declare protected readonly opts: PropertyOpts<T, H, V>;

  constructor(entity: T, opts: PropertyOpts<T, H, V>) {
    super(entity, opts);
  }

  get loadHint(): H {
    return this.opts.loadHint;
  }

  protected get cacheTargetId(): number {
    return ANY_WRITE_TARGET_ID;
  }
}

/** Implements `hasReactiveProperty` and clears its cache only when a field in its reactive hint changes. */
export class ReactivePropertyImpl<T extends Entity, H extends ReactiveHint<T>, V> extends BasePropertyImpl<
  T,
  LoadHint<T>,
  V
> {
  declare protected readonly opts: ReactivePropertyOpts<T, H, V>;

  constructor(entity: T, opts: ReactivePropertyOpts<T, H, V>) {
    super(entity, opts);
  }

  get reactiveHint(): H {
    return this.opts.reactiveHint;
  }

  get loadHint(): LoadHint<T> {
    const meta = getMetadata(this.entity);
    const cache = meta.config.__data.cachedReactiveLoadHints;
    return (cache[this.fieldName] ??= convertToLoadHint(meta, this.reactiveHint));
  }

  protected get cacheTargetId(): number {
    return requireCacheTargetId(this.opts.lazy, this.fieldName);
  }
}

type PropertyCstr = new (...args: any[]) => BasePropertyImpl<any, any, any>;

/**
 * Wraps a property class when the EM has read hooks. Checks caller access and entity visibility, and runs loads,
 * `isLoaded`, and the callback in trusted context.
 */
function withPropertyPlugins<TBase extends PropertyCstr>(Base: TBase): TBase {
  abstract class PluginProperty extends Base {
    /** Checks caller access before loading dependencies, then checks entity visibility (see `.get`). */
    override async load() {
      if (isInTrustedContext()) return super.load();
      const plugins = getEmInternalApi(this.entity.em).pluginManager;
      plugins.beforeGetField(this.entity, this.fieldName);
      const value = await runInTrustedContext(() => super.load());
      return checkVisiblePropertyValue(this.entity, this.fieldName, plugins, value);
    }

    override get get() {
      if (isInTrustedContext()) return super.get;
      const plugins = getEmInternalApi(this.entity.em).pluginManager;
      // Check the caller's access to this property before computing or returning a cached value.
      plugins.beforeGetField(this.entity, this.fieldName);
      // Returns a cached value directly, or invokes `_calculate` in trusted context on a miss.
      const value = super.get;
      // Run `canViewEntity` outside `_calculate` so `#value` keeps the unfiltered result for trusted callers.
      // Untrusted callers also see changes after `invalidatePermissions` without rerunning the callback.
      return checkVisiblePropertyValue(this.entity, this.fieldName, plugins, value);
    }

    override loadDependencies(forceReload?: boolean): Promise<void> {
      if (isInTrustedContext()) return super.loadDependencies(forceReload);
      // Load dependencies in trusted context so `em.populate` loads hidden entities and protected dependencies
      // before `.get` reads them.
      return runInTrustedContext(() => super.loadDependencies(forceReload));
    }

    protected override _isHintLoaded(cacheManager: CacheManager): boolean {
      // Check dependencies in trusted context so `isLoaded` walks hidden entities and protected relations
      // without throwing or missing unloaded hints.
      return isInTrustedContext()
        ? super._isHintLoaded(cacheManager)
        : runInTrustedContext(() => super._isHintLoaded(cacheManager));
    }

    protected override _calculate(cacheManager: CacheManager) {
      // Run the callback in trusted context so it can read protected fields and hidden entities.
      return isInTrustedContext()
        ? super._calculate(cacheManager)
        : runInTrustedContext(() => super._calculate(cacheManager));
    }
  }
  return PluginProperty as unknown as TBase;
}

const PluginPropertyImpl = withPropertyPlugins(PropertyImpl);
const PluginReactivePropertyImpl = withPropertyPlugins(ReactivePropertyImpl);

/** Type guard utility for determining if an entity field is a Property. */
export function isProperty(maybeProperty: any): maybeProperty is Property<any, any> {
  return maybeProperty instanceof BasePropertyImpl;
}

/** Type guard utility for determining if an entity field is a loaded Property. */
export function isLoadedProperty(maybeProperty: any): maybeProperty is Property<any, any> & LoadedProperty<any, any> {
  return isProperty(maybeProperty) && maybeProperty.isLoaded;
}
