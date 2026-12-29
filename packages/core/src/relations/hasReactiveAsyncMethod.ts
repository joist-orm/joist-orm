import type { CacheManager } from "src/CacheManager.ts";
import { requireCacheTargetId } from "src/CacheTargets.ts";
import type { Entity } from "src/Entity.ts";
import { getEmInternalApi } from "src/EntityManager.ts";
import { getMetadata } from "src/EntityMetadata.ts";
import { type LoadHint, isLoaded } from "src/loading/loadHints.ts";
import { EvaluationSlot } from "src/metrics/EntityMetrics.ts";
import { type LazyRelation, lazyField } from "src/newEntity.ts";
import { type Reacted, type ReactiveHint, convertToLoadHint } from "src/reactivity/reactiveHints.ts";
import { AbstractPropertyImpl } from "src/relations/AbstractPropertyImpl.ts";
import { type AsyncMethod, type AsyncMethodM, AsyncMethodPopulateSecret } from "src/relations/hasAsyncMethod.ts";

/**
 * The opts for one reactive method on one entity type, i.e. `Author.booksWithTitle`.
 *
 * That type's entities share one opts object; see `lazyField`.
 */
interface ReactiveAsyncMethodOpts<T extends Entity, H extends ReactiveHint<T>, A extends unknown[], V> {
  readonly fieldName: string;
  readonly reactiveHint: H;
  readonly fn: (entity: Reacted<T, H>, ...args: A) => V;
  readonly evaluation: EvaluationSlot;
  readonly onInvalidate: ((entity: T) => void) | undefined;
  /** Holds our target id; see `LazyRelation.cacheTargetId`. */
  readonly lazy: LazyRelation<T>;
}

// Sentinel `#cacheVersion` set by `load({ forceReload: true })` so the next read calls `onInvalidate`
// even when `loadHint` had no relations whose reload bumped `CacheManager`'s version counter.
const FORCE_INVALIDATE = -2;

/** Creates an explicitly reactive method without memoizing results or running it during flush. */
export function hasReactiveAsyncMethod<T extends Entity, const H extends ReactiveHint<T>, A extends unknown[], V>(
  hint: H,
  fn: (entity: Reacted<T, H>, ...args: A) => V,
  opts?: { onInvalidate?: (entity: T) => void },
): AsyncMethod<T, A, V> {
  let methodOpts: ReactiveAsyncMethodOpts<T, H, A, V> | undefined;
  return lazyField((entity: T, fieldName, _field, lazy) => {
    methodOpts ??= {
      fieldName,
      reactiveHint: hint,
      fn,
      evaluation: new EvaluationSlot(`${getMetadata(entity).type}.${fieldName}`),
      onInvalidate: opts?.onInvalidate,
      lazy,
    };
    return new ReactiveAsyncMethodImpl(entity, methodOpts);
  });
}

export class ReactiveAsyncMethodImpl<T extends Entity, H extends ReactiveHint<T>, A extends unknown[], V>
  extends AbstractPropertyImpl<T>
  implements AsyncMethod<T, A, V>
{
  // `declare` avoids a slot on every instance. It also keeps CommonJS from reading `AsyncMethodM` too early, because
  // `hasAsyncMethod.ts` imports us (through `loadHints.ts`) before it creates the symbol.
  declare [AsyncMethodM]: undefined;

  readonly #opts: ReactiveAsyncMethodOpts<T, H, A, V>;
  // Stores `true` when loaded, `cacheManager.loadVersion` when unloaded, or `undefined` when unchecked.
  #hintLoaded: true | number | undefined;
  // Stores `CacheManager`'s version for `cacheTargetId` when we last synced `#hintLoaded` (-1 before the first sync,
  // or `FORCE_INVALIDATE` after a forced reload so the next read runs `onInvalidate`).
  #cacheVersion = -1;
  #loadPromise: Promise<unknown> | undefined;

  constructor(entity: T, opts: ReactiveAsyncMethodOpts<T, H, A, V>) {
    super(entity);
    this.#opts = opts;
  }

  /** Loads dependencies without invoking the calculation when called by populate. */
  async load(...args: A): Promise<V> {
    // Only populate passes the secret. A method argument can also have a `forceReload` property.
    const first = args[0];
    const isPopulate = first !== null && typeof first === "object" && AsyncMethodPopulateSecret in first;
    if (isPopulate && "forceReload" in first && first.forceReload) {
      try {
        await this.entity.em.populate(this.entity, { hint: this.loadHint, forceReload: true });
      } finally {
        // Even a failed reload can replace some dependencies. Clear `#hintLoaded`, and mark a previously cached
        // method for lazy `onInvalidate` on its next read or call.
        this.#hintLoaded = undefined;
        if (this.#cacheVersion !== -1) this.#cacheVersion = FORCE_INVALIDATE;
      }
    } else if (!this.isLoaded) {
      await (this.#loadPromise ??= this.entity.em.populate(this.entity, this.loadHint).finally(() => {
        this.#loadPromise = undefined;
        this.#hintLoaded = undefined;
      }));
    }
    return isPopulate ? (undefined as V) : this.call(...args);
  }

  get isLoaded(): boolean {
    const cacheManager = this._maybeResetCache();
    if (this.#hintLoaded === true) return true;
    if (this.#hintLoaded === cacheManager.loadVersion) return false;
    if (isLoaded(this.entity, this.loadHint)) {
      this.#hintLoaded = true;
      return true;
    }
    this.#hintLoaded = cacheManager.loadVersion;
    return false;
  }

  /** Calculates a result; the caller manages any cached results. */
  call(...args: A): V {
    if (!this.isLoaded) throw new Error("hasReactiveAsyncMethod.call was called but not loaded");
    const { fn, evaluation } = this.#opts;
    const metrics = getEmInternalApi(this.entity.em).metrics;
    if (!metrics) return fn(this.entity as Reacted<T, H>, ...args);

    const totals = metrics.start(evaluation);
    const started = performance.now();
    let value: V;
    try {
      value = fn(this.entity as Reacted<T, H>, ...args);
    } catch (error) {
      metrics.finish(totals, started);
      throw error;
    }
    return metrics.finish(totals, started, value);
  }

  // Internal API

  get fieldName(): string {
    return this.#opts.fieldName;
  }

  get reactiveHint(): H {
    return this.#opts.reactiveHint;
  }

  get loadHint(): LoadHint<T> {
    const meta = getMetadata(this.entity);
    return (meta.config.__data.cachedReactiveLoadHints[this.fieldName] ??= convertToLoadHint(meta, this.reactiveHint));
  }

  get cacheTargetId(): number {
    return requireCacheTargetId(this.#opts.lazy, this.fieldName);
  }

  /** Rechecks dependencies on the next read after a watched field changes or a caller forces a reload. */
  private _maybeResetCache(): CacheManager {
    const { cacheManager } = getEmInternalApi(this.entity.em);
    const version = cacheManager.versionOf(this.cacheTargetId);
    if (this.#cacheVersion !== version) {
      const wasCached = this.#cacheVersion !== -1;
      this.#hintLoaded = undefined;
      // Update `#cacheVersion` before calling `onInvalidate` so a re-entrant read inside the callback
      // cannot trigger `onInvalidate` again in infinite recursion.
      this.#cacheVersion = version;
      if (wasCached) this.#opts.onInvalidate?.(this.entity);
    }
    return cacheManager;
  }
}
