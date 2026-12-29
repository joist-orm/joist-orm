import { type Entity } from "src/Entity.ts";
import { getEmInternalApi } from "src/EntityManager.ts";
import { type PrimitiveField, getMetadata } from "src/EntityMetadata.ts";
import { checkBeforeGetField, getFieldByMetadata, isFieldSet, setField } from "src/fields.ts";
import { type ReactiveField } from "src/index.ts";
import { EvaluationSlot } from "src/metrics/EntityMetrics.ts";
import { lazyField } from "src/newEntity.ts";
import {
  type Reacted,
  type ReactiveHint,
  convertToLoadHint,
  mergeReactiveHints,
} from "src/reactivity/reactiveHints.ts";
import { AbstractPropertyImpl, type Recalcable } from "src/relations/AbstractPropertyImpl.ts";
import type { PropertyT } from "src/relations/PropertySymbols.ts";
import { runInTrustedContext } from "src/trusted.ts";

import { hasReactiveReadHook } from "./relationVisibility.ts";

/**
 * The opts for one async reactive field on one entity type, i.e. `LargePublisher.numberOfBookReviews`.
 *
 * That type's entities share one opts object; see `lazyField`.
 */
interface AsyncReactiveFieldOpts<T extends Entity, H1 extends ReactiveHint<T>, V> {
  readonly field: PrimitiveField;
  /** Names the data to load into memory before calling `fn`. */
  readonly loadHint: H1;
  /** Includes both hints; see `mergeReactiveHints`. */
  readonly reactiveHint: ReactiveHint<T>;
  readonly fn: (entity: Reacted<T, H1>) => Promise<V>;
  readonly evaluation: EvaluationSlot;
}

/**
 * An `AsyncReactiveField` is a value that is derived from a SQL query, similar to
 * a `ReactiveField`, but when the value needs to be calculated from SQL because
 * it would be too expensive to calculate in-memory.
 *
 * Its hint is split in two: the `loadHint` names data that is both reacted-to *and*
 * loaded into memory (and passed to `fn`), while the `reactiveHint` names data that is
 * only reacted-to (its changes recompute the value) but is left in the database rather
 * than pulled into memory. The `fn` lambda re-runs when data referred to by either hint
 * changes, but only the `loadHint`'s data is populated.
 */
export function hasAsyncReactiveField<
  T extends Entity,
  const H1 extends ReactiveHint<T>,
  const H2 extends ReactiveHint<T>,
  V,
>(loadHint: H1, reactiveHint: H2, fn: (entity: Reacted<T, H1>) => Promise<V>): ReactiveField<T, V> {
  let opts: AsyncReactiveFieldOpts<T, H1, V> | undefined;
  return lazyField((entity: T, fieldName, field: PrimitiveField) => {
    opts ??= {
      field,
      loadHint,
      reactiveHint: mergeReactiveHints(loadHint, reactiveHint),
      fn,
      evaluation: new EvaluationSlot(`${getMetadata(entity).type}.${fieldName}`),
    };
    const Relation = hasReactiveReadHook(entity) ? PluginAsyncReactiveField : AsyncReactiveFieldImpl;
    return new Relation(entity, opts);
  });
}

