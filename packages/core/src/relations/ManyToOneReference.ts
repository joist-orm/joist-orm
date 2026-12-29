import { getDbId } from "src/BaseEntity.ts";
import { type Entity, isEntity } from "src/Entity.ts";
import { type IdOf, type TaggedId, getEmInternalApi, hasVisibilityHook } from "src/EntityManager.ts";
import { type EntityMetadata, type ManyToOneField } from "src/EntityMetadata.ts";
import { getFieldByMetadata, setField } from "src/fields.ts";
import {
  BaseEntity,
  type DbId,
  NoIdError,
  OneToManyLargeCollection,
  OneToOneReferenceImpl,
  type Reference,
  dbIdToIdOf,
  ensureNotDeleted,
  fail,
  getInstanceData,
  keyToTaggedId,
  maybeResolveToDbId,
  sameEntityOrDbId,
  toDbId,
} from "src/index.ts";
import { isDeleted } from "src/InstanceData.ts";
import { lazyField } from "src/newEntity.ts";
import { AbstractRelationImpl } from "src/relations/AbstractRelationImpl.ts";
import { isCascadeDelete } from "src/relations/isCascadeDelete.ts";
import { OneToManyCollection } from "src/relations/OneToManyCollection.ts";
import type { ReferenceN } from "src/relations/ReferenceSymbols.ts";
import type { RelationT, RelationU } from "src/relations/RelationSymbols.ts";
import { checkVisibleReference } from "src/relations/relationVisibility.ts";

/** An alias for creating `ManyToOneReference`s. */
export function hasOne<T extends Entity, U extends Entity, N extends never | undefined>(): ManyToOneReference<T, U, N> {
  return lazyField((entity: T, _fieldName, m2o: ManyToOneField) => {
    const Relation = hasVisibilityHook(entity) ? PluginManyToOneReference : ManyToOneReferenceImpl;
    return new Relation<T, U, N>(entity, m2o);
  });
}

/** Type guard utility for determining if an entity field is a ManyToOneReference. */
export function isManyToOneReference(maybeReference: any): maybeReference is ManyToOneReference<any, any, any> {
  return maybeReference instanceof ManyToOneReferenceImpl;
}

export interface ManyToOneReference<T extends Entity, U extends Entity, N extends never | undefined> extends Reference<
  T,
  U,
  N
> {
  /** Returns the id of the current assigned entity, or a runtime error if either 1) unset or 2) set to a new entity that doesn't have an `id` yet. */
  id: IdOf<U>;

  /** Returns the id of the current assigned entity, undefined if unset, or a runtime error if set to a new entity. */
  idIfSet: IdOf<U> | undefined;

  /** Returns the id of the current assigned entity, undefined if unset, or undefined if set to a new entity. */
  idMaybe: IdOf<U> | undefined;

  idUntagged: string;

  idUntaggedIfSet: string | undefined;

  /** Returns `true` if this relation is currently set (i.e. regardless of whether it's loaded, or if it is set but the assigned entity doesn't have an id saved. */
  readonly isSet: boolean;
}

// `unloaded` marks an unresolved reference in `#value`. Sharing one symbol lets us track
// load state without allocating a separate state object for each reference.
//
// I.e. for `author.publisher`, `unloaded` means Joist still needs to resolve the reference.
// Once resolved, `#value` holds the `Publisher` instance or `undefined` if the author has no publisher.
const unloaded = Symbol("unloaded");

/**
 * Manages a foreign key from one entity to another, i.e. `Book.author --> Author`.
 *
 * When you assign an author, Joist stores the author's `DbId` in the book's foreign key field.
 * If the author has no ID yet, Joist stores the `Author` instance there instead.
 *
 * Note that if our `images.author_id` column is unique, this `ManyToOneReference` will essentially
 * be half of a one-to-one relationship, but we'll keep using this `ManyToOneReference` on the "many"
 * side, and the other side, i.e. `Author.image` will use a `OneToOneReference` to point back to us.
 */
