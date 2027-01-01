import { getInstanceData } from "src/BaseEntity.ts";
import { type Entity } from "src/Entity.ts";
import { type IdOf } from "src/EntityManager.ts";
import { getField, isChangeableField } from "src/fields.ts";
import type { JoinColumnValue, JoinRows } from "src/flush/JoinRows.ts";
import {
  type DbId,
  type ManyToManyCollection,
  type ManyToManyEnumField,
  type ManyToManyField,
  type ManyToOneField,
  type OneToManyCollection,
  type OneToManyField,
  type PolymorphicField,
  type RelationsOf,
  assertNever,
  dbIdToIdOf,
  getEmInternalApi,
  getMetadata,
  isEntity,
  isId,
  keyToTaggedId,
} from "src/index.ts";
import { stateOf } from "src/InstanceData.ts";
import { type EnumCollectionImpl } from "src/relations/EnumCollection.ts";
import { notLoadedValue } from "src/relations/LazyField.ts";
import { type FieldsOf } from "src/typeMap.ts";
import { EMPTY_FROZEN } from "src/utils.ts";

/** Exposes a field's changed/original value in each entity's `this.changes` property. */
export interface FieldStatus<T> {
  /** True if the field has been changed on either create or update. */
  hasChanged: boolean;
  /** True only if the field has been updated i.e. not on the initial create. */
  hasUpdated: boolean;
  /** The original value, will be `undefined` if the entity new. */
  originalValue?: T;
}

/**
 * Provides a base class for field/primitive & m2o status impls.
 *
 * We use a separate base class so that the primitive & m2o subtypes can have their own
 * `kind: ...` consts, that if the m2o just subtyped the primitive directly, wouldn't be
 * allowed.
 */
abstract class BaseFieldStatusImpl<T> {
  entity: Entity;
  fieldName: string;

  constructor(entity: Entity, fieldName: string) {
    this.entity = entity;
    this.fieldName = fieldName;
  }

  get originalValue(): T | undefined {
    return getOriginalFieldValue(this.entity, this.fieldName) as T | undefined;
  }

  get hasChanged(): boolean {
    const { originalData, data } = getInstanceData(this.entity);
    // Use `__orm.data[p] !== undefined` instead of `p in entity.__orm.data` because if a new (or cloned) entity
    // sets-then-unsets a value, it will return to `undefined` but still be present in `__orm.data`.
    return this.entity.isNewEntity ? data[this.fieldName] !== undefined : this.fieldName in originalData;
  }

  get hasUpdated(): boolean {
    return hasFieldUpdated(this.entity, this.fieldName);
  }
}

/** Field status for primitive, enum, & primary key columns. */
export interface PrimitiveFieldStatus<T> extends FieldStatus<T> {
  kind: "field";
}

/** Implements the primitive field status, by extend base & just adding our `kind` const. */
class PrimitiveFieldStatusImpl<T> extends BaseFieldStatusImpl<T> implements PrimitiveFieldStatus<T> {
  kind = "field" as const;

  override get originalValue(): T | undefined {
    const value = super.originalValue;
    // Joist stores primary keys as `DbId`s, so convert `value` back to the entity's public ID type.
    if (this.fieldName === "id" && value !== undefined) {
      return dbIdToIdOf(getMetadata(this.entity), value as DbId) as T;
    }
    return value;
  }
}

/** Implements the m2o field status, by extend base, & adding `originalEntity`. */
class ManyToOneFieldStatusImpl<T extends Entity>
  extends BaseFieldStatusImpl<IdOf<T>>
  implements ManyToOneFieldStatus<T>
{
  kind = "m2o" as const;

  /**
   * Returns our original entity's `id`.
   *
   * We can know `originalValue` has an `id` available (i.e. is not new), b/c original values defacto
   * came from the database.
   *
   * We also return the id so that `entity.changes.m2oField.originalValue` has a consistent API,
   * regardless of whether the `entity.m2oField` itself is loaded or unloaded.
   */
  get originalValue() {
    const originalValue = super.originalValue;
    if (originalValue === undefined) return undefined;
    if (isEntity(originalValue)) return originalValue.id as IdOf<T>;
    const field = getMetadata(this.entity).allFields[this.fieldName] as ManyToOneField | PolymorphicField;
    // Poly fields store tagged IDs directly; m2o fields store raw `DbId`s.
    if (field.kind === "poly") return originalValue;
    return dbIdToIdOf(field.otherMetadata(), originalValue as DbId) as IdOf<T>;
  }

  /** Returns the original entity instance, which may not be loaded into memory yet, or undefined. */
  get originalEntity(): Promise<T | undefined> {
    const raw = super.originalValue;
    if (raw === undefined) return Promise.resolve(undefined);
    if (isEntity(raw)) return Promise.resolve(raw as unknown as T);
    const field = getMetadata(this.entity).allFields[this.fieldName] as ManyToOneField | PolymorphicField;
    if (field.kind === "poly") {
      return isId(raw) ? (this.entity.em.load(raw) as Promise<T>) : Promise.resolve(undefined);
    }
    const otherMeta = field.otherMetadata();
    // Always tag so untagged `text` PKs containing `:` (e.g. `other:review-1`) round-trip through `em.load`.
    return this.entity.em.load(otherMeta.cstr, keyToTaggedId(otherMeta, raw as DbId)!) as Promise<T>;
  }
}

