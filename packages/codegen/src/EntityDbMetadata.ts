import { camelCase, pascalCase, snakeCase } from "change-case";
import { groupBy } from "joist-utils";
import pluralize from "pluralize";
import { type Code, Import, code, imp } from "ts-poet";

import {
  type Config,
  fieldTypeConfig,
  getTimestampConfig,
  isFieldHasDefault,
  isFieldIgnored,
  isGetterField,
  isLargeCollection,
  isLazyField,
  isProtected,
  isReactiveField,
  isReactiveManyToMany,
  isReactiveReference,
  serdeConfig,
  softDeletesConfig,
  superstructConfig,
  zodSchemaConfig,
} from "./config.ts";
import { type EnumMetadata, type EnumRow, type PgEnumMetadata } from "./loadMetadata.ts";
import {
  type Action,
  type Column,
  EnumType,
  type Index,
  type JSONData,
  type M2MRelation,
  M2ORelation,
  type O2MRelation,
  type Table,
} from "./pgMetadata.ts";
import { Zod } from "./symbols.ts";
import {
  fail,
  isEnumTable,
  isJoinTable,
  isSubClassTable,
  joinTableHasId,
  mapSimpleDbTypeToTypescriptType,
  parseOrder,
  tableToEntityName,
} from "./utils.ts";

const { plural, singular } = pluralize;

/** All the entities + enums in our database. */
export interface DbMetadata {
  entities: EntityDbMetadata[];
  /** Type name i.e. `Author` to metadata. */
  entitiesByName: Record<string, EntityDbMetadata>;
  enums: EnumMetadata;
  pgEnums: PgEnumMetadata;
  joinTables: string[];
  /** Other non-joist tables in the schema. */
  otherTables: string[];
  totalTables: number;
}

/** Codegen-time metadata about a given domain entity. */
export type Entity = {
  name: string;
  /** The _type_ symbol pointing to the entity itself. */
  type: Import;
  /** The symbol pointing to the entity itself. */
  typeSymbol: Import;
  /** The symbol pointing to the entity itself, directly rather than via entities.ts */
  typeForMetadataFile: Import;
  /** The name of the entity's runtime metadata const. */
  metaName: string;
  /** The symbol pointing to the entity's runtime metadata const. */
  metaType: Import;
  /** The symbol pointing to the entity's EntityId type. */
  idType: Import;
  /** The symbol pointing to the entity's Order type. */
  orderType: Import;
  /** The symbol pointing to the entity's config const. */
  configConst: Import;
  optsType: Import;
  // The names of the entity's codegen'd types, i.e. `AuthorId`, that `resolveNameConflicts` rewrites
  // to `Author_Id` when they would collide with another entity/enum name. The `Import`s above
  // (`idType`/`orderType`/`optsType`) are rebuilt to match when that happens.
  /** i.e. `AuthorId` (or `Author_Id` on conflict). */
  idName: string;
  /** i.e. `AuthorFields`. */
  fieldsName: string;
  /** i.e. `AuthorOpts`. */
  optsName: string;
  /** i.e. `AuthorIdsOpts`. */
  idsOptsName: string;
  /** i.e. `AuthorFilter`. */
  filterName: string;
  /** i.e. `AuthorGraphQLFilter`. */
  graphqlFilterName: string;
  /** i.e. `AuthorOrder`. */
  orderName: string;
  /** i.e. `AuthorFactoryExtras`. */
  factoryExtrasName: string;
  /** i.e. `AuthorScope`. */
  scopeName: string;
  /** i.e. `AuthorScopes`. */
  scopesName: string;
};

export type DatabaseColumnType =
  | "boolean"
  | "int"
  | "uuid"
  | "numeric"
  | "smallint"
  | "integer"
  | "bigint"
  | "decimal"
  | "real"
  | "smallserial"
  | "serial"
  | "bigserial"
  | "double precision"
  | "text"
  | "citext"
  | "character varying"
  | "varchar"
  | "time without time zone"
  | "timestamp with time zone"
  | "timestamp without time zone"
  | "date"
  | "jsonb"
  | "bytea"
  | "tsvector"
  | "tstzrange"
  | "vector";

/**
 * A logical entity field.
 *
 * I.e. it may be a physical db column, or multiple physical db columns, or a "virtual" field like
 * the one-to-many collection side of a many-to-one foreign key. */
interface Field {
  fieldName: string;
  ignore?: boolean;
}

export type PrimitiveTypescriptType =
  | "boolean"
  | "string"
  | "number"
  | "number[]"
  | "Object"
  | "bigint"
  | "Uint8Array"
  | Code;

export type PrimitiveField = Field & {
  kind: "primitive";
  columnName: string;
  /** Physical table owner, unchanged by domain inheritance specialization. */
  columnOwner: Entity;
  columnType: DatabaseColumnType;
  columnDefault: number | boolean | string | null;
  columnGenerated: boolean;
  /** Database nullability, unchanged by domain inheritance specialization. */
  columnNotNull: boolean;
  // The fieldType might be code for jsonb columns or primitive array columns, i.e. string[]
  fieldType: PrimitiveTypescriptType | Import;
  rawFieldType: PrimitiveTypescriptType;
  notNull: boolean;
  derived: "orm" | "sync" | "async" | false;
  protected: boolean;
  unique: boolean;
  superstruct: Import | undefined;
  zodSchema: Import | undefined;
  customSerde: Import | undefined;
  isArray: boolean;
  hasConfigDefault: boolean;
  lazy?: boolean;
};

export type EnumField = Field & {
  kind: "enum";
  columnName: string;
  /** Physical table owner, unchanged by domain inheritance specialization. */
  columnOwner: Entity;
  columnType: DatabaseColumnType;
  columnDefault: number | boolean | string | null;
  columnGenerated: boolean;
  columnNotNull: boolean;
  derived: "sync" | "async" | false;
  enumName: string;
  enumType: Import;
  enumDetailType: Import;
  enumDetailsType: Import;
  enumRows: EnumRow[];
  notNull: boolean;
  isArray: boolean;
  hasConfigDefault: boolean;
  /** Whether the entity file calls `config.setTransitions`, `addTransitionRule`, or `addTransitionReaction` on this field, set by `scanEntityFiles`. */
  hasTransitions: boolean;
};

export type PgEnumField = Field & {
  kind: "pg-enum";
  columnName: string;
  /** Physical table owner, unchanged by domain inheritance specialization. */
  columnOwner: Entity;
  columnDefault: number | boolean | string | null;
  columnGenerated: boolean;
  columnNotNull: boolean;
  /** I.e. `favorite_shape`. */
  dbType: string;
  /** I.e. `FavoriteShape`. */
  enumName: string;
  enumType: Import;
  enumValues: string[];
  notNull: boolean;
  hasConfigDefault: boolean;
};

