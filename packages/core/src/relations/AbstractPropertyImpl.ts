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

  abstract get isLoaded(): boolean;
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
