import { manyToManyBatchLoader } from "src/batchloaders/manyToManyBatchLoader.ts";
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
  getInstanceData,
  getMetadata,
  getMetadataForField,
} from "src/index.ts";
import type { IsLoadedCachable } from "src/loading/IsLoadedCache.ts";
import { lazyField } from "src/newEntity.ts";
import { getPreloadedForLoad, isPreloaded } from "src/preloading/preloadedRelation.ts";
import { AbstractRelationImpl } from "src/relations/AbstractRelationImpl.ts";
import { RelationT, RelationU } from "src/relations/RelationSymbols.ts";
import { filterVisible } from "src/relations/relationVisibility.ts";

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
  return lazyField((entity: T, fieldName) => {
    const m2m = getMetadata(entity).allFields[fieldName] as ManyToManyField;
    const Relation = hasVisibilityHook(entity) ? PluginReactiveManyToManyOtherSide : ReactiveManyToManyOtherSideImpl;
    return new Relation<T, U>(entity, m2m);
  });
}

export class ReactiveManyToManyOtherSideImpl<T extends Entity, U extends Entity>
  extends AbstractRelationImpl<T, U[]>
  implements ReactiveManyToManyOtherSide<T, U>, ManyToManyLike, IsLoadedCachable
{
  #field: ManyToManyField;
  // Loading state
  #loaded: U[] | undefined;
  #isLoaded: boolean = false;
  #loadPromise: Promise<void> | undefined;
  #get: U[] | undefined;
  #getWithDeleted: U[] | undefined;

  constructor(entity: T, field: ManyToManyField) {
    super(entity);
    this.#field = field;
    (getInstanceData(entity).relations ??= {})[field.fieldName] = this;
  }

  async load(opts?: { withDeleted?: boolean; forceReload?: boolean }): Promise<readonly U[]> {
    ensureNotDeleted(this.entity, "pending");
    if (!this.#isLoaded || opts?.forceReload) {
      await (this.#loadPromise ??= manyToManyBatchLoader(this.entity.em, this)
        .load(`${this.columnName}=${this.entity.id}`)
        .then(() => this.preload())
        .finally(() => {
          this.#loadPromise = undefined;
        }));
    }
    return this.#doGet(opts?.withDeleted === true);
  }

  get isLoaded(): boolean {
    return this.#isLoaded;
  }

  resetIsLoaded(): void {
    this.#get = undefined;
    this.#getWithDeleted = undefined;
  }

  get get(): U[] {
    return this.#doGet(false);
  }

  get getWithDeleted(): U[] {
    return this.#doGet(true);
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
    this.#loaded = [];
    this.resetIsLoaded();
    this.#isLoaded = false;
  }

  get fieldName(): string {
    return this.#field.fieldName;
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

  get otherFieldName(): string {
    return this.#field.otherFieldName;
  }

  get hasBeenSet(): boolean {
    return false;
  }

  get isPreloaded(): boolean {
    // Only the controlling side derives membership; this inverse just reads its materialized rows.
    // Unlike ReactiveManyToMany, there is no derivation for populate's preload shortcut to skip.
    return isPreloaded(this);
  }

  preload(): void {
    const preloaded = getPreloadedForLoad<U>(this);
    if (preloaded) {
      this.#loaded = preloaded;
      this.#isLoaded = true;
      this.resetIsLoaded();
    }
  }

  import(
    other: ReactiveManyToManyOtherSideImpl<T, U>,
    _: unknown,
    mapEntities: (e: U[] | undefined) => U[] | undefined,
  ): void {
    this.#loaded = mapEntities(other.#loaded);
    this.#isLoaded = other.#isLoaded;
    // The next read registers this collection with the receiving entity manager.
    this.resetIsLoaded();
  }

  public toString(): string {
    return `ReactiveManyToManyOtherSide(entity: ${this.entity}, fieldName: ${this.fieldName}, otherMeta: ${this.otherMeta.type})`;
  }

  #doGet(withDeleted: boolean): U[] {
    ensureNotDeleted(this.entity, "pending");
    if (!this.#isLoaded) {
      throw new Error(`${this.entity}.${this.fieldName} has not been loaded yet`);
    }
    if (!this.#getWithDeleted) {
      this.#getWithDeleted = Object.freeze(this.#applyPendingChanges(this.#loaded ?? [])) as U[];
      getEmInternalApi(this.entity.em).isLoadedCache.addNaive(this);
    }
    if (withDeleted) return this.#getWithDeleted;
    return (this.#get ??= Object.freeze(
      this.#getWithDeleted.filter((e) => !e.isDeletedEntity && !isSoftDeleted(e)),
    ) as U[]);
  }

  /** Merge the loaded or imported members with edits from the controlling side. */
  #applyPendingChanges(baseEntities: U[]): U[] {
    const result = new Set(baseEntities);
    const jr = getEmInternalApi(this.entity.em).joinRows(this);
    // After flush, addedFor forgets the new association. Read all rows so the review still lists its author.
    for (const other of jr.getOthers(this.columnName, this.entity)) result.add(other as U);
    // The original snapshot can still contain authors that no longer list this review.
    const removed = jr.removedFor(this, this.entity);
    for (const other of removed) result.delete(other as U);
    return [...result];
  }

  [RelationT]: T = null!;
  [RelationU]: U = null!;
}

/** Projects the inverse of a derived collection without changing its canonical contents. */
class PluginReactiveManyToManyOtherSide<T extends Entity, U extends Entity> extends ReactiveManyToManyOtherSideImpl<
  T,
  U
> {
  override get get(): U[] {
    return this.filter(super.get);
  }

  override get getWithDeleted(): U[] {
    return this.filter(super.getWithDeleted);
  }

  override async load(opts?: { withDeleted?: boolean; forceReload?: boolean }): Promise<readonly U[]> {
    return this.filter(await super.load(opts));
  }

  /** Keeps inverse bookkeeping independent of caller visibility. */
  private filter(values: readonly U[]): U[] {
    return filterVisible(this.entity, this.fieldName, values);
  }
}

export function isReactiveManyToManyOtherSide(
  maybeCollection: any,
): maybeCollection is ReactiveManyToManyOtherSide<any, any> {
  return maybeCollection instanceof ReactiveManyToManyOtherSideImpl;
}