export class AsyncReactiveFieldImpl<T extends Entity, H1 extends ReactiveHint<T>, V>
  extends AbstractPropertyImpl<T>
  implements ReactiveField<T, V>, Recalcable
{
  readonly #opts: AsyncReactiveFieldOpts<T, H1, V>;
  #loadPromise: any;
  #useFactoryValue = false;

  constructor(entity: T, opts: AsyncReactiveFieldOpts<T, H1, V>) {
    super(entity);
    this.#opts = opts;
  }

  get fieldName(): keyof T & string {
    return this.#opts.field.fieldName as keyof T & string;
  }

  /** Returns the merged hint; see `mergeReactiveHints`. */
  get reactiveHint(): ReactiveHint<T> {
    return this.#opts.reactiveHint;
  }

  /**
   * Reruns our query and returns the latest value.
   *
   * Unlike other derived fields, we don't return our stored value when nothing is maybe-dirty. Our docs ask
   * queries to only read data in our hints, but in practice queries often read other rows, so our stored
   * value can be stale without any mutation that Joist tracks. I.e. a hook that inserts a row that our query
   * reads, but our hints don't watch, can call `.load()` to pick up the new row.
   */
  load(opts?: { forceReload?: boolean }): Promise<V> {
    return this.recalc(opts);
  }

  /** Reruns our async query and stores the latest value. */
  recalcSyncOrAsync(): Promise<V> {
    return this.recalc();
  }

  /** Loads our load hint, reruns our query-based `fn`, and stores the latest value. */
  recalc(opts?: { forceReload?: boolean }): Promise<V> {
    return (this.#loadPromise ??= this.entity.em
      .populate(this.entity, { hint: this.loadHint, forceReload: opts?.forceReload } as any)
      .then(() => {
        // Even if the factory used a `with...`, we'll still go through the RFQ logic, but just ignore the new value
        if (this.#useFactoryValue) return this.fieldValue;
        const { fn, evaluation } = this.#opts;
        const metrics = getEmInternalApi(this.entity.em).metrics;
        if (!metrics) return fn(this.entity as Reacted<T, H1>);

        const totals = metrics.start(evaluation);
        const started = performance.now();
        let value: Promise<V>;
        try {
          value = fn(this.entity as Reacted<T, H1>);
        } catch (error) {
          metrics.finish(totals, started);
          throw error;
        }
        return metrics.finish(totals, started, value);
      })
      .then((newValue) => {
        setField(this.entity, this.fieldName, newValue);
        this.#loadPromise = undefined;
        return newValue;
      })
      .catch((e) => {
        // If we blow up calling `fn` i.e. due to a NoIdError, we want to make
        // sure that the next `.load` call tries again.
        this.#loadPromise = undefined;
        throw e;
      }));
  }

  /** Returns the previously-calculated value. */
  get get(): V {
    // Regular ReactiveFields repeatedly call their `fn` lambda to calculate the value, to ensure
    // they always return the latest/correct value, but because AsyncReactiveFields are fundamentally
    // calculated from DB queries, we can only return the previously-calculated value, if set.
    if (this.isSet) {
      return this.fieldValue;
    } else {
      throw new Error(`${this.fieldName} has not been derived yet`);
    }
  }

  get fieldValue(): V {
    return getFieldByMetadata(this.entity, this.#opts.field);
  }

  get isSet() {
    return isFieldSet(this.entity, this.fieldName);
  }

  /** Whether `.get` can return a stored or calculated value without throwing. */
  get isLoaded(): boolean {
    return this.isSet;
  }

  get loadHint(): any {
    // Only convert the loadHint, so we don't pull the reactiveHint-referenced data into memory
    const meta = getMetadata(this.entity);
    return (meta.config.__data.cachedReactiveLoadHints[this.fieldName] ??= convertToLoadHint(
      meta,
      this.#opts.loadHint,
    ));
  }

  setFactoryValue(newValue: any): void {
    this.#useFactoryValue = true;
    setField(this.entity, this.fieldName, newValue);
  }

  declare [PropertyT]: T;
}

class PluginAsyncReactiveField<T extends Entity, H1 extends ReactiveHint<T>, V> extends AsyncReactiveFieldImpl<
  T,
  H1,
  V
> {
  override get isLoaded(): boolean {
    return runInTrustedContext(() => super.isLoaded);
  }

  // `load` delegates to `recalc`, so this checks both
  override async recalc(opts?: { forceReload?: boolean }): Promise<V> {
    checkBeforeGetField(this.entity, this.fieldName);
    return runInTrustedContext(() => super.recalc(opts));
  }
}

/** Type guard utility for determining if an entity field is an AsyncReactiveField. */
export function isAsyncReactiveField(maybe: any): maybe is ReactiveField<any, any> {
  return maybe instanceof AsyncReactiveFieldImpl;
}

/** Type guard utility for determining if an entity field is a loaded AsyncReactiveField. */
export function isLoadedAsyncReactiveField(maybe: any): maybe is ReactiveField<any, any> {
  return isAsyncReactiveField(maybe) && maybe.isLoaded;
}
