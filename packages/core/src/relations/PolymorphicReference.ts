import { type Entity, isEntity } from "src/Entity.ts";
import { type IdOf, type TaggedId, getEmInternalApi, hasVisibilityHook, sameEntity } from "src/EntityManager.ts";
import { type PolymorphicFieldComponent, getMetadata } from "src/EntityMetadata.ts";
import { getFieldByMetadata, setField } from "src/fields.ts";
import {
  type OneToOneReference,
  type PolymorphicField,
  ensureNotDeleted,
  fail,
  getConstructorFromTaggedId,
  getInstanceData,
  maybeResolveReferenceToId,
} from "src/index.ts";
import { lazyField } from "src/newEntity.ts";
import { AbstractRelationImpl } from "src/relations/AbstractRelationImpl.ts";
import { isCascadeDelete } from "src/relations/isCascadeDelete.ts";
import { OneToManyCollection } from "src/relations/OneToManyCollection.ts";
import { type Reference, failIfNewEntity, failNoId, filterDeleted } from "src/relations/Reference.ts";
import { type ReferenceN, unloaded } from "src/relations/ReferenceSymbols.ts";
import type { RelationT, RelationU } from "src/relations/RelationSymbols.ts";
import { checkVisibleReference } from "src/relations/relationVisibility.ts";

export function hasOnePolymorphic<
  T extends Entity,
  U extends Entity,
  N extends never | undefined,
>(): PolymorphicReference<T, U, N> {
  return lazyField((entity: T, _fieldName, field: PolymorphicField) => {
    const Relation = hasVisibilityHook(entity) ? PluginPolymorphicReference : PolymorphicReferenceImpl;
    return new Relation<T, U, N>(entity, field);
  });
}

/** Type guard utility for determining if an entity field is a PolymorphicReference. */
export function isPolymorphicReference(maybeReference: any): maybeReference is PolymorphicReference<any, any, any> {
  return maybeReference instanceof PolymorphicReferenceImpl;
}

/**
 * A reference that can be assigned to multiple different entity types.
 *
 * I.e. a `Comment.parent` reference that can be an `Author` or `Book`.
 *
 * The `U` generic will be the type union of `Author | Book`.
 */
export interface PolymorphicReference<
  T extends Entity,
  U extends Entity,
  N extends never | undefined,
> extends Reference<T, U, N> {
  /** Returns the id of the current assigned entity, or a runtime error if either 1) unset or 2) set to a new entity that doesn't have an `id` yet. */
  id: IdOf<U>;

  /** Returns the id of the current assigned entity, undefined if unset, or a runtime error if set to a new entity. */
  idIfSet: IdOf<U> | undefined;

  /** Returns the id of the current assigned entity, undefined if unset, or undefined if set to a new entity. */
  idMaybe: IdOf<U> | undefined;

  idTagged: string;

  /** Returns `true` if this relation is currently set (i.e. regardless of whether it's loaded, or if it is set but the assigned entity doesn't have an id saved. */
  readonly isSet: boolean;
}

/**
 * Manages a set of foreign keys from one entity to another, i.e. `Comment.parent --> Book | BookReview`.
 *
 * We keep the current `parent` / `parent.id` value in the `__orm.data` hash, where the
 * current value could be either the `comments.parent_book_id` / `comments.parent_book_review_id` id (as a tagged string)
 * from the database, or an entity `Book` / `BookReview` that the user has set.
 *
 * Note that if any of our columns (eg `comments.parent_book_review_id`) is unique, this `PolymorphicReference` will
 * essentially be half of a one-to-one relationship, but we'll keep using this reference on the "owning" side; the other
 * side, i.e. `BookReview.comment` will use a `OneToOneReference` to point back to us.
 */