/** I.e. a `Book.author` reference pointing to an `Author`. */
export type ManyToOneField = Field & {
  kind: "m2o";
  columnName: string;
  /** Physical table owner, unchanged by domain inheritance specialization. */
  columnOwner: Entity;
  columnDefault?: number | boolean | string | null;
  columnGenerated: boolean;
  columnNotNull: boolean;
  dbType: string;
  otherFieldName: string;
  otherEntity: Entity;
  notNull: boolean;
  isDeferredAndDeferrable: boolean;
  constraintName: string;
  derived: "async" | false;
  hasConfigDefault: boolean;
  onDelete: Action;
};

/** I.e. a `Author.books` collection. */
export type OneToManyField = Field & {
  kind: "o2m";
  singularName: string;
  otherEntity: Entity;
  otherFieldName: string;
  otherColumnName: string;
  otherColumnNotNull: boolean;
  isLargeCollection: boolean;
  orderBy: { field: string; direction: "ASC" | "DESC" } | undefined;
  softDeletes: "include" | "exclude" | undefined;
};

/** I.e. a `Author.image` reference when `image.author_id` is unique. */
export type OneToOneField = Field & {
  kind: "o2o";
  otherEntity: Entity;
  otherFieldName: string;
  otherColumnName: string;
  otherColumnNotNull: boolean;
};

export type ManyToManyField = Field & {
  kind: "m2m";
  joinTableName: string;
  singularName: string;
  columnName: string;
  otherEntity: Entity;
  otherFieldName: string;
  otherColumnName: string;
  isLargeCollection: boolean;
  isDeferredAndDeferrable: boolean;
  derived: "async" | "otherSide" | false;
  softDeletes: "include" | "exclude" | undefined;
  /** Whether the join table has a surrogate `id` PK; if false the FK pair is the composite PK. */
  hasJoinTableId: boolean;
};

/** I.e. a `Publisher.logoColors` m2m to the `color` enum table, backed by `publisher_logo_colors`. */
export type ManyToManyEnumField = Field & {
  kind: "m2mEnum";
  joinTableName: string;
  /** The entity's FK column, e.g. `publisher_id`. */
  columnName: string;
  /** The enum's FK column, e.g. `logo_color_id`. */
  otherColumnName: string;
  enumName: string;
  enumType: Import;
  enumDetailType: Import;
  enumDetailsType: Import;
  enumRows: EnumRow[];
  /** Whether the join table has a surrogate `id` PK; if false the FK pair is the composite PK. */
  hasJoinTableId: boolean;
};

/** I.e. a `Comment.parent` reference that groups `comments.parent_book_id` and `comments.parent_book_review_id`. */
export type PolymorphicField = Field & {
  kind: "poly";
  fieldType: string; // The name of the type union, eg `CommentParent`
  notNull: boolean;
  hasConfigDefault: boolean;
  components: PolymorphicFieldComponent[];
};

/** A column such as `parent_book_id` or `parent_book_review_id`. */
export type PolymorphicFieldComponent = {
  columnName: string;
  /** Physical table owner, unchanged by domain inheritance specialization. */
  columnOwner: Entity;
  otherFieldName: string; // eg `comment` or `comments`
  otherEntity: Entity;
  isDeferredAndDeferrable: boolean;
  constraintName: string;
  notNull: false; // Added to structurally match ManyToOneField
};

export type FieldNameOverrides = {
  fieldName?: string;
  otherFieldName?: string;
};

/** Adapts PostgreSQL catalog metadata into our specific ORM types. */
export class EntityDbMetadata {
  entity: Entity;
  primaryKey: PrimitiveField;
  primitives: PrimitiveField[];
  enums: EnumField[];
  pgEnums: PgEnumField[];
  manyToOnes: ManyToOneField[];
  oneToManys: OneToManyField[];
  largeOneToManys: OneToManyField[];
  oneToOnes: OneToOneField[];
  manyToManys: ManyToManyField[];
  largeManyToManys: ManyToManyField[];
  manyToManyEnums: ManyToManyEnumField[];
  polymorphics: PolymorphicField[];
  tableName: string;
  tagName: string;
  createdAt: PrimitiveField | undefined;
  updatedAt: PrimitiveField | undefined;
  deletedAt: PrimitiveField | undefined;
  baseClassName: string | undefined;
  baseType: EntityDbMetadata | undefined;
  subTypes: EntityDbMetadata[] = [];
  inheritanceType: "sti" | "cti" | undefined;
  /** This will only be set on the base meta. */
  stiDiscriminatorField?: string;
  /** This will only be set on the sub metas. */
  stiDiscriminatorValue?: number;
  abstract: boolean;
  nonDeferredFkOrder: number = -1;
  uniqueConstraints?: string[][];
  /** Gates mutation targets, not reads; false when required columns or array storage have no supported mutation mapping. */
  supportsEmExecute?: boolean;
  /** Original table fields, captured before inheritance partitions or specializes them. */
  physicalMetadata?: EntityDbMetadata;
  /** Physical columns ignored by entity fields, retained for direct SQL reads and writes. */
  ignoredColumns: PrimitiveField[];

