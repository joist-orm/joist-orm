import { camelCase } from "change-case";
import { type Code, type Import, code, imp } from "ts-poet";

import { type Config } from "./config.ts";
import {
  type DatabaseColumnType,
  type DbMetadata,
  type EntityDbMetadata,
  type OneToManyField,
  type PrimitiveField,
  getFieldReadIndexes,
} from "./EntityDbMetadata.ts";
import {
  BigIntSerde,
  Column,
  ColumnDescriptors,
  CustomSerdeAdapter,
  DateSerde,
  DecimalToNumberSerde,
  EntityMetadata,
  EnumArrayFieldSerde,
  EnumFieldSerde,
  JsonSerde,
  KeySerde,
  PlainDateSerde,
  PlainDateTimeSerde,
  PlainTimeSerde,
  PolyComponent,
  PrimitiveSerde,
  SimpleFieldSerde,
  SuperstructSerde,
  VectorSerde,
  ZodSerde,
  ZonedDateTimeSerde,
  polymorphicField,
} from "./symbols.ts";
import { mapSimpleDbTypeToTypescriptType, q } from "./utils.ts";

export function generateMetadataFile(config: Config, dbMeta: DbMetadata, meta: EntityDbMetadata): Code {
  const { entity, createdAt, updatedAt, deletedAt } = meta;

  validateAssertUnchangedFields(config, meta);
  const fields = generateFields(config, dbMeta, meta, columnReference);
  const fieldReadIndexes = getFieldReadIndexes(meta);

  Object.values(fields).forEach((code) => code.asOneline());

  const maybeBaseType = meta.baseClassName ? `"${meta.baseClassName}"` : undefined;
  // We want to put inheritanceType: sti/cti onto base classes as well
  const maybeInheritanceType = meta.inheritanceType ? `inheritanceType: "${meta.inheritanceType}",` : "";
  const maybeStiColumn = meta.stiDiscriminatorField ? `stiDiscriminatorField: "${meta.stiDiscriminatorField}",` : "";
  const maybeStiValue = meta.stiDiscriminatorValue ? `stiDiscriminatorValue: ${meta.stiDiscriminatorValue},` : "";
  const maybeCtiAbstract = meta.abstract ? `ctiAbstract: ${meta.abstract},` : "";
  // Force subtype `timestampFields` to be `undefined` to ensure all runtime code is reading from the baseMeta values.
  // Force subtype `timestampFields` to be `undefined` to ensure all runtime code is reading from the baseMeta values.
  const maybeTimestampConfig = meta.baseClassName
    ? code`undefined`
    : code`
    {
      createdAt: ${q(createdAt?.fieldName)},
      updatedAt: ${q(updatedAt?.fieldName)},
      deletedAt: ${q(deletedAt?.fieldName)},
    }
  `;
  const maybeInsertionOrder = meta.nonDeferredFkOrder !== 0 ? `nonDeferredFkOrder: ${meta.nonDeferredFkOrder},` : ``;
  const uniqueBy = getUniqueBy(config, meta);
  const maybeUniqueBy = uniqueBy.length > 0 ? code`uniqueBy: ${JSON.stringify(uniqueBy)},` : code``;

  return code`
    export const ${entity.metaName}: ${EntityMetadata}<${entity.name}> = {
      cstr: ${entity.typeForMetadataFile},
      type: "${entity.name}",
      baseType: ${maybeBaseType}, ${maybeInheritanceType} ${maybeStiColumn} ${maybeStiValue} ${maybeCtiAbstract}
      idType: "${config.idType ?? "tagged-string"}",
      idDbType: "${meta.primaryKey.columnType}",
      tagName: "${meta.tagName}",
      tableName: "${meta.tableName}",
      supportsEmExecute: ${!meta.inheritanceType && meta.supportsEmExecute === true},
      fields: ${fields},
      columns: ${meta.primaryKey.columnOwner.metaName}Columns,
      allFields: {},
      fieldReadIndexes: ${Object.fromEntries(fieldReadIndexes)},
      fieldReadWordCount: ${Math.ceil(fieldReadIndexes.size / 32)},
      orderBy: ${q(config.entities[meta.name]?.orderBy)},
      timestampFields: ${maybeTimestampConfig},
      config: ${entity.configConst},
      factory: ${imp(`new${entity.name}@./entities.ts`)},
      baseTypes: [],
      subTypes: [], ${maybeInsertionOrder} ${maybeUniqueBy}
    };

    (${entity.typeForMetadataFile} as any).metadata = ${entity.metaName};
  `;
}

