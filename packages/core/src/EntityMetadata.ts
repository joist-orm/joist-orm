import { getInstanceData } from "src/BaseEntity.ts";
import type { ConfigApi, Reactable, ReactiveRule } from "src/config.ts";
import { getMetadataForType } from "src/configure.ts";
import { type Entity, isEntity } from "src/Entity.ts";
import { type EntityManager, type MaybeAbstractEntityConstructor, type TimestampFields } from "src/EntityManager.ts";
import { type EnumMetadata } from "src/EnumMetadata.ts";
import type { InstanceData } from "src/InstanceData.ts";
import type { DeepNew } from "src/loading/loadHints.ts";
import type { SimpleRule } from "src/rules.ts";
import type { Column, ColumnDescriptors } from "src/serde/columns.ts";
import type { FieldSerde, PolymorphicKeySerde } from "src/serde/fieldSerde.ts";
import type { FieldTransitions } from "src/transitions.ts";

/** Returns the `EntityMetadata` for an entity or its constructor, and returns a metadata argument as-is. */
export function getMetadata<T extends Entity>(entity: T): EntityMetadata<T>;
export function getMetadata<T extends Entity>(type: MaybeAbstractEntityConstructor<T>): EntityMetadata<T>;
export function getMetadata<T extends Entity>(meta: EntityMetadata): EntityMetadata;
export function getMetadata<T extends Entity>(
  param: T | MaybeAbstractEntityConstructor<T> | EntityMetadata,
): EntityMetadata {
  if (!param) throw new Error(`Cannot getMetadata of ${param}`);
  if (typeof param === "function") return (param as any).metadata;
  // Ask for the `InstanceData` before testing `"cstr" in param`. An entity has no `cstr`, so V8
  // walks the entity's whole prototype chain before it answers `false`. That adds up, because every
  // relation's first access calls us.
  const instanceData = getInstanceData(param as Entity) as InstanceData | undefined;
  if (instanceData !== undefined) return instanceData.metadata;

  // Only an entity has an `InstanceData`, so any other valid `param` is already an `EntityMetadata`
  if (!("cstr" in param)) throw new Error(`Cannot getMetadata of ${param}`);
  return param;
}

/** Returns the metadata layer that declares `fieldName`, i.e. `Task.tags` for `TaskOld.tags`. */
export function getMetadataForField(meta: EntityMetadata, fieldName: string): EntityMetadata {
  if (!meta.allFields[fieldName]) throw new Error(`Field '${fieldName}' not found on ${meta.type}`);
  // I.e. `TaskOld.tags` is an STI-inherited `Task.tags` and should walk up, but `SmallPublisherGroup.publishers`
  // is a CTI-specialized `PublisherGroup.publishers` and should stay on `SmallPublisherGroup`.
  while (!(fieldName in meta.fields) && meta.allFields[fieldName]?.specialized !== true && meta.baseType) {
    meta = getMetadataForType(meta.baseType);
  }
  return meta;
}

/**
 * Runtime metadata about an entity.
 *
 * The `joist-codegen` step will generate this by reading the database schema at build/codegen
 * time, along with any customizations in `joist-config.json`.
 *
 * Note: This has no generic, like `T extends Entity`, because `Entity<IdType>` i.e. with
 * an unknown string/id type, causes issues when we want to generically mix `EntityMetadata`
 * of different types, that even liberally using `EntityMetadata<any>` did not avoid.
 */