  constructor(config: Config, table: Table, enums: EnumMetadata = {}) {
    this.entity = makeEntity(tableToEntityName(config, table));

    if (isSubClassTable(table)) {
      this.baseClassName = tableToEntityName(config, table.columns.get("id").foreignKeys[0].referencedTable);
      this.inheritanceType = "cti";
    }

    this.primaryKey =
      table.columns
        .filter((c) => c.isPrimaryKey)
        .map((column) => newPrimitive(config, this.entity, column, table))[0] ||
      fail(`No primary key found for ${table.name}`);

    this.primitives = table.columns
      .filter((c) => !c.isPrimaryKey && !c.isForeignKey)
      .filter((c) => !isEnumArray(c) && !isPgEnum(c))
      .map((column) => newPrimitive(config, this.entity, column, table))
      .filter((f) => !f.ignore);

    this.enums = [
      ...table.m2oRelations
        .filter((r) => isEnumTable(config, r.targetTable))
        .map((r) => newEnumField(config, this.entity, r, enums))
        .filter((f) => !f.ignore),
      ...table.columns
        .filter((c) => isEnumArray(c))
        .map((column) => newEnumArrayField(config, this.entity, column, enums))
        .filter((f) => !f.ignore),
    ];
    this.pgEnums = table.columns
      .filter((c) => isPgEnum(c))
      .map((column) => newPgEnumField(config, this.entity, column))
      .filter((f) => !f.ignore);

    this.manyToOnes = table.m2oRelations
      .filter((r) => !isEnumTable(config, r.targetTable))
      .filter((r) => !isMultiColumnForeignKey(r))
      .filter((r) => !isComponentOfPolymorphicRelation(config, r))
      .filter((r) => !isBaseClassForeignKey(r))
      .map((r) => newManyToOneField(config, this.entity, r))
      .filter((f) => !f.ignore);

    // We split these into regular/large...
    const allOneToManys = table.o2mRelations
      // ManyToMany join tables also show up as OneToMany tables in pg-structure
      .filter((r) => !isJoinTable(config, r.targetTable))
      .filter((r) => !isMultiColumnForeignKey(r))
      .filter((r) => !isOneToOneRelation(r))
      .map((r) => newOneToMany(config, this.entity, r))
      // Do not generate o2m for ReactiveReferences
      .filter((f) => !isReactiveReference(config, f.otherEntity, f.otherFieldName))
      .filter((f) => !f.ignore);
    this.oneToManys = allOneToManys.filter((f) => !f.isLargeCollection);
    this.largeOneToManys = allOneToManys.filter((f) => f.isLargeCollection);

    this.oneToOnes = table.o2mRelations
      // ManyToMany join tables also show up as OneToMany tables in pg-structure
      .filter((r) => !isJoinTable(config, r.targetTable))
      .filter((r) => !isMultiColumnForeignKey(r))
      .filter((r) => !isBaseClassForeignKey(r))
      .filter((r) => isOneToOneRelation(r))
      .map((r) => newOneToOne(config, this.entity, r))
      .filter((f) => !f.ignore);

    // We split these into regular/large
    const allManyToManys = table.m2mRelations
      // pg-structure is really loose on what it considers a m2m relationship, i.e. any entity
      // that has a foreign key to us, and a foreign key to something else, is automatically
      // considered as a join table/m2m between "us" and "something else". Filter these out
      // by looking for only true join tables, i.e. tables with only id, fk1, and fk2.
      .filter((r) => isJoinTable(config, r.joinTable))
      .filter((r) => !isMultiColumnForeignKey(r))
      // Join tables whose "other" side is an enum table become EnumCollections instead.
      .filter((r) => !isEnumTable(config, r.targetTable))
      .map((r) => newManyToManyField(config, this.entity, r))
      .filter((f) => !f.ignore);
    this.manyToManys = allManyToManys.filter((f) => !f.isLargeCollection);
    this.largeManyToManys = allManyToManys.filter((f) => f.isLargeCollection);

    // A join table between us and an enum table, i.e. `Publisher.logoColors`.
    this.manyToManyEnums = table.m2mRelations
      .filter((r) => isJoinTable(config, r.joinTable))
      .filter((r) => !isMultiColumnForeignKey(r))
      .filter((r) => isEnumTable(config, r.targetTable))
      .map((r) => newManyToManyEnumField(config, this.entity, r, enums))
      .filter((f) => !f.ignore);

    this.polymorphics = polymorphicRelations(config, table).map((rc) =>
      newPolymorphicField(config, table, this.entity, rc),
    );

    const modeledColumns = new Set([
      this.primaryKey.columnName,
      ...this.primitives.map((field) => field.columnName),
      ...this.enums.map((field) => field.columnName),
      ...this.pgEnums.map((field) => field.columnName),
      ...this.manyToOnes.map((field) => field.columnName),
      ...this.polymorphics.flatMap((field) => field.components.map((component) => component.columnName)),
    ]);
    this.ignoredColumns = table.columns
      .filter((column) => !modeledColumns.has(column.name))
      .map((column) => newPhysicalColumn(config, this.entity, column));

    this.tableName = table.name;
    this.tagName = config.entities[this.entity.name]?.tag;
    this.abstract = config.entities[this.entity.name]?.abstract || false;

    const { createdAtConf, updatedAtConf, deletedAtConf } = getTimestampConfig(config);
    this.createdAt = this.primitives.find((f) => createdAtConf.names.includes(f.columnName));
    this.updatedAt = this.primitives.find((f) => updatedAtConf.names.includes(f.columnName));
    // Joist sets `createdAt` and `updatedAt` itself, so mark them as `orm` to leave out their setters. Only mark the
    // columns in `timestampColumns`. I.e. if it lists `createdAt` but not `created_at`, then `created_at` is a regular
    // column that users can set.
    // Don't mark `deletedAt`, because users set it themselves to soft-delete an entity.
    if (this.createdAt) this.createdAt.derived = "orm";
    if (this.updatedAt) this.updatedAt.derived = "orm";
    this.deletedAt = this.primitives.find((f) => deletedAtConf.names.includes(f.columnName));
    this.uniqueConstraints = inferUniqueConstraints(this, table);
    // Composite keys and unsupported physical arrays still cannot be written through mutation field names.
    this.supportsEmExecute =
      table.primaryKey?.columns.length === 1 &&
      this.primaryKey.columnName === "id" &&
      // Native enum and multidimensional arrays still have scalar field mappings.
      table.columns.every((column) => column.arrayDimension <= 1 && !(isArray(column) && isPgEnum(column))) &&
      // JSON/schema serdes encode one JSON value, not a SQL array. Date-mode serdes also encode one scalar.
      // Custom element mappers and Temporal array serdes have separate elementwise write paths.
      ![...this.primitives, ...this.ignoredColumns].some(
        (field) =>
          field.isArray &&
          !field.customSerde &&
          (field.columnType === "jsonb" ||
            (!config.temporal &&
              (field.columnType === "date" ||
                field.columnType === "timestamp with time zone" ||
                field.columnType === "timestamp without time zone"))),
      );
  }

  get name(): string {
    return this.entity.name;
  }

  get nonDeferredFks(): Array<ManyToOneField | PolymorphicFieldComponent> {
    return [
      ...this.manyToOnes.filter((r) => !r.isDeferredAndDeferrable),
      ...this.polymorphics.flatMap((p) => p.components).filter((c) => !c.isDeferredAndDeferrable),
    ];
  }

  get nonDeferredManyToManyFks(): Array<ManyToManyField> {
    return this.manyToManys.filter((r) => !r.isDeferredAndDeferrable);
  }
}

function isMultiColumnForeignKey(r: M2ORelation | O2MRelation | M2MRelation) {
  return r.foreignKey.columns.length > 1;
}

function isBaseClassForeignKey(r: M2ORelation | O2MRelation | M2MRelation) {
  return r.foreignKey.columns.length === 1 && r.foreignKey.columns[0].name === "id";
}

