import { type Entity } from "src/Entity.ts";
import { getEmInternalApi } from "src/EntityManager.ts";
import { getMetadata } from "src/EntityMetadata.ts";
import { type LoadHint, type Loaded, isLoaded } from "src/loading/loadHints.ts";
import { EvaluationSlot } from "src/metrics/EntityMetrics.ts";
import { lazyField } from "src/newEntity.ts";
import { AbstractPropertyImpl, type PopulateLoadable } from "src/relations/AbstractPropertyImpl.ts";

/** Differentiates `AsyncMethod`s from other properties in the type system. */
export const AsyncMethodM = Symbol();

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
  implements AsyncMethod<T, A, V>, PopulateLoadable
{
  declare [AsyncMethodM]: undefined;

  readonly #opts: AsyncMethodOpts<T, H, A, V>;
  #hintLoaded = false;
  #loadPromise: Promise<void> | undefined;

  constructor(entity: T, opts: AsyncMethodOpts<T, H, A, V>) {
    super(entity);
    this.#opts = opts;
  }

  /** Loads the dependencies and runs the method. */
  async load(...args: A): Promise<V> {
    await this.loadForPopulate();
    return this.call(...args);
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

  /** Loads this method's dependencies without calling its function (see `PopulateLoadable`). */
  async loadForPopulate(): Promise<void> {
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
  }

  get fieldName(): string {
    return this.#opts.fieldName;
  }
}
