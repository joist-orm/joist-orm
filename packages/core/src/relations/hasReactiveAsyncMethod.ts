import type { ReactiveCacheable } from "src/CacheManager.ts";
import type { Entity } from "src/Entity.ts";
import { getEmInternalApi } from "src/EntityManager.ts";
import { getMetadata } from "src/EntityMetadata.ts";
import { isLoaded } from "src/loading/loadHints.ts";
import { EvaluationSlot } from "src/metrics/EntityMetrics.ts";
import { lazyField } from "src/newEntity.ts";
import { type Reacted, type ReactiveHint, convertToLoadHint } from "src/reactivity/reactiveHints.ts";
import { AsyncMethodM, AsyncMethodPopulateSecret } from "src/relations/AsyncMethodSymbols.ts";
import { type AsyncMethod } from "src/relations/hasAsyncMethod.ts";

/** Creates an explicitly reactive method without memoizing results or running it during flush. */
export function hasReactiveAsyncMethod<T extends Entity, const H extends ReactiveHint<T>, A extends unknown[], V>(
  hint: H,
  fn: (entity: Reacted<T, H>, ...args: A) => V,
  opts?: { onInvalidate?: (entity: T) => void },
): AsyncMethod<T, A, V> {
  let evaluation: EvaluationSlot | undefined;
  return lazyField((entity: T, fieldName) => {
    evaluation ??= new EvaluationSlot(`${getMetadata(entity).type}.${fieldName}`);
    return new ReactiveAsyncMethodImpl(entity, fieldName, hint, fn, evaluation, opts?.onInvalidate);
  });
}

export class ReactiveAsyncMethodImpl<T extends Entity, H extends ReactiveHint<T>, A extends unknown[], V>
  implements AsyncMethod<T, A, V>, ReactiveCacheable
{
  [AsyncMethodM]: undefined;
  // Stores `true` when loaded, `cacheManager.epoch` when unloaded, or `undefined` when unchecked.
  private loaded: true | number | undefined;
  private loadPromise: Promise<unknown> | undefined;

  constructor(
    readonly entity: T,
    readonly fieldName: string,
    readonly reactiveHint: H,
    private fn: (entity: Reacted<T, H>, ...args: A) => V,
    private readonly evaluation: EvaluationSlot,
    private onInvalidate?: (entity: T) => void,
  ) {}

  /** Loads dependencies without invoking the calculation when called by populate. */
  async load(...args: A): Promise<V> {
    // Only populate passes the secret. A method argument can also have a `forceReload` property.
    const first = args[0];
    const isPopulate = first !== null && typeof first === "object" && AsyncMethodPopulateSecret in first;
    if (isPopulate && "forceReload" in first && first.forceReload) {
      try {
        await this.entity.em.populate(this.entity, { hint: this.loadHint, forceReload: true });
      } finally {
        // Even a failed reload can replace some dependencies. Let the application clear stale results.
        this.resetCache();
      }
    } else if (!this.isLoaded) {
      this.loadPromise ??= this.entity.em.populate(this.entity, this.loadHint);
      try {
        await this.loadPromise;
      } finally {
        this.loadPromise = undefined;
        this.loaded = undefined;
      }
    }
    return isPopulate ? (undefined as V) : this.call(...args);
  }

  /** Calculates a result; the caller manages any cached results. */
  call(...args: A): V {
    if (!this.isLoaded) throw new Error("hasReactiveAsyncMethod.call was called but not loaded");
    const metrics = getEmInternalApi(this.entity.em).metrics;
    if (!metrics) return this.fn(this.entity as Reacted<T, H>, ...args);

    const totals = metrics.start(this.evaluation);
    const started = performance.now();
    let value: V;
    try {
      value = this.fn(this.entity as Reacted<T, H>, ...args);
    } catch (error) {
      metrics.finish(totals, started);
      throw error;
    }
    return metrics.finish(totals, started, value);
  }

  get isLoaded(): boolean {
    if (this.loaded === true) return true;
    const { cacheManager } = getEmInternalApi(this.entity.em);
    if (this.loaded === cacheManager.epoch) return false;
    if (isLoaded(this.entity, this.loadHint, true)) {
      this.loaded = true;
      cacheManager.register(this);
      return true;
    }
    this.loaded = cacheManager.epoch;
    return false;
  }

  /** Clears application state synchronously, before the next calculation or flush. */
  resetCache(): void {
    // Skip notifying when this method isn't loaded (e.g. reloading a dependency already reset it before `finally` ran).
    if (this.loaded !== true) return;
    this.loaded = undefined;
    this.onInvalidate?.(this.entity);
  }

  get loadHint() {
    const meta = getMetadata(this.entity);
    return (meta.config.__data.cachedReactiveLoadHints[this.fieldName] ??= convertToLoadHint(meta, this.reactiveHint));
  }
}
