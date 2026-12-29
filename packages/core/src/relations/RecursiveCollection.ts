import { recursiveChildrenBatchLoader } from "src/batchloaders/recursiveChildrenBatchLoader.ts";
import { recursiveM2mBatchLoader } from "src/batchloaders/recursiveM2mBatchLoader.ts";
import { recursiveParentsBatchLoader } from "src/batchloaders/recursiveParentsBatchLoader.ts";
import type { CacheManager } from "src/CacheManager.ts";
import { ANY_WRITE_TARGET_ID } from "src/CacheTargets.ts";
import { hasVisibilityHook } from "src/EntityManager.ts";
import { isSoftDeleted } from "src/fields.ts";
import {
  type Entity,
  type EntityMetadata,
  type ManyToManyField,
  type Reference,
  type Relation,
  appendStack,
  ensureNotDeleted,
  fail,
  getEmInternalApi,
  getMetadata,
  isCollection,
  isLoadedCollection,
  isLoadedOneToOneReference,
  isLoadedReference,
  isOneToOneReference,
  isReference,
} from "src/index.ts";
import { lazyField } from "src/newEntity.ts";
import { AbstractRelationImpl } from "src/relations/AbstractRelationImpl.ts";
import { type ReadOnlyCollection } from "src/relations/ReadOnlyCollection.ts";
import { RecursiveCycleError } from "src/relations/RecursiveCycleError.ts";
import type { RelationT, RelationU } from "src/relations/RelationSymbols.ts";
import { VisibleMembersCache } from "src/relations/relationVisibility.ts";
import { runInTrustedContext } from "src/trusted.ts";

export { RecursiveCycleError };

/**
 * An alias for creating `RecursiveParentsCollectionImpl`s.
 *
 * I.e. for `Author.mentor` (m2o fk), we can return `Author.mentorsRecursive` recursively looking up.
 */
export function hasRecursiveParents<T extends Entity, U extends Entity>(
  m2oName: keyof T & string, // i.e. `author.mentor`
  otherFieldName: keyof T & string, // i.e. `author.menteesRecursive`
): ReadOnlyCollection<T, U> {
  return lazyField((entity: T, fieldName) => {
    const Relation = hasVisibilityHook(entity) ? PluginRecursiveParentsCollection : RecursiveParentsCollectionImpl;
    return new Relation<T, U>(entity, fieldName as keyof T & string, m2oName, otherFieldName);
  });
}

/**
 * An alias for creating `RecursiveChildrenCollectionImpl`s.
 *
 * I.e. for `Author.mentees` (o2m), we can return `Author.menteesRecursive` recursively looking down.
 */
export function hasRecursiveChildren<T extends Entity, U extends Entity>(
  o2mName: keyof T & string, // i.e. `author.mentees`
  otherFieldName: keyof T & string, // i.e. `author.mentorsRecursive`
): ReadOnlyCollection<T, U> {
  return lazyField((entity: T, fieldName) => {
    const Relation = hasVisibilityHook(entity) ? PluginRecursiveChildrenCollection : RecursiveChildrenCollectionImpl;
    return new Relation<T, U>(entity, fieldName as keyof T & string, o2mName, otherFieldName);
  });
}

/**
 * An alias for creating `RecursiveM2mCollectionImpl`s.
 *
 * I.e. for `User.parents` (m2m), we can return `User.parentsRecursive` recursively looking up through the m2m.
 * Or for `User.children` (m2m), we can return `User.childrenRecursive` recursively looking down.
 */
export function hasRecursiveM2m<T extends Entity, U extends Entity>(
  m2mName: keyof T & string, // i.e. `user.parents` or `user.children`
  otherFieldName: keyof T & string, // i.e. `user.childrenRecursive` or `user.parentsRecursive`
): ReadOnlyCollection<T, U> {
  return lazyField((entity: T, fieldName) => {
    const Relation = hasVisibilityHook(entity) ? PluginRecursiveM2mCollection : RecursiveM2mCollectionImpl;
    return new Relation<T, U>(entity, fieldName as keyof T & string, m2mName, otherFieldName);
  });
}