/** Returns configured identities plus conservative database-backed unique identities. */
function getUniqueBy(config: Config, meta: EntityDbMetadata): string[][] {
  const uniqueBy = config.entities[meta.name]?.uniqueBy ?? [];
  const seen = new Set<string>();
  return [...uniqueBy, ...(meta.uniqueConstraints ?? [])].filter((fields) => {
    const key = fields.join("\u0000");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Emits fields that bind the already-declared physical columns. */
function generateFields(
  config: Config,
  dbMeta: DbMetadata,
  dbMetadata: EntityDbMetadata,
  columnRef: (column: Pick<PrimitiveField, "columnName" | "columnOwner">, codec?: Code, args?: Code) => Code,
): Record<string, Code> {
  const fields: Record<string, Code> = {};

  fields["id"] = code`
    {
      kind: "primaryKey",
      fieldName: "id",
      fieldIdName: undefined,
      required: true,
      serde: new ${SimpleFieldSerde}("id", ${columnRef(dbMetadata.primaryKey, code`new ${KeySerde}("${dbMetadata.tagName}", "${dbMetadata.primaryKey.columnType}")`, columnArgs(dbMetadata.primaryKey, dbMetadata, code`() => ${dbMetadata.entity.metaName}`))}),
      immutable: true,
    }
  `;

  dbMetadata.primitives.forEach((p) => {
    const { fieldName, derived, columnType } = p;
    const column = columnArgs(p, dbMetadata);
    const serde = primitiveColumnCodec(config, p);
    const extras = columnType === "citext" ? code`citext: true,` : "";
    fields[fieldName] = code`
      {
        kind: "primitive",
        fieldName: "${fieldName}",
        fieldIdName: undefined,
        derived: ${!derived ? false : `"${derived}"`},
        required: ${!derived && p.notNull},
        protected: ${p.protected},
        type: ${typeof p.rawFieldType === "string" ? `"${p.rawFieldType}"` : p.rawFieldType},
        serde: new ${SimpleFieldSerde}("${fieldName}", ${columnRef(p, serde, column)}),
        immutable: false,
        ${p.lazy ? code`lazy: true,` : ""}
        ${maybeAssertUnchanged(config, dbMetadata, fieldName)}
        ${extras}
        ${maybeDefault(p)}
        ${maybeSanitize(config, p)}
      }`;
  });

  // Treat native enums as primitives
  dbMetadata.pgEnums.forEach((p) => {
    const { fieldName, notNull, dbType } = p;
    fields[fieldName] = code`
      {
        kind: "primitive",
        fieldName: "${fieldName}",
        fieldIdName: undefined,
        derived: false,
        required: ${notNull},
        protected: false,
        type: "string",
        serde: new ${SimpleFieldSerde}("${fieldName}", ${columnRef(p, code`new ${PrimitiveSerde}("${dbType}")`, columnArgs(p, dbMetadata))}),
        immutable: false,
        ${maybeAssertUnchanged(config, dbMetadata, fieldName)}
        ${maybeDefault(p)}
      }`;
  });

  dbMetadata.enums.forEach((field) => {
    const { fieldName, enumDetailType, enumType, notNull, isArray, columnType, derived } = field;
    const serdeType = isArray ? EnumArrayFieldSerde : EnumFieldSerde;
    const columnTypeWithArray = `${columnType}${isArray ? "[]" : ""}`;
    fields[fieldName] = code`
      {
        kind: "enum",
        fieldName: "${fieldName}",
        fieldIdName: undefined,
        required: ${notNull},
        derived: ${!derived ? false : `"${derived}"`},
        enumDetailType: ${enumDetailType},
        enumType: ${enumType},
        serde: new ${SimpleFieldSerde}("${fieldName}", ${columnRef(field, code`new ${serdeType}("${columnTypeWithArray}", ${enumDetailType})`, columnArgs(field, dbMetadata))}),
        immutable: false,
        ${maybeAssertUnchanged(config, dbMetadata, fieldName)}
        ${maybeDefault(field)}
      }
    `;
  });

  dbMetadata.manyToOnes.forEach((m2o) => {
    const { fieldName, columnName, notNull, otherEntity, otherFieldName, derived, dbType } = m2o;
    const otherTagName = config.entities[otherEntity.name].tag;
    const physical = (dbMetadata.physicalMetadata ?? dbMetadata).manyToOnes.find(
      (field) => field.columnName === columnName,
    );
    const otherMetadata =
      physical?.otherEntity.name === otherEntity.name
        ? code`${columnRef(m2o)}.idMetadata!`
        : code`() => ${otherEntity.metaName}`;
    fields[fieldName] = code`
      {
        kind: "m2o",
        fieldName: "${fieldName}",
        fieldIdName: "${fieldName}Id",
        derived: ${!derived ? false : `"${derived}"`},
        required: ${notNull},
        otherMetadata: ${otherMetadata},
        otherFieldName: "${otherFieldName}",
        serde: new ${SimpleFieldSerde}("${fieldName}", ${columnRef(m2o, code`new ${KeySerde}("${otherTagName}", "${dbType}")`, columnArgs(m2o, dbMetadata, code`() => ${otherEntity.metaName}`))}),
        immutable: false,
        ${maybeDefault(m2o)}
      }
    `;
  });

  dbMetadata.oneToManys.forEach((o2m) => {
    const { fieldName, singularName, otherEntity, otherFieldName, otherColumnName } = o2m;
    fields[fieldName] = code`
      {
        kind: "o2m",
        fieldName: "${fieldName}",
        fieldIdName: "${singularName}Ids",
        required: false,
        otherMetadata: () => ${otherEntity.metaName},
        otherFieldName: "${otherFieldName}",
        otherColumnName: "${otherColumnName}",
        serde: undefined,
        immutable: false,
        ${maybeOrderBy(o2m)}
        ${maybeSoftDeletes(o2m)}
      }
    `;
  });

  dbMetadata.largeOneToManys.forEach((o2m) => {
    const { fieldName, singularName, otherEntity, otherFieldName, otherColumnName } = o2m;
    fields[fieldName] = code`
      {
        kind: "lo2m",
        fieldName: "${fieldName}",
        fieldIdName: "${singularName}Ids",
        required: false,
        otherMetadata: () => ${otherEntity.metaName},
        otherFieldName: "${otherFieldName}",
        otherColumnName: "${otherColumnName}",
        serde: undefined,
        immutable: false,
      }
    `;
  });

  dbMetadata.manyToManys.forEach((m2m) => {
    const { fieldName, singularName, otherEntity, otherFieldName, derived } = m2m;
    fields[fieldName] = code`
      {
        kind: "m2m",
        fieldName: "${fieldName}",
        fieldIdName: "${singularName}Ids",
        required: false,
        derived: ${derived === "async" ? `"async"` : derived === "otherSide" ? `"otherSide"` : "false"},
        otherMetadata: () => ${otherEntity.metaName},
        otherFieldName: "${otherFieldName}",
        serde: undefined,
        immutable: false,
        joinTableName: "${m2m.joinTableName}",
        columnNames: ["${m2m.columnName}", "${m2m.otherColumnName}"],
        hasJoinTableId: ${m2m.hasJoinTableId},
        ${maybeSoftDeletes(m2m)}
      }
    `;
  });

  dbMetadata.manyToManyEnums.forEach((m2m) => {
    const { fieldName, enumDetailType } = m2m;
    fields[fieldName] = code`
      {
        kind: "m2mEnum",
        fieldName: "${fieldName}",
        fieldIdName: undefined,
        required: false,
        derived: false,
        enumDetailType: ${enumDetailType},
        serde: undefined,
        immutable: false,
        joinTableName: "${m2m.joinTableName}",
        columnNames: ["${m2m.columnName}", "${m2m.otherColumnName}"],
        hasJoinTableId: ${m2m.hasJoinTableId},
      }
    `;
  });

  dbMetadata.oneToOnes.forEach((o2o) => {
    const { fieldName, otherEntity, otherFieldName, otherColumnName } = o2o;
    fields[fieldName] = code`
      {
        kind: "o2o",
        fieldName: "${fieldName}",
        fieldIdName: "${fieldName}Id",
        required: false,
        otherMetadata: () => ${otherEntity.metaName},
        otherFieldName: "${otherFieldName}",
        otherColumnName: "${otherColumnName}",
        serde: undefined,
        immutable: false,
      }
    `;
  });

  dbMetadata.polymorphics.forEach((p) => {
    const { fieldName, notNull, components } = p;
    components.forEach((component) =>
      columnRef(
        component,
        code`new ${KeySerde}("${config.entities[component.otherEntity.name].tag}", "${dbMeta.entitiesByName[component.otherEntity.name].primaryKey.columnType}")`,
        code`true, false, false, false, false, () => ${component.otherEntity.metaName}`,
      ),
    );
    fields[fieldName] = code`
      ${polymorphicField}("${fieldName}", ${notNull}, [${components.map((component) => {
        const owner = dbMeta.entitiesByName[component.columnOwner.name];
        const physical = (owner.physicalMetadata ?? owner).polymorphics
          .flatMap((field) => field.components)
          .find((c) => c.columnName === component.columnName)!;
        const target =
          physical.otherEntity.name === component.otherEntity.name
            ? ""
            : code`, () => ${component.otherEntity.metaName}`;
        return code`new ${PolyComponent}(${columnRef(component)}, ${q(component.otherFieldName)}${target}),`;
      })}])
    `;
  });

  return fields;
}

/** Emits constructor arguments using codegen's existing column facts. */
function columnArgs(
  column: Pick<PrimitiveField, "columnNotNull" | "columnGenerated"> & Partial<Pick<PrimitiveField, "columnDefault">>,
  meta: EntityDbMetadata,
  idMetadata?: Code,
): Code {
  const insertOptional = column === meta.createdAt || column === meta.updatedAt;
  return code`${!column.columnNotNull}, ${column.columnDefault != null && !column.columnGenerated}, ${column.columnGenerated}, ${insertOptional}, true, ${idMetadata ?? "undefined"}`;
}

/** Declares all physical codecs by their SQL API names before any domain metadata; ID targets remain lazy. */
export function generateColumnDeclarations(config: Config, dbMeta: DbMetadata, meta: EntityDbMetadata): Code {
  if (meta.inheritanceType === "sti" && meta.baseClassName) return code``;
  const columns: Record<string, Code> = {};
  generateFields(config, dbMeta, meta.physicalMetadata ?? meta, (column, codec, args) => {
    const columnName = column.columnName;
    const apiName = camelCase(columnName);
    if (codec) columns[apiName] = code`new ${Column}(${q(columnName)}, ${args}, ${codec})`.asOneline();
    return code`${meta.entity.metaName}Columns[${q(apiName)}]`;
  });
  for (const column of (meta.physicalMetadata ?? meta).ignoredColumns) {
    const apiName = camelCase(column.columnName);
    columns[apiName] =
      code`new ${Column}(${q(column.columnName)}, ${columnArgs(column, meta)}, ${primitiveColumnCodec(config, column)})`.asOneline();
  }
  return code`const ${meta.entity.metaName}Columns = ${columns} satisfies ${ColumnDescriptors};`;
}

/** Emits a direct reference to a descriptor by its SQL API name. */
function columnReference(column: Pick<PrimitiveField, "columnName" | "columnOwner">): Code {
  return code`${column.columnOwner.metaName}Columns[${q(camelCase(column.columnName))}]`;
}

function maybeDefault(f: { hasConfigDefault: boolean; columnDefault?: number | boolean | string | null }): Code | "" {
  return f.hasConfigDefault ? code`default: "config",` : f.columnDefault != null ? code`default: "schema",` : "";
}

function maybeOrderBy(f: OneToManyField): Code | "" {
  return f.orderBy ? code`orderBy: { field: "${f.orderBy.field}", direction: "${f.orderBy.direction}" },` : "";
}

/** Emits the `softDeletes` config, i.e. `softDeletes: "include",`, for relations that opt out of hiding soft-deletes. */
function maybeSoftDeletes(f: { softDeletes: "include" | "exclude" | undefined }): Code | "" {
  return f.softDeletes ? code`softDeletes: "${f.softDeletes}",` : "";
}

/** We sanitize/cleanStringValue all varchars, unless opted out by the column default/arrays/custom serdes. */
function maybeSanitize(
  config: Config,
  f: { columnType: DatabaseColumnType; columnDefault?: any; isArray: boolean; customSerde: any },
): Code | "" {
  // Only strings need to maybe turn off their cleanStringValue sanitization, if the default="" or its an array
  return isString(config, f.columnType) && (f.columnDefault === "''" || f.isArray || f.customSerde)
    ? code`sanitize: false,`
    : "";
}

function isString(config: Config, columnType: DatabaseColumnType): boolean {
  return mapSimpleDbTypeToTypescriptType(config, columnType) === "string";
}

/** Uses domain codecs for modeled fields and the same native conversions for unmodeled columns. */
function primitiveColumnCodec(config: Config, column: PrimitiveField): Code {
  const { columnType, customSerde, superstruct, zodSchema, isArray } = column;
  if (customSerde) {
    return isArray
      ? code`new ${CustomSerdeAdapter}( "${columnType}[]", ${customSerde}, true)`
      : code`new ${CustomSerdeAdapter}( "${columnType}", ${customSerde})`;
  }
  if (superstruct) return code`new ${SuperstructSerde}( ${superstruct})`;
  if (zodSchema) return code`new ${ZodSerde}( ${zodSchema})`;
  if (columnType === "numeric" || columnType === "decimal") {
    return isArray ? code`new ${DecimalToNumberSerde}(true)` : code`new ${DecimalToNumberSerde}()`;
  }
  if (columnType === "jsonb") return code`new ${JsonSerde}()`;
  if (columnType === "vector") return code`new ${VectorSerde}()`;
  if (column.rawFieldType === "bigint") {
    return isArray ? code`new ${BigIntSerde}(true)` : code`new ${BigIntSerde}()`;
  }

  let serdeType: Import;
  if (columnType === "date") {
    serdeType = config.temporal ? PlainDateSerde : DateSerde;
  } else if (columnType === "timestamp without time zone") {
    serdeType = config.temporal ? PlainDateTimeSerde : DateSerde;
  } else if (columnType === "timestamp with time zone") {
    serdeType = config.temporal ? ZonedDateTimeSerde : DateSerde;
  } else if (columnType === "time without time zone") {
    serdeType = config.temporal ? PlainTimeSerde : PrimitiveSerde;
  } else {
    serdeType = PrimitiveSerde;
  }
  return isArray ? code`new ${serdeType}( "${columnType}[]", true)` : code`new ${serdeType}( "${columnType}")`;
}

/** Emits read protection only for configured fields, leaving ordinary reads on the default path. */
function maybeAssertUnchanged(config: Config, meta: EntityDbMetadata, fieldName: string): Code | "" {
  const assertUnchanged = config.entities[meta.name]?.fields?.[fieldName]?.assertUnchanged;
  if (assertUnchanged === "field") return code`assertUnchanged: "field",`;
  return assertUnchanged ? code`assertUnchanged: true,` : "";
}

/**
 * Reject configurations whose field reads cannot provide the promised protection.
 *
 * A misspelled or inherited field must not silently disable an invariant's read drift check.
 */
function validateAssertUnchangedFields(config: Config, meta: EntityDbMetadata): void {
  for (const [fieldName, field] of Object.entries(config.entities[meta.name]?.fields ?? {})) {
    if (!field.assertUnchanged) continue;

    // `fieldConfig`'s refine already rejects lazy and derived fields, except `"field"` on a ReactiveField.
    // Only codegen knows whether the name is a stored scalar of this entity, i.e. not a typo or a relation.
    const scalar = [...meta.primitives, ...meta.enums, ...meta.pgEnums].find((f) => f.fieldName === fieldName);
    if (!scalar) {
      throw new Error(
        `assertUnchanged on ${meta.name}.${fieldName} requires a stored scalar field declared on this entity`,
      );
    }

    let base = meta;
    while (base.baseType) base = base.baseType;
    if (!base.updatedAt) {
      throw new Error(`assertUnchanged on ${meta.name}.${fieldName} requires an updatedAt version field`);
    }
  }
}