/** Provides a m2o/reference field's changed/original value in the entity's `this.changes` property. */
export interface ManyToOneFieldStatus<T extends Entity> extends FieldStatus<IdOf<T>> {
  kind: "m2o";
  /** The original entity, will be `undefined` if the entity new or the m2o was `null`. */
  originalEntity: Promise<T | undefined>;
}

/** Provides a m2m relation's added/removed/changed/original values. */
export interface ManyToManyFieldStatus<U extends Entity> {
  kind: "m2m";
  added: U[];
  removed: U[];
  changed: U[];
  hasChanged: boolean;
  hasUpdated: boolean;
  originalEntities: Promise<readonly U[]>;
}

class ManyToManyFieldStatusImpl<T extends Entity, U extends Entity> implements ManyToManyFieldStatus<U> {
  readonly kind = "m2m";
  readonly #entity: T;
  readonly #field: ManyToManyField;

  constructor(entity: T, field: ManyToManyField) {
    this.#entity = entity;
    this.#field = field;
  }

  // Similar to the o2m.added/removed methods, these don't have to be async because currently
  // any m2m mutation requires having both entities in-memory anyway, i.e. we can't do id-only/unloaded
  // mutation of m2m relations.
  get added(): U[] {
    const added = this._added;
    return added.length > 1 ? (added as U[]).sort(entityCompare) : (added as U[]);
  }

  get removed(): U[] {
    const removed = this._removed;
    return removed.length > 1 ? (removed as U[]).sort(entityCompare) : (removed as U[]);
  }

  get changed(): U[] {
    const added = this._added;
    const removed = this._removed;
    if (added.length === 0 && removed.length === 0) return EMPTY_FROZEN as unknown as U[];
    return [...added, ...removed].sort(entityCompare);
  }

