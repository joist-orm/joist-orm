import { getDbId } from "src/BaseEntity.ts";
import { manyToManyFindDataLoader } from "src/dataloaders/manyToManyFindDataLoader.ts";
import { type Entity } from "src/Entity.ts";
import { type IdOf, appendStack, getEmInternalApi, hasVisibilityHook } from "src/EntityManager.ts";
import { type EntityMetadata, getMetadataForField } from "src/EntityMetadata.ts";
import { type ManyToManyCollection, ensureNotDeleted, getMetadata, toDbId } from "src/index.ts";
import { lazyField, resolveOtherMeta } from "src/newEntity.ts";
import { type LargeCollection } from "src/relations/LargeCollection.ts";
import type { RelationT, RelationU } from "src/relations/RelationSymbols.ts";
import { checkVisibleMutation, filterVisible } from "src/relations/relationVisibility.ts";
import { remove } from "src/utils.ts";

/** An alias for creating `ManyToManyLargeCollection`s. */
export function hasLargeManyToMany<T extends Entity, U extends Entity>(
  joinTableName: string,
  columnName: string,
  otherFieldName: keyof U & string,
  otherColumnName: string,
  hasJoinTableId: boolean,
): LargeCollection<T, U> {
  let otherMeta: EntityMetadata<U>;
  return lazyField((entity: T, fieldName) => {
    otherMeta ??= resolveOtherMeta(entity, fieldName);
    const Relation = hasVisibilityHook(entity) ? PluginManyToManyLargeCollection : ManyToManyLargeCollection;
    return new Relation<T, U>(
      joinTableName,
      entity,
      fieldName as keyof T & string,
      columnName,
      otherMeta,
      otherFieldName,
      otherColumnName,
      hasJoinTableId,
    );
  });
}

export class ManyToManyLargeCollection<T extends Entity, U extends Entity> implements LargeCollection<T, U> {
  declare [RelationT]: T;
  declare [RelationU]: U;

  // Even though a large collection can never be loaded, we do track local
  // mutations so that `find` can be accurate.
  #locallyAdded: U[] = [];
  #locallyRemoved: U[] = [];
  isLoaded = false;

  constructor(
    public joinTableName: string,
    // I.e. when entity = Book:
    // fieldName == tags, because it's our collection to tags
    // columnName = book_id, what we use as the `where book_id = us` to find our join table rows
    // otherFieldName = books, how tags points to us
    // otherColumnName = tag_id, how the other side finds its join table rows
    public entity: T,
    public fieldName: keyof T & string,
    public columnName: string,
    public otherMeta: EntityMetadata,
    public otherFieldName: keyof U & string,
    public otherColumnName: string,
    public hasJoinTableId: boolean = true,
  ) {}

  async find(id: IdOf<U>): Promise<U | undefined> {
    ensureNotDeleted(this.entity, "pending");
    const otherId = toDbId(this.otherMeta, id);
    if (otherId === undefined) return undefined;

    // locallyAdded is never authoritative b/c we never become fully loaded (unlike OneToManyCollection),
    // so we can probe our local collection, but if we don't find anything, we still have to query
    const localAdd = this.#locallyAdded.find((u) => getDbId(u) === otherId);
    if (localAdd) {
      return localAdd;
    }

    const localRemove = this.#locallyRemoved.find((u) => getDbId(u) === otherId);
    if (localRemove) {
      return undefined;
    }

    const ownerId = getDbId(this.entity);
    if (ownerId === undefined) {
      return undefined;
    }

    const includes = await manyToManyFindDataLoader(this.entity.em, this)
      .load({ column1: this.columnName, id1: ownerId, column2: this.otherColumnName, id2: otherId })
      .catch(function find(err) {
        throw appendStack(err, new Error());
      });
    return includes
      ? (getEmInternalApi(this.entity.em).loadByDbId(this.otherMeta.cstr, otherId) as Promise<U>)
      : undefined;
  }

  async includes(other: U): Promise<boolean> {
    const localAdd = this.#locallyAdded.includes(other);
    if (localAdd) {
      return true;
    }

    const localRemove = this.#locallyRemoved.includes(other);
    if (localRemove) {
      return false;
    }

    const ownerId = getDbId(this.entity);
    const otherId = getDbId(other);
    if (ownerId === undefined || otherId === undefined) {
      return false;
    }

    return manyToManyFindDataLoader(this.entity.em, this)
      .load({ column1: this.columnName, id1: ownerId, column2: this.otherColumnName, id2: otherId })
      .catch(function includes(err) {
        throw appendStack(err, new Error());
      });
  }

  add(other: U, percolated = false): void {
    remove(this.#locallyRemoved, other);
    if (!this.#locallyAdded.includes(other)) {
      this.#locallyAdded.push(other);
    }
    (other[this.otherFieldName] as any as ManyToManyCollection<U, T>).add(this.entity, true);
  }

  remove(other: U, percolated = false): void {
    remove(this.#locallyAdded, other);
    if (!this.#locallyRemoved.includes(other)) {
      this.#locallyRemoved.push(other);
    }
    (other[this.otherFieldName] as any as ManyToManyCollection<U, T>).remove(this.entity, true);
  }

  get hasBeenSet(): boolean {
    return false;
  }

  toString(): string {
    return `ManyToManyLargeCollection(entity: ${this.entity}, fieldName: ${this.fieldName}, otherType: ${this.otherMeta.type}, otherFieldName: ${this.otherFieldName})`;
  }

  // Internal API

  get meta(): EntityMetadata {
    return getMetadataForField(getMetadata(this.entity), this.fieldName);
  }
}

/** Intercepts explicit join edits and lookups, but not inverse percolation. */
class PluginManyToManyLargeCollection<T extends Entity, U extends Entity> extends ManyToManyLargeCollection<T, U> {
  override async find(id: IdOf<U>): Promise<U | undefined> {
    const value = await super.find(id);
    return this._filter(value ? [value] : [])[0];
  }

  override async includes(other: U): Promise<boolean> {
    return this._filter([other]).length > 0 && super.includes(other);
  }

  override add(other: U, percolated = false): void {
    if (!percolated) checkVisibleMutation(this.entity, this.fieldName, other);
    super.add(other, percolated);
  }

  override remove(other: U, percolated = false): void {
    if (!percolated) checkVisibleMutation(this.entity, this.fieldName, other);
    super.remove(other, percolated);
  }

  /** Projects lookup results without changing physical membership. */
  private _filter(values: readonly U[]): U[] {
    return filterVisible(this.entity, this.fieldName, values);
  }
}
