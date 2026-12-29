import { manyToManyBatchLoader } from "src/batchloaders/manyToManyBatchLoader.ts";
import { requireCacheTargetId } from "src/CacheTargets.ts";
import { hasVisibilityHook } from "src/EntityManager.ts";
import { isSoftDeleted } from "src/fields.ts";
import type { ManyToManyLike } from "src/flush/JoinRows.ts";
import {
  type Entity,
  type EntityMetadata,
  type ManyToManyField,
  type ReadOnlyCollection,
  ensureNotDeleted,
  getEmInternalApi,
  getMetadata,
  getMetadataForField,
} from "src/index.ts";
import { lazyField } from "src/newEntity.ts";
import { getPreloadedForLoad, isPreloaded } from "src/preloading/preloadedRelation.ts";
import { AbstractRelationImpl } from "src/relations/AbstractRelationImpl.ts";
import type { RelationT, RelationU } from "src/relations/RelationSymbols.ts";
import { VisibleMembersCache } from "src/relations/relationVisibility.ts";

/**
 * A read-only collection representing the "other side" of a ReactiveManyToMany.
 *
 * I.e. when `Author.bestReviews` is a `ReactiveManyToMany` (controlling side), `BookReview.bestReviewAuthors`
 * the `ReactiveManyToManyOtherSide` (read-only view).
 */
export interface ReactiveManyToManyOtherSide<T extends Entity, U extends Entity> extends ReadOnlyCollection<T, U> {}

/** Creates a ReactiveManyToManyOtherSide, the read-only other side of a ReactiveManyToMany. */
export function hasReactiveManyToManyOtherSide<T extends Entity, U extends Entity>(): ReactiveManyToManyOtherSide<
  T,
  U
> {
  return lazyField((entity: T, _fieldName, m2m: ManyToManyField) => {
    const Relation = hasVisibilityHook(entity) ? PluginReactiveManyToManyOtherSide : ReactiveManyToManyOtherSideImpl;
    return new Relation<T, U>(entity, m2m);
  });
}