function isOneToOneRelation(r: O2MRelation) {
  // otherColumn will be the images.book_id in the other table
  const otherColumn = r.foreignKey.columns[0];
  // r.foreignKey.index is the index on _us_ (i.e. our Book primary key), so look up indexes in the target table
  const indexes = r.targetTable.columns.find((c) => c.name == otherColumn.name)?.uniqueIndexes || [];
  return indexes.find(isOneToOneIndex) !== undefined;
}

// If the unique index has only one column and is NOT a partial index, it's a one-to-one
function isOneToOneIndex(i: Index) {
  return i.columns.length === 1 && !i.isPartial;
}

/** Infers field names from unique constraints, i.e. `(author_id, title)` becomes `author, title`. */
function inferUniqueConstraints(meta: EntityDbMetadata, table: Table): string[][] {
  return table.uniqueConstraints.flatMap((constraint) => {
    if (constraint.index.isPartial) return [];
    const fields = Array.from(constraint.columns).map((column) => fieldNameForColumn(meta, column.name));
    if (fields.some((field) => field === undefined)) return [];
    return [fields as string[]];
  });
}

/** Returns the queryable field name for a unique constraint column. */
function fieldNameForColumn(meta: EntityDbMetadata, columnName: string): string | undefined {
  const primitive = meta.primitives.find((field) => field.columnName === columnName);
  if (primitive && !primitive.derived && !primitive.customSerde) return primitive.fieldName;

  const enumField = meta.enums.find((field) => field.columnName === columnName);
  if (enumField && !enumField.derived && !enumField.isArray) return enumField.fieldName;

  const pgEnum = meta.pgEnums.find((field) => field.columnName === columnName);
  if (pgEnum) return pgEnum.fieldName;

  const manyToOne = meta.manyToOnes.find((field) => field.columnName === columnName);
  if (manyToOne && !manyToOne.derived) return manyToOne.fieldName;

  return undefined;
}

type PolymorphicRelation = { fieldName: string; notNull: boolean };
function polymorphicRelations(config: Config, table: Table): PolymorphicRelation[] {
  const entity = config.entities[tableToEntityName(config, table)];
  return Object.entries(entity?.relations ?? {})
    .filter(([, r]) => r.polymorphic)
    .map(([fieldName, { polymorphic }]) => ({ fieldName, notNull: polymorphic === "notNull" }));
}

function polymorphicFieldName(config: Config, r: M2ORelation | O2MRelation) {
  const { name } = r.foreignKey.columns[0];
  const table = r.type === "m2o" ? r.sourceTable : r.targetTable;
  return polymorphicRelations(config, table).find((pr) => name.startsWith(`${snakeCase(pr.fieldName)}_`))?.fieldName;
}

function isComponentOfPolymorphicRelation(config: Config, r: M2ORelation) {
  return polymorphicFieldName(config, r) !== undefined;
}

function determineUserType(
  fieldType: PrimitiveTypescriptType,
  superstruct: string | undefined,
  zodSchema: string | undefined,
  userFieldType: string | undefined,
) {
  if (fieldType === "Object" && superstruct) {
    return superstructType(superstruct);
  }

  if (fieldType === "Object" && zodSchema) {
    return zodSchemaType(zodSchema);
  }

  if (userFieldType) {
    return userFieldTypeType(userFieldType);
  }

  return fieldType;
}

function newPrimitive(config: Config, entity: Entity, column: Column, table: Table): PrimitiveField {
  const fieldName = primitiveFieldName(column.name);
  const columnName = column.name;
  const columnType = (column.type.shortName || column.type.name) as DatabaseColumnType;
  const array = isArray(column);
  const fieldType = mapType(config, table.name, columnName, columnType);
  const customSerde = serdeConfig(config, entity, fieldName);
  const superstruct = superstructConfig(config, entity, fieldName);
  const zodSchema = zodSchemaConfig(config, entity, fieldName);
  const userFieldType = fieldTypeConfig(config, entity, fieldName);
  const maybeUserType = determineUserType(fieldType, superstruct, zodSchema, userFieldType);
  const unique = column.uniqueIndexes.find(isOneToOneIndex) !== undefined;
  const hasConfigDefault = isFieldHasDefault(config, entity, fieldName);
  return {
    kind: "primitive",
    columnOwner: entity,
    columnNotNull: column.notNull,
    fieldName,
    columnName,
    columnType,
    fieldType: array ? code`${maybeUserType}[]` : maybeUserType,
    rawFieldType: fieldType,
    notNull: column.notNull,
    columnDefault: column.default,
    columnGenerated: column.isGenerated,
    derived: fieldDerived(config, entity, fieldName),
    protected: isProtected(config, entity, fieldName),
    unique,
    ignore: isFieldIgnored(config, entity, fieldName, column.notNull, column.default !== null),
    superstruct: fieldType === "Object" && superstruct ? Import.from(superstruct) : undefined,
    zodSchema: fieldType === "Object" && zodSchema ? Import.from(zodSchema) : undefined,
    customSerde: customSerde ? serdeType(customSerde) : undefined,
    isArray: array,
    hasConfigDefault, // can be set to true by scanEntityFiles
    lazy: isLazyField(config, entity, fieldName),
  };
}

/** Keeps an ignored column's database type without applying entity-only field configuration. */
function newPhysicalColumn(config: Config, entity: Entity, column: Column): PrimitiveField {
  const columnType = (column.type.shortName || column.type.name) as DatabaseColumnType;
  const rawFieldType = column.type instanceof EnumType ? "string" : mapSimpleDbTypeToTypescriptType(config, columnType);
  const isArray = column.arrayDimension === 1;
  return {
    kind: "primitive",
    columnOwner: entity,
    columnNotNull: column.notNull,
    fieldName: primitiveFieldName(column.name),
    columnName: column.name,
    columnType,
    fieldType: isArray ? code`${rawFieldType}[]` : rawFieldType,
    rawFieldType,
    notNull: column.notNull,
    columnDefault: column.default,
    columnGenerated: column.isGenerated,
    derived: false,
    protected: false,
    unique: false,
    superstruct: undefined,
    zodSchema: undefined,
    customSerde: undefined,
    isArray,
    hasConfigDefault: false,
  };
}

/** Returns how Joist calculates a field, or false when users set it. The constructor marks timestamps as `orm`. */
function fieldDerived(config: Config, entity: Entity, fieldName: string): "sync" | "async" | false {
  if (isGetterField(config, entity, fieldName)) {
    return "sync";
  } else if (isReactiveField(config, entity, fieldName)) {
    return "async";
  } else {
    return false;
  }
}

function fkFieldDerived(config: Config, entity: Entity, fieldName: string): ManyToOneField["derived"] {
  if (isReactiveReference(config, entity, fieldName)) {
    return "async";
  } else {
    return false;
  }
}

