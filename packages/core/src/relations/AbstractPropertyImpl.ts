const inspect = Symbol.for("nodejs.util.inspect.custom");

/**
 * A base class for relations & non-relation (i.e. `ReactiveField`) properties.
 *
 * Subclasses use `private _...` instead of `#` for methods and getters. A class with a `#` method makes V8 add
 * an 8-byte private-brand slot to every instance. Each entity gets its own instance of a relation when a caller
 * first reads that relation, so an EntityManager can hold many instances.
 */
export abstract class AbstractPropertyImpl<T> {
  #entity: T;

  constructor(entity: T) {
    this.#entity = entity;
  }

  get entity(): T {
    return this.#entity;
  }

  abstract get fieldName(): string;

  /**
   * Formats this relation or property as `<entity>.<fieldName>`, i.e. `Author:1.books`.
   *
   * Avoids reading field values or running field hooks, so logs and error messages don't fail
   * on unloaded or deleted entities.
   */
  toString(): string {
    return `${this.entity}.${this.fieldName}`;
  }

  /**
   * Prints `toString()` in Node's `console.log` instead of dumping this object's internal state.
   *
   * See https://nodejs.org/api/util.html#custom-inspection-functions-on-objects.
   */
  [inspect](): string {
    return this.toString();
  }
}

/**
 * Contract for persisted derived properties and relations (`ReactiveField`, `AsyncReactiveField`,
 * `ReactiveReference`, `AsyncReactiveReference`, `ReactiveManyToMany`) that `ReactionsManager`
 * recalculates when their dependencies change.
 */
export interface Recalcable {
  /**
   * Recalculates and stores the latest derived value.
   *
   * Returns `undefined` when recalculation finishes synchronously (avoiding a `Promise` allocation),
   * or a `Promise` when dependent data must be loaded asynchronously. Callers (`ReactionsManager`)
   * invoke this inside a trusted context, so `Plugin*` subclasses only override it when they run
   * `checkBeforeGetField` hooks (`PluginReactiveField`, `PluginReactiveReference`).
   */
  recalcSyncOrAsync(): Promise<unknown> | undefined;
}

/**
 * Properties, async methods, and derived relations implement this interface when `em.populate` loads them
 * differently from `.load(opts)`.
 *
 * - `BasePropertyImpl` (`Property`, `ReactiveProperty`) loads its dependencies and skips its callback until a caller
 *   reads `.get`, because `em.populate` discards the return value.
 * - `AsyncMethodImpl` and `ReactiveAsyncMethodImpl` load their dependencies without invoking their function, because
 *   `em.populate` does not have the caller's arguments.
 * - `ReactiveField`, `(Async)ReactiveReference`, and `ReactiveManyToMany` load their stored value instead of their
 *   full reactive hint. That lets one derived field depend on another without loading the other's subgraph. They
 *   ignore `forceReload` for the same reason (i.e. `em.recalc` does not recalculate every derived field in a hint).
 * - `AsyncReactiveField` omits this interface so `em.populate` calls `.load(opts)`, because its stored value can go
 *   stale without a tracked mutation (see `AsyncReactiveFieldImpl.load`).
 */
export interface PopulateLoadable {
  loadForPopulate(opts?: { forceReload?: boolean }): Promise<unknown>;
}