export class ReactiveManyToManyOtherSideImpl<T extends Entity, U extends Entity>
  extends AbstractRelationImpl<T, U[]>
  implements ReactiveManyToManyOtherSide<T, U>, ManyToManyLike
{
  declare [RelationT]: T;
  declare [RelationU]: U;

  readonly #field: ManyToManyField;
  // Loading state
  #isLoaded: boolean = false;
  #loadPromise: Promise<void> | undefined;
  #get: U[] | undefined;
  #getWithDeleted: U[] | undefined;
  // Matches CacheManager's version when we cached `#get` and `#getWithDeleted` (-1 before the first sync).
  #cacheVersion = -1;

  constructor(entity: T, field: ManyToManyField) {
    super(entity);
    this.#field = field;
  }

  async load(opts?: { withDeleted?: boolean; forceReload?: boolean }): Promise<readonly U[]> {
    ensureNotDeleted(this.entity, "pending");
    if (!this.#isLoaded || opts?.forceReload) {
      await (this.#loadPromise ??= manyToManyBatchLoader(this.entity.em, this)
        .load({ columnName: this.columnName, entity: this.entity })
        .then(() => this.preload())
        .finally(() => {
          this.#loadPromise = undefined;
        }));
    }
    return this._doGet(opts?.withDeleted === true);
  }

  get isLoaded(): boolean {
    return this.#isLoaded;
  }

  get get(): U[] {
    return this._doGet(false);
  }

  get getWithDeleted(): U[] {
    return this._doGet(true);
  }

  get hasBeenSet(): boolean {
    return false;
  }

  toString(): string {
    return `ReactiveManyToManyOtherSide(entity: ${this.entity}, fieldName: ${this.fieldName}, otherMeta: ${this.otherMeta.type})`;
  }

  // Internal API

  get isPreloaded(): boolean {
    // Only the controlling side derives membership; this inverse just reads its materialized rows.
    // Unlike ReactiveManyToMany, there is no derivation for populate's preload shortcut to skip.
    return isPreloaded(this);
  }

  preload(): void {
    if (getPreloadedForLoad(this)) {
      this.#isLoaded = true;
      getEmInternalApi(this.entity.em).cacheManager.onAnyLoad();
    }
  }

  import(other: ReactiveManyToManyOtherSideImpl<T, U>, mapEntity: (entity: Entity) => Entity): void {
    if (!other.#isLoaded) return;
    // Import the join rows directly because the caller's visibility rules can hide members from `.get`.
    getEmInternalApi(this.entity.em).joinRows(this).importRows(this, other, mapEntity);
    this.#isLoaded = true;
  }

  set(): void {
    throw new Error(`ReactiveManyToManyOtherSide ${this.entity}.${this.fieldName} cannot be set`);
  }

  setFromOpts(_others: U[]): void {
    throw new Error(`ReactiveManyToManyOtherSide ${this.entity}.${this.fieldName} cannot be set via opts`);
  }

  maybeCascadeDelete(): void {
    // Don't cascade - the controlling side handles this
  }

  async cleanupOnEntityDeleted(): Promise<void> {
    this._resetCache();
    this.#isLoaded = false;
  }

  get field(): ManyToManyField {
    return this.#field;
  }

  get fieldName(): string {
    return this.#field.fieldName;
  }

  get otherFieldName(): string {
    return this.#field.otherFieldName;
  }

  // Properties for JoinRows/ManyToManyCollection compatibility
  get meta(): EntityMetadata {
    return getMetadataForField(getMetadata(this.entity), this.fieldName);
  }

  get otherMeta(): EntityMetadata {
    return this.#field.otherMetadata();
  }

  get joinTableName(): string {
    return this.#field.joinTableName;
  }

  get columnName(): string {
    return this.#field.columnNames[0];
  }

  get otherColumnName(): string {
    return this.#field.columnNames[1];
  }

  get hasJoinTableId(): boolean {
    return this.#field.hasJoinTableId;
  }

  private _doGet(withDeleted: boolean): U[] {
    ensureNotDeleted(this.entity, "pending");
    if (!this.#isLoaded) {
      throw new Error(`${this.entity}.${this.fieldName} has not been loaded yet`);
    }
    this._maybeResetCache();
    if (!this.#getWithDeleted) {
      // The controlling side updates JoinRows as reviews qualify or drop out, even before flush.
      const members = getEmInternalApi(this.entity.em).joinRows(this).getOthers(this.columnName, this.entity);
      this.#getWithDeleted = Object.freeze(members) as U[];
    }
    if (withDeleted) return this.#getWithDeleted;
    return (this.#get ??= Object.freeze(
      this.#getWithDeleted.filter((e) => !e.isDeletedEntity && !isSoftDeleted(e)),
    ) as U[]);
  }

  /** Clears both cached views when `CacheManager` advances past `#cacheVersion`. */
  private _maybeResetCache(): void {
    const targetId = requireCacheTargetId(this.#field, this.fieldName);
    const version = getEmInternalApi(this.entity.em).cacheManager.versionOf(targetId);
    if (this.#cacheVersion !== version) {
      this._resetCache();
      this.#cacheVersion = version;
    }
  }

  private _resetCache(): void {
    this.#get = undefined;
    this.#getWithDeleted = undefined;
  }
}

/** Projects the inverse of a derived collection without changing its canonical contents. */
class PluginReactiveManyToManyOtherSide<T extends Entity, U extends Entity> extends ReactiveManyToManyOtherSideImpl<
  T,
  U
> {
  readonly #visible = new VisibleMembersCache<U>(this);

  override async load(opts?: { withDeleted?: boolean; forceReload?: boolean }): Promise<readonly U[]> {
    return this.#visible.read(await super.load(opts), opts?.withDeleted);
  }

  override get get(): U[] {
    return this.#visible.read(super.get, false);
  }

  override get getWithDeleted(): U[] {
    return this.#visible.read(super.getWithDeleted, true);
  }
}

export function isReactiveManyToManyOtherSide(
  maybeCollection: any,
): maybeCollection is ReactiveManyToManyOtherSide<any, any> {
  return maybeCollection instanceof ReactiveManyToManyOtherSideImpl;
}
