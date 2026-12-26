import { getDbId } from "src/BaseEntity.ts";
import { fastWhereFilterHash } from "src/dataloaders/fastWhereFilterHash.ts";
import { type Entity, isEntity } from "src/Entity.ts";
import {
  type EntityMetadata,
  type Field,
  type ManyToOneField,
  type PrimaryKeyField,
  getMetadata,
} from "src/EntityMetadata.ts";
import { normalizeFieldId } from "src/fields.ts";
import { type DbId, toDbId } from "src/keys.ts";
import { type ManyToOneReferenceImpl, type PolymorphicReference, isLoadedReference } from "src/relations/index.ts";
import { fail } from "src/utils.ts";

type FieldValue = any;
type EntityTag = string;
const emptySet = new Set<Entity>();

// The test reproducing a n^2 with n=500 went from 100ms to 50ms if indexed
export const indexThreshold = 500;

/**
 * IndexManager provides field-based indexing for entity queries to avoid O(n) linear scans of `em.entities`.
 *
 * Key features:
 * - Builds indexes on demand once the EM holds at least `indexThreshold` entities of a base type
 *   and its subtypes combined. I.e. 499 large publishers and one small publisher count as 500 publishers.
 * - Supports dual indexing for m2o/poly fields (by ID for saved, by instance for unsaved)
 * - Automatically maintains indexes when fields are updated via setField()
 */
export class IndexManager {
  readonly #indexes = new Map<EntityTag, FieldIndex[]>();

  /** @return if we should index entities of this type/count. */
  shouldIndexType(entityCount: number): boolean {
    return entityCount >= indexThreshold;
  }

  /** Visible for testing. */
  isIndexed(tagName: string): boolean {
    return this.#indexes.has(tagName);
  }

  /** Updates indexes when a field value changes. */
  maybeUpdateFieldIndex(entity: Entity, field: Field, oldValue: any, newValue: any): void {
    // Fast return for the common case, which is no indexing
    if (this.#indexes.size === 0) return;

    const fieldIndex = this.#indexes.get(getMetadata(entity).tagName)?.[field.readIndex!];
    if (!fieldIndex) return; // Field is not indexed

    fieldIndex.remove(oldValue, entity);
    fieldIndex.add(newValue, entity);
  }

  /**
   * Finds entities matching the given where clause using indexes.
   *
   * Returns the raw candidate set (possibly a live internal index set, so do not mutate it);
   * the caller applies its own subtype/deleted filtering while building the final array.
   */
  findMatching<T extends Entity>(meta: EntityMetadata<T>, entities: T[], where: any): ReadonlySet<T> {
    let fieldIndexes = this.#indexes.get(meta.tagName);
    if (!fieldIndexes) {
      fieldIndexes = [];
      this.#indexes.set(meta.tagName, fieldIndexes);
    }
    // Start with all entities of the 1st condition, then intersect (AND) each subsequent field in `where`
    let candidates: Set<Entity> | undefined;
    for (const [fieldName, value] of Object.entries(where)) {
      const field = meta.allFields[fieldName];
      // Only stored fields have index entries. If any condition has no candidates, the AND filter is empty.
      if (field?.readIndex === undefined) {
        candidates = emptySet;
        break;
      }
      // A CTI subtype's columns omit inherited fields. Use the field's serde so searches compare
      // inherited arrays by value, i.e. AdminUser.passwordHistory.
      const index = (fieldIndexes[field.readIndex] ??= new FieldIndex(
        field.serde?.columns[0]?.isArray ?? false,
        field.kind === "poly",
      ));
      if (index.indexedOffset !== entities.length) index.addNewEntities(entities, field);
      // filterEntities passes the caller's where clause directly to the index, bypassing entityMatches.
      // Normalize primaryKey and m2o values with the same rules as `entityMatches`, and poly IDs for legacy delimiters.
      const lookupValue =
        field.kind === "primaryKey" || field.kind === "m2o"
          ? toFilterDbKey(field, meta, value)
          : normalizeFieldId(field, value);
      const fieldCandidates = index.get(lookupValue);
      if (!candidates) {
        candidates = fieldCandidates ?? emptySet; // This is the 1st clause
      } else {
        candidates = fieldCandidates ? intersectSets(candidates, fieldCandidates) : emptySet;
      }
      // Early exit if no candidates remain
      if (candidates.size === 0) break;
    }
    if (candidates === undefined) {
      throw new Error(`Expected where clause with at least one condition`);
    }
    return candidates as unknown as ReadonlySet<T>;
  }
}

// Use the same field access pattern as entityMatches
function getFieldValue(entity: Entity, field: Field): any {
  const fn = field.fieldName as keyof Entity;
  switch (field.kind) {
    case "primaryKey":
      return getDbId(entity);
    case "enum":
    case "primitive":
      return (entity as any)[fn];
    case "m2o": {
      const relation = (entity as any)[fn] as ManyToOneReferenceImpl<Entity, any, any>;
      return relation.isLoaded ? relation.get : relation.idDbMaybe;
    }
    case "poly": {
      const relation = (entity as any)[fn] as PolymorphicReference<Entity, any, any>;
      if (isLoadedReference(relation)) {
        return relation.get;
      } else if (relation.isSet) {
        return relation.id;
      } else {
        return undefined;
      }
    }
    default:
      return undefined;
  }
}

/**
 * For a given field, like `firstName`, holds the reverse index of value `bob` -> entities `[a1, a2]`.
 *
 * This also handles indexes `Entity` values as both instances & IDs, to handle both:
 * - new/unpersisted entities not yet having IDs, and
 * - relations not having loaded their instances yet
 */
class FieldIndex {
  /** The next query resumes at this position in the EM's entity list. */
  indexedOffset = 0;
  readonly #valueToEntities = new Map<FieldValue, Set<Entity>>();
  // Keep serialized arrays separate so their keys cannot collide with scalar string values.
  readonly #arrayToEntities = new Map<string, Set<Entity>>();