export interface EntityMetadata<T extends Entity = any> {
  cstr: MaybeAbstractEntityConstructor<T>;
  type: string;
  /** How the domain entity's id is represented. */
  idType: "tagged-string" | "untagged-string" | "number";
  /** The database column type, i.e. used to do `::type` casts in Postgres. */
  idDbType: "bigint" | "int" | "uuid" | "text";
  tableName: string;
  /** Whether codegen verified this table is a supported SQL mutation target; does not gate reads. */
  supportsEmExecute?: boolean;
  /** If we're a subtype, our immediate base type's name, e.g. for `SmallPublisher` this would be `Publisher`. */
  baseType: string | undefined;
  inheritanceType?: "sti" | "cti" | undefined;
  /** Indicates the field to use to derive which subtype to instantiate; only set on the base meta. */
  stiDiscriminatorField?: string;
  /** The discriminator enum value for this subtype; only set on sub metas. */
  stiDiscriminatorValue?: number;
  /** Whether this type is abstract (cannot be instantiated directly). */
  ctiAbstract?: boolean;
  tagName: string;
  /** Zero-based array index for a root type and its subtypes. `configureMetadata` assigns it so `IdentityMap` indexes types in O(1). */
  rootTypeIndex?: number;
  /** Cache target ids to reset when an entity of this type is deleted (union of its relation trigger fields' `downstreamCacheTargetIds`). */
  deleteCacheTargetIds?: readonly number[];
  /** Cache target ids to reset when refresh/hydration overwrites a row (union of its stored trigger fields' `downstreamCacheTargetIds`). */
  overwriteCacheTargetIds?: readonly number[];
  fields: Record<string, Field>;
  /** Physical storage descriptors, without CTI base columns; STI metadata shares its base table. */
  columns: ColumnDescriptors;
  allFields: Record<string, Field & { aliasSuffix: string; specialized?: true }>;
  /** Usually polys are in `allFields`, but we pull the components out for comp-specific finds, like `parentBook`. */
  polyComponentFields?: Record<string, Field & { aliasSuffix: string }>;
  // Using `any` to avoid type errors between BaseType.metadata & SubType.metadata static fields
  config: ConfigApi<any, any>;
  /** The lazy lookup of transition config by field, including config from base types. */
  transitions?: ReadonlyMap<string, FieldTransitions>;
  /** Lazily caches `update` reactables for this type and its base types by flush phase (excludes `immutable` and `read-only`). */
  reactablesByPhase?: ReactablesByPhase;
  /** Lazily caches all reactables for this type and its base types by flush phase, including `immutable` and `read-only` ones. */
  reactablesByPhaseIncludingReadOnly?: ReactablesByPhase;
  /** The lazy list of reactive validation rules for this metadata and its subtypes. */
  reactiveRules?: ReactiveRule[];
  /** The lazy list of reactive *commit* rules (post-flush/pre-commit) for this metadata and its subtypes. */
  reactiveCommitRules?: ReactiveRule[];
  /** The lazy sync defaults by field name, where a subtype's default overrides its base type's. */
  syncDefaults?: Record<string, unknown>;
  /** The lazy list of non-reactive validation rules, prepared for this concrete type. */
  simpleRules?: SimpleRule[];
  /** The lazy list of non-reactive commit rules, prepared for this concrete type. */
  simpleCommitRules?: SimpleRule[];
  /** Lazily-cached: whether flushing an entity of this type could trigger any `addCommitRule` work. */
  hasCommitRules?: boolean;
  /** Lazily-cached: whether this type or its base types have any `config.beforeCommit` hooks. */
  hasBeforeCommitHooks?: boolean;
  /** The lazily-cached set of own `lazy` primitive field names, i.e. columns excluded from the default SELECT. */
  lazyFieldNames?: ReadonlySet<string>;
  /** The lazily-cached list of sync-derived (`hasReactiveField`-less) field names, recalced during flush. */
  syncDerivedFields?: string[];
  /** Lazily-cached: whether this entity has any `lazy` columns, i.e. so the default SELECT lists columns explicitly. */
  hasLazyColumns?: boolean;
  orderBy: string | undefined;
  /** Flat field names that can be used to find existing rows before creating. I.e. [["email"], ["author", "title"]]. */
  uniqueBy?: string[][];
  timestampFields: TimestampFields | undefined;
  // Ideally this would be the application-specific EntityManager (to avoid anys), but it doesn't really matter
  factory: (em: EntityManager<any, any, any>, opts?: any) => DeepNew<T>;
  /** The list of base types for this subtype, e.g. for Dog it'd be [Animal, Mammal]. */
  baseTypes: EntityMetadata[];
  /** The list of subtypes for this base type, e.g. for Animal it'd be `[Mammal, Dog]`. */
  subTypes: EntityMetadata[];
  /** Cached `[...baseTypes, this]` set up by `configureMetadata`, so hot paths avoid re-allocating it. */
  baseSelfMetas?: EntityMetadata[];
  /** Cached `[...baseTypes, this, ...subTypes]` set up by `configureMetadata`, so hot paths avoid re-allocating it. */
  baseSelfAndSubMetas?: EntityMetadata[];
  /** The lazy lookup of subtypes by type name, i.e. `Animal.metadata.subTypesByType.get("Dog")`. */
  subTypesByType?: ReadonlyMap<string, EntityMetadata>;
  /** The lazy lookup of STI subtypes by discriminator value, i.e. `Task.metadata.subTypesByStiValue.get(1)`. */
  subTypesByStiValue?: ReadonlyMap<unknown, EntityMetadata>;
  /** Codegen-assigned family-wide field ordinals, shared by metadata and generated first-read guards. */
  readonly fieldReadIndexes: Readonly<Record<string, number>>;
  /**
   * The entries of `allFields` by read index, so cold reads can skip a lookup by name.
   * `configureMetadata` leaves an entry undefined when only other types in the family have that field.
   */
  fieldsByIndex?: readonly (Field | undefined)[];
  /**
   * The `m2m`, `m2mEnum`, and `o2m` fields from `allFields`.
   * `configureMetadata` caches this list lazily so `changes.fields` avoids scanning every field.
   */
  collectionChangeFields?: readonly (ManyToManyField | ManyToManyEnumField | OneToManyField)[];
  /** Codegen-assigned number of first-read words to initialize on each entity in this inheritance family. */
  readonly fieldReadWordCount: number;
  /** The lazy STI discriminator column name, i.e. `Task.metadata.stiDiscriminatorColumnName`. */
  stiDiscriminatorColumnName?: string;
  /** If the schema is lacking deferred FKs, this is our insertion order. */
  nonDeferredFkOrder?: number;
}