export class ManyToOneReferenceImpl<T extends Entity, U extends Entity, N extends never | undefined>
  extends AbstractRelationImpl<T, U>
  implements ManyToOneReference<T, U, N>
{
  readonly #field: ManyToOneField;
  #value: U | undefined | typeof unloaded;
  #loadPromise: Promise<void> | undefined;
  #hasBeenSet = false;

  constructor(entity: T, field: ManyToOneField) {
    super(entity);
    this.#field = field;
    this.#value = getInstanceData(entity).isOrWasNew ? undefined : unloaded;
  }

  async load(opts: { withDeleted?: boolean; forceReload?: boolean } = {}): Promise<U | N> {
    ensureNotDeleted(this.entity, "pending");
    if (!this.isLoaded || opts.forceReload) {
      const current = this.current();
      if (isEntity(current) || current === undefined) {
        this.#value = current;
      } else {
        await (this.#loadPromise ??= getEmInternalApi(this.entity.em)
          .loadByDbId(this.otherMeta.cstr, current)
          .then((entity) => {
            this.#loadPromise = undefined;
            // A caller can assign another author while the original author loads.
            // Ignore the stale result so it cannot overwrite the caller's new assignment.
            if (sameEntityOrDbId(entity, this.current())) {
              this.#value = entity;
            }
          }));
      }
    }
    return this._filterDeleted(this._loadedValue(), opts);
  }

  set(other: U | N): void {
    this._setImpl(other);
  }

  get isSet(): boolean {
    return this.current() !== undefined;
  }

  get isLoaded(): boolean {
    // Read the foreign key through current() so field access checks still apply.
    if (this.#value === unloaded) this.#value = this._resolve(this.current());
    return this.#value !== unloaded;
  }

  /** Resolves an empty foreign key to `undefined` and keeps a missing target unloaded. */
  private _resolve(current: U | DbId | undefined): U | undefined | typeof unloaded {
    if (current === undefined) return undefined;
    // Another query may add the target to the identity map before the next read.
    return this._lookup(current) ?? unloaded;
  }

  /** Returns the target if it is already in memory, or `undefined` otherwise. */
  private _lookup(current: U | DbId | undefined): U | undefined {
    if (current === undefined) return undefined;
    return isEntity(current) ? current : getEmInternalApi(this.entity.em).getEntityByDbId<U>(this.otherMeta, current);
  }

  get isPreloaded(): boolean {
    return !!this.maybeFindEntity();
  }

  preload(): void {
    this.#value = this.maybeFindEntity();
  }

  /** RunPlugin clears the old target before copying the foreign key from another EntityManager. */
  unload(): void {
    this.#value = unloaded;
    this.#loadPromise = undefined;
  }

  /** Copies the loaded state using the destination EntityManager's instance of the target. */
  import(source: ManyToOneReferenceImpl<T, U, N>, findEntity: (e: U) => U): void {
    // Check `source.isLoaded` before reading `source.#value`.
    // `source.#value` starts as `unloaded` until `source.isLoaded` resolves it from the identity map.
    const value = source.isLoaded ? source.#value : unloaded;
    this.#value = value === unloaded || value === undefined ? value : findEntity(value);
  }

  /** Returns the target if it can be resolved in memory, or throws if the caller needs to load it. */
  private _loadedValue(): U | N {
    if (!this.isLoaded) throw new Error(`${this.entity}.${this.fieldName} was not loaded`);
    return this.#value as U | N;
  }

  /** Reads the reference synchronously with the caller's deletion policy. */
  private _doGet(withDeleted: boolean): U | N {
    // Callers often read `.get` in tight loops. A boolean avoids allocating an options object on each read.
    ensureNotDeleted(this.entity, "pending");
    const value = this._loadedValue();
    // Return `undefined` if the target is pending a hard delete, unless the caller asked for deleted
    // entities (see `_filterDeleted`).
    return !withDeleted && value !== undefined && isDeleted(value) ? (undefined as N) : value;
  }

  get getWithDeleted(): U | N {
    return this._doGet(true);
  }

  get get(): U | N {
    return this._doGet(false);
  }

  /** Returns the id of the current value. */
  get id(): IdOf<U> {
    return this.idMaybe ?? failNoId(this.entity, this.fieldName, this.current());
  }

  /** Sets the m2o to `id`, and allows accepting `undefined` (`N`) if this is a nullable relation. */
  set id(id: IdOf<U> | N) {
    ensureNotDeleted(this.entity, "pending");
    const newId = toDbId(this.otherMeta, id);

    const current = this.current();
    const previousId = maybeResolveToDbId(current);
    const previous = this._lookup(current);
    const changed = setField(this.entity, this.fieldName, newId);
    if (!changed) {
      return;
    }

    // Preserve the ID setter's deferred read when clearing the reference. The next .get or .isLoaded
    // reads the foreign key through current(), while .set(undefined) resolves it immediately.
    this.#value = this._lookup(newId) ?? unloaded;
    this.#loadPromise = undefined;
    this._percolateRemove(previousId, previous);
    this._percolateAdd();
  }

  get idIfSet(): IdOf<U> | N | undefined {
    return this.idMaybe ?? failIfNewEntity(this.entity, this.fieldName, this.current());
  }

  get idUntagged(): string {
    return this._idUntaggedMaybe || failNoId(this.entity, this.fieldName, this.current());
  }

  get idUntaggedIfSet(): string | undefined {
    return this._idUntaggedMaybe || failIfNewEntity(this.entity, this.fieldName, this.current());
  }

  get idMaybe(): IdOf<U> | N | undefined {
    ensureNotDeleted(this.entity, "pending");
    return dbIdToIdOf(this.otherMeta, maybeResolveToDbId(this.current())) as IdOf<U> | N | undefined;
  }

  /** Returns the target's `DbId`, or `undefined` if the reference is unset or points to a new entity. */
  get idDbMaybe(): DbId | undefined {
    return maybeResolveToDbId(this.current());
  }

  /** Returns the tagged id of the current value, or undefined if unset or a new entity. */
  get idTaggedMaybe(): TaggedId | undefined {
    // Populate may inspect a reference after Joist has flushed its owner's deletion.
    // Calling idMaybe would throw before populate could read the foreign key.
    const dbId = maybeResolveToDbId(this.current());
    return dbId === undefined ? undefined : keyToTaggedId(this.otherMeta, dbId);
  }

  get fieldName(): string {
    return this.#field.fieldName;
  }

  get otherFieldName(): keyof U & string {
    return this.#field.otherFieldName as keyof U & string;
  }

  private get _idUntaggedMaybe(): string | undefined {
    ensureNotDeleted(this.entity, "pending");
    const dbId = maybeResolveToDbId(this.current());
    return dbId === undefined ? undefined : String(dbId);
  }

  private _setImpl(_other: U | IdOf<U> | N): void {
    ensureNotDeleted(this.entity, "pending");

    const otherIsEntity = isEntity(_other);
    const other = otherIsEntity ? _other : toDbId(this.otherMeta, _other);
    if (otherIsEntity && _other.em !== this.entity.em) {
      fail(`Cannot set ${this.entity}.${this.fieldName} to an entity from another EntityManager`);
    }
    this._setResolved(other, otherIsEntity);
  }

  /** Assigns an unloaded `DbId` directly (i.e. in `em.clone`) without parsing it as a public ID. */
  setFromDbId(dbId: DbId): void {
    ensureNotDeleted(this.entity, "pending");
    this._setResolved(dbId, false);
  }

  private _setResolved(other: U | DbId | undefined, otherIsEntity: boolean): void {
    this.#hasBeenSet = true;
    if (sameEntityOrDbId(other, this.current({ withDeleted: true }))) {
      return;
    }

    const current = this.current();
    const previousId = maybeResolveToDbId(current);
    const previous = this._lookup(current);
    // Store the target's `DbId` in `data`, or the entity itself if it is new and has no ID yet.
    setField(this.entity, this.fieldName, otherIsEntity ? (getDbId(other as U) ?? other) : other);

    // An entity or undefined resolves immediately. For an ID, `_resolve` checks the identity map.
    this.#value = this._resolve(other);
    this.#loadPromise = undefined;
    this._percolateRemove(previousId, previous);
    this._percolateAdd();
  }

  // private impl

  setFromOpts(other: U | IdOf<U> | N): void {
    this._setImpl(other);
  }

  maybeCascadeDelete(): void {
    if (!this._isCascadeDelete) return;
    // em.delete runs synchronously, so it can only cascade to targets already in memory.
    // em.flush loads each cascade relation and tries again.
    const other = this._lookup(this.current({ withDeleted: true }));
    if (other) this.entity.em.delete(other);
  }

  async cleanupOnEntityDeleted(): Promise<void> {
    // if we are going to delete this relation as well, then we don't need to clean it up
    if (this._isCascadeDelete) return;
    const current = await this.load({ withDeleted: true });
    if (current !== undefined) {
      const o2m = this._getOtherRelation(current);
      if (o2m instanceof OneToManyCollection) {
        o2m.remove(this.entity, { requireLoaded: false });
      } else if (o2m instanceof OneToManyLargeCollection) {
        o2m.remove(this.entity);
      } else if (o2m instanceof OneToOneReferenceImpl) {
        // The o2o may already point at a replacement (i.e. created in the same flush), which we should keep
        if (!o2m.isLoaded || o2m.getWithDeleted === this.entity) o2m.set(undefined as any);
      } else {
        throw new Error(`Unhandled ${o2m}`);
      }
    }
    setField(this.entity, this.fieldName, undefined);
    this.#value = undefined;
  }

  // Called on `book.author.set(...)` with our previous value, to percolate a `author.books.remove`. */
  private _percolateRemove(prevId: DbId | undefined, prevEntity: U | undefined) {
    if (prevEntity) {
      const prevRelation = this._getOtherRelation(prevEntity);
      if (prevRelation instanceof OneToManyCollection) {
        prevRelation.removeIfLoaded(this.entity);
      } else if (prevRelation instanceof OneToManyLargeCollection) {
        prevRelation.remove(this.entity);
      } else {
        prevRelation.set(undefined as any, { percolating: true });
      }
    } else if (prevId !== undefined) {
      // prevEntity is not loaded in memory, but cache it in case our other side is later loaded
      getEmInternalApi(this.entity.em).pendingPercolate.remove(
        this.otherMeta,
        prevId,
        this.otherFieldName,
        this.entity,
      );
    }
  }

  private _percolateAdd() {
    // OneToManyLargeCollection.remove() can clear this reference. Check it again before adding the inverse.
    const id = this.current();
    if (id === undefined) return;

    const other = this.#value;
    if (other && other !== unloaded) {
      const newRelation = this._getOtherRelation(other);
      if (newRelation instanceof OneToManyCollection) {
        newRelation.add(this.entity);
      } else if (newRelation instanceof OneToManyLargeCollection) {
        newRelation.add(this.entity);
      } else if (newRelation) {
        newRelation.set(this.entity, { percolating: true });
      } else {
        // Something is wrong, we should always have a relation, but instead
        // of blowing up here, let this finish b/c it will probably turn into
        // a validation error.
      }
    } else if (!isEntity(id)) {
      // Record the pending addition so the inverse collection includes this entity when it loads.
      getEmInternalApi(this.entity.em).pendingPercolate.add(this.otherMeta, id, this.otherFieldName, this.entity);
    }
  }

  // We need to keep U in data[fieldName] to handle entities without an id assigned yet.
  current(opts?: { withDeleted?: boolean }): U | DbId | N {
    const current = getFieldByMetadata(this.entity, this.#field);
    if (current !== undefined && isEntity(current)) {
      return this._filterDeleted(current as U, opts);
    }
    return current;
  }

  get otherMeta(): EntityMetadata<U> {
    return this.#field.otherMetadata();
  }

  get hasBeenSet(): boolean {
    return this.#hasBeenSet;
  }

  public toString(): string {
    return `ManyToOneReference(entity: ${this.entity}, fieldName: ${this.fieldName}, otherType: ${this.otherMeta.type}, otherFieldName: ${this.otherFieldName}, id: ${this.idMaybe})`;
  }

  /**
   * Removes pending-hard-delete (but not soft-deleted), unless explicitly asked for.
   *
   * Note that we leave soft-deleted entities b/c the call signature of a `book.author.get`
   * very likely does not expect a soft-deleted entity to result in `undefined`.
   *
   * (Contrasted with `author.books.get` which is more intuitive to have soft-deleted
   * entities filtered out, i.e. it doesn't fundamentally change the return type.)
   */
  private _filterDeleted(entity: U | N, opts?: { withDeleted?: boolean }): U | N {
    if (entity && (!opts || !opts.withDeleted) && entity.isDeletedEntity) {
      return undefined!;
    }
    return entity;
  }

  /** Returns the other relation that points back at us, i.e. we're `book.author_id` and this is `Author.books`. */
  private _getOtherRelation(
    other: U,
  ): OneToManyCollection<U, T> | OneToOneReferenceImpl<U, T> | OneToManyLargeCollection<U, T> {
    return (other as U)[this.otherFieldName] as any;
  }

  private get _isCascadeDelete(): boolean {
    return isCascadeDelete(this, this.fieldName);
  }

  /**
   * Looks for an entity in `EntityManager`, b/c we may have it in memory even if
   * our reference is not specifically loaded.
   */
  maybeFindEntity(): U | undefined {
    return this._lookup(this.current());
  }

  declare [RelationT]: T;
  declare [RelationU]: U;
  declare [ReferenceN]: N;
}

/**
 * Fails when we can't return an `.id` for a reference, i.e. it's unset or a new entity.
 *
 * We strictly type `book.author.id` as `AuthorId`, even if `book.author` is nullable, to
 * avoid users calling `.id` and getting back `undefined`, but not because "there is no
 * author", but only because "the assigned author doesn't have an id assigned yet".
 *
 * To handle nullable references, set `.idIfSet`.
 *
 * Assumes being called like `return idMaybe ?? failNoId()`, i.e. if we're called we
 * know the id is not available.
 */
export function failNoId(entity: Entity, fieldName: string, current: DbId | Entity | undefined): never {
  if (current === undefined) fail(`Reference ${entity}.${fieldName} is unset`);
  // Throw NoIdError, which lets ReactionsManager will handle reactive fields gracefully
  if (current instanceof BaseEntity)
    throw new NoIdError(`Reference ${entity}.${fieldName} is assigned to a new entity`);
  fail(`Unreachable`);
}

/**
 * Fails when we can't return an `.idIfSet` for a reference, i.e. it's a new entity.
 *
 * Assumes being called like `return idMaybe ?? failIfNewEntity()`, i.e. if we're called we
 * know the id is not available.
 */
export function failIfNewEntity(entity: Entity, fieldName: string, current: DbId | Entity | undefined): undefined {
  if (current instanceof BaseEntity) {
    throw new NoIdError(`Reference ${entity}.${fieldName} is assigned to a new entity`);
  }
  // Since this is a `.idIfSet`, having no `current` is fine, return undefined.
  return undefined;
}

/** Adds public reference policy without changing canonical loading or FK read tracking. */
class PluginManyToOneReference<
  T extends Entity,
  U extends Entity,
  N extends never | undefined,
> extends ManyToOneReferenceImpl<T, U, N> {
  override get get(): U | N {
    return this._check(super.get);
  }

  override get getWithDeleted(): U | N {
    return this._check(super.getWithDeleted);
  }

  override async load(opts: { withDeleted?: boolean; forceReload?: boolean } = {}): Promise<U | N> {
    return this._check(await super.load(opts));
  }

  /** Checks the target rather than a derived id, so new entities are checked as well. */
  private _check<V extends Entity | undefined>(value: V): V {
    return checkVisibleReference(this.entity, this.fieldName, value);
  }
}
