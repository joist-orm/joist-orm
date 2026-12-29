import { getDbId } from "src/BaseEntity.ts";
import { oneToOneBatchLoader } from "src/batchloaders/oneToOneBatchLoader.ts";
import { type Entity } from "src/Entity.ts";
import { hasVisibilityHook } from "src/EntityManager.ts";
import { type EntityMetadata } from "src/EntityMetadata.ts";
import { setField } from "src/fields.ts";
import {
  type IdOf,
  type LoadedReference,
  type OneToOneField,
  type TaggedId,
  appendStack,
  ensureNotDeleted,
  getEmInternalApi,
  getInstanceData,
} from "src/index.ts";
import { lazyField } from "src/newEntity.ts";
import { getPreloadedForLoad, isPreloaded } from "src/preloading/preloadedRelation.ts";
import { AbstractRelationImpl } from "src/relations/AbstractRelationImpl.ts";
import { isCascadeDelete } from "src/relations/isCascadeDelete.ts";
import { type ManyToOneReference, failIfNewEntity, failNoId } from "src/relations/ManyToOneReference.ts";
import { isReactiveReference } from "src/relations/ReactiveReference.ts";
import { type Reference } from "src/relations/Reference.ts";
import type { ReferenceN } from "src/relations/ReferenceSymbols.ts";
import type { RelationT, RelationU } from "src/relations/RelationSymbols.ts";
import { checkVisibleReference } from "src/relations/relationVisibility.ts";

declare const OneToOne: unique symbol;

/** An alias for creating `OneToOneReference`s. */
export function hasOneToOne<T extends Entity, U extends Entity>(): OneToOneReference<T, U> {
  return lazyField((entity: T, _fieldName, o2o: OneToOneField) => {
    const Relation = hasVisibilityHook(entity) ? PluginOneToOneReference : OneToOneReferenceImpl;
    return new Relation<T, U>(entity, o2o);
  });
}

/** The lazy-loaded/lookup side of a one-to-one, i.e. the side w/o the unique foreign key column. */
export interface OneToOneReference<T extends Entity, U extends Entity> extends Reference<T, U, undefined> {
  // Need to differentiate OneToOneReference from Reference
  [OneToOne]: T;
}

/** Adds a known-safe `get` accessor. */
export interface LoadedOneToOneReference<T extends Entity, U extends Entity> extends LoadedReference<T, U, undefined> {
  get: U | undefined;

  getWithDeleted: U | undefined;

  // Once OneToOneReference is loaded, it can get a lot of the ManyToOneReference methods that
  // are available even in an unloaded state; below is mostly a copy/paste of those.

  /** Returns the id of the current assigned entity or a runtime error if it's either a) unset or b) set to a new entity that doesn't have an `id` yet. */
  id: IdOf<U>;

  idIfSet: IdOf<U> | undefined;

  idUntagged: string;

  idUntaggedMaybe: string | undefined;

  /** Returns `true` if this relation is currently set (i.e. regardless of whether it's loaded, or if it is set but the assigned entity doesn't have an id saved. */
  readonly isSet: boolean;
}

/** Type guard utility for determining if an entity field is a Reference. */
export function isOneToOneReference(maybeReference: any): maybeReference is OneToOneReference<any, any> {
  return maybeReference instanceof OneToOneReferenceImpl;
}

/** Type guard utility for determining if an entity field is a loaded Reference. */
export function isLoadedOneToOneReference(
  maybeReference: any,
): maybeReference is Reference<any, any, any> & LoadedOneToOneReference<any, any> {
  return isOneToOneReference(maybeReference) && maybeReference.isLoaded;
}

/**
 * Represents the "many" side of a one-to-one relationship.
 *
 * I.e. in a one-to-many from Book -> Reviews, there is a review.book_id that can have many books.
 *
 * This class is for when that `review.book_id` column is itself unique, i.e. like `image.book_id`, and
 * so instead of `Book.images: OneToManyCollection` we have a `Book.image: OneToOneReference`.
 *
 * This class implements `Reference` because it is essentially like "one entity pointing/refereing to another",
 * however because we require a `.load` call to lazily know the value of other side (unlike ManyToOneReference
 * which has it's `book_id` column immediately available in the entity `data` hash), there is some wonkiness
 * around methods like `Reference.id` that are usually callable without `load`/`populate`, that for this
 * class can actually only be called post `load`/`populate`.
 *
 * Currently we enforce this with a runtime check, which is not great, but the trade-off of implementing
 * `Reference` seemed worth the downside of a un-type-safe `.id` property.
 */