  constructor(
    private readonly isArray: boolean,
    private readonly useTaggedId: boolean,
  ) {}

  /** Adds new entities to this field's index when a query first needs them. */
  addNewEntities(entities: Entity[], field: Field): void {
    for (let i = this.indexedOffset; i < entities.length; i++) {
      const entity = entities[i];
      // Deleted entities never match. After a flush, Joist throws if we read their relations.
      if (entity.isDeletedEntity) continue;
      // Skip subtypes that lack this field, or we'd index them under undefined.
      // I.e. the EM keeps all publishers in one list, but only small publishers have a city.
      const concrete = getMetadata(entity).fieldsByIndex![field.readIndex!];
      if (concrete) this.add(getFieldValue(entity, concrete), entity);
    }
    // Skipped entities still occupy positions in the list. Counting only indexed entities
    // would make the next query scan some of the same entities again.
    this.indexedOffset = entities.length;
  }

  /** @return entities that have `value` as their current value for this field. */
  get(value: any): Set<Entity> | undefined {
    if (isEntity(value)) {
      const idKey = this.#entityIdKey(value);
      if (idKey !== undefined) {
        // `FieldIndex` may index unloaded FKs under `value`'s ID and loaded FKs under `value` itself.
        // Check both maps and merge the results when both have entries.
        const matchId = this.#valueToEntities.get(idKey);
        const matchInstance = this.#valueToEntities.get(value);
        if (matchId && matchInstance) {
          return new Set([...matchId, ...matchInstance]);
        }
        return matchId ?? matchInstance;
      }
    }
    // Treat null and undefined as equivalent for unset relations
    if (value === null) value = undefined;
    const arrayKey = this.maybeArrayKey(value);
    if (arrayKey !== undefined) return this.#arrayToEntities.get(arrayKey);
    return this.#valueToEntities.get(value);
  }

  add(value: any, entity: Entity): void {
    // If this is an entity, store both the entity itself & its ID
    if (isEntity(value)) {
      const idKey = this.#entityIdKey(value);
      if (idKey !== undefined) this.doAdd(idKey, entity);
    }
    this.doAdd(value, entity);
  }

  remove(value: any, entity: Entity): void {
    if (isEntity(value)) {
      const idKey = this.#entityIdKey(value);
      if (idKey !== undefined) this.doRemove(idKey, entity);
    }
    this.doRemove(value, entity);
  }

  private doAdd(value: any, entity: Entity): void {
    const arrayKey = this.maybeArrayKey(value);
    const index = arrayKey === undefined ? this.#valueToEntities : this.#arrayToEntities;
    const key = arrayKey ?? value;
    const set = index.get(key) ?? new Set();
    if (set.size === 0) index.set(key, set);
    set.add(entity);
  }

  private doRemove(value: any, entity: Entity): void {
    const arrayKey = this.maybeArrayKey(value);
    const index = arrayKey === undefined ? this.#valueToEntities : this.#arrayToEntities;
    const key = arrayKey ?? value;
    const set = index.get(key);
    if (set) {
      set.delete(entity);
      if (set.size === 0) {
        index.delete(key);
      }
    }
  }

  /** Preserves array order and element types, including bigint values that JSON cannot encode. */
  private maybeArrayKey(value: unknown): string | undefined {
    return this.isArray && Array.isArray(value) ? fastWhereFilterHash(value) : undefined;
  }

  /** Returns `entity`'s tagged ID for polymorphic fields, or its `DbId` for `primaryKey` and `m2o` fields. */
  #entityIdKey(entity: Entity): string | number | undefined {
    return this.useTaggedId ? entity.idTaggedMaybe : getDbId(entity);
  }
}

function intersectSets<T>(set1: Set<T>, set2: Set<T>): Set<T> {
  const [smaller, larger] = set1.size <= set2.size ? [set1, set2] : [set2, set1];
  const result = new Set<T>();
  for (const item of smaller) {
    if (larger.has(item)) {
      result.add(item);
    }
  }
  return result;
}

/**
 * Converts a `primaryKey` or `m2o` filter value into an index key: `DbId`, `Entity`, or `undefined`.
 *
 * Keeps `Entity` values intact so unsaved entities without a `DbId` still match in memory.
 */
export function toFilterDbKey(
  field: PrimaryKeyField | ManyToOneField,
  entityMeta: EntityMetadata,
  value: unknown,
): DbId | Entity | undefined {
  if (value === undefined || value === null) return undefined;
  const meta = field.kind === "m2o" ? field.otherMetadata() : entityMeta;
  if (isEntity(value)) {
    // Match `entityMatches` behavior, where primary key filters accept IDs and cannot match on entities.
    if (field.kind === "primaryKey" || getMetadata(value).rootTypeIndex !== meta.rootTypeIndex) {
      fail(`Invalid ${field.fieldName} value ${value}, expected ${meta.type}`);
    }
    return value;
  }
  if (typeof value === "string" || typeof value === "number") return toDbId(meta, value);
  fail(`Invalid ${field.fieldName} value ${value}, expected ${meta.type}`);
}