/**
 * A base class for the common methods between the parent & children recursive collections.
 *
 * We could probably move some of this into AbstractRelationImpl?
 */
abstract class AbstractRecursiveCollectionImpl<T extends Entity, U extends Entity> extends AbstractRelationImpl<
  T,
  U[]
> {
  declare [RelationT]: T;
  declare [RelationU]: U;

  abstract fieldName: string;
  // Stores `true` when loaded, `cacheManager.loadVersion` when unloaded, or `undefined` when unchecked.
  #isLoaded: true | number | undefined;
  #get: U[] | undefined;
  #getWithDeleted: U[] | undefined;
  // Stores the `ANY_WRITE_TARGET_ID` version when we last synced `#isLoaded`, `#get`, and `#getWithDeleted` (-1 before the first sync).
  #cacheVersion = -1;

  /** Returns whether we can traverse the entire collection without loading more relations. */
  get isLoaded(): boolean {
    // Recheck the chain after a write. I.e. Joist may still need to load the new mentor's mentor.
    const cacheManager = this._maybeResetCache();
    if (this.#isLoaded === true) return true;
    if (this.#isLoaded === cacheManager.loadVersion) return false;
    if (!this.isGraphLoaded()) {
      this.#isLoaded = cacheManager.loadVersion;
      return false;
    }
    this.#isLoaded = true;
    return true;
  }

  get get(): U[] {
    return this._doGet(false);
  }

  get getWithDeleted(): U[] {
    return this._doGet(true);
  }

  // Internal API

  get isPreloaded(): boolean {
    return false;
  }

  preload(): void {
    throw new Error("Method not implemented.");
  }

  abstract collectMembers(): U[];

  set(): void {
    throw new Error("Method not implemented.");
  }

  setFromOpts(): void {
    throw new Error("Method not implemented.");
  }

  maybeCascadeDelete(): void {}

  cleanupOnEntityDeleted(): Promise<void> {
    return Promise.resolve();
  }

  get meta(): EntityMetadata {
    return getMetadata(this.entity);
  }

  protected abstract isGraphLoaded(): boolean;

  /** Returns the members of the recursive collection, optionally including deleted entities. */
  protected _doGet(withDeleted: boolean): U[] {
    ensureNotDeleted(this.entity, "pending");
    this._maybeResetCache();
    // Both getters share the traversal result. Plugins check visibility on each read.
    if (!this.#getWithDeleted) {
      this.#getWithDeleted = Object.freeze(this.collectMembers()) as U[];
    }
    if (withDeleted) return this.#getWithDeleted;
    return (this.#get ??= Object.freeze(
      this.#getWithDeleted.filter((e) => !e.isDeletedEntity && !isSoftDeleted(e)),
    ) as U[]);
  }

  /** Marks the recursive graph as loaded after `load()` finishes and drops any earlier snapshots. */
  protected _markLoaded(): void {
    // Drop snapshots cached before or during `load()`, since `_maybeResetCache` skips resetting when the version is unchanged.
    this._resetCache();
    // Sync `#cacheVersion` after `load()`'s `onAnyLoad` calls so the next read does not clear `#isLoaded`.
    this._maybeResetCache();
    this.#isLoaded = true;
  }

  /**
   * Clears the cached members and loaded flag because changing any ancestor or descendant
   * can change both the collection's membership and which relations we need to load.
   */
  protected _resetCache(): void {
    this.#isLoaded = undefined;
    this.#get = undefined;
    this.#getWithDeleted = undefined;
  }

  /** Clears `#isLoaded` and both cached snapshots when `CacheManager` advances past `#cacheVersion`. */
  private _maybeResetCache(): CacheManager {
    const { cacheManager } = getEmInternalApi(this.entity.em);
    const version = cacheManager.versionOf(ANY_WRITE_TARGET_ID);
    if (this.#cacheVersion !== version) {
      this._resetCache();
      this.#cacheVersion = version;
    }
    return cacheManager;
  }
}

export class RecursiveParentsCollectionImpl<T extends Entity, U extends Entity>
  extends AbstractRecursiveCollectionImpl<T, U>
  implements ReadOnlyCollection<T, U>
{
  readonly #fieldName: keyof T & string;
  readonly #m2oName: keyof T & string;
  readonly #otherFieldName: keyof T & string;
  #loadPromise: Promise<void> | undefined;

  constructor(entity: T, fieldName: keyof T & string, m2oName: keyof T & string, otherFieldName: keyof T & string) {
    super(entity);
    this.#fieldName = fieldName;
    this.#m2oName = m2oName;
    this.#otherFieldName = otherFieldName;
  }

  async load(opts?: { withDeleted?: boolean; forceReload?: boolean }): Promise<readonly U[]> {
    ensureNotDeleted(this.entity, "pending");
    if (!this.isLoaded || opts?.forceReload) {
      if (opts?.forceReload) {
        this._resetCache();
      }
      // If we have `[grandchild, newlyCreatedParent, existingGrandparent, ...more...]`, skip up to the
      // `existingGrandparent`, because if we `.load(entity)` (i.e. where we are the `grandchild`) then
      // recursiveParentsBatchLoader will try CTE query up from `grandchild[parent]`, but since that will
      // be `newlyCreatedParent`, it doesn't have an id yet.
      const entityToLoad = opts?.forceReload ? this.entity : this._findUnloadedReference()?.entity;
      if (entityToLoad && !entityToLoad.isNewEntity) {
        await (this.#loadPromise ??= recursiveParentsBatchLoader(this.entity.em, this)
          .load(entityToLoad)
          .catch(function load(err) {
            throw appendStack(err, new Error());
          })
          .finally(() => {
            this.#loadPromise = undefined;
          }));
        // See if there are any WIP changes, i.e. new parents, that the ^ SQL query didn't know to load.
        // We don't have to `while` loop this, because if parent itself has WIP changes above it, then
        // its own `RecursiveParentsCollectionImpl.load` will load it, before returning to this method.
        const unloadedParent = this._findUnloadedReference();
        if (unloadedParent) {
          await recursiveParentsBatchLoader(this.entity.em, this)
            .load(unloadedParent.entity)
            .catch(function load(err) {
              throw appendStack(err, new Error());
            });
        }
      }
      this._markLoaded();
    }
    return this._doGet(opts?.withDeleted === true);
  }

  get hasBeenSet(): boolean {
    return false;
  }

  toString(): string {
    return `RecursiveParentsCollectionImpl(entity: ${this.entity}, fieldName: ${this.fieldName})`;
  }

  // Internal API

  collectMembers(): U[] {
    ensureNotDeleted(this.entity, "pending");
    const unloaded = this._findUnloadedReference();
    if (unloaded) {
      throw new Error(this.toString() + `.get was called but ${unloaded} was not loaded`);
    }
    const parents: U[] = [];
    const visited = new Set<U>();
    for (
      let current = getLoadedReference(this.entity[this.#m2oName]);
      current !== undefined;
      current = getLoadedReference(current[this.#m2oName])
    ) {
      parents.push(current);
      if (visited.has(current)) throw new RecursiveCycleError(this, [...visited, current]);
      visited.add(current);
    }
    return parents;
  }

  get fieldName(): string {
    return this.#fieldName;
  }

  get m2oFieldName(): string {
    return this.#m2oName;
  }

  get otherFieldName(): string {
    return this.#otherFieldName;
  }

  protected isGraphLoaded(): boolean {
    return this._findUnloadedReference() === undefined;
  }

  private _findUnloadedReference(): Reference<any, any, any> | undefined {
    const visited = new Set<any>();
    for (let current = this.entity; current !== undefined; current = getLoadedReference(current[this.#m2oName])) {
      const relation = current[this.#m2oName];
      if (isReference(relation) && !isLoadedReference(relation)) return relation;
      if (visited.has(current)) throw new RecursiveCycleError(this, [...visited, current]);
      visited.add(current);
    }
    return undefined;
  }
}

export class RecursiveChildrenCollectionImpl<T extends Entity, U extends Entity>
  extends AbstractRecursiveCollectionImpl<T, U>
  implements ReadOnlyCollection<T, U>
{
  readonly #fieldName: keyof T & string;
  readonly #o2mName: keyof T & string;
  readonly #otherFieldName: keyof T & string;
  #loadPromise: Promise<void> | undefined;

  constructor(entity: T, fieldName: keyof T & string, o2mName: keyof T & string, otherFieldName: keyof T & string) {
    super(entity);
    this.#fieldName = fieldName;
    this.#o2mName = o2mName;
    this.#otherFieldName = otherFieldName;
  }

  async load(opts?: { withDeleted?: boolean; forceReload?: boolean }): Promise<readonly U[]> {
    ensureNotDeleted(this.entity, "pending");
    if (!this.isLoaded || opts?.forceReload) {
      if (opts?.forceReload) {
        this._resetCache();
      }
      if (!this.entity.isNewEntity) {
        await (this.#loadPromise ??= recursiveChildrenBatchLoader(this.entity.em, this)
          .load(this.entity)
          .catch(function load(err) {
            throw appendStack(err, new Error());
          })
          .finally(() => {
            this.#loadPromise = undefined;
          }));
      }
      const unloaded = this._findUnloadedCollections();
      if (unloaded.length > 0) {
        // Go through the entities own `fooRecursive` collection so that it's marked as loaded.
        // We don't have to `while` loop this, because if they children themselves have any WIP
        // changes, then their own `RecursiveChildrenCollectionImpl.load` will load them.
        await Promise.all(unloaded.map((r) => (r.entity as any)[this.fieldName].load(opts)));
      }
      this._markLoaded();
    }
    return this._doGet(opts?.withDeleted === true);
  }

  get hasBeenSet(): boolean {
    return false;
  }

  toString(): string {
    return `RecursiveChildrenCollectionImpl(entity: ${this.entity}, fieldName: ${this.fieldName})`;
  }

  // Internal API

  collectMembers(): U[] {
    ensureNotDeleted(this.entity, "pending");
    if (!this.isLoaded) {
      throw new Error(this.toString() + `.get was called but when not loaded`);
    }
    const children: U[] = [];
    const visited = new Set<any>();
    // Use a node+path combo to know which path caused the cycle
    const todo: { relation: any; path: U[] }[] = [{ relation: this.entity[this.#o2mName], path: [this.entity as any] }];
    while (todo.length > 0) {
      const { relation, path } = todo.pop()!;
      if (visited.has(relation)) throw new RecursiveCycleError(this, path);
      visited.add(relation);
      for (const child of getLoadedCollection(relation)) {
        children.push(child);
        todo.push({ relation: child[this.#o2mName], path: [...path, child] });
      }
    }
    return children;
  }

  get fieldName(): string {
    return this.#fieldName;
  }

  get o2mFieldName(): string {
    return this.#o2mName;
  }

  get otherFieldName(): string {
    return this.#otherFieldName;
  }

  protected isGraphLoaded(): boolean {
    return this._findUnloadedCollections().length === 0;
  }

  /** Finds any children/downstream o2m collections or o2o references. */
  private _findUnloadedCollections(): Relation<any, any>[] {
    const visited = new Set<any>();
    const unloaded: Relation<any, any>[] = [];
    const todo: { relation: any; path: U[] }[] = [{ relation: this.entity[this.#o2mName], path: [this.entity as any] }];
    while (todo.length > 0) {
      const { relation, path } = todo.pop()!;
      if (visited.has(relation)) throw new RecursiveCycleError(this, path);
      visited.add(relation);
      if (isCollection(relation) && !isLoadedCollection(relation)) {
        unloaded.push(relation);
      } else if (isOneToOneReference(relation) && !isLoadedOneToOneReference(relation)) {
        unloaded.push(relation);
      } else {
        for (const child of getLoadedCollection(relation)) {
          todo.push({ relation: child[this.#o2mName], path: [...path, child] });
        }
      }
    }
    return unloaded;
  }
}

export class RecursiveM2mCollectionImpl<T extends Entity, U extends Entity>
  extends AbstractRecursiveCollectionImpl<T, U>
  implements ReadOnlyCollection<T, U>
{
  readonly #fieldName: keyof T & string;
  readonly #m2mName: keyof T & string;
  readonly #otherFieldName: keyof T & string;
  #loadPromise: Promise<void> | undefined;

  constructor(entity: T, fieldName: keyof T & string, m2mName: keyof T & string, otherFieldName: keyof T & string) {
    super(entity);
    this.#fieldName = fieldName;
    this.#m2mName = m2mName;
    this.#otherFieldName = otherFieldName;
  }

  async load(opts?: { withDeleted?: boolean; forceReload?: boolean }): Promise<readonly U[]> {
    ensureNotDeleted(this.entity, "pending");
    if (!this.isLoaded || opts?.forceReload) {
      if (opts?.forceReload) {
        this._resetCache();
      }
      if (!this.entity.isNewEntity) {
        await (this.#loadPromise ??= recursiveM2mBatchLoader(this.entity.em, this)
          .load(this.entity)
          .catch(function load(err: any) {
            throw appendStack(err, new Error());
          })
          .finally(() => {
            this.#loadPromise = undefined;
          }));
      }
      const unloaded = this._findUnloadedCollections();
      if (unloaded.length > 0) {
        // Go through the entity's own `fooRecursive` collection so that it's marked as loaded.
        await Promise.all(unloaded.map((r) => (r.entity as any)[this.fieldName].load(opts)));
      }
      this._markLoaded();
    }
    return this._doGet(opts?.withDeleted === true);
  }

  get hasBeenSet(): boolean {
    return false;
  }

  toString(): string {
    return `RecursiveM2mCollectionImpl(entity: ${this.entity}, fieldName: ${this.fieldName})`;
  }

  // Internal API

  collectMembers(): U[] {
    ensureNotDeleted(this.entity, "pending");
    if (!this.isLoaded) {
      throw new Error(this.toString() + `.get was called but when not loaded`);
    }
    const results: U[] = [];
    // Track by entity to handle diamonds (same entity reachable via multiple paths)
    const visited = new Set<any>();
    visited.add(this.entity);
    const todo: { entity: any; path: U[] }[] = [{ entity: this.entity, path: [this.entity as any] }];
    while (todo.length > 0) {
      const { entity: current, path } = todo.pop()!;
      for (const other of getLoadedCollection(current[this.#m2mName])) {
        if (visited.has(other)) {
          // If we're reaching an entity we've already visited, and it's this.entity, that's a cycle
          if (other === this.entity) throw new RecursiveCycleError(this, [...path, other]);
          // Otherwise it's a diamond (reachable via multiple paths) — skip
          continue;
        }
        visited.add(other);
        results.push(other);
        todo.push({ entity: other, path: [...path, other] });
      }
    }
    return results;
  }

  get fieldName(): string {
    return this.#fieldName;
  }

  get m2mFieldName(): string {
    return this.#m2mName;
  }

  get m2mField(): ManyToManyField {
    return this.meta.allFields[this.#m2mName] as ManyToManyField;
  }

  get otherFieldName(): string {
    return this.#otherFieldName;
  }

  protected isGraphLoaded(): boolean {
    return this._findUnloadedCollections().length === 0;
  }

  /** Finds any m2m collections that are not yet loaded in the recursive tree. */
  private _findUnloadedCollections(): Relation<any, any>[] {
    const visited = new Set<any>();
    visited.add(this.entity);
    const unloaded: Relation<any, any>[] = [];
    const todo: { entity: any; path: U[] }[] = [{ entity: this.entity, path: [this.entity as any] }];
    while (todo.length > 0) {
      const { entity: current, path } = todo.pop()!;
      const relation = current[this.#m2mName];
      if (isCollection(relation) && !isLoadedCollection(relation)) {
        unloaded.push(relation);
      } else {
        for (const other of getLoadedCollection(relation)) {
          if (visited.has(other)) {
            if (other === this.entity) throw new RecursiveCycleError(this, [...path, other]);
            continue;
          }
          visited.add(other);
          todo.push({ entity: other, path: [...path, other] });
        }
      }
    }
    return unloaded;
  }
}

/** Filters only the result; traversal must still pass through hidden parents. */
class PluginRecursiveParentsCollection<T extends Entity, U extends Entity> extends RecursiveParentsCollectionImpl<
  T,
  U
> {
  readonly #visible = new VisibleMembersCache<U>(this);

  override async load(opts?: { withDeleted?: boolean; forceReload?: boolean }): Promise<readonly U[]> {
    const members = await runInTrustedContext(() => super.load(opts));
    return this.#visible.read(members, opts?.withDeleted);
  }

  override get get(): U[] {
    // Recursive getters traverse other public getters, so they need trusted context to pass through hidden entities.
    const members = runInTrustedContext(() => super.get);
    return this.#visible.read(members, false);
  }

  override get getWithDeleted(): U[] {
    const members = runInTrustedContext(() => super.getWithDeleted);
    return this.#visible.read(members, true);
  }
}

/** Filters only the result; traversal must still pass through hidden children. */
class PluginRecursiveChildrenCollection<T extends Entity, U extends Entity> extends RecursiveChildrenCollectionImpl<
  T,
  U
> {
  readonly #visible = new VisibleMembersCache<U>(this);

  override async load(opts?: { withDeleted?: boolean; forceReload?: boolean }): Promise<readonly U[]> {
    const members = await runInTrustedContext(() => super.load(opts));
    return this.#visible.read(members, opts?.withDeleted);
  }

  override get get(): U[] {
    const members = runInTrustedContext(() => super.get);
    return this.#visible.read(members, false);
  }

  override get getWithDeleted(): U[] {
    const members = runInTrustedContext(() => super.getWithDeleted);
    return this.#visible.read(members, true);
  }
}

/** Filters only the result; traversal must still pass through hidden join members. */
class PluginRecursiveM2mCollection<T extends Entity, U extends Entity> extends RecursiveM2mCollectionImpl<T, U> {
  readonly #visible = new VisibleMembersCache<U>(this);

  override async load(opts?: { withDeleted?: boolean; forceReload?: boolean }): Promise<readonly U[]> {
    const members = await runInTrustedContext(() => super.load(opts));
    return this.#visible.read(members, opts?.withDeleted);
  }

  override get get(): U[] {
    const members = runInTrustedContext(() => super.get);
    return this.#visible.read(members, false);
  }

  override get getWithDeleted(): U[] {
    const members = runInTrustedContext(() => super.getWithDeleted);
    return this.#visible.read(members, true);
  }
}

function getLoadedReference(relation: any): any {
  return isLoadedReference(relation) ? relation.get : fail(`${relation} was not loaded`);
}

function getLoadedCollection(relation: any): any {
  return isLoadedCollection(relation)
    ? relation.get
    : isLoadedOneToOneReference(relation)
      ? relation.get
        ? [relation.get]
        : []
      : fail(`${relation} was not loaded`);
}
