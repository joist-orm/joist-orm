import type { ReactiveCacheable } from "src/CacheManager.ts";
import { type Entity } from "src/Entity.ts";
import { getEmInternalApi } from "src/EntityManager.ts";
import { type PrimitiveField, getMetadata } from "src/EntityMetadata.ts";
import { checkBeforeGetField, getFieldByMetadata, isFieldSet, setField } from "src/fields.ts";
import { isLoadedForRecalc } from "src/loading/loadHints.ts";
import { EvaluationSlot } from "src/metrics/EntityMetrics.ts";
import { lazyField } from "src/newEntity.ts";
import { type Reacted, type ReactiveHint, convertToLoadHint } from "src/reactivity/reactiveHints.ts";
import { AbstractPropertyImpl } from "src/relations/AbstractPropertyImpl.ts";
import type { PropertyT } from "src/relations/PropertySymbols.ts";
import { runInTrustedContext } from "src/trusted.ts";

import { hasReactiveReadHook } from "./relationVisibility.ts";

/**
 * A `ReactiveField` is a value that is derived from other entities/values,
 * similar to a `Property`, but it is also persisted in the database.
 *
 * This allows callers (or SQL queries) to access the value without first calling
 * `await load()` on the property.
 *
 * Unlike `Property`, `.get` works on any existing entity without being explicitly loaded. When the field's
 * dependencies are unloaded, `.get` returns the last-calculated value from the database. When those dependencies
 * are loaded, `.get` invokes the lambda to calculate the latest value without waiting for `em.flush`.
 */
export interface ReactiveField<T extends Entity, V> {
  [PropertyT]: T;
  isLoaded: boolean;
  isSet: boolean;

  /**
   * Returns the latest derived value, recalculating it if a mutation might have changed it.
   *
   * If nothing might have changed it, this returns the previously-calculated value, without
   * loading the field's load hint.
   *
   * Listing the field in an `em.populate` hint is different: it always uses the previously-calculated
   * value, so that one persisted property can depend on another without loading the other property's
   * whole load hint.
   *
   * Users are not required to recalc fields explicitly, as Joist will keep the persisted value
   * automatically in-sync, but if for some reason (code changes, bug fixes, etc.) you need to
   * trigger an explicit recalc, you can call `em.recalc(entity)` or `.load({ forceReload: true })`.
   * Any dependent data will be loaded from the database, and the latest value returned, and then
   * later stored to the database on `em.flush`.
   */
  load(opts?: { forceReload?: boolean }): Promise<V>;

  /** Returns the latest derived value when dependencies are loaded, or the stored value otherwise. */
  get: V;

  /**
   * Returns the as-of-last-flush previously-calculated value.
   *
   * This is useful if you have to purposefully avoid using the lambda to calc the latest value,
   * i.e. if you're in a test and want to watch a calculated value change from some dummy value
   * to the new derived value.
   * */
  fieldValue: V;
}

/**
 * Creates a calculated derived value from a load hint + lambda.
 *
 * The property can be accessed by default as a promise, with `someProperty.load()`.
 *
 * But if `someProperty` is used as a populate hint, then it can be accessed synchronously,
 * with `someProperty.get`.
 */
export function hasReactiveField<T extends Entity, const H extends ReactiveHint<T>, V>(
  hint: H,
  fn: (entity: Reacted<T, H>) => V,
  opts?: { onInvalidate?: (entity: T) => void },
): ReactiveField<T, V> {
  // Lazy field definitions are built per concrete type; all its instances share this named slot.
  let evaluation: EvaluationSlot | undefined;
  return lazyField((entity: T, fieldName, field: PrimitiveField) => {
    evaluation ??= new EvaluationSlot(`${getMetadata(entity).type}.${fieldName}`);
    const Relation = hasReactiveReadHook(entity) ? PluginReactiveField : ReactiveFieldImpl;
    return new Relation(entity, field, hint, fn, evaluation, opts?.onInvalidate);
  });
}

