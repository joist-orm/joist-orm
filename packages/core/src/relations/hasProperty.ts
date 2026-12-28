import type { Cacheable, ReactiveCacheable } from "src/CacheManager.ts";
import { type Entity } from "src/Entity.ts";
import { getEmInternalApi } from "src/EntityManager.ts";
import { getMetadata } from "src/EntityMetadata.ts";
import { type LoadHint, type Loaded, isLoaded } from "src/loading/loadHints.ts";
import { lazyField } from "src/newEntity.ts";
import {
  type MaybeReactedPropertyEntity,
  type Reacted,
  type ReactiveHint,
  convertToLoadHint,
} from "src/reactivity/reactiveHints.ts";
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
  return lazyField((entity: T, fieldName) => {
    const Property = hasReactiveReadHook(entity) ? PluginPropertyImpl : PropertyImpl;
    return new Property(entity, fieldName, loadHint, fn);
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
  return lazyField((entity: T, fieldName) => {
    const Property = hasReactiveReadHook(entity) ? PluginReactivePropertyImpl : ReactivePropertyImpl;
    return new Property(entity, fieldName, reactiveHint, fn as (entity: Reacted<T, H>) => V);
  });
}

/** Loads dependencies and caches `.get` values for `hasProperty` and `hasReactiveProperty`. */
export abstract class BasePropertyImpl<T extends Entity, H extends LoadHint<T>, V>
  implements Property<T, V>, Cacheable
{
  // Stores `true` when loaded, `cacheManager.epoch` when unloaded, or `undefined` when unchecked.
  #loaded: true | number | undefined;
  #isCheckingLoaded = false;
  #loadPromise: Promise<V> | undefined;
  #value: V | typeof notCached = notCached;

  readonly entity: T;
  readonly fieldName: string;
  readonly #fn: (entity: Loaded<T, H>) => V;

  constructor(entity: T, fieldName: string, fn: (entity: Loaded<T, H>) => V) {
    this.entity = entity;
    this.fieldName = fieldName;
    this.#fn = fn;
  }

  abstract get loadHint(): H;

  /** Registers this property so `CacheManager` clears `#loaded` and `#value` when entity data changes. */
  protected abstract registerCache(): void;

  load(): Promise<V> {
    if (this.isLoaded) return tryResolve(() => this.get);
    // Share only the pending load. A later call may need different dependencies after a relation changes.
    return (this.#loadPromise ??= this.loadDependencies()
      .then(() => this.get)
      .finally(() => {
        this.#loadPromise = undefined;
      }));
  }

  /**
   * Loads this property's dependencies without running its callback. `em.populate` uses this so a caller computes
   * the value only when reading `.get`.
   */
  async loadDependencies(forceReload?: boolean): Promise<void> {
    if (forceReload) this.resetCache();
    await this.entity.em.populate(this.entity, { hint: this.loadHint, forceReload });
    // Clear `#value` in case `.get` cached a result while `populate` ran, so the next read uses fresh data.
    this.#value = notCached;
    this._markLoaded();
  }

  get get(): V {
    if (this.#value !== notCached) return this.#value;
    const value = this.#fn(this.entity as Loaded<T, H>);
    // A caller can read `.get` directly before `_markLoaded` registers this property in `CacheManager`.
    // Register it now so `CacheManager` clears `#value` when entity data changes. When `#loaded` is true,
    // `_markLoaded` already registered it.
    if (this.#loaded !== true) this.registerCache();
    this.#value = value;
    return value;
  }

  get isLoaded(): boolean {
    if (this.#loaded === true) return true;
    const { cacheManager } = getEmInternalApi(this.entity.em);
    if (this.#loaded === cacheManager.epoch) return false;
    if (this.#isCheckingLoaded) {
      throw new RecursiveCycleError({ entity: this.entity, fieldName: this.fieldName }, [this.entity]);
    }
    this.#isCheckingLoaded = true;
    try {
      // A mutation clears `#loaded`, so we check our load hint again. Pass `allowStored` because `loadDependencies`
      // loads only the stored values of derived fields. I.e. `commentParentInfo` loads the stored `numberOfBooks`,
      // but not `books`, and we can still return a value after the author gains a book.
      if (isLoaded(this.entity, this.loadHint, true)) {
        this._markLoaded();
        return true;
      }
      // Store `cacheManager.epoch` so repeated checks stay O(1) until a load or mutation increments it.
      this.#loaded = cacheManager.epoch;
      return false;
    } finally {
      this.#isCheckingLoaded = false;
    }
  }

  resetCache(): void {
    this.#loaded = undefined;
    this.#value = notCached;
  }

  protected get hasCachedValue(): boolean {
    return this.#value !== notCached;
  }

  protected get hasLoadedDependencies(): boolean {
    return this.#loaded === true;
  }

  /** Remembers that the property's dependencies are ready. */
  private _markLoaded(): void {
    this.#loaded = true;
    this.registerCache();
  }

  declare [PropertyT]: T;
}

/** Implements `hasProperty` and clears its cache on any mutation because load hints don't list primitive fields. */
export class PropertyImpl<T extends Entity, H extends LoadHint<T>, V> extends BasePropertyImpl<T, H, V> {
  readonly loadHint: H;

  constructor(entity: T, fieldName: string, loadHint: H, fn: (entity: Loaded<T, H>) => V) {
    super(entity, fieldName, fn);
    this.loadHint = loadHint;
  }

  protected registerCache(): void {
    getEmInternalApi(this.entity.em).cacheManager.registerAnyWrite(this);
  }
}

/** Implements `hasReactiveProperty` and clears its cache only when a field in its reactive hint changes. */
export class ReactivePropertyImpl<T extends Entity, H extends ReactiveHint<T>, V>
  extends BasePropertyImpl<T, LoadHint<T>, V>
  implements ReactiveCacheable
{
  readonly reactiveHint: H;

  constructor(entity: T, fieldName: string, reactiveHint: H, fn: (entity: Reacted<T, H>) => V) {
    super(entity, fieldName, fn as (entity: Loaded<T, LoadHint<T>>) => V);
    this.reactiveHint = reactiveHint;
  }

  get loadHint(): LoadHint<T> {
    const meta = getMetadata(this.entity);
    const cache = meta.config.__data.cachedReactiveLoadHints;
    return (cache[this.fieldName] ??= convertToLoadHint(meta, this.reactiveHint));
  }

  protected registerCache(): void {
    getEmInternalApi(this.entity.em).cacheManager.register(this);
  }
}

type PropertyCstr = new (...args: any[]) => BasePropertyImpl<any, any, any>;

/**
 * Wraps a property class when the EM has read hooks. Checks caller access and entity visibility, and runs loads,
 * `isLoaded`, and the callback in trusted context.
 */
function withPropertyPlugins<TBase extends PropertyCstr>(Base: TBase): TBase {
  abstract class PluginProperty extends Base {
    override get get() {
      if (isInTrustedContext()) return super.get;
      const plugins = getEmInternalApi(this.entity.em).pluginManager;
      // Check the caller's access to this property before computing or returning a cached value.
      plugins.beforeGetField(this.entity, this.fieldName);
      // Read a cached value before entering `runInTrustedContext` to skip its overhead.
      // On a miss, run `super.get` in trusted context so the callback can read protected fields and hidden entities.
      const value = this.hasCachedValue ? super.get : runInTrustedContext(() => super.get);
      // Run `canViewEntity` outside `super.get` so `#value` keeps the unfiltered result for trusted callers.
      // Untrusted callers also see changes after `invalidatePermissions` without rerunning the callback.
      return checkVisiblePropertyValue(this.entity, this.fieldName, plugins, value);
    }

    /** Checks caller access before loading dependencies, then checks entity visibility (see `.get`). */
    override async load() {
      if (isInTrustedContext()) return super.load();
      const plugins = getEmInternalApi(this.entity.em).pluginManager;
      plugins.beforeGetField(this.entity, this.fieldName);
      const value = await runInTrustedContext(() => super.load());
      return checkVisiblePropertyValue(this.entity, this.fieldName, plugins, value);
    }

    override loadDependencies(forceReload?: boolean): Promise<void> {
      if (isInTrustedContext()) return super.loadDependencies(forceReload);
      // Load dependencies in trusted context so `em.populate` loads hidden entities and protected dependencies
      // before `.get` reads them.
      return runInTrustedContext(() => super.loadDependencies(forceReload));
    }

    override get isLoaded(): boolean {
      if (this.hasLoadedDependencies) return true;
      if (isInTrustedContext()) return super.isLoaded;
      // Run `super.isLoaded` in trusted context so `isLoaded` walks hidden entities and protected dependencies.
      // Otherwise `isLoaded` can throw on a protected relation or miss unloaded hints on a hidden entity.
      return runInTrustedContext(() => super.isLoaded);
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
