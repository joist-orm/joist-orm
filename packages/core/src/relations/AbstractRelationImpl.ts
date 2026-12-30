import { AbstractPropertyImpl } from "src/relations/AbstractPropertyImpl.ts";

/**
 * Defines common hooks that relations can respond to to keep the entity graph in sync.
 */
export abstract class AbstractRelationImpl<T, U> extends AbstractPropertyImpl<T> {
  constructor(entity: T) {
    super(entity);
  }

  /** Called with the opts from a `new` or `em.create` call, i.e. on a new entity. */
  abstract setFromOpts(value: U): void;

  /** Similar to setFromOpts, but called post-construction. */
  abstract set(value: U): void;

  /** Whether this relation is loaded. */
  abstract get isLoaded(): boolean;

  /** Whether this relation is preloaded. */
  get isPreloaded(): boolean {
    return false;
  }

  /** Loads the other side of this relation. */
  abstract load(opts?: { forceReload?: boolean }): Promise<any>;

  /**
   * Populates this relation from in-memory data without querying the database.
   *
   * Reference subclasses read their target from the identity map and ignore `values`.
   * Collection and `o2o` subclasses either take loaded rows via `values` or read from `JoinRows`.
   */
  preload(_values?: readonly any[]): void {
    throw new Error("Not implemented");
  }

  abstract get get(): U | undefined;

  /**
   * Called when our entity has been `em.delete`-d and then `em.flush` is being called,
   * so we can unset any foreign keys to the being-deleted entity and clear out any pointers
   * to it. I.e.:
   *
   * - `em.delete(author)`
   * - `em.flush` loads all `author.books`
   * - Unsets their `book.author` to let their validation rules know
   */
  async cleanupOnEntityDeleted(): Promise<void> {}

  /**
   * Called to cascade deletes into the relation if it has cascade behavior enabled.  This function is called twice,
   * once on the initial `EntityManager.delete` call in a potentially unloaded state, then again from a `beforeDelete`
   * hook after the relation is fully loaded.
   */
  maybeCascadeDelete(): void {}
}
