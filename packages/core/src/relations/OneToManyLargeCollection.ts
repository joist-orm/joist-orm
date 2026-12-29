import { getDbId } from "src/BaseEntity.ts";
import { oneToManyFindDataLoader } from "src/dataloaders/oneToManyFindDataLoader.ts";
import { type Entity } from "src/Entity.ts";
import { type IdOf, appendStack, hasVisibilityHook, sameEntityForField } from "src/EntityManager.ts";
import { type EntityMetadata, type LargeOneToManyField, getMetadataForField } from "src/EntityMetadata.ts";
import { getStoredField } from "src/fields.ts";
import { type ManyToOneReferenceImpl, ensureNotDeleted, getMetadata, toDbId } from "src/index.ts";
import { lazyField } from "src/newEntity.ts";
import { type LargeCollection } from "src/relations/LargeCollection.ts";
import type { RelationT, RelationU } from "src/relations/RelationSymbols.ts";
import { filterVisible } from "src/relations/relationVisibility.ts";
import { remove } from "src/utils.ts";

/** An alias for creating `OneToManyLargeCollection`s. */
export function hasLargeMany<T extends Entity, U extends Entity>(): LargeCollection<T, U> {
  return lazyField((entity: T, _fieldName, lo2m: LargeOneToManyField) => {
    const Relation = hasVisibilityHook(entity) ? PluginOneToManyLargeCollection : OneToManyLargeCollection;
    return new Relation<T, U>(entity, lo2m);
  });
}

export class OneToManyLargeCollection<T extends Entity, U extends Entity> implements LargeCollection<T, U> {
  declare [RelationT]: T;
  declare [RelationU]: U;

  readonly #entity: T;
  readonly #field: LargeOneToManyField;
  // Allocate these arrays on the first edit so unmodified collections don't retain empty arrays.
  #locallyAdded: U[] | undefined;
  #locallyRemoved: U[] | undefined;

  constructor(entity: T, field: LargeOneToManyField) {
    this.#entity = entity;
    this.#field = field;
  }

  get isLoaded(): boolean {
    return false;
  }

  async find(id: IdOf<U>): Promise<U | undefined> {
    ensureNotDeleted(this.entity, "pending");
    const otherId = toDbId(this.otherMeta, id);
    if (otherId === undefined) return undefined;
    // locallyAdded is never authoritative b/c we never become fully loaded (unlike OneToManyCollection),
    // so we can probe our local collection, but if we don't find anything, we still have to query
    const localAdd = this.#locallyAdded?.find((u) => getDbId(u) === otherId);
    if (localAdd) {
      return localAdd;
    }
    const localRemove = this.#locallyRemoved?.find((u) => getDbId(u) === otherId);
    if (localRemove) {
      return undefined;
    }
    const ownerId = getDbId(this.entity);
    if (ownerId === undefined) {
      return undefined;
    }
    return oneToManyFindDataLoader(this.entity.em, this)
      .load({ otherId, ownerId })
      .catch(function find(err) {
        throw appendStack(err, new Error());
      });
  }

  async includes(other: U): Promise<boolean> {
    return sameEntityForField(
      this.otherMeta.allFields[this.otherFieldName],
      getStoredField(other, this.otherFieldName),
      this.entity,
    );
  }

  add(other: U): void {
    if (this.#locallyRemoved) remove(this.#locallyRemoved, other);
    const added = (this.#locallyAdded ??= []);
    if (!added.includes(other)) {
      added.push(other);
    }
    // This will no-op and mark other dirty if necessary
    this._getOtherRelation(other).set(this.entity);
  }

  remove(other: U): void {
    if (this.#locallyAdded) remove(this.#locallyAdded, other);
    const removed = (this.#locallyRemoved ??= []);
    if (!removed.includes(other)) {
      removed.push(other);
    }
    // This will no-op and mark other dirty if necessary
    this._getOtherRelation(other).set(undefined);
  }

  get hasBeenSet(): boolean {
    return false;
  }

  get entity(): T {
    return this.#entity;
  }

  toString(): string {
    return `OneToManyLargeCollection(entity: ${this.entity}, fieldName: ${this.fieldName}, otherType: ${this.otherMeta.type}, otherFieldName: ${this.otherFieldName})`;
  }

  // Internal API

  get fieldName(): keyof T & string {
    return this.#field.fieldName as keyof T & string;
  }

  get otherFieldName(): keyof U & string {
    return this.#field.otherFieldName as keyof U & string;
  }

  get meta(): EntityMetadata {
    return getMetadataForField(getMetadata(this.entity), this.fieldName);
  }

  get otherMeta(): EntityMetadata<U> {
    return this.#field.otherMetadata();
  }

  get otherColumnName(): string {
    return this.#field.otherColumnName;
  }

  /** Returns the other relation that points back at us, i.e. we're `Author.image` and this is `Image.author_id`. */
  private _getOtherRelation(other: U): ManyToOneReferenceImpl<U, T, any> {
    return (other as U)[this.otherFieldName] as any;
  }
}

/** Applies visibility to member lookups without loading the collection. */
class PluginOneToManyLargeCollection<T extends Entity, U extends Entity> extends OneToManyLargeCollection<T, U> {
  override async find(id: IdOf<U>): Promise<U | undefined> {
    const value = await super.find(id);
    return this._filter(value ? [value] : [])[0];
  }

  override async includes(other: U): Promise<boolean> {
    return this._filter([other]).length > 0 && super.includes(other);
  }

  /** Projects lookup results without changing physical membership. */
  private _filter(values: readonly U[]): U[] {
    return filterVisible(this.entity, this.fieldName, values);
  }
}