export class PolymorphicReferenceImpl<T extends Entity, U extends Entity, N extends never | undefined>
  extends AbstractRelationImpl<T, U>
  implements PolymorphicReference<T, U, N>
{
  declare [RelationT]: T;
  declare [RelationU]: U;
  declare [ReferenceN]: N;

  readonly #field: PolymorphicField;
  #value: U | undefined | typeof unloaded;

  constructor(entity: T, field: PolymorphicField) {
    super(entity);
    this.#field = field;
    this.#value = getInstanceData(entity).isOrWasNew ? undefined : unloaded;
  }

  async load(opts?: { withDeleted?: boolean; forceReload?: boolean }): Promise<U | N> {
    ensureNotDeleted(this.entity, "pending");
    // Read the field even when loaded so the caller's field hooks still run.
    // Keep a deleted new parent in `#value` so `getWithDeleted` can still return it after a forced reload.
    const current = this._current(true);
    if (!this.isLoaded || opts?.forceReload) {
      if (isEntity(current) || current === undefined) {
        this._markLoaded(current);
      } else {
        const entity = await getEmInternalApi(this.entity.em).load(getConstructorFromTaggedId(current), current);
        // Ignore the old result if a caller reassigned or cleared the parent while the original target loaded.
        if (sameEntity(entity, this._current(true))) this._markLoaded(entity as U);
      }
    }
    return filterDeleted(this._loadedValue(), opts?.withDeleted === true);
  }

  get isLoaded(): boolean {
    return this.#value !== unloaded;
  }

  get get(): U | N {
    return this._doGet(false);
  }

  get getWithDeleted(): U | N {
    return this._doGet(true);
  }

  get isSet(): boolean {
    return this._current(false) !== undefined;
  }

  get id(): IdOf<U> {
    return this.idMaybe ?? failNoId(this.entity, this.fieldName, this._current(false));
  }

  get idIfSet(): IdOf<U> | N | undefined {
    return this.idMaybe ?? failIfNewEntity(this.entity, this.fieldName, this._current(false));
  }

  get idMaybe(): IdOf<U> | undefined {
    return this.idTaggedMaybe as IdOf<U> | undefined;
  }

  get idTagged(): string {
    return this.idTaggedMaybe ?? failNoId(this.entity, this.fieldName, this._current(false));
  }

  get idTaggedMaybe(): string | undefined {
    ensureNotDeleted(this.entity, "pending");
    return maybeResolveReferenceToId(this._current(false));
  }

  set(other: U | N): void {
    this._setImpl(other);
  }

  /**
   * Returns whether a caller assigned this reference on a new entity, including an explicit
   * `undefined`, so defaults skip it. Always returns `true` on persisted entities.
   */
  get hasBeenSet(): boolean {
    const instanceData = getInstanceData(this.entity);
    // `readField` leaves unset fields out of `data` on new entities,
    // so `data` holds `this.fieldName` only after a caller sets the field.
    return !instanceData.isNewEntity || this.fieldName in instanceData.data;
  }

  // Internal API

  get isPreloaded(): boolean {
    return !!this._maybeFindEntity();
  }

  preload(): void {
    this._markLoaded(this._maybeFindEntity());
  }

  unload(): void {
    this.#value = unloaded;
  }

  import(source: PolymorphicReferenceImpl<T, U, N>, findEntity: (e: U) => U): void {
    const value = source.#value;
    this.#value = value === unloaded || value === undefined ? value : findEntity(value);
  }

  setFromOpts(other: U): void {
    this._setImpl(other);
  }

  private _setImpl(other: U | N): void {
    ensureNotDeleted(this.entity, "pending");

    if (
      other !== undefined &&
      !this.#field.components.some(
        (c) =>
          other instanceof c.otherMetadata().cstr ||
          (typeof other === "string" && getConstructorFromTaggedId(other) === c.otherMetadata().cstr),
      )
    ) {
      fail(`${other} cannot be set as '${this.fieldName}' on ${this.entity}`);
    }

    // Keep the entity when its tagged id cannot distinguish between sibling subtypes.
    let storedValue: U | TaggedId | N = other;
    if (isEntity(other)) {
      const otherMeta = getMetadata(other);
      const hasComponentsWithSameBaseType =
        otherMeta.baseType &&
        this.#field.components.some(
          (component) =>
            component.otherMetadata().baseType === otherMeta.baseType &&
            !(other instanceof component.otherMetadata().cstr),
        );
      storedValue = other.isNewEntity || hasComponentsWithSameBaseType ? other : other.idTagged;
    }

    const current = this._current(true);
    const changed = setField(this.entity, this.fieldName, storedValue);
    if (!changed) return;

    // Resolve the previous target before overwriting `#value`, in case it was already in the UoW.
    const previousLoaded = this.#value === unloaded ? this._lookup(current) : this.#value;
    this.#value = typeof other === "string" ? unloaded : other;

    // If had an existing value, remove us from its collection
    if (previousLoaded && !this._isOtherSideLarge(previousLoaded)) {
      const prevRelation = this._getOtherRelation(previousLoaded);
      if (prevRelation instanceof OneToManyCollection) {
        prevRelation.removeIfLoaded(this.entity);
      } else {
        prevRelation.set(undefined as any);
      }
    }
    if (other !== undefined && isEntity(other) && !this._isOtherSideLarge(other)) {
      const newRelation = this._getOtherRelation(other);
      if (newRelation instanceof OneToManyCollection) {
        newRelation.add(this.entity);
      } else {
        newRelation.set(this.entity);
      }
    }
  }

  maybeCascadeDelete(): void {
    if (!this._isCascadeDelete) return;
    // Cascade only to a target already in memory; `em.flush` loads unloaded ones
    // (see `AbstractRelationImpl.maybeCascadeDelete`).
    const other = this._maybeFindEntity();
    if (other) this.entity.em.delete(other);
  }

  async cleanupOnEntityDeleted(): Promise<void> {
    // if we are going to delete this relation as well, then we don't need to clean it up
    if (this._isCascadeDelete) return;
    // Skip loading the owner when the inverse is a `OneToManyLargeCollection`.
    // `setField` below already clears our foreign key, which removes this entity from the collection.
    if (!this._isOtherSideLarge(this._current(true))) {
      const current = await this.load({ withDeleted: true });
      if (current !== undefined && !this._isOtherSideLarge(current)) {
        const o2m = this._getOtherRelation(current);
        if (o2m instanceof OneToManyCollection) {
          o2m.remove(this.entity, { requireLoaded: false });
        } else {
          o2m.set(undefined as any);
        }
      }
    }
    setField(this.entity, this.fieldName, undefined);
    this.#value = undefined;
  }

  get fieldName(): keyof T & string {
    return this.#field.fieldName as keyof T & string;
  }

  private _doGet(withDeleted: boolean): U | N {
    ensureNotDeleted(this.entity, "pending");
    return filterDeleted(this._loadedValue(), withDeleted);
  }

  /** Resolves a parent already in memory, or throws if the caller still needs to load it. */
  private _loadedValue(): U | N {
    if (this.#value === unloaded) {
      const existing = this._maybeFindEntity();
      if (existing === undefined) throw new Error(`${this.entity}.${this.fieldName} was not loaded`);
      this._markLoaded(existing);
      return existing;
    }
    return this.#value as U | N;
  }

  /** Finds the target in memory even when the reference hasn't loaded it yet. */
  private _maybeFindEntity(): U | undefined {
    return this._lookup(this._current(true));
  }

  /** Returns the target if it is already in memory, or `undefined` otherwise. */
  private _lookup(current: U | TaggedId | undefined): U | undefined {
    if (current === undefined || isEntity(current)) return current;
    return getEmInternalApi(this.entity.em).getEntity<U>(current);
  }

  /** Returns the tagged ID, the entity itself for a new or ambiguous target, or `undefined` if unset. */
  private _current(withDeleted: boolean): U | TaggedId | N {
    const current = getFieldByMetadata(this.entity, this.#field);
    if (current !== undefined && isEntity(current)) {
      return filterDeleted(current as U, withDeleted);
    }
    return current;
  }

  /** Returns the component metadata for `other`, or `undefined` when unset or ambiguous by tag. */
  private _findComponent(other: U | TaggedId | undefined): PolymorphicFieldComponent | undefined {
    if (other === undefined) return undefined;
    if (isEntity(other)) {
      return this.#field.components.find((c) => other instanceof c.otherMetadata().cstr);
    }
    const cstr = getConstructorFromTaggedId(other);
    return this.#field.components.find((c) => c.otherMetadata().cstr === cstr);
  }

  /** Returns whether `other`'s inverse relation is a `OneToManyLargeCollection`. */
  private _isOtherSideLarge(other: U | TaggedId | undefined): boolean {
    const component = this._findComponent(other);
    return component?.otherMetadata().allFields[component.otherFieldName]?.kind === "lo2m";
  }

  /** Marks `value` as our loaded entity, and lets the fields that were missing it recalculate. */
  private _markLoaded(value: U | undefined): void {
    this.#value = value;
    // Hydrating a new entity calls `cacheManager.onAnyLoad()`, but we also get here when the target is already in memory or `undefined`.
    getEmInternalApi(this.entity.em).cacheManager.onAnyLoad();
  }

  /** Returns the other relation that points back at us, i.e. we're `comment.parent_book_id` and this is `Book.comments`. */
  private _getOtherRelation(other: U): OneToManyCollection<U, T> | OneToOneReference<U, T> {
    const component = this._findComponent(other);
    return (other as U)[component?.otherFieldName as keyof U] as any;
  }

  private get _isCascadeDelete(): boolean {
    return isCascadeDelete(this, this.fieldName);
  }
}

/** Checks polymorphic targets at public entity-returning boundaries. */
class PluginPolymorphicReference<
  T extends Entity,
  U extends Entity,
  N extends never | undefined,
> extends PolymorphicReferenceImpl<T, U, N> {
  override async load(opts?: { withDeleted?: boolean; forceReload?: boolean }): Promise<U | N> {
    return this._check(await super.load(opts));
  }

  override get get(): U | N {
    return this._check(super.get);
  }

  override get getWithDeleted(): U | N {
    return this._check(super.getWithDeleted);
  }

  /** Checks visibility when returning the target entity. */
  private _check<V extends Entity | undefined>(value: V): V {
    return checkVisibleReference(this.entity, this.fieldName, value);
  }
}