export class OneToOneReferenceImpl<T extends Entity, U extends Entity>
  extends AbstractRelationImpl<T, U>
  implements OneToOneReference<T, U>
{
  #field: OneToOneField;
  private loaded: U | undefined;
  private _isLoaded: boolean = false;
  #hasBeenSet = false;

  constructor(entity: T, field: OneToOneField) {
    super(entity);
    this.#field = field;
    if (getInstanceData(entity).isOrWasNew) {
      this._isLoaded = true;
    }
  }

  // These are public to our internal implementation but not exposed in the Collection API
  get fieldName(): keyof T & string {
    return this.#field.fieldName as keyof T & string;
  }

  get otherFieldName(): keyof U & string {
    return this.#field.otherFieldName as keyof U & string;
  }

  get id(): IdOf<U> {
    return this.idMaybe || failNoId(this.entity, this.fieldName, this.loaded);
  }

  get idIfSet(): IdOf<U> | undefined {
    if (this._isLoaded) {
      return this.idMaybe || failIfNewEntity(this.entity, this.fieldName, this.loaded);
    }
    throw new Error(`${this.entity}.${this.fieldName} was not loaded`);
  }

  get idUntagged(): string {
    return this.idUntaggedMaybe || failNoId(this.entity, this.fieldName, this.loaded);
  }

  get idUntaggedIfSet(): string | undefined {
    return this.idUntaggedMaybe || failIfNewEntity(this.entity, this.fieldName, this.loaded);
  }

  protected get idMaybe(): IdOf<U> | undefined {
    ensureNotDeleted(this.entity, "pending");
    if (this._isLoaded) {
      return this.loaded?.idMaybe as IdOf<U> | undefined;
    }
    throw new Error(`${this.entity}.${this.fieldName} was not loaded`);
  }

  get idTaggedMaybe(): TaggedId | undefined {
    ensureNotDeleted(this.entity, "pending");
    if (this._isLoaded) {
      return this.loaded?.idTaggedMaybe;
    }
    throw new Error(`${this.entity}.${this.fieldName} was not loaded`);
  }

  get idUntaggedMaybe(): string | undefined {
    ensureNotDeleted(this.entity, "pending");
    if (this._isLoaded) {
      const dbId = this.loaded ? getDbId(this.loaded) : undefined;
      return dbId === undefined ? undefined : String(dbId);
    }
    throw new Error(`${this.entity}.${this.fieldName} was not loaded`);
  }

  get isSet(): boolean {
    if (this._isLoaded) {
      return this.loaded !== undefined;
    }
    throw new Error(`${this.entity}.${this.fieldName} was not loaded`);
  }

  // opts is an internal parameter
  async load(opts: { withDeleted?: boolean; forceReload?: boolean } = {}): Promise<U | undefined> {
    ensureNotDeleted(this.entity, "pending");
    if (!this._isLoaded || opts.forceReload) {
      if (!this.entity.isNewEntity) {
        if (!this.isPreloaded) {
          try {
            await oneToOneBatchLoader(this.entity.em, this).load(this.entity);
          } catch (err) {
            throw appendStack(err as Error, new Error());
          }
        }
        this.preload();
      }
      this._isLoaded = true;
    }
    return this._filterDeleted(this.loaded, opts);
  }

  set(other: U, opts: { percolating?: boolean } = {}): void {
    ensureNotDeleted(this.entity, "pending");
    this.#hasBeenSet = true;
    const wasLoaded = this._isLoaded;
    if (other === this.loaded) {
      this._isLoaded = true;
      if (!wasLoaded) {
        // Setting an unloaded reference to `undefined` does not mutate a field, so notify `CacheManager` directly.
        getEmInternalApi(this.entity.em).cacheManager.onAnyLoad();
      }
      return;
    }
    if (this._isLoaded) {
      if (this.loaded && !opts.percolating) {
        this._getOtherRelation(this.loaded).set(undefined);
      }
    }
    const { fieldLogger } = getEmInternalApi(this.entity.em);
    fieldLogger.logSet(this.entity, this.fieldName, other);
    this.loaded = other;
    this._isLoaded = true;
    // This will no-op and mark other dirty if necessary
    if (other && !opts.percolating) {
      this._getOtherRelation(other).set(this.entity);
    }
    if (!wasLoaded) {
      // Setting an unloaded reference to its existing target no-ops on the inverse FK, so notify `CacheManager` directly.
      getEmInternalApi(this.entity.em).cacheManager.onAnyLoad();
    }
  }

  get isLoaded(): boolean {
    return this._isLoaded;
  }

  get isPreloaded(): boolean {
    return isPreloaded(this);
  }

  preload(): void {
    const preloaded = getPreloadedForLoad<U>(this);
    // Concurrent loads share one batch, so the first call consumes the entry and later calls get `undefined`.
    // Skip applying `undefined` so a later call does not overwrite `this.loaded`.
    if (preloaded !== undefined) {
      this.loaded = preloaded[0];
      this._isLoaded = true;
      getEmInternalApi(this.entity.em).cacheManager.onAnyLoad();
    }
  }

  import(other: OneToOneReferenceImpl<T, U>, findEntity: (e: U) => U): void {
    this.loaded = other.loaded ? findEntity(other.loaded) : undefined;
    this._isLoaded = true;
  }

  get getWithDeleted(): U | undefined {
    return this._filterDeleted(this._doGet(), { withDeleted: true });
  }

  get get(): U | undefined {
    return this._filterDeleted(this._doGet(), { withDeleted: false });
  }

  get otherMeta(): EntityMetadata {
    return this.#field.otherMetadata();
  }

  private _doGet(): U | undefined {
    ensureNotDeleted(this.entity, "pending");
    if (!this._isLoaded) {
      // This should only be callable in the type system if we've already resolved this to an instance
      throw new Error("get was called when not loaded");
    }
    return this.loaded;
  }

  // internal impl

  setFromOpts(other: U): void {
    this.set(other);
  }

  maybeCascadeDelete(): void {
    if (this._isCascadeDelete && this.loaded) {
      this.entity.em.delete(this.loaded);
    }
  }

  async cleanupOnEntityDeleted(): Promise<void> {
    // if we are going to delete this relation as well, then we don't need to clean it up
    if (this._isCascadeDelete) return;
    const current = await this.load({ withDeleted: true });
    if (current !== undefined) {
      const otherSide = this._getOtherRelation(current);
      // Don't call `ReactiveReference.set` because it'll blow up
      if (!isReactiveReference(otherSide)) {
        otherSide.set(undefined as any);
      }
      setField(current, this.otherFieldName, undefined);
    }
    this.loaded = undefined as any;
    this._isLoaded = true;
  }

  get hasBeenSet() {
    return this.#hasBeenSet;
  }

  public toString(): string {
    return `OneToOneReference(entity: ${this.entity}, fieldName: ${this.fieldName}, otherType: ${this.otherMeta.type}, otherFieldName: ${this.otherFieldName})`;
  }

  private _filterDeleted(entity: U | undefined, opts?: { withDeleted?: boolean }): U | undefined {
    return opts?.withDeleted === true || entity === undefined || !entity.isDeletedEntity ? entity : undefined;
  }

  /** Returns the other relation that points back at us, i.e. we're `Author.image` and this is `Image.author_id`. */
  private _getOtherRelation(other: U): ManyToOneReference<U, T, any> {
    return (other as U)[this.otherFieldName] as any;
  }

  private get _isCascadeDelete(): boolean {
    return isCascadeDelete(this, this.fieldName);
  }

  declare [RelationT]: never;
  declare [RelationU]: never;
  declare [ReferenceN]: never;
  declare [OneToOne]: never;
}

/** Applies policy to public reads of inverse references, including loaded ids. */
class PluginOneToOneReference<T extends Entity, U extends Entity> extends OneToOneReferenceImpl<T, U> {
  override get get(): U | undefined {
    return this._check(super.get);
  }

  override get getWithDeleted(): U | undefined {
    return this._check(super.getWithDeleted);
  }

  override async load(opts: { withDeleted?: boolean; forceReload?: boolean } = {}): Promise<U | undefined> {
    return this._check(await super.load(opts));
  }

  override get isSet(): boolean {
    checkVisibleReference(this.entity, this.fieldName, undefined);
    return super.isSet;
  }

  protected override get idMaybe(): IdOf<U> | undefined {
    checkVisibleReference(this.entity, this.fieldName, undefined);
    return super.idMaybe;
  }

  override get idTaggedMaybe(): TaggedId | undefined {
    checkVisibleReference(this.entity, this.fieldName, undefined);
    return super.idTaggedMaybe;
  }

  /** Checks the target without making required references nullable. */
  private _check(value: U | undefined): U | undefined {
    return checkVisibleReference(this.entity, this.fieldName, value);
  }
}
