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

/**
 * The opts for one `ManyToManyLargeCollection` field on one entity type, i.e. `Book.tags`.
 *
 * That type's entities share one opts object; see `lazyField`.
 */
interface ManyToManyLargeCollectionOpts<T extends Entity, U extends Entity> {
  readonly joinTableName: string;
  // I.e. when entity = Book:
  // fieldName == tags, because it's our collection to tags
  // columnName = book_id, what we use as the `where book_id = us` to find our join table rows
  // otherFieldName = books, how tags points to us
  // otherColumnName = tag_id, how the other side finds its join table rows
  readonly fieldName: keyof T & string;
  readonly columnName: string;
  readonly otherMeta: EntityMetadata<U>;
  readonly otherFieldName: keyof U & string;
  readonly otherColumnName: string;
  readonly hasJoinTableId: boolean;
}

/** An alias for creating `ManyToManyLargeCollection`s. */
export function hasLargeManyToMany<T extends Entity, U extends Entity>(
  joinTableName: string,
  columnName: string,
  otherFieldName: keyof U & string,
  otherColumnName: string,
  hasJoinTableId: boolean,
): LargeCollection<T, U> {
  let opts: ManyToManyLargeCollectionOpts<T, U> | undefined;
  return lazyField((entity: T, fieldName) => {
    opts ??= {
      joinTableName,
      fieldName: fieldName as keyof T & string,
      columnName,
      otherMeta: resolveOtherMeta(entity, fieldName),
      otherFieldName,
      otherColumnName,
      hasJoinTableId,
    };
    const Relation = hasVisibilityHook(entity) ? PluginManyToManyLargeCollection : ManyToManyLargeCollection;
    return new Relation<T, U>(entity, opts);
  });
}

export class ManyToManyLargeCollection<T extends Entity, U extends Entity> implements LargeCollection<T, U> {
  declare [RelationT]: T;
  declare [RelationU]: U;

  readonly #entity: T;
  readonly #opts: ManyToManyLargeCollectionOpts<T, U>;
  // Allocate these arrays on the first edit so unmodified collections don't retain empty arrays.
  #locallyAdded: U[] | undefined;
  #locallyRemoved: U[] | undefined;

  constructor(entity: T, opts: ManyToManyLargeCollectionOpts<T, U>) {
    this.#entity = entity;
    this.#opts = opts;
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
    const localAdd = this.#locallyAdded?.includes(other);
    if (localAdd) {
      return true;
    }

    const localRemove = this.#locallyRemoved?.includes(other);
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
    if (this.#locallyRemoved) remove(this.#locallyRemoved, other);
    const added = (this.#locallyAdded ??= []);
    if (!added.includes(other)) {
      added.push(other);
    }
    (other[this.otherFieldName] as any as ManyToManyCollection<U, T>).add(this.entity, true);
  }

  remove(other: U, percolated = false): void {
    if (this.#locallyAdded) remove(this.#locallyAdded, other);
    const removed = (this.#locallyRemoved ??= []);
    if (!removed.includes(other)) {
      removed.push(other);
    }
    (other[this.otherFieldName] as any as ManyToManyCollection<U, T>).remove(this.entity, true);
  }

  get hasBeenSet(): boolean {
    return false;
  }

  get entity(): T {
    return this.#entity;
  }

  toString(): string {
    return `ManyToManyLargeCollection(entity: ${this.entity}, fieldName: ${this.fieldName}, otherType: ${this.otherMeta.type}, otherFieldName: ${this.otherFieldName})`;
  }

  // Internal API

  get joinTableName(): string {
    return this.#opts.joinTableName;
  }

  get fieldName(): keyof T & string {
    return this.#opts.fieldName;
  }

  get columnName(): string {
    return this.#opts.columnName;
  }

  get meta(): EntityMetadata {
    return getMetadataForField(getMetadata(this.entity), this.fieldName);
  }

  get otherMeta(): EntityMetadata<U> {
    return this.#opts.otherMeta;
  }

  get otherFieldName(): keyof U & string {
    return this.#opts.otherFieldName;
  }

  get otherColumnName(): string {
    return this.#opts.otherColumnName;
  }

  get hasJoinTableId(): boolean {
    return this.#opts.hasJoinTableId;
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
