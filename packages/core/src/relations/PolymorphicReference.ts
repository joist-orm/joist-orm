import { maybeGetConstructorFromReference } from "src/configure.ts";
import { type Entity, isEntity } from "src/Entity.ts";
import { type IdOf, type TaggedId, getEmInternalApi, hasVisibilityHook, sameEntity } from "src/EntityManager.ts";
import { type PolymorphicFieldComponent, getMetadata } from "src/EntityMetadata.ts";
import { getFieldByMetadata, setField } from "src/fields.ts";
import {
  type OneToOneReference,
  type PolymorphicField,
  type Reference,
  ensureNotDeleted,
  fail,
  getConstructorFromTaggedId,
  getInstanceData,
  maybeResolveReferenceToId,
} from "src/index.ts";
import { lazyField } from "src/newEntity.ts";
import { AbstractRelationImpl } from "src/relations/AbstractRelationImpl.ts";
import { isCascadeDelete } from "src/relations/isCascadeDelete.ts";
import { failIfNewEntity, failNoId } from "src/relations/ManyToOneReference.ts";
import { OneToManyCollection } from "src/relations/OneToManyCollection.ts";
import type { ReferenceN } from "src/relations/ReferenceSymbols.ts";
import type { RelationT, RelationU } from "src/relations/RelationSymbols.ts";
import { checkVisibleReference } from "src/relations/relationVisibility.ts";

export function hasOnePolymorphic<
  T extends Entity,
  U extends Entity,
  N extends never | undefined,