function newEnumField(config: Config, entity: Entity, r: M2ORelation, enums: EnumMetadata): EnumField {
  const column = r.foreignKey.columns[0];
  const columnName = column.name;
  const columnType = (column.type.shortName || column.type.name) as DatabaseColumnType;
  const fieldName = enumFieldName(column.name);
  const enumName = tableToEntityName(config, r.targetTable);
  const enumType = imp(`${enumName}@./entities.ts`);
  const enumDetailType = imp(`${plural(enumName)}@./entities.ts`);
  const enumDetailsType = imp(`${enumName}Details@./entities.ts`);
  const notNull = column.notNull;
  const ignore = isFieldIgnored(config, entity, fieldName, notNull, column.default !== null);
  const hasConfigDefault = isFieldHasDefault(config, entity, fieldName);
  return {
    kind: "enum",
    columnOwner: entity,
    columnNotNull: column.notNull,
    fieldName,
    columnName,
    columnType,
    columnDefault: column.default,
    columnGenerated: column.isGenerated,
    derived: fieldDerived(config, entity, fieldName),
    enumName,
    enumType,
    enumDetailType,
    enumDetailsType,
    notNull,
    ignore,
    enumRows: enums[r.targetTable.name].rows,
    isArray: false,
    hasConfigDefault, // can be set to true by scanEntityFiles
    hasTransitions: false, // can be set to true by scanEntityFiles
  };
}

function newEnumArrayField(config: Config, entity: Entity, column: Column, enums: EnumMetadata): EnumField {
  const columnName = column.name;
  const columnType = (column.type.shortName || column.type.name) as DatabaseColumnType;
  const fieldName = enumFieldName(column.name);
  // Find the enum table name via the comment hint (instead of a FK constraint), and strip the enum= prefix
  const enumTable = column.comment!.replace("enum=", "");
  const enumName = (enums[enumTable] || fail(`Could not find enum ${enumTable}`)).name;
  const enumType = imp(`${enumName}@./entities.ts`);
  const enumDetailType = imp(`${plural(enumName)}@./entities.ts`);
  const enumDetailsType = imp(`${enumName}Details@./entities.ts`);
  const notNull = column.notNull;
  const ignore = isFieldIgnored(config, entity, fieldName, notNull, column.default !== null);
  const hasConfigDefault = isFieldHasDefault(config, entity, fieldName);
  return {
    kind: "enum",
    columnOwner: entity,
    columnNotNull: column.notNull,
    fieldName,
    columnName,
    columnType,
    columnDefault: column.default,
    columnGenerated: column.isGenerated,
    derived: fieldDerived(config, entity, fieldName),
    enumName,
    enumType,
    enumDetailType,
    enumDetailsType,
    notNull,
    ignore,
    enumRows: enums[enumTable].rows,
    isArray: true,
    hasConfigDefault, // can be set to true by scanEntityFiles
    hasTransitions: false,
  };
}

function newPgEnumField(config: Config, entity: Entity, column: Column): PgEnumField {
  const fieldName = primitiveFieldName(column.name);
  const columnName = column.name;
  const enumName = pascalCase(column.type.name);
  const enumType = imp(`${enumName}@./entities.ts`);
  const hasConfigDefault = isFieldHasDefault(config, entity, fieldName);
  return {
    kind: "pg-enum",
    columnOwner: entity,
    columnNotNull: column.notNull,
    fieldName,
    columnName,
    dbType: column.type.name,
    enumType,
    enumName,
    enumValues: (column.type as EnumType).values,
    notNull: column.notNull,
    columnDefault: column.default,
    columnGenerated: column.isGenerated,
    ignore: isFieldIgnored(config, entity, fieldName, column.notNull, column.default !== null),
    hasConfigDefault, // can be set to true by scanEntityFiles
  };
}

function newManyToOneField(config: Config, entity: Entity, r: M2ORelation): ManyToOneField {
  const column = r.foreignKey.columns[0];
  const columnName = column.name;
  const dbType = r.foreignKey.columns[0].type.shortName!;
  const fieldName = referenceName(config, entity, r);
  const otherEntity = makeEntity(tableToEntityName(config, r.targetTable));
  const isOneToOne = column.uniqueIndexes.find(isOneToOneIndex) !== undefined;
  const otherFieldName = isOneToOne
    ? oneToOneName(config, otherEntity, entity, r)
    : collectionName(config, otherEntity, entity, r).fieldName;
  const notNull = column.notNull;
  const ignore = isFieldIgnored(config, entity, fieldName, notNull, column.default !== null);
  const isDeferredAndDeferrable = r.foreignKey.isDeferred && r.foreignKey.isDeferrable;
  const derived = fkFieldDerived(config, entity, fieldName);
  const hasConfigDefault = isFieldHasDefault(config, entity, fieldName);
  return {
    kind: "m2o",
    columnOwner: entity,
    columnNotNull: column.notNull,
    fieldName,
    columnName,
    columnDefault: column.default,
    columnGenerated: column.isGenerated,
    otherEntity,
    otherFieldName,
    notNull,
    ignore,
    derived,
    dbType,
    isDeferredAndDeferrable,
    constraintName: r.foreignKey.name,
    hasConfigDefault, // can be set to true by scanEntityFiles
    onDelete: r.foreignKey.onDelete,
  };
}

function newOneToMany(config: Config, entity: Entity, r: O2MRelation): OneToManyField {
  const column = r.foreignKey.columns[0];
  // source == parent i.e. the reference of the foreign key column
  // target == child i.e. the table with the foreign key column in it
  const otherEntity = makeEntity(tableToEntityName(config, r.targetTable));
  const { singularName, fieldName } = collectionName(config, entity, otherEntity, r);
  const otherFieldName = referenceName(config, otherEntity, r);
  const orderBy =
    config.entities[entity.name]?.relations?.[fieldName]?.orderBy ?? config.entities[otherEntity.name]?.orderBy;
  return {
    kind: "o2m",
    fieldName,
    singularName,
    otherEntity,
    otherFieldName,
    otherColumnName: column.name,
    otherColumnNotNull: column.notNull,
    ignore: isFieldIgnored(config, entity, fieldName) || isFieldIgnored(config, otherEntity, otherFieldName),
    isLargeCollection: isLargeCollection(config, entity, fieldName),
    orderBy: parseOrder(orderBy),
    softDeletes: softDeletesConfig(config, entity, fieldName),
  };
}

