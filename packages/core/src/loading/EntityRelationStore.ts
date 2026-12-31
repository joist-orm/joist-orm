import { getInstanceData } from "src/BaseEntity.ts";
import { type Entity } from "src/Entity.ts";
import { EMPTY_FROZEN, fail } from "src/utils.ts";

/** One entity's loaded relation targets (a 1-element array for `o2o`, or `EMPTY_FROZEN` when empty). */
export type LoadedRelationEntities = readonly Entity[];

/**
 * Stores per-entity relation results by `(rootTypeIndex, fieldName, indexInType)`.
 *
 * Instead of a per-entity `Map<Entity, Record<string, ...>>`, each entity type keeps one small
 * `Map<fieldName, Array<LoadedRelationEntities | undefined>>`. Inside each field's array, entries are indexed
 * by `InstanceData.indexInType` (0, 1, 2, ... per type), so batch loads pack entries contiguously and never
 * resize per-entity hash tables or shrink maps on `take`.
 *
 * I.e. for 1,000 loaded `Author`s (`indexInType` `0..999`), the `Author.books` array stores:
 * - Author `0` with `[b1, b2]`: `values[0] = [b1, b2]`.
 * - Author `1` with no books: `values[1] = EMPTY_FROZEN`.
 * - Author `2` with `books` unloaded: `values[2]` is `undefined`.
 */
export class EntityRelationStore {
  /**
   * Stores `[rootTypeIndex].get(fieldName)[indexInType]`, i.e. `[Author]["books"][0] = [b1, b2]`.
   *
   * Keys the inner `Map` by `fieldName` instead of a numeric field index because `Field` metadata has no shared
   * index across subtypes (which share one `rootTypeIndex`), and each type loads only a handful of relation fields.
   */
  readonly #byType: Array<Map<string, Array<LoadedRelationEntities | undefined>> | undefined> = [];

  /** Returns the stored children for `entity[fieldName]`, or `undefined` when not loaded. */
  get<U extends Entity = Entity>(entity: Entity, fieldName: string): readonly U[] | undefined {
    const data = getInstanceData(entity);
    const idx = data.indexInType;
    if (idx < 0) return undefined;
    const values = this.#byType[data.metadata.rootTypeIndex!]?.get(fieldName);
    return values !== undefined && idx < values.length ? (values[idx] as readonly U[] | undefined) : undefined;
  }

  /**
   * Returns the stored children for `entity[fieldName]`, or `undefined` when not loaded.
   * Clears the entry after reading unless `keep` is true.
   */
  take<U extends Entity = Entity>(entity: Entity, fieldName: string, keep: boolean): readonly U[] | undefined {
    const data = getInstanceData(entity);
    const idx = data.indexInType;
    if (idx < 0) return undefined;
    const values = this.#byType[data.metadata.rootTypeIndex!]?.get(fieldName);
    if (values === undefined || idx >= values.length) return undefined;
    const value = values[idx] as readonly U[] | undefined;
    if (value !== undefined && !keep) {
      values[idx] = undefined;
    }
    return value;
  }

  /** Stores `children` for `entity[fieldName]`. */
  set(entity: Entity, fieldName: string, children: LoadedRelationEntities): void {
    const data = getInstanceData(entity);
    const idx = data.indexInType;
    if (idx < 0) fail(`Cannot store relation ${fieldName} for unregistered entity ${entity}`);
    const values = this.#getOrCreateValues(data.metadata.rootTypeIndex!, fieldName);
    values[idx] = children.length === 0 ? EMPTY_FROZEN : children;
  }

  /** Removes all stored entries across every entity type. */
  clear(): void {
    this.#byType.length = 0;
  }

  #getOrCreateValues(rootTypeIndex: number, fieldName: string): Array<LoadedRelationEntities | undefined> {
    let byField = this.#byType[rootTypeIndex];
    if (byField === undefined) {
      byField = new Map();
      this.#byType[rootTypeIndex] = byField;
    }
    let values = byField.get(fieldName);
    if (values === undefined) {
      values = [];
      byField.set(fieldName, values);
    }
    return values;
  }
}
