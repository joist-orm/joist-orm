/**
 * Batches keys collected in the same tick and resolves every caller with one shared `Promise<R>`.
 *
 * Single-hop loaders deliver results through a side channel (such as `loadedRelations.startDelivery` or
 * `em.hydrate`) and leave `R` as `void`.
 *
 * Parallel SQL-join loaders (`sqlJoinBatchLoader.ts`) use a non-void `R` because their parent entities do not
 * exist in memory yet when the nested query finishes. I.e. for `em.populate(authors, { books: "reviews" })`,
 * the `reviews` query receives `authorIds` and can resolve before `books` hydrates the `Book` parents. The
 * loader returns a `DeliverFn` callback so `deliverSqlJoinLoad` can deliver the reviews once `books` resolves,
 * without a staging store on `EntityManager`. If the caller mutates an entity in flight, `deliverSqlJoinLoad`
 * simply discards the callback.
 */
export class BatchLoader<K, R = void> {
  #batchFn: (keys: K[]) => Promise<R>;
  #pending: K[] | undefined;
  #batchPromise: Promise<R> | undefined;

  constructor(batchFn: (keys: K[]) => Promise<R>) {
    this.#batchFn = batchFn;
  }

  load(key: K): Promise<R> {
    this.#ensureBatch();
    this.#pending!.push(key);
    return this.#batchPromise!;
  }

  loadAll(keys: readonly K[]): Promise<R> {
    this.#ensureBatch();
    // Avoid `push(...keys)`: spread passes each key as a separate function argument, exceeding the
    // JS engine's argument-count limit on large arrays and throwing `RangeError: Maximum call stack
    // size exceeded`. Trips on real-world m2m fan-outs (e.g. ~250k join rows).
    const pending = this.#pending!;
    const start = pending.length;
    pending.length += keys.length;
    for (let i = 0; i < keys.length; i++) {
      pending[start + i] = keys[i];
    }
    return this.#batchPromise!;
  }

  #ensureBatch(): void {
    if (!this.#pending) {
      this.#pending = [];
      this.#batchPromise = new Promise<R>((resolve, reject) => {
        enqueuePostPromiseJob(() => {
          const keys = this.#pending!;
          this.#pending = undefined;
          this.#batchPromise = undefined;
          this.#batchFn(keys).then(resolve, reject);
        });
      });
    }
  }
}

const resolvedPromise = Promise.resolve();

// Matches DataLoader's enqueuePostPromiseJob scheduling:
// https://github.com/graphql/dataloader/blob/main/src/index.js#L214
const enqueuePostPromiseJob =
  typeof process === "object" && typeof process.nextTick === "function"
    ? (fn: () => void) => resolvedPromise.then(() => process.nextTick(fn))
    : (fn: () => void) => setTimeout(fn);
