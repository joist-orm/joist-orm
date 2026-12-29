import type { CacheManager } from "src/CacheManager.ts";
import { requireCacheTargetId } from "src/CacheTargets.ts";
import { type Entity } from "src/Entity.ts";
import { getEmInternalApi } from "src/EntityManager.ts";
import { type PrimitiveField, getMetadata } from "src/EntityMetadata.ts";
import { checkBeforeGetField, getFieldByMetadata, isFieldSet, setField } from "src/fields.ts";
import { isLoadedForRecalc } from "src/loading/loadHints.ts";
import { EvaluationSlot } from "src/metrics/EntityMetrics.ts";
import { lazyField } from "src/newEntity.ts";
import { type Reacted, type ReactiveHint, convertToLoadHint } from "src/reactivity/reactiveHints.ts";
import { AbstractPropertyImpl, type Recalcable } from "src/relations/AbstractPropertyImpl.ts";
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
 * Unlike `Property`, `.get` works on any existing entity without being explicitly loaded. Merely having its
 * dependencies loaded in memory does not trigger a recalculation: `.get` returns the stored database value
 * until a mutation might have changed those dependencies (at which point, if they are loaded, `.get` runs
 * the lambda without waiting for `em.flush`).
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

  /**
   * Recalculates when a mutation might have changed its dependencies and they are loaded;
   * otherwise returns the stored value.
   */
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
 * The opts for one reactive field on one entity type, i.e. `Author.numberOfBooks`.
 *
 * That type's entities share one opts object; see `lazyField`.
 */
interface ReactiveFieldOpts<T extends Entity, H extends ReactiveHint<T>, V> {
  readonly field: PrimitiveField;
  readonly reactiveHint: H;
  readonly fn: (entity: Reacted<T, H>) => V;
  readonly evaluation: EvaluationSlot;
  readonly onInvalidate: ((entity: T) => void) | undefined;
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
  // Each subtype gets its own `fieldOpts`, so its metrics use its own name,
  // i.e. `SmallPublisher.titlesOfFavoriteBooks`.
  let fieldOpts: ReactiveFieldOpts<T, H, V> | undefined;
  return lazyField((entity: T, fieldName, field: PrimitiveField) => {
    fieldOpts ??= {
      field,
      reactiveHint: hint,
      fn,
      evaluation: new EvaluationSlot(`${getMetadata(entity).type}.${fieldName}`),
      onInvalidate: opts?.onInvalidate,
    };
    const Relation = hasReactiveReadHook(entity) ? PluginReactiveField : ReactiveFieldImpl;
    return new Relation(entity, fieldOpts);
  });
}

