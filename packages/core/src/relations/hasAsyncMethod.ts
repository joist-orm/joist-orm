import { type Entity } from "src/Entity.ts";
import { getEmInternalApi } from "src/EntityManager.ts";
import { getMetadata } from "src/EntityMetadata.ts";
import { type LoadHint, type Loaded, isLoaded } from "src/loading/loadHints.ts";
import { EvaluationSlot } from "src/metrics/EntityMetrics.ts";
import { lazyField } from "src/newEntity.ts";
import { AbstractPropertyImpl } from "src/relations/AbstractPropertyImpl.ts";

/** Differentiates `AsyncMethod`s from other properties in the type system. */
export const AsyncMethodM = Symbol();
/**
 * `em.populate` sets this key on its `load` opts, because it doesn't have the arguments for `fn`.
 *
 * When `load` sees the key, it loads the hint without calling `fn`.
 */
export const AsyncMethodPopulateSecret = Symbol();

export interface AsyncMethod<T extends Entity, A extends unknown[], V> {
  // To differentiate from AsyncProperties
  [AsyncMethodM]: undefined;
  isLoaded: boolean;
  load(...args: A): Promise<V>;
}

export interface LoadedMethod<T extends Entity, A extends unknown[], V> {
  call(...args: A): V;
}

/**
 * The opts for one method on one entity type, i.e. `Author.booksTitles`.
 *
 * That type's entities share one opts object; see `lazyField`.
 */
interface AsyncMethodOpts<T extends Entity, H extends LoadHint<T>, A extends unknown[], V> {
  readonly fieldName: string;
  readonly loadHint: H;
  readonly fn: (entity: Loaded<T, H>, ...args: A) => V;
  readonly evaluation: EvaluationSlot;
}

export function hasAsyncMethod<T extends Entity, const H extends LoadHint<T>, A extends unknown[], V>(
  loadHint: H,
  fn: (entity: Loaded<T, H>, ...args: A) => V,
): AsyncMethod<T, A, V> {
  let opts: AsyncMethodOpts<T, H, A, V> | undefined;
  return lazyField((entity: T, fieldName) => {
    opts ??= { fieldName, loadHint, fn, evaluation: new EvaluationSlot(`${getMetadata(entity).type}.${fieldName}`) };
    return new AsyncMethodImpl(entity, opts);
  });
}

export class AsyncMethodImpl<T extends Entity, H extends LoadHint<T>, A extends unknown[], V>
  extends AbstractPropertyImpl<T>
  implements AsyncMethod<T, A, V>
{
  declare [AsyncMethodM]: undefined;

  readonly #opts: AsyncMethodOpts<T, H, A, V>;
  #hintLoaded = false;
  #loadPromise: Promise<void> | undefined;

  constructor(entity: T, opts: AsyncMethodOpts<T, H, A, V>) {
    super(entity);
    this.#opts = opts;
  }

  /** Loads the dependencies and runs the method. `em.populate` loads only the dependencies. */
  async load(...args: A): Promise<V> {
    const first = args[0];
    const isPopulate = first !== null && typeof first === "object" && AsyncMethodPopulateSecret in first;
    if (!this.#hintLoaded) {
      await (this.#loadPromise ??= this.entity.em
        .populate(this.entity, this.#opts.loadHint)
        .then(() => {
          this.#hintLoaded = true;
        })
        .finally(() => {
          this.#loadPromise = undefined;
        }));
    }
    return isPopulate ? (undefined as V) : this.call(...args);
  }

  get isLoaded(): boolean {
    return this.#hintLoaded || isLoaded(this.entity, this.#opts.loadHint);
  }

  call(...args: A): V {
    if (!this.isLoaded) {
      throw new Error("hasAsyncMethod.call was called but not loaded");
    }
    const { fn, evaluation } = this.#opts;
    const metrics = getEmInternalApi(this.entity.em).metrics;
    if (!metrics) return fn(this.entity as Loaded<T, H>, ...args);

    const totals = metrics.start(evaluation);
    const started = performance.now();
    let value: V;
    try {
      value = fn(this.entity as Loaded<T, H>, ...args);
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
}
