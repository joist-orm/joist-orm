import { type Entity } from "src/Entity.ts";
import { type IdOf } from "src/EntityManager.ts";
import {
  CustomCollection,
  ManyToManyCollection,
  OneToManyCollection,
  ReactiveManyToManyImpl,
  ReactiveManyToManyOtherSideImpl,
  type Relation,
} from "src/relations/index.ts";

// OneToManyCollection and ManyToManyCollection store two independent bits in `#flags`:
//   0                         → unloaded; `#extra` tracks individual adds and removes
//   HAS_BEEN_SET              → pending set; `#loaded` holds the desired members as a Set
//   IS_LOADED                 → loaded; `#loaded` holds a readonly array or a Set after edits
//   IS_LOADED | HAS_BEEN_SET  → loaded after `set()`
//
// A new owner's collection starts loaded and empty. An existing owner's collection starts unloaded.
// `set()` makes the members readable immediately, even when Joist still needs to load the database rows
// to compute the diff. Loading sets IS_LOADED and preserves HAS_BEEN_SET, including on forceReload.
export const IS_LOADED = 1;
export const HAS_BEEN_SET = 2;

/** Both built-in collections allocate these fields together on demand so read-only collections stay small. */
export type CollectionExtra<U> = {
  added: Set<U> | undefined;
  removed: Set<U> | undefined;
  getWithDeleted: U[] | undefined;
  loadPromise: Promise<void> | undefined;
};

/** Initializes all four fields in the same order so V8 can reuse one object shape across both collections. */
export function newCollectionExtra<U>(): CollectionExtra<U> {
  return { added: undefined, removed: undefined, getWithDeleted: undefined, loadPromise: undefined };
}

/** A collection of `U` within `T`, either one-to-many or many-to-many. */
export interface Collection<T extends Entity, U extends Entity> extends Relation<T, U> {
  load(opts?: { withDeleted: boolean }): Promise<ReadonlyArray<U>>;

  /** Looks up the specific `id` without fully loading the collection. */
  find(id: IdOf<U>): Promise<U | undefined>;

  /** Looks up the specific `other` without fully loading the collection. */
  includes(other: U): Promise<boolean>;

  add(other: U): void;

  remove(other: U): void;

  /**
   * Sets the collection to `values`.
   *
   * Can be called on unloaded collections - the diff will be resolved at load or flush time.
   */
  set(values: U[]): void;

  readonly isLoaded: boolean;
}

/** Adds a known-safe `get` accessor. */
export interface LoadedCollection<T extends Entity, U extends Entity> extends Collection<T, U> {
  get: ReadonlyArray<U>;

  getWithDeleted: ReadonlyArray<U>;

  removeAll(): void;
}

/** Type guard utility for determining if an entity field is a Collection. */
export function isCollection(maybeCollection: any): maybeCollection is Collection<any, any> {
  return (
    maybeCollection instanceof OneToManyCollection ||
    maybeCollection instanceof ManyToManyCollection ||
    maybeCollection instanceof ReactiveManyToManyImpl ||
    maybeCollection instanceof ReactiveManyToManyOtherSideImpl ||
    maybeCollection instanceof CustomCollection
  );
}

/** Type guard utility for determining if an entity field is a loaded Collection. */
export function isLoadedCollection(
  maybeCollection: any,
): maybeCollection is Collection<any, any> & LoadedCollection<any, any> {
  return isCollection(maybeCollection) && maybeCollection.isLoaded;
}
