import { type Entity, isEntity } from "src/Entity.ts";
import { type IdOf, type TaggedId, getEmInternalApi, hasVisibilityHook, sameEntity } from "src/EntityManager.ts";
import { type EntityMetadata, type ManyToOneField, getMetadata } from "src/EntityMetadata.ts";
import { getField, setField } from "src/fields.ts";
import {
  BaseEntity,
  NoIdError,
  OneToManyLargeCollection,
  OneToOneReferenceImpl,
  type Reference,
  deTagId,
  ensureNotDeleted,
  ensureTagged,
  fail,
  getInstanceData,
  maybeResolveReferenceToId,
  toIdOf,
  toTaggedId,
} from "src/index.ts";
import { lazyField } from "src/newEntity.ts";
import { AbstractRelationImpl } from "src/relations/AbstractRelationImpl.ts";
import { isCascadeDelete } from "src/relations/isCascadeDelete.ts";
import { OneToManyCollection } from "src/relations/OneToManyCollection.ts";
import type { ReferenceN } from "src/relations/ReferenceSymbols.ts";
import type { RelationT, RelationU } from "src/relations/RelationSymbols.ts";
import { checkVisibleReference } from "src/relations/relationVisibility.ts";
import { maybeAdd, maybeRemove } from "src/utils.ts";