/**
 * Properties that any kind of `Field` can have.
 *
 * Codegen sets `assertUnchanged`, and `configureMetadata` sets the rest on `meta.allFields` at boot.
 */
type BaseField = {
  /**
   * The index in `fieldReadIndexes`. Relations can reuse it instead of looking up the name.
   * `configureMetadata` sets it only on stored fields in `allFields`. The originals in `fields` lack it.
   */
  readIndex?: number;
  /**
   * The zero-based index of an `o2m`, `o2o`, or `m2m` field in `EntityRelationStore`.
   * `configureMetadata` assigns one index per field name across a base type and its subtypes, and leaves other fields `undefined`.
   */
  relationStoreIndex?: number;
  /** Instance-level work: at flush, ReactionsManager follows each path from the entity that changed. */
  downstream?: readonly Reactable[];
  /** Type-level trigger list: cache target ids for `CacheManager` to reset when this field changes (includes read-only deps). */
  downstreamCacheTargetIds?: readonly number[];
  /** Type-level trigger list: cache target ids to reset when this relation is force-reloaded or imported (includes the other side). */
  relationCacheTargetIds?: readonly number[];
  /**
   * The target id in `CacheManager` for this field's cache.
   *
   * `CacheTargets.install` sets it for `o2m`, `m2m`, and `m2mEnum` collections, and for reactive fields and
   * references. It stays `undefined` for fields without a cache to invalidate, i.e. `Author.firstName`.
   *
   * Subtypes share their base type's id. An `o2m` uses `ANY_WRITE_TARGET_ID` when Joist can't track its `orderBy`.
   */
  cacheTargetId?: number;
  /** When true, application reads mark this entity for read locking at flush. */
  assertUnchanged?: boolean;
};

export type Field =
  | PrimaryKeyField
  | PrimitiveField
  | EnumField
  | OneToManyField
  | LargeOneToManyField
  | ManyToOneField
  | ManyToManyField
  | ManyToManyEnumField
  | OneToOneField
  | PolymorphicField;

// Only the fields that have defined `serde` keys; should be a mapped type of Field
export type SerdeField = PrimaryKeyField | PrimitiveField | EnumField | ManyToOneField | PolymorphicField;