function newOneToOne(config: Config, entity: Entity, r: O2MRelation): OneToOneField {
  const column = r.foreignKey.columns[0];
  // source == parent i.e. the reference of the foreign key column
  // target == child i.e. the table with the foreign key column in it
  const otherEntity = makeEntity(tableToEntityName(config, r.targetTable));
  const fieldName = oneToOneName(config, entity, otherEntity, r);
  const otherFieldName = referenceName(config, otherEntity, r);
  const otherColumnName = column.name;
  const otherColumnNotNull = column.notNull;
  const ignore = isFieldIgnored(config, entity, fieldName) || isFieldIgnored(config, otherEntity, otherFieldName);
  return { kind: "o2o", fieldName, otherEntity, otherFieldName, otherColumnName, otherColumnNotNull, ignore };
}

function newManyToManyField(config: Config, entity: Entity, r: M2MRelation): ManyToManyField {
  const { foreignKey, targetForeignKey, targetTable } = r;
  const otherEntity = makeEntity(tableToEntityName(config, targetTable));
  // For foo_to_bar.some_foo_id use the `some_foo_id` column i.e. `someFoos`
  const fieldName = manyToManyName(targetForeignKey.columns[0]);
  const otherFieldName = manyToManyName(foreignKey.columns[0]);
  const isDeferredAndDeferrable = targetForeignKey.isDeferred && targetForeignKey.isDeferrable;

  // Determine if this m2m is derived:
  // - "async" if this side is explicitly marked as a ReactiveManyToMany
  // - "otherSide" if the OTHER side is marked as a ReactiveManyToMany (making this the read-only other side)
  // - false otherwise (regular m2m)
  const isThisSideDerived = isReactiveManyToMany(config, entity, fieldName);
  const isOtherSideDerived = isReactiveManyToMany(config, otherEntity, otherFieldName);
  const derived = isThisSideDerived ? "async" : isOtherSideDerived ? "otherSide" : false;

  return {
    kind: "m2m",
    joinTableName: r.joinTable.name,
    fieldName,
    singularName: singular(fieldName),
    columnName: foreignKey.columns[0].name,
    otherEntity,
    otherFieldName,
    otherColumnName: targetForeignKey.columns[0].name,
    ignore: isFieldIgnored(config, entity, fieldName) || isFieldIgnored(config, otherEntity, otherFieldName),
    isLargeCollection: isLargeCollection(config, entity, fieldName),
    isDeferredAndDeferrable,
    derived,
    softDeletes: softDeletesConfig(config, entity, fieldName),
    hasJoinTableId: joinTableHasId(r.joinTable),
  };
}

function newManyToManyEnumField(
  config: Config,
  entity: Entity,
  r: M2MRelation,
  enums: EnumMetadata,
): ManyToManyEnumField {
  const { foreignKey, targetForeignKey, targetTable } = r;
  // For publisher_logo_colors.logo_color_id use the `logo_color_id` column i.e. `logoColors`
  const fieldName = manyToManyName(targetForeignKey.columns[0]);
  const enumName = tableToEntityName(config, targetTable);
  return {
    kind: "m2mEnum",
    joinTableName: r.joinTable.name,
    fieldName,
    columnName: foreignKey.columns[0].name,
    otherColumnName: targetForeignKey.columns[0].name,
    enumName,
    enumType: imp(`${enumName}@./entities.ts`),
    enumDetailType: imp(`${plural(enumName)}@./entities.ts`),
    enumDetailsType: imp(`${enumName}Details@./entities.ts`),
    enumRows: enums[targetTable.name].rows,
    ignore: isFieldIgnored(config, entity, fieldName),
    hasJoinTableId: joinTableHasId(r.joinTable),
  };
}

function newPolymorphicField(config: Config, table: Table, entity: Entity, pr: PolymorphicRelation) {
  const { fieldName, notNull } = pr;
  const components = table.m2oRelations
    .filter((r) => !isEnumTable(config, r.targetTable))
    .filter((r) => !isMultiColumnForeignKey(r))
    .filter((r) => polymorphicFieldName(config, r) === fieldName)
    .map((r) => newPolymorphicFieldComponent(config, entity, r));
  const fieldType = `${entity.name}${pascalCase(fieldName)}`;
  const hasConfigDefault = isFieldHasDefault(config, entity, fieldName);
  return {
    kind: "poly" as const,
    fieldName,
    fieldType,
    notNull,
    components,
    hasConfigDefault, // can be set to true by scanEntityFiles
  };
}

function newPolymorphicFieldComponent(config: Config, entity: Entity, r: M2ORelation): PolymorphicFieldComponent {
  const column = r.foreignKey.columns[0];
  const columnName = column.name;
  const otherEntity = makeEntity(tableToEntityName(config, r.targetTable));
  const isOneToOne = column.uniqueIndexes.find(isOneToOneIndex) !== undefined;
  const otherFieldName = isOneToOne
    ? oneToOneName(config, otherEntity, entity, r)
    : collectionName(config, otherEntity, entity, r).fieldName;
  const isDeferredAndDeferrable = r.foreignKey.isDeferred && r.foreignKey.isDeferrable;
  return {
    columnName,
    columnOwner: entity,
    otherEntity,
    otherFieldName,
    isDeferredAndDeferrable,
    constraintName: r.foreignKey.name,
    notNull: false,
  };
}

function isFieldNameOverrides(maybeOverride: JSONData | undefined): maybeOverride is FieldNameOverrides {
  return (
    maybeOverride !== null &&
    !Array.isArray(maybeOverride) &&
    typeof maybeOverride === "object" &&
    Object.keys(maybeOverride).some((k) => k === "fieldName" || k === "otherFieldName")
  );
}

/** Finds the field name for o2o side of a o2o/m2o. */
export function oneToOneName(
  config: Config,
  //  I.e. the Book for o2o Book.image <-- `images.book_id`
  refEntity: Entity,
  // I.e. the Image for o2o Book.image <-- `images.book_id`
  keyEntity: Entity,
  r: M2ORelation | O2MRelation,
): string {
  // If the name is overridden then use that
  const overrides = r.foreignKey.columns[0].commentData;
  if (isFieldNameOverrides(overrides) && overrides.otherFieldName) {
    return overrides.otherFieldName;
  }
  // For `comments.parent_book_review_id`, we would just use `BookReview.comment` as the name
  // For `authors.draft_current_book_id`, we would just use `Book.author` as the name
  // For `project_items.current_selection_id`, we would use `HomeownerSelection.currentProjectItem`
  const refTable = r instanceof M2ORelation ? r.targetTable : r.sourceTable;
  // Does the ref table have any m2o pointing table at the key table?
  const found = refTable.m2oRelations.find((s) => tableToEntityName(config, s.targetTable) === keyEntity.name);
  // console.log({refTable: refTable.name, keyTable: keyTable.name, found: found?.name, fieldName});
  if (!found) {
    // If there aren't any m2os, just use the raw type name like `.image` or `.comment`
    return camelCase(keyEntity.name);
  } else {
    // If there is a m2o, assume we might conflict, and use the column name to at least be unique
    // Start with `book` from `images.book_id` or `current_draft_book` from `authors.current_draft_book_id`
    let fieldName = r.foreignKey.columns[0].name.replace(idSuffix, "");
    // Suffix the new type that we're pointing to, to `current_draft_book_author`
    fieldName = `${fieldName}_${keyEntity.name}`;
    // And drop the `book`, to `current_draft__author`
    fieldName = fieldName.replace(refEntity.name.toLowerCase(), "");
    // Then camel case, to `currentDraftAuthor`
    return camelCase(fieldName);
  }
}