/** An alias for creating `ManyToOneReference`s. */
export function hasOne<T extends Entity, U extends Entity, N extends never | undefined>(): ManyToOneReference<T, U, N> {
  return lazyField((entity: T, fieldName) => {
    const m2o = getMetadata(entity).allFields[fieldName] as ManyToOneField;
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
 * When you assign an author, Joist stores the author's tagged ID in the book's foreign key field.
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
          .load(this.otherMeta.cstr, current)
          .then((entity) => {
            this.#loadPromise = undefined;
            // A caller can assign another author while the original author loads.
            // Ignore the stale result so it cannot overwrite the caller's new assignment.
            if (sameEntity(entity, this.current())) {
              this.#value = entity;
            }
          }));
      }
    }
    return this.filterDeleted(this.loadedValue(), opts);
  }

  set(other: U | N): void {
    this.#setImpl(other);
  }

  get isSet(): boolean {
    return this.current() !== undefined;
  }

  get isLoaded(): boolean {
    // Use current() so the usual field access checks apply. PluginReactiveField checks its load hint
    // in trusted context because a reader may see a derived field without access to its dependencies.
    if (this.#value === unloaded) this.#value = this.resolve(this.current());
    return this.#value !== unloaded;
  }

  /** Resolves an empty foreign key to `undefined` and keeps a missing target unloaded. */
  private resolve(current: U | TaggedId | undefined): U | undefined | typeof unloaded {
    if (current === undefined) return undefined;
    // Another query may add the target to the identity map before the next read.
    return this.lookup(current) ?? unloaded;
  }

  /** Returns the target if it is already in memory, or `undefined` otherwise. */
  private lookup(current: U | TaggedId | undefined): U | undefined {
    return typeof current === "string" ? getEmInternalApi(this.entity.em).getEntity<U>(current) : current;
  }

  get isPreloaded(): boolean {
    return !!this.maybeFindEntity();
  }

  preload(): void {
    this.#value = this.maybeFindEntity();
  }

  /** RunPlugin clears the old target before copying the foreign key from another EntityManager. */
  private unload(): void {
    this.#value = unloaded;
    this.#loadPromise = undefined;
  }

  /** Copies the loaded state using the destination EntityManager's instance of the target. */
  import(source: ManyToOneReferenceImpl<T, U, N>, findEntity: (e: U) => U): void {
    const value = source.#value;
    this.#value = value === unloaded || value === undefined ? value : findEntity(value);
  }

  /** Returns the target if it can be resolved in memory, or throws if the caller needs to load it. */
  private loadedValue(): U | N {
    if (!this.isLoaded) throw new Error(`${this.entity}.${this.fieldName} was not loaded`);
    return this.#value as U | N;
  }

  /** Reads the reference synchronously with the caller's deletion policy. */
  private doGet(withDeleted: boolean): U | N {
    // Callers often read `.get` in tight loops. A boolean avoids allocating an options object on each read.
    ensureNotDeleted(this.entity, "pending");
    const value = this.loadedValue();
    // Pending-hard-deletes read as unset, unless the caller asked for them; see `filterDeleted`
    return !withDeleted && value !== undefined && value.isDeletedEntity ? (undefined as N) : value;
  }

  get getWithDeleted(): U | N {
    return this.doGet(true);
  }

  get get(): U | N {
    return this.doGet(false);
  }

  /** Returns the id of the current value. */
  get id(): IdOf<U> {
    return this.idMaybe || failNoId(this.entity, this.fieldName, this.current());
  }

  /** Sets the m2o to `id`, and allows accepting `undefined` (`N`) if this is a nullable relation. */
  set id(id: IdOf<U> | N) {
    ensureNotDeleted(this.entity, "pending");
    const newId = toTaggedId(this.otherMeta, id);

    const current = this.current();
    const previousId = maybeResolveReferenceToId(current);
    const previous = this.lookup(current);
    // Store even numeric IDs as tagged strings so lookup can distinguish them from new entities.
    const changed = setField(this.entity, this.fieldName, newId);
    if (!changed) {
      return;
    }

    // Preserve the ID setter's deferred read when clearing the reference. The next .get or .isLoaded
    // reads the foreign key through current(), while .set(undefined) resolves it immediately.
    this.#value = this.lookup(newId) ?? unloaded;
    this.#loadPromise = undefined;
    this.#percolateRemove(previousId, previous);
    this.#percolateAdd();
  }

  get idIfSet(): IdOf<U> | N | undefined {
    return this.idMaybe || failIfNewEntity(this.entity, this.fieldName, this.current());
  }

  get idUntagged(): string {
    return this.idUntaggedMaybe || failNoId(this.entity, this.fieldName, this.current());
  }

  get idUntaggedIfSet(): string | undefined {
    return this.idUntaggedMaybe || failIfNewEntity(this.entity, this.fieldName, this.current());
  }

  get idMaybe(): IdOf<U> | N | undefined {
    ensureNotDeleted(this.entity, "pending");
    return toIdOf(this.otherMeta, this.idTaggedMaybe);
  }

  /** Returns the tagged id of the current value, or undefined if unset or a new entity. */
  get idTaggedMaybe(): TaggedId | undefined {
    // Populate may inspect a reference after Joist has flushed its owner's deletion.
    // Calling idMaybe would throw before populate could read the foreign key.
    return maybeResolveReferenceToId(this.current());
  }

  get fieldName(): string {
    return this.#field.fieldName;
  }

  get otherFieldName(): keyof U & string {
    return this.#field.otherFieldName as keyof U & string;
  }

  private get idUntaggedMaybe(): string | undefined {
    return deTagId(this.otherMeta, this.idMaybe);
  }

  #setImpl(_other: U | IdOf<U> | N): void {
    ensureNotDeleted(this.entity, "pending");
    this.#hasBeenSet = true;

    // If the project is not using tagged ids, we still want it tagged internally
    const other = ensureTagged<U>(this.otherMeta, _other);
    if (sameEntity(other, this.current({ withDeleted: true }))) {
      return;
    }

    const current = this.current();
    const previousId = maybeResolveReferenceToId(current);
    const previous = this.lookup(current);
    // Prefer to keep the id in our data hash, but if this is a new entity w/o an id, use the entity itself
    setField(this.entity, this.fieldName, isEntity(other) ? (other?.idTaggedMaybe ?? other) : other);

    // An entity or undefined resolves immediately. For an ID, resolve checks the identity map.
    this.#value = this.resolve(other);
    this.#loadPromise = undefined;
    this.#percolateRemove(previousId, previous);
    this.#percolateAdd();
  }

  // private impl

  setFromOpts(other: U | IdOf<U> | N): void {
    this.#setImpl(other);
  }

  maybeCascadeDelete(): void {
    if (!this.isCascadeDelete) return;
    // em.delete runs synchronously, so it can only cascade to targets already in memory.
    // em.flush loads each cascade relation and tries again.
    const other = this.lookup(this.current({ withDeleted: true }));
    if (other) this.entity.em.delete(other);
  }

  async cleanupOnEntityDeleted(): Promise<void> {
    // if we are going to delete this relation as well, then we don't need to clean it up
    if (this.isCascadeDelete) return;
    const current = await this.load({ withDeleted: true });
    if (current !== undefined) {
      const o2m = this.getOtherRelation(current);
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
  #percolateRemove(prevId: string | undefined, prevEntity: U | undefined) {
    if (prevEntity) {
      const prevRelation = this.getOtherRelation(prevEntity);
      if (prevRelation instanceof OneToManyCollection) {
        prevRelation.removeIfLoaded(this.entity);
      } else if (prevRelation instanceof OneToManyLargeCollection) {
        prevRelation.remove(this.entity);
      } else {
        prevRelation.set(undefined as any, { percolating: true });
      }
    } else if (prevId) {
      // prevEntity is not loaded in memory, but cache it in case our other side is later loaded
      const { em } = this.entity;
      let map = getEmInternalApi(em).pendingPercolate.get(prevId);
      if (!map) {
        map = new Map();
        getEmInternalApi(em).pendingPercolate.set(prevId, map);
      }
      let pending = map.get(this.otherFieldName);
      if (!pending) {
        pending = { adds: [], removes: [] };
        map.set(this.otherFieldName, pending);
      }
      maybeAdd(pending.removes, this.entity);
      maybeRemove(pending.adds, this.entity);
    }
  }

  #percolateAdd() {
    // OneToManyLargeCollection.remove() can clear this reference. Check it again before adding the inverse.
    const id = this.current();
    if (id === undefined) return;

    // Reuse the resolved target unless it belongs to another EntityManager.
    // I.e. assigning another EM's author should update the local author's books.
    let other = this.#value === unloaded ? undefined : this.#value;
    if (other && other.em !== this.entity.em) other = this.lookup(id);
    if (other) {
      const newRelation = this.getOtherRelation(other);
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
    } else if (typeof id === "string") {
      // Record the pending addition so the inverse collection includes this entity when it loads.
      const { em } = this.entity;
      let map = getEmInternalApi(em).pendingPercolate.get(id);
      if (!map) {
        map = new Map();
        getEmInternalApi(em).pendingPercolate.set(id, map);
      }
      let pending = map.get(this.otherFieldName);
      if (!pending) {
        pending = { adds: [], removes: [] };
        map.set(this.otherFieldName, pending);
      }
      maybeAdd(pending.adds, this.entity);
      maybeRemove(pending.removes, this.entity);
    }
  }

  // We need to keep U in data[fieldName] to handle entities without an id assigned yet.
  current(opts?: { withDeleted?: boolean }): U | TaggedId | N {
    const current = getField(this.entity, this.fieldName);
    if (current !== undefined && isEntity(current)) {
      return this.filterDeleted(current as U, opts);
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
  private filterDeleted(entity: U | N, opts?: { withDeleted?: boolean }): U | N {
    if (entity && (!opts || !opts.withDeleted) && entity.isDeletedEntity) {
      return undefined!;
    }
    return entity;
  }

  /** Returns the other relation that points back at us, i.e. we're `book.author_id` and this is `Author.books`. */
  private getOtherRelation(
    other: U,
  ): OneToManyCollection<U, T> | OneToOneReferenceImpl<U, T> | OneToManyLargeCollection<U, T> {
    return (other as U)[this.otherFieldName] as any;
  }

  private get isCascadeDelete(): boolean {
    return isCascadeDelete(this, this.fieldName);
  }

  /**
   * Looks for an entity in `EntityManager`, b/c we may have it in memory even if
   * our reference is not specifically loaded.
   */
  maybeFindEntity(): U | undefined {
    return this.lookup(this.current());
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
export function failNoId(entity: Entity, fieldName: string, current: string | Entity | undefined): never {
  if (!current) fail(`Reference ${entity}.${fieldName} is unset`);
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
export function failIfNewEntity(entity: Entity, fieldName: string, current: string | Entity | undefined): undefined {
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
    return this.check(super.get);
  }

  override get getWithDeleted(): U | N {
    return this.check(super.getWithDeleted);
  }

  override async load(opts: { withDeleted?: boolean; forceReload?: boolean } = {}): Promise<U | N> {
    return this.check(await super.load(opts));
  }

  /** Checks the target rather than a derived id, so new entities are checked as well. */
  private check<V extends Entity | undefined>(value: V): V {
    return checkVisibleReference(this.entity, this.fieldName, value);
  }
}