  get hasChanged(): boolean {
    return hasManyToManyChanges(this.#entity, this.#field);
  }

  get hasUpdated(): boolean {
    return hasFieldUpdated(this.#entity, this.#field.fieldName);
  }

  get originalEntities(): Promise<readonly U[]> {
    return this._m2m.load().then((list) => {
      const set = new Set(this.added);
      const copy = list.filter((e) => !set.has(e));
      copy.push(...this.removed);
      return copy.sort(entityCompare);
    });
  }

  private get _m2m(): ManyToManyCollection<T, any> {
    return this.#entity[this.#field.fieldName as keyof T] as ManyToManyCollection<T, any>;
  }

  private get _added(): readonly U[] {
    return (getJoinRows(this.#entity, this.#field)?.addedFor(this._m2m, this.#entity) as readonly U[]) ?? EMPTY_FROZEN;
  }

  private get _removed(): readonly U[] {
    return (
      (getJoinRows(this.#entity, this.#field)?.removedFor(this._m2m, this.#entity) as readonly U[]) ?? EMPTY_FROZEN
    );
  }
}

/** Provides an enum m2m's added/removed/changed/original codes (e.g. `Publisher.logoColors`). */
export interface EnumCollectionFieldStatus<E> {
  kind: "m2mEnum";
  added: E[];
  removed: E[];
  changed: E[];
  hasChanged: boolean;
  hasUpdated: boolean;
  originalValues: Promise<readonly E[]>;
}

class EnumCollectionFieldStatusImpl<T extends Entity, E> implements EnumCollectionFieldStatus<E> {
  readonly kind = "m2mEnum";
  readonly #entity: T;
  readonly #field: ManyToManyEnumField;

  constructor(entity: T, field: ManyToManyEnumField) {
    this.#entity = entity;
    this.#field = field;
  }

  get added(): E[] {
    return this._toCodes(
      getJoinRows(this.#entity, this.#field)?.addedFor(this._collection, this.#entity) ?? EMPTY_FROZEN,
    );
  }

  get removed(): E[] {
    return this._toCodes(
      getJoinRows(this.#entity, this.#field)?.removedFor(this._collection, this.#entity) ?? EMPTY_FROZEN,
    );
  }

  get changed(): E[] {
    const added = this.added;
    const removed = this.removed;
    if (added.length === 0 && removed.length === 0) return EMPTY_FROZEN as unknown as E[];
    return [...added, ...removed];
  }

  get hasChanged(): boolean {
    return hasManyToManyChanges(this.#entity, this.#field);
  }

  get hasUpdated(): boolean {
    return hasFieldUpdated(this.#entity, this.#field.fieldName);
  }

  get originalValues(): Promise<readonly E[]> {
    // `load()` ensures the persisted (db) rows are in memory, then diff out our pending changes.
    return this._collection.load().then((codes) => {
      const added = new Set(this.added);
      const enumDetail = this.#field.enumDetailType;
      return [...codes.filter((c) => !added.has(c)), ...this.removed].sort(
        (a, b) => enumDetail.getByCode(a).id - enumDetail.getByCode(b).id,
      );
    });
  }

  private get _collection(): EnumCollectionImpl<T, E> {
    return this.#entity[this.#field.fieldName as keyof T] as EnumCollectionImpl<T, E>;
  }

  /** Maps the join rows' enum ids to codes, sorted by enum id for a stable order. */
  private _toCodes(ids: readonly JoinColumnValue[]): E[] {
    if (ids.length === 0) return EMPTY_FROZEN as unknown as E[];
    const enumDetail = this.#field.enumDetailType;
    return ([...ids] as number[]).sort((a, b) => a - b).map((id) => enumDetail.findById(id)!.code as E);
  }
}

export interface OneToManyFieldStatus<U extends Entity> {
  kind: "o2m";
  added: U[];
  removed: U[];
  changed: U[];
  hasChanged: boolean;
  hasUpdated: boolean;
  originalEntities: Promise<readonly U[]>;
}

/** Provides access to an o2m relation's added/removed/changed entities. */
class OneToManyFieldStatusImpl<T extends Entity, U extends Entity> implements OneToManyFieldStatus<U> {
  readonly kind = "o2m";
  readonly #entity: T;
  readonly #field: OneToManyField;

  constructor(entity: T, field: OneToManyField) {
    this.#entity = entity;
    this.#field = field;
  }

  // This doesn't have to be a promise, b/c even if o2m is unloaded, to mutate
  // the o2m (calling `add(other)` or `remove(other)` or `other.otherField = me`), all
  // require having the "other entity" in memory.
  get added(): U[] {
    const added = this._added;
    return added.length > 1 ? (added as U[]).sort(entityCompare) : (added as U[]);
  }

  get removed(): U[] {
    const removed = this._removed;
    return removed.length > 1 ? (removed as U[]).sort(entityCompare) : (removed as U[]);
  }

  get changed(): U[] {
    const added = this._added;
    const removed = this._removed;
    if (added.length === 0 && removed.length === 0) return EMPTY_FROZEN as unknown as U[];
    return [...added, ...removed].sort(entityCompare);
  }

  get hasChanged(): boolean {
    return hasOneToManyChanges(this.#entity, this.#field);
  }

  get hasUpdated(): boolean {
    return hasFieldUpdated(this.#entity, this.#field.fieldName);
  }

  get originalEntities(): Promise<readonly U[]> {
    const o2m = this.#entity[this.#field.fieldName as keyof T] as OneToManyCollection<T, U>;
    return o2m.load().then((list) => {
      const set = new Set(this._added);
      const copy = list.filter((e) => !set.has(e));
      copy.push(...this._removed);
      return copy.sort(entityCompare);
    });
  }

  // This doesn't have to be a promise, b/c even if o2m is unloaded, to mutate
  // the o2m (calling `add(other)` or `remove(other)` or `other.otherField = me`), all
  // require having the "other entity" in memory.
  private get _added(): readonly U[] {
    const o2m = maybeGetOneToMany<T, U>(this.#entity, this.#field);
    if (o2m) return o2m.added();
    const adds = getPendingOneToManyEdits(this.#entity, this.#field)?.adds;
    return adds && adds.length > 0 ? ([...adds] as U[]) : EMPTY_FROZEN;
  }

  private get _removed(): readonly U[] {
    const o2m = maybeGetOneToMany<T, U>(this.#entity, this.#field);
    if (o2m) return o2m.removed();
    const removes = getPendingOneToManyEdits(this.#entity, this.#field)?.removes;
    return removes && removes.length > 0 ? ([...removes] as U[]) : EMPTY_FROZEN;
  }
}

/**
 * Creates the `this.changes.firstName` changes API for a given entity `T`.
 *
 * We use `FieldsOf` because that already excludes collection, and then also
 * convert reference fields to `ManyToOneFieldStatus` to be the id type
 * because the reference may not be loaded.
 *
 * @typeParam K The fields of the entity, or potentially the union of the entity and its subtypes,
 *    i.e. `Publisher.changes` is typed as `Changes<Publisher, keyof Publisher | keyof SmallPub | keyof LargePub>`
 * @typeParam R An optional list of restrictions, i.e for `Reacted` for to provide `changes` to its subset of fields.
 */
export type Changes<T extends Entity, K = keyof (FieldsOf<T> & RelationsOf<T>), R = K> = {
  /** Array of changed field names. */
  fields: NonNullable<K>[];
  /** Array of changed field names w/o o2m & m2m relations (which can be expensive). */
  fieldsWithoutRelations: NonNullable<K>[];
} & {
  // The o2o branch is `never`: the FK lives on the other entity, so changes never track o2o fields.
  // (The exclusion must stay in the value position: a conditional in the `[P in ...]` clause defers on
  // a generic `T` and collapses `keyof Changes<T>` at inference time, i.e. in `cannotBeUpdated` calls.)
  [P in keyof FieldsOf<T> & R]: FieldsOf<T>[P] extends { kind: "m2m"; type: infer U extends Entity }
    ? ManyToManyFieldStatus<U>
    : FieldsOf<T>[P] extends { kind: "m2mEnum"; type: infer E }
      ? EnumCollectionFieldStatus<E>
      : FieldsOf<T>[P] extends { kind: "o2m"; type: infer U extends Entity }
        ? OneToManyFieldStatus<U>
        : FieldsOf<T>[P] extends { kind: "o2o" }
          ? never
          : FieldsOf<T>[P] extends { type: (infer U) | undefined }
            ? U extends Entity
              ? ManyToOneFieldStatus<U>
              : PrimitiveFieldStatus<U>
            : never;
};

// type A1 = never extends string ? 1 : 2;
// type A2 = Book extends Entity | undefined ? 1 : 2;
// type A2a = string extends Entity | string | undefined ? 1 : 2;
// type A3 = Book | undefined extends Entity ? 1 : 2;
// type A4 = Book | undefined | null extends (infer E extends Entity) | undefined | null ? E : 2;

/**
 * A strongly-typed Entity with its changes field.
 *
 * Ideally this would live on `Entity` directly, but results in circular type issues.
 */
export interface EntityChanges<T extends Entity> {
  changes: Changes<T>;
}

const changesProxyHandler: ProxyHandler<Entity> = {
  get(
    entity,
    p: PropertyKey & string,
  ):
    | FieldStatus<any>
    | ManyToOneFieldStatus<any>
    | ManyToManyFieldStatus<any>
    | EnumCollectionFieldStatus<any>
    | OneToManyFieldStatus<any>
    | string[] {
    if (p === "fields") {
      return getChangedFieldNames(entity, true);
    } else if (p === "fieldsWithoutRelations") {
      return getChangedFieldNames(entity, false);
    } else if (typeof p === "symbol") {
      throw new Error(`Unsupported call to ${String(p)}`);
    }
    const field = getMetadata(entity).allFields[p];
    if (field?.kind === "m2m") {
      return new ManyToManyFieldStatusImpl(entity, field);
    } else if (field?.kind === "m2mEnum") {
      return new EnumCollectionFieldStatusImpl(entity, field);
    } else if (field?.kind === "o2m") {
      return new OneToManyFieldStatusImpl(entity, field);
    } else if (!isChangeableField(entity, p as any) || !field) {
      throw new Error(`Invalid changes field ${p}`);
    } else if (field.kind === "m2o" || field.kind === "poly") {
      return new ManyToOneFieldStatusImpl(entity, p);
    } else if (field.kind === "enum" || field.kind === "primitive" || field.kind === "primaryKey") {
      return new PrimitiveFieldStatusImpl(entity, p);
    } else if (field.kind === "lo2m" || field.kind === "o2o") {
      throw new Error(`changes are not supported for ${field.kind} ${p}`);
    } else {
      return assertNever(field);
    }
  },
};

export function newChangesProxy<T extends Entity>(entity: T): Changes<T> {
  return new Proxy(entity, changesProxyHandler) as any;
}

/** Returns the raw pre-edit value of `fieldName` on `entity`, or `undefined` for an unloaded lazy column. */
export function getOriginalFieldValue(entity: Entity, fieldName: string): unknown {
  const { originalData } = getInstanceData(entity);
  // If `fieldName` is in originalData, always respect that, even if it's undefined.
  const value = fieldName in originalData ? originalData[fieldName] : getField(entity, fieldName as any);
  // An unloaded lazy column's original value is unknown.
  return value === notLoadedValue ? undefined : value;
}

/**
 * Checks `entity.changes[fieldName].hasUpdated` without allocating a `Proxy` or status object.
 *
 * Returns `false` for new entities.
 */
export function hasFieldUpdated(entity: Entity, fieldName: string): boolean {
  const field = getMetadata(entity).allFields[fieldName];
  if (field?.kind === "m2m" || field?.kind === "m2mEnum") {
    return !entity.isNewEntity && hasManyToManyChanges(entity, field);
  } else if (field?.kind === "o2m") {
    return !entity.isNewEntity && hasOneToManyChanges(entity, field);
  } else if (!field?.serde) {
    throw new Error(`Invalid changes field ${fieldName}`);
  }
  return !entity.isNewEntity && fieldName in getInstanceData(entity).originalData;
}

/** Returns the names of changed fields on `entity`, including collection fields when `includeRelations` is true. */
function getChangedFieldNames(entity: Entity, includeRelations: boolean): string[] {
  let fieldsChanged: string[];
  if (entity.isNewEntity) {
    // Cloning can leave unset keys in `data` as `undefined`, so skip them.
    fieldsChanged = [];
    const data = getInstanceData(entity).data;
    for (const key in data) {
      if (data[key] !== undefined) fieldsChanged.push(key);
    }
  } else {
    fieldsChanged = Object.keys(getInstanceData(entity).originalData);
  }

  // Calling `hasChanged` on these can be expensive, and we call this in a loop during em.flush
  if (includeRelations) {
    const collectionFields = getMetadata(entity).collectionChangeFields!;
    for (let i = 0; i < collectionFields.length; i++) {
      const field = collectionFields[i];
      if (field.kind === "o2m" ? hasOneToManyChanges(entity, field) : hasManyToManyChanges(entity, field)) {
        fieldsChanged.push(field.fieldName);
      }
    }
  }

  return fieldsChanged;
}

const entityCompare: (a: Entity, b: Entity) => number = (a, b) => {
  return a.toString().localeCompare(b.toString());
};

/** Returns the `JoinRows` for `field`'s join table, or `undefined` if this EM has not created one yet. */
function getJoinRows(entity: Entity, field: ManyToManyField | ManyToManyEnumField): JoinRows | undefined {
  return getEmInternalApi(entity.em).getJoinRows(field.joinTableName);
}

/** Returns whether `entity` has any added or removed join rows for `field`. */
function hasManyToManyChanges(entity: Entity, field: ManyToManyField | ManyToManyEnumField): boolean {
  return getJoinRows(entity, field)?.hasChangesFor(field.columnNames[0], entity) ?? false;
}

/** Returns the instantiated one-to-many collection for `field` without triggering `lazyField`. */
function maybeGetOneToMany<T extends Entity, U extends Entity>(
  entity: T,
  field: OneToManyField,
): OneToManyCollection<T, U> | undefined {
  return stateOf(entity).__relations?.[field.fieldName] as OneToManyCollection<T, U> | undefined;
}

/** Returns any pending percolated edits recorded before `entity[field.fieldName]` was instantiated. */
function getPendingOneToManyEdits(entity: Entity, field: OneToManyField) {
  if (entity.isNewEntity) return undefined;
  return getEmInternalApi(entity.em).pendingPercolate.get(entity, field.fieldName);
}

/** Returns whether `entity` has any unflushed additions or removals on the one-to-many `field`. */
function hasOneToManyChanges(entity: Entity, field: OneToManyField): boolean {
  // Check `__relations` directly so reading `hasChanged` or `changes.fields` does not trigger
  // `lazyField` and allocate a `OneToManyCollection` for every untouched relation. Once the
  // collection exists, its constructor has already taken any `pendingPercolate` entry.
  const o2m = maybeGetOneToMany(entity, field);
  if (o2m) return o2m.hasChanges;
  const pending = getPendingOneToManyEdits(entity, field);
  return pending !== undefined && (pending.adds.length > 0 || pending.removes.length > 0);
}