const idSuffix = /_id$|Id$/;

export function referenceName(config: Config, entity: Entity, r: M2ORelation | O2MRelation): string {
  const [column] = r.foreignKey.columns;
  const overrides = column.commentData;
  return (
    polymorphicFieldName(config, r) ??
    // If the name is overridden then use that
    (isFieldNameOverrides(overrides) ? overrides.fieldName : undefined) ??
    camelCase(column.name.replace(idSuffix, ""))
  );
}

function enumFieldName(columnName: string) {
  return camelCase(columnName.replace(idSuffix, ""));
}

function primitiveFieldName(columnName: string) {
  return camelCase(columnName);
}

export function manyToManyName(column: Column) {
  const overrides = column.commentData;
  // If the name is overridden then use that
  if (isFieldNameOverrides(overrides) && overrides.otherFieldName) {
    return overrides.otherFieldName;
  }
  return camelCase(plural(column.name.replace(idSuffix, "")));
}

/** Returns the collection name to use on `entity` when referring to `otherEntity`s. */
export function collectionName(
  config: Config,
  // I.e. the Author for o2m Author.books --> books.author_id
  singleEntity: Entity,
  // I.e. the Book for o2m Author.books --> books.author_id
  collectionEntity: Entity,
  r: M2ORelation | O2MRelation | M2MRelation,
): { fieldName: string; singularName: string } {
  const [column] = r.foreignKey.columns;
  const overrides = column.commentData;
  // If the name is overridden then use that, but also singularize it
  if (isFieldNameOverrides(overrides) && overrides.otherFieldName) {
    const fieldName = overrides.otherFieldName;
    return { fieldName, singularName: singular(fieldName) };
  }
  // I.e. if the m2o is `books.author_id`, use `Author.books` as the collection name (we pluralize at the end).
  let singularName = collectionEntity.name;
  // Check if we have multiple FKs from collectionEntity --> singleEntity and prefix with FK name if so
  const sourceTable = r.type === "m2o" ? r.sourceTable : r.targetTable;
  const targetTable = r.type === "m2o" ? r.targetTable : r.sourceTable;
  // If `books.foo_author_id` and `books.bar_author_id` both exist
  if (r.type !== "m2m" && sourceTable.m2oRelations.filter((r) => r.targetTable === targetTable).length > 1) {
    // Use `fooAuthorBooks`, `barAuthorBooks`
    singularName = `${column.name.replace(idSuffix, "")}_${singularName}`;
  }
  // If we've guessed `Book.bookReviews` based on `book_reviews.book_id` --> `bookReviews`, strip the `Book` prefix
  if (singularName.length > singleEntity.name.length && singularName.startsWith(singleEntity.name)) {
    singularName = singularName.substring(singleEntity.name.length);
  }
  // camelize the name
  singularName = camelCase(singularName);
  // and pluralize for fieldName
  return { fieldName: plural(singularName), singularName };
}

export function failIfOverlappingFieldNames(entity: EntityDbMetadata): void {
  const allFields = [
    entity.primaryKey,
    ...entity.primitives,
    ...entity.enums,
    ...entity.pgEnums,
    ...entity.manyToOnes,
    ...entity.oneToManys,
    ...entity.largeOneToManys,
    ...entity.oneToOnes,
    ...entity.manyToManys,
    ...entity.largeManyToManys,
    ...entity.manyToManyEnums,
    ...entity.polymorphics,
  ];
  Object.entries(groupBy(allFields, (f) => f.fieldName)).forEach(([fieldName, fields]) => {
    if (fields.length > 1) {
      throw new Error(
        `In ${entity.name}, found multiple fields named '${fieldName}': ${fields.map((f) => f.kind).join(" ")}`,
      );
    }
  });
}

export function makeEntity(entityName: string): Entity {
  // Default to the conventional names; `resolveNameConflicts` rewrites them if they collide.
  const names = entitySymbolNames(entityName);
  return {
    name: entityName,
    type: entityType(entityName),
    typeSymbol: entityTypeSymbol(entityName),
    typeForMetadataFile: entityTypeForMetadataFile(entityName),
    metaName: metaName(entityName),
    metaType: metaType(entityName),
    idType: entityTypeImport(entityName, names.idName),
    orderType: entityTypeImport(entityName, names.orderName),
    optsType: entityTypeImport(entityName, names.optsName),
    configConst: imp(`${camelCase(entityName)}Config@./entities.ts`, {
      definedIn: `./codegen/${entityName}Codegen.ts`,
    }),
    ...names,
  };
}

/**
 * Collapses the per-relation `otherEntity` copies down to the one primary `Entity` per name.
 *
 * `makeEntity` mints a fresh `Entity` for every relation's `otherEntity`, so each entity ends up with
 * many duplicate objects floating around. Pointing them all at the single `entitiesByName[name].entity`
 * instance means later passes (i.e. `resolveNameConflicts`) only have to update one object per name.
 *
 * Must run after inheritance, since STI/CTI specialization both adds and re-points `otherEntity`s.
 */
export function canonicalizeOtherEntities(db: DbMetadata): void {
  const canonical = (other: Entity) => db.entitiesByName[other.name]?.entity ?? other;
  for (const meta of db.entities) {
    for (const field of [
      ...meta.manyToOnes,
      ...meta.oneToManys,
      ...meta.largeOneToManys,
      ...meta.oneToOnes,
      ...meta.manyToManys,
      ...meta.largeManyToManys,
    ]) {
      field.otherEntity = canonical(field.otherEntity);
    }
    for (const poly of meta.polymorphics) {
      for (const comp of poly.components) comp.otherEntity = canonical(comp.otherEntity);
    }
    if (meta.physicalMetadata) {
      canonicalizeOtherEntities({ ...db, entities: [meta.physicalMetadata] });
    }
  }
}