>(): PolymorphicReference<T, U, N> {
  return lazyField((entity: T, fieldName, field: PolymorphicField) => {
    const Relation = hasVisibilityHook(entity) ? PluginPolymorphicReference : PolymorphicReferenceImpl;
    return new Relation<T, U, N>(entity, fieldName as keyof T & string, field);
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
  private loaded: U | N | undefined;
  // We need a separate boolean to b/c loaded == undefined can still mean "_isLoaded" for nullable fks.
  private _isLoaded = false;
  private field: PolymorphicField;
  #hasBeenSet = false;

  constructor(
    entity: T,
    public fieldName: keyof T & string,
    field: PolymorphicField,
  ) {
    super(entity);
    this.field = field;
    if (getInstanceData(entity).isOrWasNew) {
      this._isLoaded = true;
    }
  }

  private get _currentComponent(): PolymorphicFieldComponent | N {
    const cstr = maybeGetConstructorFromReference(this.current());
    return this.field.components.find((c) => c.otherMetadata().cstr === cstr) as any;
  }

  private get _isCascadeDelete(): boolean {
    return isCascadeDelete(this, this.fieldName);
  }

  async load(opts: { withDeleted?: boolean; forceReload?: boolean } = {}): Promise<U | N> {
    ensureNotDeleted(this.entity, "pending");
    const current = this.current();
    // Resolve the id to an entity
    if (!this._isLoaded || opts.forceReload) {
      this._markLoaded(
        isEntity(current) || current === undefined
          ? (current as U | undefined)
          : ((await getEmInternalApi(this.entity.em).load(getConstructorFromTaggedId(current), current)) as U),
      );
    }
    return this._filterDeleted(this.loaded!, opts);
  }

  set(other: U | N): void {
    this.setImpl(other);
  }

  get isSet(): boolean {
    return this.current() !== undefined;
  }

  get isLoaded(): boolean {
    return this._isLoaded;
  }

  /**
   * Looks for an entity in `EntityManager`, b/c we may have it in memory even if
   * our reference is not specifically loaded.
   */
  maybeFindEntity(): U | undefined {
    // Check this.loaded first b/c a new entity won't have an id yet
    const { idTaggedMaybe } = this;
    return (
      this.loaded ??
      (idTaggedMaybe !== undefined ? getEmInternalApi(this.entity.em).getEntity<U>(idTaggedMaybe) : undefined)
    );
  }

  get isPreloaded(): boolean {
    return !!this.maybeFindEntity();
  }

  preload(): void {
    this._markLoaded(this.maybeFindEntity());
  }

  unload(): void {
    this.loaded = undefined;
    this._isLoaded = false;
  }

  import(other: PolymorphicReferenceImpl<T, U, N>, findEntity: (e: U) => U): void {
    this.loaded = other.loaded ? findEntity(other.loaded) : undefined;
    this._isLoaded = true;
  }

  /** Marks `value` as our loaded entity, and lets the fields that were missing it recalculate. */
  private _markLoaded(value: U | undefined): void {
    this.loaded = value;
    this._isLoaded = true;
    // Hydrating a new entity calls `cacheManager.onAnyLoad()`, but we also get here when the target is already in memory or `undefined`.
    getEmInternalApi(this.entity.em).cacheManager.onAnyLoad();
  }

  private _doGet(opts?: { withDeleted?: boolean }): U | N {
    ensureNotDeleted(this.entity, "pending");
    // This should only be callable in the type system if we've already resolved this to an instance,
    // but, just in case we somehow got here in an unloaded state, check to see if we're already in the UoW
    if (!this._isLoaded) {
      const existing = this._maybeFindExisting();
      if (existing === undefined) {
        throw new Error(`${this.entity}.${this.fieldName} was not loaded`);
      }
      this._markLoaded(existing);
    }

    return this._filterDeleted(this.loaded!, opts);
  }

  get getWithDeleted(): U | N {
    return this._doGet({ withDeleted: true });
  }

  get get(): U | N {
    return this._doGet({ withDeleted: false });
  }

  get id(): IdOf<U> {
    return this.idMaybe || failNoId(this.entity, this.fieldName, this.current());
  }

  get idMaybe(): IdOf<U> | undefined {
    ensureNotDeleted(this.entity, "pending");
    return maybeResolveReferenceToId(this.current()) as IdOf<U> | undefined;
  }

  get idIfSet(): IdOf<U> | N | undefined {
    return this.idMaybe || failIfNewEntity(this.entity, this.fieldName, this.current());
  }

  get idTagged(): string {
    return this.idTaggedMaybe || failNoId(this.entity, this.fieldName, this.current());
  }

  get idTaggedMaybe(): string | undefined {
    ensureNotDeleted(this.entity, "pending");
    return maybeResolveReferenceToId(this.current());
  }

  get hasBeenSet() {
    return this.#hasBeenSet;
  }

  // private impl

  setFromOpts(other: U): void {
    this.setImpl(other);
  }

  maybeCascadeDelete(): void {
    if (this._isCascadeDelete) {
      const current = this.current({ withDeleted: true });
      if (current !== undefined && typeof current !== "string") {
        this.entity.em.delete(current as U);
      }
    }
  }

  async cleanupOnEntityDeleted(): Promise<void> {
    // if we are going to delete this relation as well, then we don't need to clean it up
    if (this._isCascadeDelete) return;
    const current = await this.load({ withDeleted: true });
    if (current !== undefined) {
      const o2m = this._getOtherRelation(current);
      if (o2m instanceof OneToManyCollection) {
        o2m.remove(this.entity, { requireLoaded: false });
      } else {
        o2m.set(undefined as any);
      }
    }
    setField(this.entity, this.fieldName, undefined);
    this.loaded = undefined as any;
    this._isLoaded = true;
  }

  // Internal method used by PolymorphicReference
  setImpl(other: U | N): void {
    this.#hasBeenSet = true;

    if (sameEntity(other, this.current({ withDeleted: true }))) {
      return;
    }

    if (
      other !== undefined &&
      !this.field.components.some(
        (c) =>
          other instanceof c.otherMetadata().cstr ||
          (typeof other === "string" && getConstructorFromTaggedId(other) === c.otherMetadata().cstr),
      )
    ) {
      fail(`${other} cannot be set as '${this.field.fieldName}' on ${this.entity}`);
    }

    // we may not be loaded yet, but our previous entity might already be in the UoW
    const previousLoaded = this.loaded ?? this._maybeFindExisting();

    ensureNotDeleted(this.entity, "pending");

    // Keep the entity when its tagged id cannot distinguish between sibling subtypes.
    if (isEntity(other)) {
      const otherMeta = getMetadata(other);
      const hasComponentsWithSameBaseType =
        otherMeta.baseType &&
        this.field.components.some(
          (component) =>
            component.otherMetadata().baseType === otherMeta.baseType &&
            !(other instanceof component.otherMetadata().cstr),
        );
      setField(
        this.entity,
        this.fieldName,
        other.isNewEntity || hasComponentsWithSameBaseType ? other : other.idTagged,
      );
    } else {
      setField(this.entity, this.fieldName, other);
    }

    if (typeof other === "string") {
      this.loaded = undefined;
      this._isLoaded = false;
    } else {
      this.loaded = other;
      this._isLoaded = true;
    }

    // If had an existing value, remove us from its collection
    if (previousLoaded) {
      const prevRelation = this._getOtherRelation(previousLoaded);
      if (prevRelation instanceof OneToManyCollection) {
        prevRelation.removeIfLoaded(this.entity);
      } else {
        prevRelation.set(undefined as any);
      }
    }
    if (other !== undefined && isEntity(other)) {
      const newRelation = this._getOtherRelation(other);
      if (newRelation instanceof OneToManyCollection) {
        newRelation.add(this.entity);
      } else {
        newRelation.set(this.entity);
      }
    }
  }

  // We need to keep U in data[fieldName] to handle entities without an id assigned yet.
  current(opts?: { withDeleted?: boolean }): U | TaggedId | N {
    const current = getFieldByMetadata(this.entity, this.field);
    if (current !== undefined && isEntity(current)) {
      return this._filterDeleted(current as U, opts);
    }
    return current;
  }

  public toString(): string {
    return `PolymorphicReference(entity: ${this.entity}, fieldName: ${
      this.fieldName
    }, otherType: ${this._currentComponent?.otherMetadata().type}, otherFieldName: ${
      this._currentComponent?.otherFieldName
    }, id: ${this.id})`;
  }

  private _filterDeleted(entity: U | N, opts?: { withDeleted?: boolean }): U | N {
    return opts?.withDeleted === true || entity === undefined || !entity.isDeletedEntity ? entity : (undefined as N);
  }

  /** Returns the other relation that points back at us, i.e. we're `comment.parent_book_id` and this is `Book.comments`. */
  private _getOtherRelation(other: U): OneToManyCollection<U, T> | OneToOneReference<U, T> {
    const component = this.field.components.find((c) => other instanceof c.otherMetadata().cstr) as any;
    return (other as U)[component?.otherFieldName as keyof U] as any;
  }

  private _maybeFindExisting(): U | undefined {
    return this.idTaggedMaybe !== undefined ? getEmInternalApi(this.entity.em).getEntity<U>(this.idTagged) : undefined;
  }

  declare [RelationT]: T;
  declare [RelationU]: U;
  declare [ReferenceN]: N;
}

/** Checks polymorphic targets at public entity-returning boundaries. */
class PluginPolymorphicReference<
  T extends Entity,
  U extends Entity,
  N extends never | undefined,
> extends PolymorphicReferenceImpl<T, U, N> {
  override get get(): U | N {
    return this._check(super.get);
  }

  override get getWithDeleted(): U | N {
    return this._check(super.getWithDeleted);
  }

  override async load(opts: { withDeleted?: boolean; forceReload?: boolean } = {}): Promise<U | N> {
    return this._check(await super.load(opts));
  }

  /** Checks visibility when returning the target entity. */
  private _check<V extends Entity | undefined>(value: V): V {
    return checkVisibleReference(this.entity, this.fieldName, value);
  }
}