export type PrimaryKeyField = BaseField & {
  kind: "primaryKey";
  fieldName: string;
  fieldIdName: undefined;
  required: true;
  serde: FieldSerde;
  immutable: true;
};

export type PrimitiveField = BaseField & {
  kind: "primitive";
  fieldName: string;
  fieldIdName: undefined;
  required: boolean;
  derived: "orm" | "sync" | "async" | false;
  protected: boolean;
  type: string | Function;
  serde: FieldSerde;
  immutable: boolean;
  citext?: boolean;
  default?: "schema" | "config";
  sanitize?: boolean;
  /** When true, this column is excluded from the entity's default SELECT and lazy-loaded via a `LazyField`. */
  lazy?: boolean;
};

export type EnumField = BaseField & {
  kind: "enum";
  fieldName: string;
  fieldIdName: undefined;
  required: boolean;
  derived: "sync" | "async" | false;
  enumDetailType: EnumMetadata<any, { name: string }>;
  /** The enum object, i.e. `{ Draft: "DRAFT" }`. */
  enumType: Record<string, unknown>;
  serde: FieldSerde;
  immutable: boolean;
  default?: "schema" | "config";
};

export type OneToManyField = BaseField & {
  kind: "o2m";
  fieldName: string;
  fieldIdName: string;
  required: boolean;
  otherMetadata: () => EntityMetadata;
  otherFieldName: string;
  /** Useful when our other side is a poly, to find which component points back to us. */
  otherColumnName: string;
  serde: undefined;
  immutable: false;
  orderBy?: { field: string; direction: "ASC" | "DESC" };
  /** When `"include"`, this collection's `.get`/`.load` returns soft-deleted entities instead of hiding them. */
  softDeletes?: "include" | "exclude";
};

export type LargeOneToManyField = BaseField & {
  kind: "lo2m";
  fieldName: string;
  fieldIdName: string;
  required: boolean;
  otherMetadata: () => EntityMetadata;
  otherFieldName: string;
  /** Useful when our other side is a poly, to find which component points back to us. */
  otherColumnName: string;
  serde: undefined;
  immutable: false;
};

export type ManyToOneField = BaseField & {
  kind: "m2o";
  fieldName: string;
  fieldIdName: string;
  required: boolean;
  otherMetadata: () => EntityMetadata;
  otherFieldName: string;
  serde: FieldSerde;
  immutable: boolean;
  derived: "async" | false;
  default?: "schema" | "config";
};

export type ManyToManyField = BaseField & {
  kind: "m2m";
  fieldName: string;
  fieldIdName: string;
  required: boolean;
  derived: "async" | "otherSide" | false;
  otherMetadata: () => EntityMetadata;
  otherFieldName: string;
  serde: undefined;
  immutable: false;
  joinTableName: string;
  columnNames: [string, string];
  /** Whether the join table has a surrogate `id` PK; if false the FK pair is the composite PK. */
  hasJoinTableId: boolean;
  /** When `"include"`, this collection's `.get`/`.load` returns soft-deleted entities instead of hiding them. */
  softDeletes?: "include" | "exclude";
  /**
   * The target id in `CacheManager` for `ReactiveManyToMany`'s frozen `.get` and `.getWithDeleted` views.
   *
   * `ReactiveManyToManyImpl` tracks this id separately from `cacheTargetId` so hard- or soft-deleting
   * (or restoring) a member refreshes views without recalculating. It stays `undefined` unless `derived === "async"`.
   */
  viewCacheTargetId?: number;
};

/**
 * A many-to-many between an entity and an enum "table", e.g. `Publisher.logoColors` backed by a
 * `publisher_logo_colors` join table joining `publishers` to the `color` enum table.
 *
 * To the user this looks like an array of enum codes (`Color[]`), but unlike an enum-array column it
 * is lazy (needs a load hint) because it lives in its own join table.
 */
