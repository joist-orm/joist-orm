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

export interface Property<T extends Entity, V> {
  // Differentiate from AsyncMethod
  [PropertyT]: T;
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
 */
export function hasReactiveProperty<T extends Entity, const H extends ReactiveHint<T>, V>(
  reactiveHint: H,
  fn: (entity: Reacted<T, H>) => MaybeReactedPropertyEntity<V>,
): Property<T, V> {
  return lazyField((entity: T, fieldName) => {
    const Property = hasReactiveReadHook(entity) ? PluginPropertyImpl : PropertyImpl;
    return new Property(entity, fieldName, reactiveHint as any, fn as any, { isReactive: true });
  });
}

export class PropertyImpl<T extends Entity, H extends LoadHint<T>, V> implements Property<T, V> {
  #loaded = false;
  #isCheckingLoaded = false;
  #loadPromise: Promise<V> | undefined;

  readonly entity: T;
  readonly fieldName: string;
  readonly #hint: H | undefined;
  readonly #reactiveHint: ReactiveHint<T> | undefined;
  constructor(
    entity: T,
    fieldName: string,
    hint: H | ReactiveHint<T>,
    private fn: (entity: Loaded<T, H>) => V,
    opts: { isReactive?: boolean } = {},
  ) {
    const { isReactive = false } = opts;
    this.entity = entity;
    this.fieldName = fieldName;
    this.#hint = isReactive ? undefined : (hint as H);
    this.#reactiveHint = isReactive ? (hint as ReactiveHint<T>) : undefined;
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

  /**
   * Loads this property's dependencies without running its callback. `em.populate` uses this so a caller computes
   * the value only when reading `.get`.
   */
  async loadDependencies(forceReload?: boolean): Promise<void> {
    if (forceReload) this.resetIsLoaded();
    await this.entity.em.populate(this.entity, { hint: this.loadHint, forceReload });
    this.#markLoaded();
  }

  get loadHint(): H {
    // Only `hasProperty` supplies a load hint. `hasReactiveProperty` leaves `#hint` undefined
    // so every instance uses the shared cache below, even after the first conversion.
    if (this.#hint !== undefined) return this.#hint;
    const meta = getMetadata(this.entity);
    const cache = meta.config.__data.cachedReactiveLoadHints;
    return (cache[this.fieldName] ??= convertToLoadHint(meta, this.#reactiveHint!));
  }

  get reactiveHint(): ReactiveHint<T> | undefined {
    return this.#reactiveHint;
  }

  get get(): V {
    return this.fn(this.entity as Loaded<T, H>);
  }

  get isLoaded(): boolean {
    if (this.#loaded) return true;
    if (this.#isCheckingLoaded) {
      throw new RecursiveCycleError({ entity: this.entity, fieldName: this.fieldName }, [this.entity]);
    }
    this.#isCheckingLoaded = true;
    try {
      const loaded = isLoaded(this.entity, this.loadHint);
      // Only cache `true`. If a caller loads missing dependencies directly, `IsLoadedCache` does not run
      // and cannot clear a cached `false`.
      if (loaded) this.#markLoaded();
      return loaded;
    } finally {
      this.#isCheckingLoaded = false;
    }
  }

  resetIsLoaded(): void {
    this.#loaded = false;
  }

  /** Remembers that the property's dependencies are ready. */
  #markLoaded(): void {
    this.#loaded = true;
    // Both property types recalculate on every `.get`. We only cache whether the dependencies are loaded.
    // Reuse the collection cache so a write or refresh makes us check again.
    getEmInternalApi(this.entity.em).isLoadedCache.addNaive(this);
  }

  declare [PropertyT]: T;
}

/**
 * Wraps `PropertyImpl` when the EM has read hooks. Checks caller access and entity visibility, and runs loads,
 * `isLoaded`, and the callback in trusted context.
 */
class PluginPropertyImpl<T extends Entity, H extends LoadHint<T>, V> extends PropertyImpl<T, H, V> {
  override get get(): V {
    if (isInTrustedContext()) return super.get;
    const plugins = getEmInternalApi(this.entity.em).pluginManager;
    // Check the caller's access to this property before running its callback in trusted context
    // so the callback can read protected fields and hidden entities.
    plugins.beforeGetField(this.entity, this.fieldName);
    const value = runInTrustedContext(() => super.get);
    return checkVisiblePropertyValue(this.entity, this.fieldName, plugins, value);
  }

  /** Checks caller access before loading dependencies, then checks entity visibility (see `.get`). */
  override async load(): Promise<V> {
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
    if (isInTrustedContext()) return super.isLoaded;
    // Run `super.isLoaded` in trusted context so `isLoaded` walks hidden entities and protected dependencies.
    // Otherwise `isLoaded` can throw on a protected relation or miss unloaded hints on a hidden entity.
    return runInTrustedContext(() => super.isLoaded);
  }
}

/** Type guard utility for determining if an entity field is a Property. */
export function isProperty(maybeProperty: any): maybeProperty is Property<any, any> {
  return maybeProperty instanceof PropertyImpl;
}

/** Type guard utility for determining if an entity field is a loaded Property. */
export function isLoadedProperty(maybeProperty: any): maybeProperty is Property<any, any> & LoadedProperty<any, any> {
  return isProperty(maybeProperty) && maybeProperty.isLoaded;
}
