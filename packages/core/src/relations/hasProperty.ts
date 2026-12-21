import { type Entity } from "src/Entity.ts";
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
    return new PropertyImpl(entity, fieldName, loadHint, fn);
  });
}

/**
 * Creates a calculated derived value from a load hint + lambda.
 *
 * The property can be accessed by default as a promise, with `someProperty.load()`.
 *
 * But if `someProperty` is used as a populate hint, then it can be accessed synchronously,
 * with `someProperty.get`.
 */
export function hasReactiveProperty<T extends Entity, const H extends ReactiveHint<T>, V>(
  reactiveHint: H,
  fn: (entity: Reacted<T, H>) => MaybeReactedPropertyEntity<V>,
): Property<T, V> {
  return lazyField((entity: T, fieldName) => {
    return new PropertyImpl(entity, fieldName, reactiveHint as any, fn as any, { isReactive: true });
  });
}

export class PropertyImpl<T extends Entity, H extends LoadHint<T>, V> implements Property<T, V> {
  // We'll probe for loaded if undefined
  #loaded: boolean | undefined = undefined;
  #isCheckingLoaded = false;
  #loadPromise: any;

  readonly #entity: T;
  readonly #hint: H | undefined;
  readonly #reactiveHint: ReactiveHint<T> | undefined;
  constructor(
    entity: T,
    private fieldName: string,
    hint: H | ReactiveHint<T>,
    private fn: (entity: Loaded<T, H>) => V,
    private opts: { isReactive?: boolean } = {},
  ) {
    const { isReactive = false } = opts;
    this.#entity = entity;
    this.#hint = isReactive ? undefined : (hint as H);
    this.#reactiveHint = isReactive ? (hint as ReactiveHint<T>) : undefined;
  }

  load(): Promise<V> {
    if (!this.isLoaded) {
      const { loadHint, fn } = this;
      return (this.#loadPromise ??= this.#entity.em.populate(this.#entity, loadHint).then((loaded) => {
        this.#loaded = true;
        return fn(loaded);
      }));
    }
    return tryResolve(() => this.get);
  }

  get loadHint(): H {
    // Only `hasProperty` supplies a load hint. `hasReactiveProperty` leaves `#hint` undefined
    // so every instance uses the shared cache below, even after the first conversion.
    if (this.#hint !== undefined) return this.#hint;
    const meta = getMetadata(this.#entity);
    const cache = meta.config.__data.cachedReactiveLoadHints;
    return (cache[this.fieldName] ??= convertToLoadHint(meta, this.#reactiveHint!));
  }

  get reactiveHint(): ReactiveHint<T> | undefined {
    return this.#reactiveHint;
  }

  get get(): V {
    return this.fn(this.#entity as Loaded<T, H>);
  }

  get isLoaded() {
    // Probe the first time, which is useful for factories that are DeepNew
    if (this.#loaded === undefined) {
      if (this.#isCheckingLoaded) {
        this.#isCheckingLoaded = false;
        throw new RecursiveCycleError({ entity: this.#entity, fieldName: this.fieldName }, [this.#entity]);
      }
      this.#isCheckingLoaded = true;
      this.#loaded = isLoaded(this.#entity, this.loadHint);
      this.#isCheckingLoaded = false;
    }
    return !!this.#loaded;
  }

  declare [PropertyT]: T;
}

/** Type guard utility for determining if an entity field is a Property. */
export function isProperty(maybeProperty: any): maybeProperty is Property<any, any> {
  return maybeProperty instanceof PropertyImpl;
}

/** Type guard utility for determining if an entity field is a loaded Property. */
export function isLoadedProperty(maybeProperty: any): maybeProperty is Property<any, any> & LoadedProperty<any, any> {
  return isProperty(maybeProperty) && maybeProperty.isLoaded;
}