export class ReactiveFieldImpl<T extends Entity, H extends ReactiveHint<T>, V>
  extends AbstractPropertyImpl<T>
  implements ReactiveField<T, V>, Recalcable
{
  readonly #opts: ReactiveFieldOpts<T, H, V>;
  #loadPromise: any;
  // Stores `true` when `loadHint` has fresh values, `cacheManager.loadVersion` when not, or `undefined` before checking.
  #hintLoaded: true | number | undefined;
  // Tracks what `fieldValue` holds so `.get` and `recalc()` can skip redundant work:
  // - `false`: uncached; `.get` checks whether it should recalculate or return the stored value
  // - `"stored"`: cached stored value from the row
  // - `"calculated"`: cached value from `fn` in this EM, so `.load()` and `em.flush()` don't run `fn` twice
  // - `"factory-value"`: test-factory override; `_maybeResetCache()` and `recalc()` preserve it
  #cacheState: false | "stored" | "calculated" | "factory-value" = false;
  // Stores `CacheManager`'s version for `cacheTargetId` when we last synced `#hintLoaded` and `#cacheState`
  // (-1 before the first sync).
  #cacheVersion = -1;

  constructor(entity: T, opts: ReactiveFieldOpts<T, H, V>) {
    super(entity);
    this.#opts = opts;
  }

  /**
   * Returns our latest value, recalculating it if a mutation might have changed it.
   *
   * If nothing might have changed it, we return our stored value, instead of loading our load hint.
   */
  async load(opts?: { forceReload?: boolean }): Promise<V> {
    const { rm } = getEmInternalApi(this.entity.em);
    const needsAsyncRecalc = rm.isMaybePendingRecalc(this.entity, this.fieldName);
    return opts?.forceReload || needsAsyncRecalc ? this.recalc(opts) : this.loadStored();
  }

  /**
   * Returns our stored value without loading our load hint, even if a mutation might have changed it.
   *
   * `em.populate` calls this. If we've never been calculated, i.e. on a new entity before its first flush,
   * we calculate ourselves. If a mutation might have changed us and our load hint is already loaded, `.get`
   * still returns the latest value.
   */
  async loadStored(): Promise<V> {
    // A new entity may hold a sync default before `fn` runs, so calculate it instead of returning the default.
    if (this._isUncalculatedNewEntity) return this.recalc();
    return this.isSet ? this.get : this.recalc();
  }

  /**
   * Recalculates and stores the latest value synchronously when `loadHint` is in memory,
   * or delegates to `recalc()` to populate `loadHint` asynchronously.
   */
  recalcSyncOrAsync(): Promise<V> | undefined {
    this._maybeResetCache();
    // Keep factory-pinned values and reuse values already calculated in this EM so `em.flush()`
    // doesn't populate `loadHint` or run `fn` twice. Still recalculate when `#cacheState` is `"stored"`.
    if (this.#cacheState === "factory-value" || this.#cacheState === "calculated") {
      return undefined;
    }
    if (!this.isHintLoaded()) {
      return this.recalc();
    }
    this.calculate();
    return undefined;
  }

  /**
   * Loads our load hint, and calculates and stores the latest value.
   *
   * `em.recalc` calls this with `forceReload`, and `load()` calls it when our value may be stale.
   */
  async recalc(opts?: { forceReload?: boolean }): Promise<V> {
    this._maybeResetCache();
    // Keep factory-pinned values and reuse values already calculated in this EM so `.load()` and `em.flush()`
    // don't populate `loadHint` or run `fn` twice. Still recalculate when `#cacheState` is `"stored"` or `forceReload` is true.
    if (this.#cacheState === "factory-value" || (!opts?.forceReload && this.#cacheState === "calculated")) {
      return this.fieldValue;
    }
    if (!this.isHintLoaded() || opts?.forceReload) {
      return (this.#loadPromise ??= this.entity.em
        .populate(this.entity, { hint: this.loadHint, forceReload: opts?.forceReload } as any)
        .then(() => {
          // Sync after `populate` because its `onAnyLoad` calls can advance our target version.
          // Pass `forceReload` so a forced reload clears any cached state and calls `onInvalidate`
          // even when `loadHint` had no relations whose reload bumped our target version.
          this._maybeResetCache(opts?.forceReload);
          this.#hintLoaded = true;
          // Clear `#cacheState` and recalculate inside `.then()`, not before `populate`, to avoid a race:
          // - `em.recalc` (or `em.flush`) runs two reactive fields concurrently.
          // - The other field's `loadHint` loads first, and its `.get` reads our `.get` while our `populate` is
          //   still in flight.
          // - Our `.get` sees `loadHint` is unloaded, falls back to the stale `fieldValue`, and sets
          //   `#cacheState = "stored"`.
          // - If we cleared `#cacheState` before `populate`, later `.get` calls would still return the stale value.
          //   Instead, `calculate()` clears `#cacheState` and runs `fn` here (even on `forceReload`).
          return this.calculate();
        })
        .finally(() => {
          this.#loadPromise = undefined;
        }));
    }
    return this.calculate();
  }

  /**
   * Returns the cached value until `CacheManager` invalidates it. Otherwise, recalculates if its dependencies are
   * loaded, and the entity is new or a mutation might have changed this field. Falls back to the stored value,
   * or throws if unset.
   *
   * The field itself is read in the caller's context (trusted or untrusted). Its load check and
   * calculation read dependencies in trusted context, so a plugin can allow `employee.departmentName`
   * without granting the caller direct access to `employee.department.name`.
   */
  get get(): V {
    const cacheManager = this._maybeResetCache();
    // Some ReactiveFields can have surprisingly expensive calculations, especially in loops
    // or those that invoke loops, so cache the value.
    if (this.#cacheState) return this.fieldValue;
    // Merely having `loadHint` loaded in memory does not trigger a recalculation: only recalculate when this
    // entity is new, or when a mutation might have changed us. Otherwise, return the stored value without
    // walking `loadHint` or dirtying the entity on a read.
    //
    // We can't trust a new entity's value, even if it's set, because `em.create` sets each field's default.
    // I.e. `config.setDefault("isFunny", false)` sets `isFunny` to `false` before anything has calculated it.
    const shouldRecalc = this.entity.isNewEntity || !this.isSet || cacheManager.isPendingRecalc(this.cacheTargetId);
    if (shouldRecalc && this.isHintLoaded()) {
      return this.calculate();
    } else if (this.isSet) {
      // Only cache `"stored"` for persisted entities; a new entity's `isSet` is an uncalculated sync default,
      // so leaving `#cacheState` as `false` lets `.get` calculate once its dependencies load.
      if (!this.entity.isNewEntity) {
        this.#cacheState = "stored";
        // Record a stale read so `onAnyLoad()` resets this cache (and downstream caches) once missing data loads;
        // see `CacheManager.recordStaleRead`.
        cacheManager.recordStaleRead(this.cacheTargetId, this.#opts.field);
      }
      return this.fieldValue;
    } else {
      throw new Error(`${this.fieldName} has not been derived yet`);
    }
  }

  get fieldName(): keyof T & string {
    return this.#opts.field.fieldName as keyof T & string;
  }

  get reactiveHint(): H {
    return this.#opts.reactiveHint;
  }

  get cacheTargetId(): number {
    return requireCacheTargetId(this.#opts.field, this.fieldName);
  }

  get fieldValue(): V {
    return getFieldByMetadata(this.entity, this.#opts.field);
  }

  get isSet() {
    return isFieldSet(this.entity, this.fieldName);
  }

  /** Whether `.get` can return our stored value or calculate a fresh one without throwing. */
  get isLoaded(): boolean {
    // On a new entity, `isSet` can be true from a sync default before `fn` has ever run.
    if (this._isUncalculatedNewEntity) return this.isHintLoaded();
    return this.isSet || this.isHintLoaded();
  }

  /** Whether `.get` will return a fresh (non-stale) value, so a downstream derived field can recalculate from us. */
  get isLoadedForRecalc(): boolean {
    if (
      this._isUncalculatedNewEntity ||
      getEmInternalApi(this.entity.em).cacheManager.isPendingRecalc(this.cacheTargetId)
    ) {
      return this.isHintLoaded();
    }
    return this.isSet || this.isHintLoaded();
  }

  /** Whether `loadHint` has fresh values so we can recalculate synchronously. */
  protected isHintLoaded(): boolean {
    const cacheManager = this._maybeResetCache();
    // Cache the answer because `isLoadedForRecalc(subgraph)` is expensive. `CacheManager` invalidates `true` when a
    // watched field changes, and `cacheManager.loadVersion` lets us re-check `false` after any load or mutation.
    if (this.#hintLoaded === true) return true;
    if (this.#hintLoaded === cacheManager.loadVersion) return false;
    if (isLoadedForRecalc(this.entity, this.loadHint)) {
      this.#hintLoaded = true;
      return true;
    }
    this.#hintLoaded = cacheManager.loadVersion;
    return false;
  }

  get loadHint(): any {
    const meta = getMetadata(this.entity);
    return (meta.config.__data.cachedReactiveLoadHints[this.fieldName] ??= convertToLoadHint(meta, this.reactiveHint));
  }

  setFactoryValue(newValue: any): void {
    setField(this.entity, this.fieldName, newValue);
    this.#cacheState = "factory-value";
  }

  declare [PropertyT]: T;

  /** Invokes `fn` against our loaded subgraph, and stores the latest value in the entity. */
  protected calculate(): V {
    const { fn, evaluation } = this.#opts;
    this.#cacheState = false;
    const { cacheManager, isValidating, metrics } = getEmInternalApi(this.entity.em);
    let newValue: V;
    if (metrics) {
      const totals = metrics.start(evaluation);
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

    if (!isValidating) {
      // `setField` immediately invalidates downstream cached load checks and values.
      setField(this.entity, this.fieldName, newValue);
      // Sync `#cacheVersion` after `setField` because an upstream reactive field recalculated inside `fn`
      // (or a self-referential write) can bump our version while computing this fresh value.
      this.#cacheVersion = cacheManager.versionOf(this.cacheTargetId);
      this.#cacheState = "calculated";
    }
    return newValue;
  }

  /** Clears `#hintLoaded` and `#cacheState`, and calls `onInvalidate` lazily, when `CacheManager` advances past `#cacheVersion`. */
  private _maybeResetCache(force = false): CacheManager {
    const { cacheManager } = getEmInternalApi(this.entity.em);
    const version = cacheManager.versionOf(this.cacheTargetId);
    if (force || this.#cacheVersion !== version) {
      const wasCached = this.#cacheVersion !== -1;
      // Clearing `#hintLoaded` forces the next check to re-walk `loadHint`.
      // If `loadHint` still has fresh values in memory, `isHintLoaded` returns `true` again.
      this.#hintLoaded = undefined;
      // Keep factory-pinned values so test factories don't lose their hard-coded values.
      if (this.#cacheState !== "factory-value") this.#cacheState = false;
      // Update `#cacheVersion` before calling `onInvalidate` so a re-entrant read inside the callback
      // cannot trigger `onInvalidate` again in infinite recursion.
      this.#cacheVersion = version;
      if (wasCached) this.#opts.onInvalidate?.(this.entity);
    }
    return cacheManager;
  }

  /** Whether this new entity only holds a sync default (or nothing) because `fn` hasn't run yet. */
  private get _isUncalculatedNewEntity(): boolean {
    if (!this.entity.isNewEntity) return false;
    if (this.#cacheState) this._maybeResetCache();
    return !this.#cacheState;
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

  override recalcSyncOrAsync(): Promise<V> | undefined {
    // Check access here too: `calculate()` runs too late to guard cached returns or dependency inspection.
    checkBeforeGetField(this.entity, this.fieldName);
    return super.recalcSyncOrAsync();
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
