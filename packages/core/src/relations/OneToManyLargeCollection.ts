import { getDbId } from "src/BaseEntity.ts";
import { oneToManyFindDataLoader } from "src/dataloaders/oneToManyFindDataLoader.ts";
import { type Entity } from "src/Entity.ts";
import { type IdOf, appendStack, getEmInternalApi, hasVisibilityHook, sameEntityForField } from "src/EntityManager.ts";
import { type EntityMetadata, type LargeOneToManyField, getMetadataForField } from "src/EntityMetadata.ts";
import { getStoredField } from "src/fields.ts";
import { type ManyToOneReferenceImpl, ensureNotDeleted, getMetadata, toDbId } from "src/index.ts";
import { lazyField } from "src/newEntity.ts";
import { AbstractPropertyImpl } from "src/relations/AbstractPropertyImpl.ts";
import { type LargeCollection } from "src/relations/LargeCollection.ts";
import type { RelationT, RelationU } from "src/relations/RelationSymbols.ts";
import { filterVisible } from "src/relations/relationVisibility.ts";

/** An alias for creating `OneToManyLargeCollection`s. */
export function hasLargeMany<T extends Entity, U extends Entity>(): LargeCollection<T, U> {
  return lazyField((entity: T, _fieldName, lo2m: LargeOneToManyField) => {
    const Relation = hasVisibilityHook(entity) ? PluginOneToManyLargeCollection : OneToManyLargeCollection;
    return new Relation<T, U>(entity, lo2m);
  });
}

export class OneToManyLargeCollection<T extends Entity, U extends Entity>
  extends AbstractPropertyImpl<T>
  implements LargeCollection<T, U>
{
  declare [RelationT]: T;
  declare [RelationU]: U;

  readonly #field: LargeOneToManyField;

  constructor(entity: T, field: LargeOneToManyField) {
    super(entity);
    this.#field = field;
  }

  get isLoaded(): boolean {
    return false;
  }

  async find(id: IdOf<U>): Promise<U | undefined> {
    ensureNotDeleted(this.entity, "pending");
    const otherId = toDbId(this.otherMeta, id);
    if (otherId === undefined) return undefined;
    // Check the identity map first so in-memory edits (adds, removes, or reparenting) answer in O(1) without querying.
    const loaded = getEmInternalApi(this.entity.em).getEntityByDbId<U>(this.otherMeta, otherId);
    if (loaded !== undefined) {
      return loaded instanceof this.otherMeta.cstr && this._isMember(loaded) ? loaded : undefined;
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
    return this._isMember(other);
  }

  add(other: U): void {
    // This will no-op and mark other dirty if necessary
    this._getOtherRelation(other).set(this.entity);
  }

  remove(other: U): void {
    // This will no-op and mark other dirty if necessary
    this._getOtherRelation(other).set(undefined);
  }

  get hasBeenSet(): boolean {
    return false;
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

  /** Returns whether `other`'s stored foreign key currently points at this collection's owner. */
  private _isMember(other: U): boolean {
    return sameEntityForField(
      this.otherMeta.allFields[this.otherFieldName],
      getStoredField(other, this.otherFieldName),
      this.entity,
    );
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