export class ReactiveFieldImpl<T extends Entity, H extends ReactiveHint<T>, V>
  extends AbstractPropertyImpl<T>
  implements ReactiveField<T, V>, ReactiveCacheable
{
  readonly #field: PrimitiveField;
  readonly #reactiveHint: H;
  #loadPromise: any;
  // Stores `true` when `loadHint` has fresh values, `cacheManager.epoch` when not, or `undefined` before checking.
  #hintLoaded: true | number | undefined;
  #isCached: boolean | "factory-value" = false;

  constructor(
    entity: T,
    field: PrimitiveField,
    reactiveHint: H,
    private fn: (entity: Reacted<T, H>) => V,
    private readonly evaluation: EvaluationSlot,
    private onInvalidate?: (entity: T) => void,
  ) {
    super(entity);
    this.#field = field;
    this.#reactiveHint = reactiveHint;
  }

  /**
   * Returns our latest value, recalculating it if a mutation might have changed it.
   *
   * If nothing might have changed it, we return our stored value, instead of loading our load hint.
   */
  async load(opts?: { forceReload?: boolean }): Promise<V> {
    const { rm } = getEmInternalApi(this.entity.em);
    const needsRecalc = rm.isMaybePendingRecalc(this.entity, this.fieldName);
    return opts?.forceReload || needsRecalc ? this.recalc(opts) : this.loadStored();
  }

  /**
   * Returns our stored value without loading our load hint, even if a mutation might have changed it.
   *
   * `em.populate` calls this. If we've never been calculated, i.e. on a new entity before its first flush,
   * we calculate ourselves. If our load hint is already loaded, `.get` still returns the latest value.
   */
  async loadStored(): Promise<V> {
    return this.isSet ? this.get : this.recalc();
  }

  /**
   * Loads our load hint, and calculates and stores the latest value.
   *
   * `ReactionsManager` calls this during `em.flush`, and `em.recalc` calls it with `forceReload`.
   */
  async recalc(opts?: { forceReload?: boolean }): Promise<V> {
    if (!this.isHintLoaded() || opts?.forceReload) {
      return (this.#loadPromise ??= this.entity.em
        .populate(this.entity, { hint: this.loadHint, forceReload: opts?.forceReload } as any)
        .then(() => {
          this.#hintLoaded = true;
          getEmInternalApi(this.entity.em).cacheManager.register(this);
          // Wait and reset `#isCached` until inside this `then`, so that we don't have a race condition where:
          // - two relations (us and someone else) are both passed to `em.calc`
          // - their load hint is simpler, so their promises resolves first, and their `.get` calls our `.get`
          // - our `.get` sees we're not loaded, but calls `fieldValue` for the existing value, and dutifully sets `#isCached=true`
          // - finally our promise runs, and if we didn't immediately set `#isCached=false` here, our `.get` would again
          //   early return and keep using the stale fieldValue.
          this._resetCacheUnlessFactoryPinned();
          // Go through `this.get` so that `setField` is called to set our latest value
          return this.get;
        })
        .finally(() => {
          this.#loadPromise = undefined;
        }));
    }
    this._resetCacheUnlessFactoryPinned();
    return this.get;
  }

  /**
   * Reuses the cached value until it is invalidated. Without a cached value, calculates from loaded
   * dependencies or falls back to the stored value. Throws if neither is available.
   *
   * The field itself is read in the caller's context (trusted or untrusted). Its load check and
   * calculation read dependencies in trusted context, so a plugin can allow `employee.departmentName`
   * without granting the caller direct access to `employee.department.name`.
   */
  get get(): V {
    // Some ReactiveFields can have surprisingly expensive calculations, especially in loops
    // or those that invoke loops, so cache the value.
    if (this.#isCached) return this.fieldValue;
    // `CacheManager` clears `#hintLoaded` when a watched field changes, so `isHintLoaded` re-checks
    // the subgraph before recalculating. If the subgraph is unloaded or stale, fall back to the stored value or throw.
    if (this.isHintLoaded()) {
      return this.calculate();
    } else if (this.isSet) {
      this.#isCached = true;
      // Pass `this.#field` so if any mutation in this EM dirtied our target id (directly or transitively),
      // `cacheManager.onAnyLoad()` resets this cache (and downstream caches that read it) once more data loads.
      getEmInternalApi(this.entity.em).cacheManager.register(this, this.#field);
      return this.fieldValue;
    } else {
      throw new Error(`${this.fieldName} has not been derived yet`);
    }
  }

  get fieldName(): keyof T & string {
    return this.#field.fieldName as keyof T & string;
  }

  get reactiveHint(): H {
    return this.#reactiveHint;
  }

  get fieldValue(): V {
    return getFieldByMetadata(this.entity, this.#field);
  }

  get isSet() {
    return isFieldSet(this.entity, this.fieldName);
  }

  /** Whether `.get` can return our stored value or calculate a fresh one without throwing. */
  get isLoaded(): boolean {
    return this.isSet || this.isHintLoaded();
  }

  /** Whether `.get` will return a fresh (non-stale) value, so a downstream derived field can recalculate from us. */
  get isLoadedForRecalc(): boolean {
    if (getEmInternalApi(this.entity.em).rm.isMaybePendingRecalc(this.entity, this.fieldName)) {
      return this.isHintLoaded();
    }
    return this.isSet || this.isHintLoaded();
  }

  /** Whether `loadHint` has fresh values so we can recalculate synchronously. */
  protected isHintLoaded(): boolean {
    // Cache the answer because `isLoadedForRecalc(subgraph)` is expensive. `CacheManager` resets `true` when a
    // watched field changes, and `cacheManager.epoch` lets us re-check `false` after any load or mutation.
    if (this.#hintLoaded === true) return true;
    const { cacheManager } = getEmInternalApi(this.entity.em);
    if (this.#hintLoaded === cacheManager.epoch) return false;
    if (isLoadedForRecalc(this.entity, this.loadHint)) {
      this.#hintLoaded = true;
      cacheManager.register(this);
      return true;
    }
    this.#hintLoaded = cacheManager.epoch;
    return false;
  }

  resetCache(): void {
    // Clearing `#hintLoaded` forces the next check to re-walk `loadHint`.
    // If `loadHint` still has fresh values in memory, `isHintLoaded` returns `true` again.
    this.#hintLoaded = undefined;
    this._resetCacheUnlessFactoryPinned();
    this.onInvalidate?.(this.entity);
  }

  get loadHint(): any {
    const meta = getMetadata(this.entity);
    return (meta.config.__data.cachedReactiveLoadHints[this.fieldName] ??= convertToLoadHint(meta, this.reactiveHint));
  }

  setFactoryValue(newValue: any): void {
    setField(this.entity, this.fieldName, newValue);
    this.#isCached = "factory-value";
  }

  declare [PropertyT]: T;

  /** Invokes `fn` against our loaded subgraph, and stores the latest value in the entity. */
  protected calculate(): V {
    const { fn } = this;
    const metrics = getEmInternalApi(this.entity.em).metrics;
    let newValue: V;
    if (metrics) {
      const totals = metrics.start(this.evaluation);
      const started = performance.now();
      try {
        newValue = fn(this.entity as Reacted<T, H>);
      } catch (error) {
        metrics.finish(totals, started);
        throw error;
      }
      newValue = metrics.finish(totals, started, newValue);
    } else {
      newValue = fn(this.entity as Reacted<T, H>);
    }

    if (!getEmInternalApi(this.entity.em).isValidating) {
      // `setField` immediately invalidates downstream cached load checks and values.
      setField(this.entity, this.fieldName, newValue);
      this.#isCached = true;
      getEmInternalApi(this.entity.em).cacheManager.register(this);
    }
    return newValue;
  }

  private _resetCacheUnlessFactoryPinned(): void {
    // If factories asked for a hard-coded value, don't reset the cached flag
    if (this.#isCached === "factory-value") return;
    this.#isCached = false;
  }
}

/** Type guard utility for determining if an entity field is a ReactiveField. */
export function isReactiveField(maybeReactiveField: any): maybeReactiveField is ReactiveField<any, any> {
  return maybeReactiveField instanceof ReactiveFieldImpl;
}

/**
 * Checks the caller's access before calculating a fresh value in trusted context.
 *
 * For cached and stored values, `.get` uses `fieldValue`, which runs read hooks as the caller.
 * A fresh calculation skips `fieldValue`, so `calculate` must check access itself.
 */
class PluginReactiveField<T extends Entity, H extends ReactiveHint<T>, V> extends ReactiveFieldImpl<T, H, V> {
  protected override calculate(): V {
    checkBeforeGetField(this.entity, this.fieldName);
    return runInTrustedContext(() => super.calculate());
  }

  override async recalc(opts?: { forceReload?: boolean }): Promise<V> {
    // Check the caller's access before loading dependencies on their behalf.
    checkBeforeGetField(this.entity, this.fieldName);
    return super.recalc(opts);
  }

  override get isLoaded(): boolean {
    return runInTrustedContext(() => super.isLoaded);
  }

  override get isLoadedForRecalc(): boolean {
    return runInTrustedContext(() => super.isLoadedForRecalc);
  }

  protected override isHintLoaded(): boolean {
    return runInTrustedContext(() => super.isHintLoaded());
  }
}
