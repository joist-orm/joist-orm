import { getDbId } from "src/BaseEntity.ts";
import { oneToOneBatchLoader } from "src/batchloaders/oneToOneBatchLoader.ts";
import { type Entity } from "src/Entity.ts";
import { hasVisibilityHook } from "src/EntityManager.ts";
import { type EntityMetadata, getMetadata, getMetadataForField } from "src/EntityMetadata.ts";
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
import { AbstractRelationImpl } from "src/relations/AbstractRelationImpl.ts";
import { isCascadeDelete } from "src/relations/isCascadeDelete.ts";
import type { ManyToOneReference } from "src/relations/ManyToOneReference.ts";
import { isReactiveReference } from "src/relations/ReactiveReference.ts";
import { type Reference, failIfNewEntity, failNoId, filterDeleted } from "src/relations/Reference.ts";
import { type ReferenceN, unloaded } from "src/relations/ReferenceSymbols.ts";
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
  declare [RelationT]: never;
  declare [RelationU]: never;
  declare [ReferenceN]: never;
  declare [OneToOne]: never;

  readonly #field: OneToOneField;
  #value: U | undefined | typeof unloaded;
  #hasBeenSet = false;

  constructor(entity: T, field: OneToOneField) {
    super(entity);
    this.#field = field;
    const data = getInstanceData(entity);
    // Adopt any `#loadedRelations` target while skipping `getProperties` fake instances (see `OneToManyCollection`).
    const loaded = !data.isNewEntity
      ? getEmInternalApi(entity.em).loadedRelations.take<U>(entity, this.fieldName)
      : undefined;
    this.#value = loaded !== undefined ? loaded[0] : data.isOrWasNew ? undefined : unloaded;
  }

  async load(opts?: { withDeleted?: boolean; forceReload?: boolean }): Promise<U | undefined> {
    ensureNotDeleted(this.entity, "pending");
    if (
      (!this.isLoaded ||
        // TODO Clean up in em.refresh pass
        (opts?.forceReload && !getEmInternalApi(this.entity.em).isRefreshed(this.entity, this.fieldName))) &&
      !this.entity.isNewEntity
    ) {
      try {
        await oneToOneBatchLoader(
          this.entity.em,
          getMetadataForField(getMetadata(this.entity), this.fieldName),
          this.#field,
        ).load(this.entity);
      } catch (err) {
        throw appendStack(err as Error, new Error());
      }
    }
    return filterDeleted(this._loadedValue(), opts?.withDeleted === true);
  }

  get isLoaded(): boolean {
    return this.#value !== unloaded;
  }

  get get(): U | undefined {
    return this._doGet(false);
  }

  get getWithDeleted(): U | undefined {
    return this._doGet(true);
  }

  get isSet(): boolean {
    return this._loadedValue() !== undefined;
  }

  get id(): IdOf<U> {
    return this.idMaybe ?? failNoId(this.entity, this.fieldName, this._loadedValue());
  }

  get idIfSet(): IdOf<U> | undefined {
    return this.idMaybe ?? failIfNewEntity(this.entity, this.fieldName, this._loadedValue());
  }

  get idUntagged(): string {
    return this.idUntaggedMaybe ?? failNoId(this.entity, this.fieldName, this._loadedValue());
  }

  get idUntaggedMaybe(): string | undefined {
    ensureNotDeleted(this.entity, "pending");
    const value = this._loadedValue();
    const dbId = value === undefined ? undefined : getDbId(value);
    return dbId === undefined ? undefined : String(dbId);
  }

  get idTaggedMaybe(): TaggedId | undefined {
    ensureNotDeleted(this.entity, "pending");
    return this._loadedValue()?.idTaggedMaybe;
  }

  set(other: U | undefined, opts?: { percolating?: boolean }): void {
    ensureNotDeleted(this.entity, "pending");
    this.#hasBeenSet = true;
    if (other === this.#value) return;
    const previous = this.#value;
    if (previous !== unloaded && previous && !opts?.percolating) this._getOtherRelation(previous).set(undefined);
    if (previous !== unloaded || other !== undefined) {
      getEmInternalApi(this.entity.em).fieldLogger.logSet(this.entity, this.fieldName, other);
    }
    this.#value = other;
    if (other && !opts?.percolating) this._getOtherRelation(other).set(this.entity);
    if (previous === unloaded) {
      // Clearing an unloaded reference or assigning its existing target can leave the inverse foreign key unchanged.
      // Notify `CacheManager` anyway so dependent fields recheck whether this reference is loaded.
      getEmInternalApi(this.entity.em).cacheManager.onAnyLoad();
    }
  }

  get hasBeenSet(): boolean {
    return this.#hasBeenSet;
  }

  // Internal API

  preload(values: readonly U[]): void {
    const api = getEmInternalApi(this.entity.em);
    api.cacheManager.invalidateForceReload(this);
    this.#value = values[0];
    // TODO Clean up in em.refresh pass
    api.markRefreshed(this.entity, this.fieldName);
    api.cacheManager.onAnyLoad();
  }

  import(source: OneToOneReferenceImpl<T, U>, findEntity: (e: U) => U): void {
    const value = source.#value;
    this.#value = value === unloaded || value === undefined ? value : findEntity(value);
  }

  get idUntaggedIfSet(): string | undefined {
    return this.idUntaggedMaybe ?? failIfNewEntity(this.entity, this.fieldName, this._loadedValue());
  }

  setFromOpts(other: U): void {
    this.set(other);
  }

  maybeCascadeDelete(): void {
    if (this._isCascadeDelete && this.#value !== unloaded && this.#value) {
      this.entity.em.delete(this.#value);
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
    this.#value = undefined;
  }

  get fieldName(): keyof T & string {
    return this.#field.fieldName as keyof T & string;
  }

  get otherFieldName(): keyof U & string {
    return this.#field.otherFieldName as keyof U & string;
  }

  get otherMeta(): EntityMetadata {
    return this.#field.otherMetadata();
  }

  protected get idMaybe(): IdOf<U> | undefined {
    ensureNotDeleted(this.entity, "pending");
    return this._loadedValue()?.idMaybe as IdOf<U> | undefined;
  }

  private _doGet(withDeleted: boolean): U | undefined {
    ensureNotDeleted(this.entity, "pending");
    if (this.#value === unloaded) throw new Error(`${this.entity}.${this.fieldName}.get was called when not loaded`);
    return filterDeleted(this.#value, withDeleted);
  }

  /** Returns the target, or throws if Joist hasn't checked the inverse foreign key yet. */
  private _loadedValue(): U | undefined {
    if (this.#value === unloaded) throw new Error(`${this.entity}.${this.fieldName} was not loaded`);
    return this.#value;
  }

  /** Returns the other relation that points back at us, i.e. we're `Author.image` and this is `Image.author_id`. */
  private _getOtherRelation(other: U): ManyToOneReference<U, T, any> {
    return (other as U)[this.otherFieldName] as any;
  }

  private get _isCascadeDelete(): boolean {
    return isCascadeDelete(this, this.fieldName);
  }
}

/** Applies policy to public reads of inverse references, including loaded ids. */
class PluginOneToOneReference<T extends Entity, U extends Entity> extends OneToOneReferenceImpl<T, U> {
  override async load(opts?: { withDeleted?: boolean; forceReload?: boolean }): Promise<U | undefined> {
    return this._check(await super.load(opts));
  }

  override get get(): U | undefined {
    return this._check(super.get);
  }

  override get getWithDeleted(): U | undefined {
    return this._check(super.getWithDeleted);
  }

  override get isSet(): boolean {
    checkVisibleReference(this.entity, this.fieldName, undefined);
    return super.isSet;
  }

  override get idTaggedMaybe(): TaggedId | undefined {
    checkVisibleReference(this.entity, this.fieldName, undefined);
    return super.idTaggedMaybe;
  }

  protected override get idMaybe(): IdOf<U> | undefined {
    checkVisibleReference(this.entity, this.fieldName, undefined);
    return super.idMaybe;
  }

  /** Checks the target without making required references nullable. */
  private _check(value: U | undefined): U | undefined {
    return checkVisibleReference(this.entity, this.fieldName, value);
  }
}