/**
 * Rewrites codegen'd type names that collide with another exported type name.
 *
 * `makeEntity` defaults each name to the conventional `${name}<Suffix>`, but if a separate entity or
 * enum is literally named e.g. `AuthorScope` or `AuthorOrder`, our generated type of the same name
 * would collide with it, so we fall back to `Author_Scope` / `Author_Order`.
 * Polymorphic unions yield to these API names by appending `Poly` until the name is available.
 *
 * Relies on `canonicalizeOtherEntities` having run, so mutating each primary `meta.entity` also updates
 * the `otherEntity` references that point at it (e.g. `Book.author: AuthorId` follows `Author`'s rename).
 */
export function resolveNameConflicts(config: Config, db: DbMetadata): void {
  // The names exported into `entities.ts` that a codegen'd type could shadow.
  const reserved = new Set<string>(db.entities.map((meta) => meta.name));
  for (const enumData of Object.values(db.enums)) {
    // An enum table exports its (singularized) type, its `Details` type/const, and its pluralized const,
    // i.e. `ChangeRequestAssetScope`, `ChangeRequestAssetScopeDetails`, and `ChangeRequestAssetScopes`.
    const enumName = tableToEntityName(config, enumData.table);
    reserved.add(enumName).add(`${enumName}Details`).add(plural(enumName));
  }
  for (const pgEnum of Object.values(db.pgEnums)) reserved.add(pgEnum.name);
  for (const meta of db.entities) {
    if (hasNameConflict(meta.name, reserved)) applyEntityNames(meta.entity, reserved);
  }

  // Potentially rename poly types, like a `BookParent = PolyOne | PolyTwo | PolyThree`, if the `BookParent`
  // name would conflict with existing generated type names. Specifically, our query-scopes feature
  // creates a `BookScope` type that, if the user also adds a `scope_*` poly, would have the
  // same name as the poly type.
  //
  // Here we detect that, let the scope-feature `BookScope` type win, and rename the poly type to
  // `BookScopePoly`, appending `Poly` again if that name is also taken.
  for (const meta of db.entities) {
    const keys = Object.keys(entitySymbolNames(meta.name)) as (keyof ReturnType<typeof entitySymbolNames>)[];
    for (const key of keys) reserved.add(meta.entity[key]);
    reserved.add(`${meta.name}Codegen`).add(`${meta.name}Columns`);
  }
  const polymorphics = db.entities.flatMap((meta) => meta.polymorphics);
  const unionNames = new Set(polymorphics.map((poly) => poly.fieldType));
  for (const poly of polymorphics) {
    if (reserved.has(poly.fieldType)) {
      // I.e. Comment.scope uses CommentScopePoly, leaving CommentScope for query scopes.
      let name = `${poly.fieldType}Poly`;
      while (reserved.has(name) || unionNames.has(name)) name += "Poly";
      poly.fieldType = name;
    }
    reserved.add(poly.fieldType);
  }
}

/** Computes the codegen'd type names for an entity, underscoring any that `reserved` already contains. */
function entitySymbolNames(name: string, reserved?: Set<string>) {
  const pick = (suffix: string) => (reserved?.has(`${name}${suffix}`) ? `${name}_${suffix}` : `${name}${suffix}`);
  return {
    idName: pick("Id"),
    fieldsName: pick("Fields"),
    optsName: pick("Opts"),
    idsOptsName: pick("IdsOpts"),
    filterName: pick("Filter"),
    graphqlFilterName: pick("GraphQLFilter"),
    orderName: pick("Order"),
    factoryExtrasName: pick("FactoryExtras"),
    scopeName: pick("Scope"),
    scopesName: pick("Scopes"),
  };
}

/** Returns true if any of the entity's conventional type names is already taken. */
function hasNameConflict(name: string, reserved: Set<string>): boolean {
  return Object.values(entitySymbolNames(name)).some((conventional) => reserved.has(conventional));
}

/** Rewrites an entity's type names (and the `Import`s built from them) to their de-conflicted form. */
function applyEntityNames(entity: Entity, reserved: Set<string>): void {
  const names = entitySymbolNames(entity.name, reserved);
  Object.assign(entity, names);
  entity.idType = entityTypeImport(entity.name, names.idName);
  entity.orderType = entityTypeImport(entity.name, names.orderName);
  entity.optsType = entityTypeImport(entity.name, names.optsName);
}

function entityTypeImport(entityName: string, symbolName: string): Import {
  return imp(`t:${symbolName}@./entities.ts`, { definedIn: `./codegen/${entityName}Codegen.ts` });
}

function metaName(entityName: string): string {
  return `${camelCase(entityName)}Meta`;
}

function metaType(entityName: string): Import {
  return imp(`${metaName(entityName)}@./entities.ts`);
}

function entityType(entityName: string): Import {
  return imp(`t:${entityName}@./entities.ts`);
}

function entityTypeSymbol(entityName: string): Import {
  return imp(`${entityName}@./entities.ts`);
}

function entityTypeForMetadataFile(entityName: string): Import {
  return imp(`${entityName}@./${entityName}.ts`);
}

function mapType(
  config: Config,
  tableName: string,
  columnName: string,
  dbColumnType: DatabaseColumnType,
): PrimitiveTypescriptType {
  return mapSimpleDbTypeToTypescriptType(config, dbColumnType);
}

function isEnumArray(c: Column): boolean {
  return c.arrayDimension === 1 && !!c.comment && c.comment.startsWith("enum=");
}

function isArray(c: Column): boolean {
  return c.arrayDimension === 1;
}

function isPgEnum(c: Column): boolean {
  return c.type instanceof EnumType;
}

function superstructType(s: string): Import {
  // Assume it's `foo@...`, turn it into `Foo@...`
  const [symbol, ...path] = s.split("@");
  return Import.from(`${pascalCase(symbol)}@${path.join("@")}`);
}

function zodSchemaType(s: string): Code {
  const schema = Import.from(s);
  return code`${Zod}.input<typeof ${schema}>`;
}

function userFieldTypeType(s: string): Import {
  return Import.from(`t:${s}`);
}

function serdeType(s: string): Import {
  return Import.from(s);
}

/**
 * Assigns family-wide scalar-field ordinals for metadata and generated first-read guards.
 *
 * Inherited getters must use the same bits on every subtype, including fields that
 * specialize an inherited field. Value storage remains the existing data bag.
 */
export function getFieldReadIndexes(meta: EntityDbMetadata): ReadonlyMap<string, number> {
  let root = meta;
  while (root.baseType) root = root.baseType;
  const pending = [root];
  const names = new Set(["id"]);
  while (pending.length > 0) {
    const current = pending.pop()!;
    for (const field of [
      ...current.primitives,
      ...current.enums,
      ...current.pgEnums,
      ...current.manyToOnes,
      ...current.polymorphics,
    ]) {
      names.add(field.fieldName);
    }
    pending.push(...current.subTypes);
  }
  return new Map([...names].sort().map((name, index) => [name, index]));
}