export type ManyToManyEnumField = BaseField & {
  kind: "m2mEnum";
  fieldName: string;
  fieldIdName: undefined;
  required: false;
  derived: false;
  /** The enum's metadata, used to map enum codes <-> their numeric ids. */
  enumDetailType: EnumMetadata<any, any, number>;
  serde: undefined;
  immutable: false;
  joinTableName: string;
  /** `[entityColumn, enumColumn]`, e.g. `["publisher_id", "color_id"]`. */
  columnNames: [string, string];
  /** Whether the join table has a surrogate `id` PK; if false the FK pair is the composite PK. */
  hasJoinTableId: boolean;
};

/** One of the two flush-phase keys on `ReactablesByPhase` (`reactables` before SQL flushes, `reactiveQueries` after). */
export type ReactablePhase = "reactables" | "reactiveQueries";

/** Groups an entity's reactables by when `ReactionsManager` runs them during a flush. */
export interface ReactablesByPhase {
  /** All reactables in their original order; reaction logging iterates this list. */
  readonly all: readonly Reactable[];
  /** `populate` and `reaction` reactables. `ReactionsManager` runs these before SQL flushes. */
  readonly reactables: readonly Reactable[];
  /** `query` reactables. `ReactionsManager` runs these after SQL flushes. */
  readonly reactiveQueries: readonly Reactable[];
}

export type OneToOneField = BaseField & {
  kind: "o2o";
  fieldName: string;
  fieldIdName: string;
  required: boolean;
  otherMetadata: () => EntityMetadata;
  otherFieldName: string;
  /** Useful when our other side is a poly, to find which component points back to us. */
  otherColumnName: string;
  serde: undefined;
  immutable: false;
};

export type PolymorphicField = BaseField & {
  kind: "poly";
  fieldName: string; // eg `parent`
  fieldIdName: string; // `parentId`
  required: boolean;
  components: PolymorphicFieldComponent[];
  serde: PolymorphicKeySerde;
  immutable: boolean;
};

export type PolymorphicFieldComponent = {
  otherMetadata: () => EntityMetadata;
  otherFieldName: string; // eg `comment` or `comments`
  columnName: string; // eg `parent_book_id` or `parent_book_review_id`
  column: Column;
};

export function isOneToManyField(ormField: Field): ormField is OneToManyField {
  return ormField.kind === "o2m";
}

export function isManyToOneField(ormField: Field): ormField is ManyToOneField {
  return ormField.kind === "m2o";
}

export function isManyToManyField(ormField: Field): ormField is ManyToManyField {
  return ormField.kind === "m2m";
}

export function isManyToManyEnumField(ormField: Field): ormField is ManyToManyEnumField {
  return ormField.kind === "m2mEnum";
}

export function isOneToOneField(ormField: Field): ormField is OneToOneField {
  return ormField.kind === "o2o";
}

export function isPolymorphicField(ormField: Field): ormField is PolymorphicField {
  return ormField.kind === "poly";
}

export function isReferenceField(ormField: Field): ormField is ManyToOneField | OneToOneField | PolymorphicField {
  return ormField.kind === "m2o" || ormField.kind === "o2o" || ormField.kind === "poly";
}

export function isCollectionField(ormField: Field): ormField is OneToManyField | ManyToManyField {
  return ormField.kind === "o2m" || ormField.kind === "m2m";
}

export function getBaseAndSelfMetas(meta: EntityMetadata): EntityMetadata[];
export function getBaseAndSelfMetas(entity: Entity): EntityMetadata[];
export function getBaseAndSelfMetas(param: Entity | EntityMetadata): EntityMetadata[] {
  return isEntity(param)
    ? getBaseSelfAndSubMetas(getMetadata(param))
    : (param.baseSelfMetas ?? [...param.baseTypes, param]);
}

export function getBaseSelfAndSubMetas(meta: EntityMetadata): EntityMetadata[] {
  return meta.baseSelfAndSubMetas ?? [...meta.baseTypes, meta, ...meta.subTypes];
}

export function getSubMetas(meta: EntityMetadata): EntityMetadata[] {
  // We should do recursion at some point
  return meta.subTypes;
}

export function getBaseMeta(meta: EntityMetadata): EntityMetadata {
  if (!meta.baseType) {
    return meta;
  } else {
    return meta.baseTypes[0];
  }
}
