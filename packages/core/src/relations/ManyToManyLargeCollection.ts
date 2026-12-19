import { manyToManyFindDataLoader } from "src/dataloaders/manyToManyFindDataLoader.ts";
import { type Entity } from "src/Entity.ts";
import { type IdOf, appendStack, getEmInternalApi, hasVisibilityHook } from "src/EntityManager.ts";
import { type EntityMetadata, getMetadataForField } from "src/EntityMetadata.ts";
import { type ManyToManyCollection, ensureNotDeleted, getMetadata, normalizeTaggedId, toTaggedId } from "src/index.ts";
import { lazyField, resolveOtherMeta } from "src/newEntity.ts";
import { type LargeCollection } from "src/relations/LargeCollection.ts";
import { RelationT, RelationU } from "src/relations/RelationSymbols.ts";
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
  // Even though a large collection can never be loaded, we do track local
  // mutations so that `find` can be accurate.
  private locallyAdded: U[] = [];
  private locallyRemoved: U[] = [];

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
    id = normalizeTaggedId(id) as IdOf<U>;

    // locallyAdded is never authorative b/c we never become fully loaded (unlike OneToManyCollection),
    // so we can probe our local collection, but if we don't find anything, we still have to query
    const localAdd = this.locallyAdded.find((u) => u.id === id);
    if (localAdd) {
      return localAdd;
    }

    const localRemove = this.locallyRemoved.find((u) => u.id === id);
    if (localRemove) {
      return undefined;
    }

    if (this.entity.isNewEntity) {
      return undefined;
    }

    // Make a cacheable tuple to look up this specific m2m row
    const key = `${this.columnName}=${this.entity.id},${this.otherColumnName}=${id}`;
    const includes = await manyToManyFindDataLoader(this.entity.em, this)
      .load(key)
      .catch(function find(err) {
        throw appendStack(err, new Error());
      });
    const taggedId = toTaggedId(this.otherMeta, id);
    return includes ? getEmInternalApi(this.entity.em).load(this.otherMeta.cstr, taggedId) : undefined;
  }

  async includes(other: U): Promise<boolean> {
    const localAdd = this.locallyAdded.includes(other);
    if (localAdd) {
      return true;
    }

    const localRemove = this.locallyRemoved.includes(other);
    if (localRemove) {
      return false;
    }

    if (this.entity.isNewEntity || other.isNewEntity) {
      return false;
    }

    // Make a cacheable tuple to look up this specific m2m row
    const key = `${this.columnName}=${this.entity.id},${this.otherColumnName}=${other.id}`;
    return manyToManyFindDataLoader(this.entity.em, this)
      .load(key)
      .catch(function includes(err) {
        throw appendStack(err, new Error());
      });
  }

  add(other: U, percolated = false): void {
    remove(this.locallyRemoved, other);
    if (!this.locallyAdded.includes(other)) {
      this.locallyAdded.push(other);
    }
    (other[this.otherFieldName] as any as ManyToManyCollection<U, T>).add(this.entity, true);
    // When the caller edits the large collection, the inverse collection skips JoinRows.
    // Reset the caches here because JoinRows normally resets them.
    if (!percolated) getEmInternalApi(this.entity.em).isLoadedCache.resetOnUntrackedChange();
  }

  remove(other: U, percolated = false): void {
    remove(this.locallyAdded, other);
    if (!this.locallyRemoved.includes(other)) {
      this.locallyRemoved.push(other);
    }
    (other[this.otherFieldName] as any as ManyToManyCollection<U, T>).remove(this.entity, true);
    if (!percolated) getEmInternalApi(this.entity.em).isLoadedCache.resetOnUntrackedChange();
  }

  get hasBeenSet() {
    return false;
  }

  public get meta(): EntityMetadata {
    return getMetadataForField(getMetadata(this.entity), this.fieldName);
  }

  public toString(): string {
    return `ManyToManyLargeCollection(entity: ${this.entity}, fieldName: ${this.fieldName}, otherType: ${this.otherMeta.type}, otherFieldName: ${this.otherFieldName})`;
  }

  isLoaded = false;

  [RelationT]: T = null!;
  [RelationU]: U = null!;
}

/** Intercepts explicit join edits and lookups, but not inverse percolation. */
class PluginManyToManyLargeCollection<T extends Entity, U extends Entity> extends ManyToManyLargeCollection<T, U> {
  override async find(id: IdOf<U>): Promise<U | undefined> {
    return filterVisible(this.entity, this.fieldName, await super.find(id));
  }

  override async includes(other: U): Promise<boolean> {
    return filterVisible(this.entity, this.fieldName, other) !== undefined && super.includes(other);
  }

  override add(other: U, percolated = false): void {
    if (!percolated) checkVisibleMutation(this.entity, this.fieldName, other);
    super.add(other, percolated);
  }

  override remove(other: U, percolated = false): void {
    if (!percolated) checkVisibleMutation(this.entity, this.fieldName, other);
    super.remove(other, percolated);
  }
}
