import { camelCase, pascalCase } from "change-case";
import pluralize from "pluralize";
import { type Code, type Import, code, imp, joinCode } from "ts-poet";

import { type Config } from "./config.ts";
import { type ParsedDoc, buildJSDocBlock, generatedTag } from "./docs/index.ts";
import {
  type DbMetadata,
  type Entity,
  type EntityDbMetadata,
  type EnumField,
  type ManyToOneField,
  type PgEnumField,
  type PolymorphicField,
  type PrimitiveField,
  type PrimitiveTypescriptType,
  getFieldReadIndexes,
} from "./EntityDbMetadata.ts";
import { type ScopeMember } from "./findEntityScopes.ts";
import { getStiEntities } from "./inheritance.ts";
import { keywords } from "./keywords.ts";
import {
  BaseEntity,
  BooleanFilter,
  BooleanGraphQLFilter,
  Changes,
  Collection,
  ConfigApi,
  DeepPartialOrNull,
  EntityFilter,
  EntityGraphQLFilter,
  EntityManager,
  EntityMetadata,
  EnumCollection,
  FieldsOf,
  FilterOf,
  Flavor,
  GraphQLFilterOf,
  IdOf,
  JsonPayload,
  LargeCollection,
  LazyField,
  Lens,
  LoadHint,
  Loaded,
  ManyToOneReference,
  MaybeAbstractEntityConstructor,
  OneToOneReference,
  OptsOf,
  OrderBy,
  PartialOrNull,
  PolymorphicReference,
  ProjectEntity,
  ReactiveField,
  ReactiveManyToMany,
  ReactiveManyToManyOtherSide,
  ReactiveReference,
  ReadOnlyCollection,
  RelationsOf,
  SSAssert,
  Scope,
  TaggedId,
  ToJsonHint,
  ValidJsonHint,
  ValidLoadHint,
  ValueFilter,
  ValueGraphQLFilter,
  Zod,
  cannotBeUpdated,
  failNoIdYet,
  getColdField,
  hasEnumCollection,
  hasLargeMany,
  hasLargeManyToMany,
  hasLazyField,
  hasMany,
  hasManyToMany,
  hasOne,
  hasOnePolymorphic,
  hasOneToOne,
  hasReactiveManyToManyOtherSide,
  hasRecursiveChildren,
  hasRecursiveM2m,
  hasRecursiveParents,
  isEntity,
  isLoaded,
  keyToTaggedId,
  loadLens,
  mustBeSubType,
  newChangesProxy,
  newRequiredLazyFieldRule,
  newRequiredRule,
  newScopeFn,
  nowUTC,
  setField,
  setOpts,
  toJSON,
  updatePartial,
} from "./symbols.ts";
import { tsdocComments } from "./tsdoc.ts";
import { assertNever, fail, q, uncapitalize } from "./utils.ts";

const { plural } = pluralize;

export interface ColumnMetaData {
  fieldType: PrimitiveTypescriptType;
}

// A local type just for tracking abstract vs. concrete relations
type Relation =
  // I.e. `abstract ReactiveReference` that the user must implement
  | { kind: "abstract"; fieldName: string; line: Code; comment?: string }
  // I.e. a `get author(): ManyToOne<...>`
  | { kind: "concrete"; fieldName: string; decl: Code; init: Code; comment?: string }
  // I.e. a `get author(): { super.author as ... }`
  | { kind: "super"; fieldName: string; decl: Code; comment?: string };

/** Creates the base class with the boilerplate annotations. */
export function generateEntityCodegenFile(
  config: Config,
  dbMeta: DbMetadata,
  meta: EntityDbMetadata,
  scopeMembers: ScopeMember[] = [],
  docs?: ParsedDoc,
): Code {
  const { entitiesByName: metasByName } = dbMeta;
  const { entity, tagName } = meta;
  const entityName = entity.name;

  // Per-field `.md` docs to inject as JSDocs on the codegen'd getters/relations (empty if docs are off)
  const fieldDocs = docs?.fields ?? {};

  // Avoid using `do` as a variable name b/c it's a reserved keyword
  const varName = keywords.includes(tagName) ? uncapitalize(entityName) : tagName;

  const readIndexes = getFieldReadIndexes(meta);
  // Families with more than 32 tracked fields need extra __readFieldsN words on their root type.
  const extraReadWords = meta.baseClassName
    ? []
    : Array.from(
        { length: Math.ceil(readIndexes.size / 32) - 1 },
        (_, word) => code`declare protected __readFields${word + 1}: number;`,
      );
  const primitives = createPrimitives(meta, entity, fieldDocs, readIndexes); // Add the primitives
  primitives.push(...createRegularEnums(meta, entity, fieldDocs, readIndexes)); // Add ManyToOne enums
  primitives.push(...createArrayEnums(meta, fieldDocs, readIndexes)); // Add integer[] enums
  primitives.push(...createPgEnums(meta, fieldDocs, readIndexes)); // Add native enums
  const relations = createRelations(config, meta, entity);

  const configName = `${camelCase(entityName)}Config`;
  const scopeFnName = `${camelCase(entityName)}Scope`;
  const metadata = imp(`${camelCase(entityName)}Meta@./entities.ts`);

  const contextType = config.contextType ? imp(`t:${config.contextType}`) : "{}";
  const factoryMethod = imp(`new${entity.name}@./entities.ts`);

  const idType = getIdType(config);
  const idDbType = meta.primaryKey.columnType === "int" ? "number" : "string";
  const idMaybeCode = generateIdMaybeBody(config, meta, entity);
  const idTaggedMaybeCode = generateIdTaggedMaybeBody(config, readIndexes, metadata);

  const maybeSoftDeleteMethods = meta.deletedAt
    ? code`
    get isSoftDeletedEntity(): boolean {
      return this.${meta.deletedAt.fieldName} !== undefined;
    }

    softDelete(): void {
      if (this.isSoftDeletedEntity) return;
      this.${meta.deletedAt.fieldName} = ${nowUTCCall(config, meta.deletedAt)};
    }
  `
    : "";

  // Set up the codegen artifacts to extend from the base type if necessary
  const baseEntity = dbMeta.entities.find((e) => e.name === meta.baseClassName);
  const subEntities = dbMeta.entities.filter((e) => e.baseClassName === meta.name);
  const base = baseEntity?.entity.typeSymbol ?? code`${BaseEntity}<${EntityManager}, ${idType}, ${idDbType}>`;
  // CTI subtype ids have their own SQL defaults, unlike the base table's sequence-backed ids.
  // Locally redeclared fields also replace base policies when STI strengthens notNull.
  const maybeBaseFields = baseEntity
    ? code`extends Omit<${imp("t:" + baseEntity.entity.fieldsName + "@./entities.ts")}, "id"${[
        ...meta.primitives,
        ...meta.enums,
        ...meta.pgEnums,
        ...meta.manyToOnes,
      ]
        .filter((field) =>
          [...baseEntity.primitives, ...baseEntity.enums, ...baseEntity.pgEnums, ...baseEntity.manyToOnes].some(
            (baseField) => baseField.fieldName === field.fieldName,
          ),
        )
        .map((field) => code` | "${field.fieldName}"`)}>`
    : "";
  const maybeBaseOpts = baseEntity ? code`extends ${baseEntity.entity.optsType}` : "";
  const physical = meta.physicalMetadata ?? meta;
  const sharedTable = meta.inheritanceType === "sti" && baseEntity;
  const columns = sharedTable ? {} : generateColumnsType(physical);
  const maybeBaseColumns = sharedTable ? code`extends ${imp(`t:${baseEntity.name}Columns@./entities.ts`)}` : "";
  const maybeBaseIdOpts = baseEntity
    ? code`extends ${imp("t:" + baseEntity.entity.idsOptsName + "@./entities.ts")}`
    : "";
  const maybeBaseFilter = baseEntity
    ? code`extends ${imp("t:" + baseEntity.entity.filterName + "@./entities.ts")}`
    : "";
  const maybeBaseGqlFilter = baseEntity
    ? code`extends ${imp("t:" + baseEntity.entity.graphqlFilterName + "@./entities.ts")}`
    : "";
  const maybeBaseOrder = baseEntity ? code`extends ${baseEntity.entity.orderType}` : "";
  const maybeBaseFactoryExtras = baseEntity
    ? code`extends ${imp("t:" + baseEntity.entity.factoryExtrasName + "@./entities.ts")}`
    : "";
  const maybePreventBaseTypeInstantiation = meta.abstract
    ? code`
    if (this.constructor === ${entity.type} && !(em as any).fakeInstance) {
      throw new Error(\`${entity.type} must be instantiated via a subtype\`);
    }`
    : "";

  let maybeOtherTypeChanges;
  if (subEntities.length > 0) {
    maybeOtherTypeChanges = joinCode(
      // Pass `K = keyof Publisher | keyof SmallPublisher | keyof LargePublisher` to `changes` so that
      // our subtypes can have `SmallPublisher.changes(): Changes<SmallPublisher>` be covariant, which
      // will break if it adds a key to `Changes.fields` that `Publisher.changes()` does not include.
      //
      // type A1 = { foo: 1 | 2 };
      // type A2 = { foo: 1 | 2 | 3 };
      // type A3 = A2 extends A1 ? 1 : 2;
      //
      // A3 will be 2 because the extra 3 breaks code written against A1.foo.
      //
      // So essentially we're pre-emptively our subtypes "3".
      [
        code`, `,
        ...[meta, ...subEntities].map(
          (e) => code`keyof (${FieldsOf}<${e.entity.type}> & ${RelationsOf}<${e.entity.type}>)`,
        ),
      ],
      { on: "|" },
    );
  } else {
    maybeOtherTypeChanges = "";
  }

  let maybeOtherLoaded;
  if (baseEntity) {
    maybeOtherLoaded = code`| ${baseEntity.entity.type}`;
  } else {
    maybeOtherLoaded = "";
  }

  // In the `populate` overloads, keep each `hint` overload after its `opts` overload. TypeScript only explains why the
  // last overload with the right number of arguments failed. So for a misspelled key in `populate(hint)` or
  // `populate(hint, fn)`, it prints the message from `ValidLoadHint`.
  return code`
    export type ${entity.idName} = ${Flavor}<${idType}, "${baseEntity ? baseEntity.name : entityName}">;

    ${generatePolymorphicTypes(meta)}

    export interface ${entity.fieldsName} ${maybeBaseFields} {
      ${generateFieldsType(meta, idType)}
    }

    export interface ${entityName}Columns ${maybeBaseColumns} {
      ${Object.entries(columns).map(([name, descriptor]) => code`${camelCase(name)}: ${descriptor};`)}
    }

    export interface ${entity.optsName} ${maybeBaseOpts} {
      ${generateOptsFields(meta)}
    }

    export interface ${entity.idsOptsName} ${maybeBaseIdOpts} {
      ${generateOptIdsFields(meta)}
    }

    export interface ${entity.filterName} ${maybeBaseFilter} {
      ${generateFilterFields(metasByName, meta)}
    }

    export interface ${entity.graphqlFilterName} ${maybeBaseGqlFilter} {
      ${generateGraphQLFilterFields(metasByName, meta)}
    }

    export interface ${entity.orderName} ${maybeBaseOrder} {
      ${generateOrderFields(meta)}
    }

    export interface ${entity.factoryExtrasName} ${maybeBaseFactoryExtras} {
      ${generateFactoryExtrasType(meta)}
    }

    export interface ${entity.scopesName} {
      ${scopeMembers.map((member) => code`${member.name}: ${member.type};`)}
    }

    export type ${entity.scopeName} = ${Scope}<${entity.type}, ${entity.scopesName}>;

    export const ${configName} = new ${ConfigApi}<${entity.type}, ${contextType}>();

    export const ${scopeFnName} = ${newScopeFn}<${entity.type}, ${entity.scopeName}>("${entityName}");

    ${generateDefaultValidationRules(dbMeta, meta, configName)}
    ${generateDefaultValues(config, meta, configName)};

    declare module "joist-core" {
      interface TypeMap {
        ${entityName}: {
          entityType: ${entityName};
          filterType: ${entity.filterName};
          gqlFilterType: ${entity.graphqlFilterName};
          orderType: ${entity.orderName};
          optsType: ${entity.optsName};
          fieldsType: ${entity.fieldsName};
          columnsType: ${entityName}Columns;
          inheritanceType: ${meta.inheritanceType ? code`"${meta.inheritanceType}"` : "never"};
          supportsEmExecute: ${!meta.inheritanceType && meta.supportsEmExecute === true};
          optIdsType: ${entity.idsOptsName};
          factoryExtrasType: ${entity.factoryExtrasName};
          factoryOptsType: Parameters<typeof ${factoryMethod}>[1];
        };
      }
    }

    export abstract class ${entityName}Codegen extends ${base} implements ${ProjectEntity} {
      static readonly tagName = "${tagName}";
      static readonly metadata: ${EntityMetadata}<${entity.type}>;

      ${extraReadWords}

      declare readonly __type: {
        ${baseEntity ? `0: "${baseEntity.name}",` : ""}
        ${baseEntity ? 1 : 0}: "${entityName}", 
      };

      ${relations
        .filter((r) => r.kind === "abstract")
        .map((r) => {
          return code`${relationDocBlock(fieldDocs, r.fieldName, entityName)}${r.line}${maybeComment(r.comment)}`;
        })}
      ${relations
        .filter((r) => r.kind === "concrete")
        .map((r) => {
          return code`${relationDocBlock(fieldDocs, r.fieldName, entityName)}readonly ${r.fieldName}: ${r.decl} = ${r.init};${maybeComment(r.comment)}`;
        })}
      ${relations
        .filter((r) => r.kind === "super")
        .map((r) => {
          return code`${relationDocBlock(fieldDocs, r.fieldName, entityName)}declare readonly ${r.fieldName}: ${r.decl};${maybeComment(r.comment)}`;
        })}

      get id(): ${entity.idName} {
        return this.idMaybe ?? ${failNoIdYet}("${entityName}");
      }

      get idMaybe(): ${entity.idName} | undefined {
        ${idMaybeCode}
      }

      get idTagged(): ${TaggedId} {
        return this.idTaggedMaybe || ${failNoIdYet}("${entityName}");
      }

      get idTaggedMaybe(): ${TaggedId} | undefined {
        ${idTaggedMaybeCode}
      }

      get idDbMaybe(): ${idDbType} | undefined {
        return ${fieldReadExpression(readIndexes, "id")};
      }

      ${primitives}    

      ${tsdocComments.entity.setPartial}
      set(opts: Partial<${entity.optsName}>): void {
        ${setOpts}(this as any as ${entityName}, opts);
      }

      ${tsdocComments.entity.setPartial}
      setPartial(opts: ${PartialOrNull}<${entity.optsName}>): void {
        ${setOpts}(this as any as ${entityName}, opts as ${OptsOf}<${entityName}>, { partial: true });
      }

      ${tsdocComments.entity.setDeepPartial}
      setDeepPartial(opts: ${DeepPartialOrNull}<${entityName}>): Promise<void> {
        return ${updatePartial}(this as any as ${entityName}, opts);
      }

      ${tsdocComments.entity.changes}
      get changes(): ${Changes}<${entityName}${maybeOtherTypeChanges}> {
        return ${newChangesProxy}(this) as any;
      }

      ${maybeSoftDeleteMethods}

      ${tsdocComments.entity.load}
      load<U, V>(fn: (lens: ${Lens}<${entity.type}>) => ${Lens}<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
        return ${loadLens}(this as any as ${entityName}, fn, opts);
      }

      populate<const H extends ${LoadHint}<${entityName}>>(opts: { hint: H & ${ValidLoadHint}<${entityName}, H>, forceReload?: boolean }): Promise<${Loaded}<${entityName}, H>>;
      ${tsdocComments.entity.populate}
      populate<const H extends ${LoadHint}<${entityName}>>(hint: H & ${ValidLoadHint}<${entityName}, H>): Promise<${Loaded}<${entityName}, H>>;
      populate<const H extends ${LoadHint}<${entityName}>, V>(opts: { hint: H & ${ValidLoadHint}<${entityName}, H>, forceReload?: boolean }, fn: (${varName}: Loaded<${entityName}, H>) => V): Promise<V>;
      populate<const H extends ${LoadHint}<${entityName}>, V>(hint: H & ${ValidLoadHint}<${entityName}, H>, fn: (${varName}: Loaded<${entityName}, H>) => V): Promise<V>;
      populate<const H extends ${LoadHint}<${entityName}>, V>(hintOrOpts: any, fn?: (${varName}: Loaded<${entityName}, H>) => V): Promise<${Loaded}<${entityName}, H> | V> {
        return this.em.populate(this as any as ${entityName}, hintOrOpts, fn);
      }

      ${tsdocComments.entity.isLoaded}
      isLoaded<const H extends ${LoadHint}<${entityName}>>(hint: H): this is ${Loaded}<${entityName}${maybeOtherLoaded}, H> {
        return ${isLoaded}(this as any as ${entityName}, hint);
      }

      ${tsdocComments.entity.toJSON}
      toJSON(): object;
      toJSON<const H extends ${ToJsonHint}<${entityName}>>(hint: H & ${ValidJsonHint}<${entityName}, H>): Promise<${JsonPayload}<${entityName}, H>>;
      toJSON(hint?: any): object {
        return !hint || typeof hint === "string" ? super.toJSON() : ${toJSON}(this, hint);
      }
    }
  `;
}

function fieldHasDefaultValue(field: PrimitiveField | EnumField | PgEnumField): boolean {
  let { columnDefault } = field;
  // If there's no default at all, return false
  if (columnDefault === null) {
    return false;
  }
  // Even though default is defined as a `number | boolean | string | null`, in reality pg-structure
  // only ever returns a `string | null`, so we handle that here
  columnDefault = columnDefault.toString();
  const fieldType = field.kind === "primitive" ? field.fieldType : "number";
  // Try to validate that we actually got a primitive value and not arbitrary SQL
  return (
    (fieldType === "number" && !isNaN(parseInt(columnDefault))) ||
    (fieldType === "bigint" && !isNaN(parseInt(columnDefault))) ||
    (fieldType === "string" && /^'.*'$/.test(columnDefault)) ||
    (fieldType === "boolean" && ["true", "false"].includes(columnDefault))
  );
}

function generatePolymorphicTypes(meta: EntityDbMetadata) {
  return meta.polymorphics.flatMap((pf) => [
    code`export type ${pf.fieldType} = ${pf.components.map((c) => code`| ${c.otherEntity.type}`)};`,
    code`export function get${pf.fieldType}Constructors(): ${MaybeAbstractEntityConstructor}<${pf.fieldType}>[] {
      return [${pf.components.map((c) => code`${c.otherEntity.typeSymbol},`)}];
    }`,
    code`export function is${pf.fieldType}(maybeEntity: unknown): maybeEntity is ${pf.fieldType} {
      return ${isEntity}(maybeEntity) && get${pf.fieldType}Constructors().some((type) => maybeEntity instanceof type);
    }`,
  ]);
}

function generateDefaultValues(config: Config, meta: EntityDbMetadata, configName: string): Code[] {
  // Skip sync defaults b/c we'll just stomp the getter; leave async in case they're RQFs
  // where the row must fundamentally be inserted with a dummy value before the real value is calced.
  function notSync(field: PrimitiveField | EnumField): boolean {
    return "derived" in field && field.derived !== "sync";
  }

  const primitives = meta.primitives
    .filter((field) => fieldHasDefaultValue(field))
    .filter(notSync)
    .map(({ fieldName, columnDefault }) => {
      return code`${configName}.setDefault("${fieldName}", ${columnDefault});`;
    });
  const pgEnums = meta.pgEnums
    .filter((field) => !!field.columnDefault)
    .map(({ fieldName, columnDefault }) => {
      return code`${configName}.setDefault("${fieldName}", ${columnDefault});`;
    });
  const enums = meta.enums
    .filter((field) => !!field.columnDefault && !field.isArray)
    .filter(notSync)
    .map(({ fieldName, columnDefault, enumRows, enumType, columnName }) => {
      const defaultRow =
        enumRows.find((r) => r.id === Number(columnDefault)) ||
        fail(`Invalid default value ${columnDefault} for ${meta.tableName}.${columnName}`);
      return code`${configName}.setDefault("${fieldName}", ${enumType}.${pascalCase(defaultRow.code)});`;
    });
  return [...primitives, ...enums, ...pgEnums];
}

function generateDefaultValidationRules(db: DbMetadata, meta: EntityDbMetadata, configName: string): Code[] {
  // Add required rules for all not-null columns
  const fields = [...meta.primitives, ...meta.enums, ...meta.manyToOnes, ...meta.polymorphics];
  const rules = fields
    .filter((p) => p.notNull)
    .map((p) => {
      const { fieldName } = p;
      const isReactive = "derived" in p && p.derived === "async";
      if ("lazy" in p && p.lazy) {
        // Lazy columns use a rule that won't force-load (or falsely fail) an unloaded value on a persisted entity
        return code`${configName}.addRule(${newRequiredLazyFieldRule}("${fieldName}"));`;
      } else if (isReactive) {
        return code`${configName}.addRule("${fieldName}", ${newRequiredRule}("${fieldName}"));`;
      } else {
        return code`${configName}.addRule(${newRequiredRule}("${fieldName}"));`;
      }
    });
  // Add STI discriminator cannot change
  if (meta.stiDiscriminatorField) {
    const field = meta.enums.find((e) => e.fieldName === meta.stiDiscriminatorField) ?? fail("STI field not found");
    rules.push(code`${configName}.addRule(${cannotBeUpdated}("${field.fieldName}"));`);
  }
  // Add STI type must match
  const stiEntities = getStiEntities(db.entities);
  if (stiEntities.size > 0) {
    for (const m2o of meta.manyToOnes) {
      // The `m2o.otherEntity` may already be pointing at the subtype, but stiEntities has subtypes in it as well...
      const target = stiEntities.get(m2o.otherEntity.name);
      if (target && m2o.otherEntity.name !== target.base.name) {
        rules.push(code`${configName}.addRule("${m2o.fieldName}", ${mustBeSubType}("${m2o.fieldName}"));`);
      }
    }
  }
  // Add subtype specialization must match
  if (meta.baseType) {
    meta.manyToOnes
      .filter((m2o) =>
        meta.baseType?.manyToOnes?.find(
          (o) => o.fieldName === m2o.fieldName && o.otherEntity.name !== m2o.otherEntity.name,
        ),
      )
      .forEach((m2o) => {
        rules.push(code`${configName}.addRule("${m2o.fieldName}", ${mustBeSubType}("${m2o.fieldName}"));`);
      });
  }
  return rules;
}

// Make our opts type
function generateOptsFields(meta: EntityDbMetadata): Code[] {
  const primitives = meta.primitives.map((field) => {
    const { fieldName, fieldType, notNull, derived } = field;
    if (derived) return code``;
    return code`${fieldName}${maybeOptionalOrDefault(field)}: ${fieldType}${maybeUnionNull(notNull)};`;
  });
  const enums = meta.enums.map((field) => {
    const { fieldName, enumType, notNull, isArray, derived } = field;
    if (meta.stiDiscriminatorField === fieldName || derived) {
      // Don't include the discriminator as an opt b/c we'll infer it from the instance type
      return code``;
    } else if (isArray) {
      // Arrays are always optional and we'll default to `[]`
      return code`${fieldName}?: ${enumType}[];`;
    } else {
      return code`${fieldName}${maybeOptionalOrDefault(field)}: ${enumType}${maybeUnionNull(notNull)};`;
    }
  });
  const pgEnums = meta.pgEnums.map((field) => {
    const { fieldName, enumType, notNull } = field;
    return code`${fieldName}${maybeOptionalOrDefault(field)}: ${enumType}${maybeUnionNull(notNull)};`;
  });
  const m2o = meta.manyToOnes
    .filter(({ derived }) => !derived) // Skip ReactiveReferences (derived m2o)
    // If a `group: { subType: SmallPublisherGroup }` is specializing this relation, that's
    // fine for most things, but not the `SmallPublisherOpts`, b/c it will break the contravariance
    // of `Publisher.setOpts` and `SmallPublisher.setOpts`
    .filter(({ fieldName }) => !meta.baseType?.manyToOnes.find((o) => o.fieldName === fieldName))
    .map((field) => {
      const { fieldName, otherEntity, notNull } = field;
      const maybeNull = maybeUnionNull(notNull);
      return code`${fieldName}${maybeOptionalOrDefault(field)}: ${otherEntity.type} | ${otherEntity.idType} ${maybeNull};`;
    });
  const o2o = meta.oneToOnes.map(({ fieldName, otherEntity }) => {
    return code`${fieldName}?: ${otherEntity.type} | null;`;
  });
  const o2m = meta.oneToManys.map(({ fieldName, otherEntity }) => {
    return code`${fieldName}?: ${otherEntity.type}[];`;
  });
  const m2m = meta.manyToManys
    .filter(({ derived }) => !derived) // Skip ReactiveManyToManys
    .map(({ fieldName, otherEntity }) => {
      return code`${fieldName}?: ${otherEntity.type}[];`;
    });
  const m2mEnum = meta.manyToManyEnums.map(({ fieldName, enumType }) => {
    return code`${fieldName}?: ${enumType}[];`;
  });
  const polys = meta.polymorphics.map((field) => {
    const { fieldName, notNull, fieldType } = field;
    return code`${fieldName}${maybeOptionalOrDefault(field)}: ${fieldType};`;
  });
  return [...primitives, ...enums, ...pgEnums, ...m2o, ...polys, ...o2o, ...o2m, ...m2m, ...m2mEnum];
}

// Make our fields type
function generateFieldsType(meta: EntityDbMetadata, idType: "string" | "number"): Code[] {
  const id = code`id: { kind: "primitive"; type: ${idType}; unique: ${true}; nullable: never; };`;
  const primitives = meta.primitives.map((field) => {
    const { fieldName, fieldType, notNull, unique, derived } = field;
    return code`${fieldName}: { kind: "primitive"; type: ${fieldType}; unique: ${unique}; nullable: ${undefinedOrNever(
      notNull,
    )}, derived: ${derived !== false}; };`;
  });
  const enums = meta.enums.map((field) => {
    const { fieldName, enumType, notNull, isArray, hasTransitions } = field;
    if (isArray) {
      // Arrays are always optional and we'll default to `[]`
      return code`${fieldName}: { kind: "enum"; type: ${enumType}[]; nullable: never; };`;
    } else if (hasTransitions) {
      // Lets transition tables and matches use accessor names, i.e. `Draft` instead of `AuthorStatus.Draft`
      return code`${fieldName}: { kind: "enum"; type: ${enumType}; nullable: ${undefinedOrNever(notNull)}; accessors: keyof typeof ${enumType}; };`;
    } else {
      return code`${fieldName}: { kind: "enum"; type: ${enumType}; nullable: ${undefinedOrNever(notNull)}; };`;
    }
  });
  const pgEnums = meta.pgEnums.map((field) => {
    const { fieldName, enumType, notNull } = field;
    const nullable = undefinedOrNever(notNull);
    return code`${fieldName}: { kind: "enum"; type: ${enumType}; nullable: ${nullable}; native: true; };`;
  });
  const m2o = meta.manyToOnes.map((field) => {
    const { fieldName, otherEntity, notNull, derived } = field;
    return code`${fieldName}: { kind: "m2o"; type: ${otherEntity.type}; nullable: ${undefinedOrNever(
      notNull,
    )}, derived: ${derived !== false}; };`;
  });
  const polys = meta.polymorphics.map((field) => {
    const { fieldName, notNull, fieldType } = field;
    return code`${fieldName}: { kind: "poly"; type: ${fieldType}; nullable: ${undefinedOrNever(notNull)} };`;
  });
  const m2m = meta.manyToManys.map(({ fieldName, otherEntity }) => {
    return code`${fieldName}: { kind: "m2m"; type: ${otherEntity.type} };`;
  });
  const m2mEnum = meta.manyToManyEnums.map(({ fieldName, enumType }) => {
    return code`${fieldName}: { kind: "m2mEnum"; type: ${enumType} };`;
  });
  const o2m = meta.oneToManys.map(({ fieldName, otherEntity }) => {
    return code`${fieldName}: { kind: "o2m"; type: ${otherEntity.type} };`;
  });
  const o2o = meta.oneToOnes.map((field) => {
    return code`${field.fieldName}: { kind: "o2o"; type: ${field.otherEntity.type} };`;
  });
  const lo2m = meta.largeOneToManys.map(({ fieldName, otherEntity }) => {
    return code`${fieldName}: { kind: "o2m"; type: ${otherEntity.type} };`;
  });
  return [id, ...primitives, ...enums, ...pgEnums, ...m2o, ...polys, ...m2m, ...m2mEnum, ...o2m, ...o2o, ...lo2m];
}

/**
 * Emits physical columns with domain value types and database nullability.
 * I.e. Comment.parent_book_id is an optional Book reference, not the CommentParent union.
 * fieldName identifies direct local domain filters; polymorphic components have no eligible name.
 * Polymorphic component writes remain unsupported, so their policies are conservative.
 */
function generateColumnsType(meta: EntityDbMetadata): Record<string, Code> {
  const columns: Record<string, Code> = {
    id: code`{ fieldName: "id"; type: ${IdOf}<${meta.entity.type}>; entity: ${meta.entity.type}; ${columnPolicyType(meta, meta.primaryKey)} }`,
  };
  for (const field of [...meta.primitives, ...meta.enums, ...meta.pgEnums, ...meta.manyToOnes]) {
    const policy = code`fieldName: "${field.fieldName}"; ${columnPolicyType(meta, field)}`;
    if (field.kind === "primitive") {
      columns[field.columnName] = code`{ type: ${field.fieldType}; ${policy} }`;
    } else if (field.kind === "m2o") {
      columns[field.columnName] =
        code`{ type: ${IdOf}<${field.otherEntity.type}>; entity: ${field.otherEntity.type}; ${policy} }`;
    } else {
      const array = field.kind === "enum" && field.isArray ? "[]" : "";
      columns[field.columnName] = code`{ type: ${field.enumType}${array}; ${policy} }`;
    }
  }
  for (const column of meta.ignoredColumns) {
    columns[column.columnName] =
      code`{ type: ${column.fieldType}; fieldName: never; ${columnPolicyType(meta, column)} }`;
  }
  for (const field of meta.polymorphics) {
    for (const component of field.components) {
      columns[component.columnName] =
        code`{ fieldName: never; type: ${IdOf}<${component.otherEntity.type}>; entity: ${component.otherEntity.type}; nullable: true; insert: "never"; update: false; }`;
    }
  }
  return columns;
}

/** Emits SQL write policy without using ORM defaults or derived-field restrictions. */
function columnPolicyType(
  meta: EntityDbMetadata,
  column: Pick<PrimitiveField, "columnNotNull" | "columnGenerated"> & Partial<Pick<PrimitiveField, "columnDefault">>,
): Code {
  const primaryKey = column === meta.primaryKey ? meta.primaryKey.columnType : undefined;
  const insert = column.columnGenerated
    ? "never"
    : !column.columnNotNull ||
        column.columnDefault != null ||
        column === meta.createdAt ||
        column === meta.updatedAt ||
        primaryKey === "int" ||
        primaryKey === "bigint"
      ? "optional"
      : "required";
  return code`nullable: ${!column.columnNotNull}; insert: "${insert}"; update: ${!primaryKey && !column.columnGenerated};`;
}

// We know the OptIds types are only used in partials, so we make everything optional.
// This especially needs to be the case b/c both `book: ...` and `bookId: ...` will be
// in the partial type and of course the caller will only be setting one.
function generateOptIdsFields(meta: EntityDbMetadata): Code[] {
  const m2o = meta.manyToOnes
    .filter(({ derived }) => !derived) // Skip ReactiveReferences
    .map(({ fieldName, otherEntity }) => {
      return code`${fieldName}Id?: ${otherEntity.idType} | null;`;
    });
  const o2o = meta.oneToOnes.map(({ fieldName, otherEntity }) => {
    return code`${fieldName}Id?: ${otherEntity.idType} | null;`;
  });
  const o2m = meta.oneToManys.map(({ singularName, otherEntity }) => {
    return code`${singularName}Ids?: ${otherEntity.idType}[] | null;`;
  });
  const m2m = meta.manyToManys
    .filter(({ derived }) => !derived) // Skip ReactiveManyToManys
    .map(({ singularName, otherEntity }) => {
      return code`${singularName}Ids?: ${otherEntity.idType}[] | null;`;
    });
  const polys = meta.polymorphics.map(({ fieldName, fieldType }) => {
    return code`${fieldName}Id?:  ${IdOf}<${fieldType}> | null;`;
  });
  return [...m2o, ...polys, ...o2o, ...o2m, ...m2m];
}

function generateFilterFields(metasByName: Record<string, EntityDbMetadata>, meta: EntityDbMetadata): Code[] {
  // Always allow filtering on null to do "child.id is null" for detecting "has no children"
  const maybeId = meta.baseClassName ? [] : [code`id?: ${ValueFilter}<${meta.entity.idName}, never> | null;`];
  const primitives = meta.primitives.map(({ fieldName, fieldType, notNull }) => {
    if (fieldType === "boolean") {
      return code`${fieldName}?: ${BooleanFilter}<${nullOrNever(notNull)}>;`;
    } else {
      return code`${fieldName}?: ${ValueFilter}<${fieldType}, ${nullOrNever(notNull)}>;`;
    }
  });
  const enums = meta.enums.map(({ fieldName, enumType, notNull, isArray }) => {
    const maybeArray = isArray ? "[]" : "";
    return code`${fieldName}?: ${ValueFilter}<${enumType}${maybeArray}, ${nullOrNever(notNull)}>;`;
  });
  const pgEnums = meta.pgEnums.map(({ fieldName, enumType, notNull }) => {
    return code`${fieldName}?: ${ValueFilter}<${enumType}, ${nullOrNever(notNull)}>;`;
  });
  const m2o = meta.manyToOnes.flatMap(({ fieldName, otherEntity, notNull }) => {
    const otherMeta = metasByName[otherEntity.name] ?? fail(`Could not find metadata for ${otherEntity.name}`);
    return [
      code`${fieldName}?: ${EntityFilter}<${otherEntity.type}, ${otherEntity.idType}, ${FilterOf}<${
        otherEntity.type
      }>, ${nullOrNever(notNull)}>;`,
      ...otherMeta.subTypes.map((st) => {
        return code`${fieldName}${st.name}?: ${EntityFilter}<${st.entity.type}, ${st.entity.idType}, ${FilterOf}<${
          st.entity.type
        }>, ${nullOrNever(notNull)}>;`;
      }),
    ];
  });
  const o2o = meta.oneToOnes.map(({ fieldName, otherEntity }) => {
    return code`${fieldName}?: ${EntityFilter}<${otherEntity.type}, ${otherEntity.idType}, ${FilterOf}<${otherEntity.type}>, null | undefined>;`;
  });
  const o2m = meta.oneToManys.flatMap(({ fieldName, otherEntity, otherColumnNotNull }) => {
    const otherMeta = metasByName[otherEntity.name] ?? fail(`Could not find metadata for ${otherEntity.name}`);
    return [
      code`${fieldName}?: ${EntityFilter}<${otherEntity.type}, ${otherEntity.idType}, ${FilterOf}<${otherEntity.type}>, null | undefined>;`,
      ...otherMeta.subTypes.map((st) => {
        return code`${fieldName}${st.name}?: ${EntityFilter}<${st.entity.type}, ${st.entity.idType}, ${FilterOf}<${
          st.entity.type
        }>, ${nullOrNever(otherColumnNotNull)}>;`;
      }),
    ];
  });
  const m2m = meta.manyToManys.map(({ fieldName, otherEntity }) => {
    return code`${fieldName}?: ${EntityFilter}<${otherEntity.type}, ${otherEntity.idType}, ${FilterOf}<${otherEntity.type}>, null | undefined>;`;
  });
  // Enum m2m filters are membership filters, e.g. `{ logoColors: Color.Red }` / `{ logoColors: [Red, Green] }`.
  const m2mEnum = meta.manyToManyEnums.map(({ fieldName, enumType }) => {
    return code`${fieldName}?: ${ValueFilter}<${enumType}, null | undefined>;`;
  });
  const polys = meta.polymorphics.flatMap(({ fieldName, fieldType, components, notNull }) => {
    return [
      code`${fieldName}?: ${EntityFilter}<${fieldType}, ${IdOf}<${fieldType}>, never, ${nullOrNever(notNull)}>;`,
      ...components.map((comp) => {
        const { type } = comp.otherEntity;
        return code`${fieldName}${type}?: ${EntityFilter}<${type}, ${IdOf}<${type}>, ${FilterOf}<${type}>, null>;`;
      }),
    ];
  });
  return [...maybeId, ...primitives, ...enums, ...pgEnums, ...m2o, ...o2o, ...o2m, ...m2m, ...m2mEnum, ...polys];
}

function generateGraphQLFilterFields(metasByName: Record<string, EntityDbMetadata>, meta: EntityDbMetadata): Code[] {
  const maybeId = meta.baseClassName ? [] : [code`id?: ${ValueGraphQLFilter}<${meta.entity.idName}>;`];
  const primitives = meta.primitives.map(({ fieldName, fieldType }) => {
    if (fieldType === "boolean") {
      return code`${fieldName}?: ${BooleanGraphQLFilter};`;
    } else {
      return code`${fieldName}?: ${ValueGraphQLFilter}<${fieldType}>;`;
    }
  });
  const enums = meta.enums.map(({ fieldName, enumType, isArray }) => {
    const maybeArray = isArray ? "[]" : "";
    return code`${fieldName}?: ${ValueGraphQLFilter}<${enumType}${maybeArray}>;`;
  });
  const pgEnums = meta.pgEnums.map(({ fieldName, enumType }) => {
    return code`${fieldName}?: ${ValueGraphQLFilter}<${enumType}>;`;
  });
  const m2o = meta.manyToOnes.flatMap(({ fieldName, otherEntity, notNull }) => {
    const otherMeta = metasByName[otherEntity.name];
    return [
      code`${fieldName}?: ${EntityGraphQLFilter}<${otherEntity.type}, ${otherEntity.idType}, ${GraphQLFilterOf}<${
        otherEntity.type
      }>, ${nullOrNever(notNull)}>;`,
      code`${fieldName}Id?: ${ValueGraphQLFilter}<${otherEntity.idType}>;`,
      ...otherMeta.subTypes.map((st) => {
        return code`${fieldName}${st.name}?: ${EntityGraphQLFilter}<${st.entity.type}, ${st.entity.idType}, ${GraphQLFilterOf}<${
          st.entity.type
        }>, ${nullOrNever(notNull)}>;`;
      }),
    ];
  });
  const o2o = meta.oneToOnes.map(({ fieldName, otherEntity }) => {
    return code`${fieldName}?: ${EntityGraphQLFilter}<${otherEntity.type}, ${otherEntity.idType}, ${GraphQLFilterOf}<${otherEntity.type}>, null | undefined>;`;
  });
  const o2m = meta.oneToManys.flatMap(({ fieldName, otherEntity, otherColumnNotNull }) => {
    const otherMeta = metasByName[otherEntity.name] ?? fail(`Could not find metadata for ${otherEntity.name}`);
    return [
      code`${fieldName}?: ${EntityGraphQLFilter}<${otherEntity.type}, ${otherEntity.idType}, ${GraphQLFilterOf}<${otherEntity.type}>, null | undefined>;`,
      ...otherMeta.subTypes.map((st) => {
        return code`${fieldName}${st.name}?: ${EntityGraphQLFilter}<${st.entity.type}, ${st.entity.idType}, ${GraphQLFilterOf}<${
          st.entity.type
        }>, ${nullOrNever(otherColumnNotNull)}>;`;
      }),
    ];
  });
  const m2m = meta.manyToManys.map(({ fieldName, otherEntity }) => {
    return code`${fieldName}?: ${EntityGraphQLFilter}<${otherEntity.type}, ${otherEntity.idType}, ${GraphQLFilterOf}<${otherEntity.type}>, null | undefined>;`;
  });
  const m2mEnum = meta.manyToManyEnums.map(({ fieldName, enumType }) => {
    return code`${fieldName}?: ${ValueGraphQLFilter}<${enumType}>;`;
  });
  const polys = meta.polymorphics.flatMap(({ fieldName, fieldType, components, notNull }) => {
    return [
      code`${fieldName}?: ${EntityGraphQLFilter}<${fieldType}, ${IdOf}<${fieldType}>, never, ${nullOrNever(notNull)}>;`,
      code`${fieldName}Id?: ${ValueGraphQLFilter}<${IdOf}<${fieldType}>>;`,
      ...components.map((comp) => {
        const { type } = comp.otherEntity;
        return code`${fieldName}${type}?: ${EntityGraphQLFilter}<${type}, ${IdOf}<${type}>, ${FilterOf}<${type}>, null>;`;
      }),
    ];
  });
  return [...maybeId, ...primitives, ...enums, ...pgEnums, ...m2o, ...o2o, ...o2m, ...m2m, ...m2mEnum, ...polys];
}

function generateOrderFields(meta: EntityDbMetadata): Code[] {
  const maybeId = meta.baseClassName ? [] : [code`id?: ${OrderBy};`];
  const primitives = meta.primitives.map(({ fieldName }) => {
    return code`${fieldName}?: ${OrderBy};`;
  });
  const enums = meta.enums.map(({ fieldName }) => {
    return code`${fieldName}?: ${OrderBy};`;
  });
  const pgEnums = meta.pgEnums.map(({ fieldName }) => {
    return code`${fieldName}?: ${OrderBy};`;
  });
  const m2o = meta.manyToOnes.map(({ fieldName, otherEntity }) => {
    return code`${fieldName}?: ${otherEntity.orderType};`;
  });
  return [...maybeId, ...primitives, ...enums, ...pgEnums, ...m2o];
}

function generateFactoryExtrasType(meta: EntityDbMetadata): Code[] {
  function withName(fieldName: string): string {
    return `with${fieldName[0].toUpperCase() + fieldName.substring(1)}`;
  }
  const primitives = meta.primitives
    .filter((f) => f.derived === "async")
    .map((field) => {
      const { fieldName, fieldType, notNull } = field;
      return code`${withName(fieldName)}?: ${fieldType}${maybeUnionNull(notNull)};`;
    });
  const enums = meta.enums
    .filter((f) => f.derived === "async" || f.hasTransitions)
    .map((field) => {
      const { fieldName, enumType, notNull, isArray } = field;
      if (isArray) {
        return code`${withName(fieldName)}?: ${enumType}[];`;
      } else {
        return code`${withName(fieldName)}?: ${enumType}${maybeUnionNull(notNull)};`;
      }
    });
  return [...primitives, ...enums];
}

function createPrimitives(
  meta: EntityDbMetadata,
  entity: Entity,
  fieldDocs: Record<string, string>,
  readIndexes: ReadonlyMap<string, number>,
) {
  const primitives = meta.primitives.map((p) => {
    const { fieldName, fieldType, notNull } = p;
    const maybeOptional = notNull ? "" : " | undefined";

    // `lazy` columns are emitted as `LazyField` relations by `createLazyFields`, not as getters/setters
    if (p.lazy) return code``;

    let getter: Code;
    if (p.derived === "async") {
      getter = code`
        abstract readonly ${fieldName}: ${ReactiveField}<${entity.name}, ${p.fieldType}${maybeOptional}>;
     `;
    } else if (p.derived === "sync") {
      getter = code`
        abstract get ${fieldName}(): ${fieldType}${maybeOptional};
     `;
    } else if (p.zodSchema) {
      getter = code`
        get ${fieldName}(): ${Zod}.output<typeof ${p.zodSchema}>${maybeOptional} {
          return ${fieldReadExpression(readIndexes, fieldName)};
        }
     `;
    } else {
      getter = code`
        get ${fieldName}(): ${fieldType}${maybeOptional} {
          return ${fieldReadExpression(readIndexes, fieldName)};
        }
     `;
    }

    let setter: Code | string;
    // ...technically we should be checking a list of JS keywords
    const paramName = keywords.includes(fieldName) ? "value" : fieldName;
    if (p.protected) {
      // TODO Allow making the getter to be protected as well. And so probably remove it
      // from the Opts as well. Wonder how that works for required protected fields?
      //
      // We have to use a method of `set${fieldName}` because TS enforces getters/setters to have
      // same access level and currently we're leaving the getter as public.
      setter = code`
        protected set${pascalCase(fieldName)}(${paramName}: ${fieldType}${maybeOptional}) {
          ${setField}(this, ${fieldIndex(readIndexes, fieldName)}, ${paramName});
        }
      `;
    } else if (p.derived) {
      setter = "";
    } else if (p.superstruct) {
      // We use `value` as the param name to not potentially conflict with the
      // name of the imported superstruct const that is passed to assert.
      setter = code`
        set ${fieldName}(value: ${fieldType}${maybeOptional}) {
          if (value) {
            ${SSAssert}(value, ${p.superstruct});
          }
          ${setField}(this, ${fieldIndex(readIndexes, fieldName)}, value);
        }
      `;
    } else if (p.zodSchema) {
      // We use `value` as the param name to not potentially conflict with the
      // name of the imported zod schema that is passed to parse.
      setter = code`
        set ${fieldName}(value: ${Zod}.input<typeof ${p.zodSchema}>${maybeOptional}) {
          if (value) {
            ${setField}(this, ${fieldIndex(readIndexes, fieldName)}, ${p.zodSchema}.parse(value));
          } else {
            ${setField}(this, ${fieldIndex(readIndexes, fieldName)}, value);
          }
        }
      `;
    } else {
      setter = code`
        set ${fieldName}(${paramName}: ${fieldType}${maybeOptional}) {
          ${setField}(this, ${fieldIndex(readIndexes, fieldName)}, ${paramName});
        }
      `;
    }

    return code`${fieldDocBlock(fieldDocs, fieldName, entity.name)}${getter} ${setter}`;
  });
  return primitives;
}

function createRegularEnums(
  meta: EntityDbMetadata,
  entity: Entity,
  fieldDocs: Record<string, string>,
  readIndexes: ReadonlyMap<string, number>,
) {
  return meta.enums
    .filter((e) => !e.isArray)
    .flatMap((e) => {
      const { fieldName, enumType, enumDetailType, enumDetailsType, notNull, enumRows, derived } = e;
      const maybeOptional = notNull ? "" : " | undefined";
      const getByCode = code`${enumDetailType}.getByCode(this.${fieldName})`;

      let getter: Code;
      if (derived === "async") {
        getter = code`
          abstract readonly ${fieldName}: ${ReactiveField}<${entity.name}, ${enumType}${maybeOptional}>;
       `;
      } else if (derived === "sync") {
        getter = code`
          abstract get ${fieldName}(): ${enumType}${maybeOptional};
       `;
      } else {
        getter = code`
          get ${fieldName}(): ${enumType}${maybeOptional} {
            return ${fieldReadExpression(readIndexes, fieldName)};
          }

          get ${fieldName}Details(): ${enumDetailsType}${maybeOptional} {
            return ${notNull ? getByCode : code`this.${fieldName} ? ${getByCode} : undefined`};
          }
       `;
      }

      let setter: Code;
      if (derived) {
        setter = code``;
      } else {
        setter = code`
          set ${fieldName}(${fieldName}: ${enumType}${maybeOptional}) {
            ${setField}(this, ${fieldIndex(readIndexes, fieldName)}, ${fieldName});
          }
        `;
      }

      const codes = new Set(enumRows.map((r) => r.code));
      const shouldPrefixAccessors = meta.enums
        .filter((other) => other !== e)
        .some((other) => other.enumRows.some((r) => codes.has(r.code)));

      const value = derived ? code`(${fieldReadExpression(readIndexes, fieldName)})` : code`this.${fieldName}`;
      const accessors = enumRows.map(
        (row) => code`
          get is${shouldPrefixAccessors ? pascalCase(fieldName) : ""}${pascalCase(row.code)}(): boolean {
            return ${value} === ${enumType}.${pascalCase(row.code)};
          }
        `,
      );
      return [code`${fieldDocBlock(fieldDocs, fieldName, entity.name)}${getter}`, setter, ...accessors];
    });
}

function createArrayEnums(
  meta: EntityDbMetadata,
  fieldDocs: Record<string, string>,
  readIndexes: ReadonlyMap<string, number>,
) {
  return meta.enums
    .filter((e) => e.isArray)
    .flatMap((e) => {
      const { fieldName, enumType, enumDetailType, enumDetailsType, enumRows } = e;
      const getter = code`
        get ${fieldName}(): ${enumType}[] {
          return (${fieldReadExpression(readIndexes, fieldName)}) || [];
        }

        get ${fieldName}Details(): ${enumDetailsType}[] {
          return this.${fieldName}.map(code => ${enumDetailType}.getByCode(code));
        }
     `;
      const setter = code`
        set ${fieldName}(${fieldName}: ${enumType}[]) {
          ${setField}(this, ${fieldIndex(readIndexes, fieldName)}, ${fieldName});
        }
      `;

      const codes = new Set(enumRows.map((r) => r.code));
      const shouldPrefixAccessors = meta.enums
        .filter((other) => other !== e)
        .some((other) => other.enumRows.some((r) => codes.has(r.code)));

      const accessors = enumRows.map(
        (row) => code`
          get is${shouldPrefixAccessors ? pascalCase(fieldName) : ""}${pascalCase(row.code)}(): boolean {
            return this.${fieldName}.includes(${enumType}.${pascalCase(row.code)});
          }
        `,
      );
      return [code`${fieldDocBlock(fieldDocs, fieldName, meta.entity.name)}${getter}`, setter, ...accessors];
    });
}

function createPgEnums(
  meta: EntityDbMetadata,
  fieldDocs: Record<string, string>,
  readIndexes: ReadonlyMap<string, number>,
) {
  return meta.pgEnums.flatMap((e) => {
    const { fieldName, enumType, enumValues, notNull } = e;
    const maybeOptional = notNull ? "" : " | undefined";

    const getter = code`
        get ${fieldName}(): ${enumType}${maybeOptional} {
          return ${fieldReadExpression(readIndexes, fieldName)};
        }
     `;
    const setter = code`
        set ${fieldName}(${fieldName}: ${enumType}${maybeOptional}) {
          ${setField}(this, ${fieldIndex(readIndexes, fieldName)}, ${fieldName});
        }
      `;

    const codes = new Set(enumValues);
    const shouldPrefixAccessors = meta.pgEnums
      .filter((other) => other !== e)
      .some((other) => other.enumValues.some((r) => codes.has(r)));

    const accessors = enumValues.map(
      (row) => code`
          get is${shouldPrefixAccessors ? pascalCase(fieldName) : ""}${pascalCase(row)}(): boolean {
            return this.${fieldName} === ${enumType}.${pascalCase(row)};
          }
        `,
    );
    return [code`${fieldDocBlock(fieldDocs, fieldName, meta.entity.name)}${getter}`, setter, ...accessors];
  });
}

function createRelations(config: Config, meta: EntityDbMetadata, entity: Entity): Relation[] {
  // Add ManyToOne entities
  const m2o: Relation[] = meta.manyToOnes.map((m2o) => {
    const { fieldName, otherEntity, otherFieldName, notNull } = m2o;
    const maybeOptional = notNull ? "never" : "undefined";
    if (m2o.derived === "async") {
      const line = code`abstract readonly ${fieldName}: ${ReactiveReference}<${entity.name}, ${otherEntity.type}, ${maybeOptional}>;`;
      return { kind: "abstract", fieldName, line } as const;
    }
    const decl = code`${ManyToOneReference}<${entity.type}, ${otherEntity.type}, ${maybeOptional}>`;
    const init = code`${hasOne}()`;
    return { kind: "concrete", fieldName, decl, init };
  });
  // Specialize
  const m2oBase: Relation[] =
    meta.baseType?.manyToOnes
      // Skip m2os that are already specialized to a different otherEntity, i.e. `SmallPublisher.group: SmallPublisherGroup`
      .filter((m2o) => !meta.manyToOnes.find((o) => o.fieldName === m2o.fieldName))
      // Don't specialize hasReactiveReferences b/c they're fields, not getters
      .filter((m2o) => m2o.derived !== "async")
      .map((m2o) => {
        const { fieldName, otherEntity, notNull } = m2o;
        const maybeOptional = notNull ? "never" : "undefined";
        const decl = code`${ManyToOneReference}<${entity.type}, ${otherEntity.type}, ${maybeOptional}>`;
        return { kind: "super", fieldName, decl };
      }) ?? [];

  // Add any recursive ManyToOne entities
  const m2oRecursive: Relation[] = meta.manyToOnes
    .filter((m2o) => m2o.otherEntity.name === meta.name)
    // Allow disabling recursive relations
    .filter(
      (m2o) =>
        // STI subtypes don't have their own key in config.entities (stripped by stripStiPlaceholders),
        // so look up the base class name to find skipRecursiveRelations config
        !(
          config.entities[meta.inheritanceType == "sti" && meta.baseClassName ? meta.baseClassName : meta.name]
            ?.relations?.[m2o.fieldName]?.skipRecursiveRelations === true
        ),
    )
    // Skip ReactiveReferences because they don't have an `other` side for us to use
    .filter((m2o) => !m2o.derived)
    .flatMap((m2o) => {
      const { fieldName: m2oName, otherFieldName, otherEntity } = m2o;
      const parentsField = `${plural(m2oName)}Recursive`;
      const maybeOneToOne = meta.oneToOnes.find((o2o) => o2o.fieldName === otherFieldName);
      const childrenField = maybeOneToOne ? `${plural(otherFieldName)}Recursive` : `${otherFieldName}Recursive`;
      return [
        {
          kind: "concrete",
          fieldName: parentsField,
          decl: code`${ReadOnlyCollection}<${entity.type}, ${otherEntity.type}>`,
          init: code`${hasRecursiveParents}("${m2oName}", "${childrenField}")`,
        },
        {
          kind: "concrete",
          fieldName: childrenField,
          decl: code`${ReadOnlyCollection}<${entity.type}, ${otherEntity.type}>`,
          init: code`${hasRecursiveChildren}("${otherFieldName}", "${parentsField}")`,
        },
      ];
    });

  // Add any recursive ManyToMany entities (self-referential m2m)
  const m2mRecursive: Relation[] = meta.manyToManys
    .filter((m2m) => m2m.otherEntity.name === meta.name)
    .filter((m2m) => !m2m.derived)
    // STI subtypes don't have their own key in config.entities (stripped by stripStiPlaceholders),
    // so look up the base class name to find skipRecursiveRelations config
    .filter(
      (m2m) =>
        !(
          config.entities[meta.inheritanceType == "sti" && meta.baseClassName ? meta.baseClassName : meta.name]
            ?.relations?.[m2m.fieldName]?.skipRecursiveRelations === true
        ),
    )
    .map((m2m) => {
      const { fieldName, otherFieldName, otherEntity } = m2m;
      return {
        kind: "concrete",
        fieldName: `${fieldName}Recursive`,
        decl: code`${ReadOnlyCollection}<${entity.type}, ${otherEntity.type}>`,
        init: code`${hasRecursiveM2m}("${fieldName}", "${otherFieldName}Recursive")`,
      };
    });

  // Add OneToMany
  const o2m: Relation[] = meta.oneToManys.map((o2m) => {
    const { fieldName, otherEntity } = o2m;
    const decl = code`${Collection}<${entity.type}, ${otherEntity.type}>`;
    const init = code`${hasMany}()`;
    return { kind: "concrete", fieldName, decl, init };
  });
  // Specialize
  const o2mBase: Relation[] =
    meta.baseType?.oneToManys
      // Skip o2ms that are already specialized to a different otherEntity, i.e. `SmallPublisherGroup.publishers: SmallPublisher`
      .filter((o2m) => !meta.oneToManys.find((o) => o.fieldName === o2m.fieldName))
      .map((o2m) => {
        const { fieldName, otherEntity } = o2m;
        const decl = code`${Collection}<${entity.type}, ${otherEntity.type}>`;
        return { kind: "super", fieldName, decl };
      }) ?? [];

  // Add large OneToMany
  const lo2m: Relation[] = meta.largeOneToManys.map((o2m) => {
    const { fieldName, otherEntity } = o2m;
    const decl = code`${LargeCollection}<${entity.type}, ${otherEntity.type}>`;
    const init = code`${hasLargeMany}()`;
    return { kind: "concrete", fieldName, decl, init };
  });

  // Add OneToOne
  const o2o: Relation[] = meta.oneToOnes.map((o2o) => {
    const { fieldName, otherEntity } = o2o;
    const decl = code`${OneToOneReference}<${entity.type}, ${otherEntity.type}>`;
    const init = code`${hasOneToOne}()`;
    return { kind: "concrete", fieldName, decl, init };
  });
  // Specialize
  const o2oBase: Relation[] =
    meta.baseType?.oneToOnes.map((o2o) => {
      const { fieldName, otherEntity } = o2o;
      const decl = code`${OneToOneReference}<${entity.type}, ${otherEntity.type}>`;
      return { kind: "super", fieldName, decl };
    }) ?? [];

  // Add ManyToMany
  const m2m: Relation[] = meta.manyToManys.map((m2m) => {
    const { fieldName, otherEntity } = m2m;
    const comment = `// ${m2m.joinTableName} ${m2m.columnName} ${m2m.otherColumnName}`;
    if (m2m.derived === "async") {
      const line = code`abstract readonly ${fieldName}: ${ReactiveManyToMany}<${entity.name}, ${otherEntity.type}>;`;
      return { kind: "abstract", fieldName, line, comment } as const;
    } else if (m2m.derived === "otherSide") {
      const decl = code`${ReactiveManyToManyOtherSide}<${entity.type}, ${otherEntity.type}>`;
      const init = code`${hasReactiveManyToManyOtherSide}()`;
      return { kind: "concrete", fieldName, decl, init, comment };
    } else if (!m2m.derived) {
      const decl = code`${Collection}<${entity.type}, ${otherEntity.type}>`;
      const init = code`${hasManyToMany}()`;
      return { kind: "concrete", fieldName, decl, init, comment };
    } else {
      assertNever(m2m.derived);
    }
  });
  // Specialize
  const m2mBase: Relation[] =
    meta.baseType?.manyToManys
      // Don't specialize hasReactiveManyToMany or hasReactiveManyToManyOtherSide b/c they're fields, not getters
      .filter((m2m) => !m2m.derived)
      .map((m2m) => {
        const { fieldName, otherEntity } = m2m;
        const decl = code`${Collection}<${entity.type}, ${otherEntity.type}>`;
        return { kind: "super", fieldName, decl };
      }) ?? [];

  // Add enum-backed ManyToMany (i.e. `Publisher.logoColors`)
  const m2mEnum: Relation[] = meta.manyToManyEnums.map((m2m) => {
    const { fieldName, enumType } = m2m;
    const comment = `// ${m2m.joinTableName} ${m2m.columnName} ${m2m.otherColumnName}`;
    const decl = code`${EnumCollection}<${entity.type}, ${enumType}>`;
    const init = code`${hasEnumCollection}()`;
    return { kind: "concrete", fieldName, decl, init, comment };
  });
  const m2mEnumBase: Relation[] =
    meta.baseType?.manyToManyEnums.map((m2m) => {
      const { fieldName, enumType } = m2m;
      const decl = code`${EnumCollection}<${entity.type}, ${enumType}>`;
      return { kind: "super", fieldName, decl };
    }) ?? [];

  // Add large ManyToMany
  const lm2m: Relation[] = meta.largeManyToManys.map((m2m) => {
    const { joinTableName, fieldName, columnName, otherEntity, otherFieldName, otherColumnName } = m2m;
    const decl = code`${LargeCollection}<${entity.type}, ${otherEntity.type}>`;
    const init = code`
      ${hasLargeManyToMany}(
        "${joinTableName}",
        "${columnName}",
        "${otherFieldName}",
        "${otherColumnName}",
        ${m2m.hasJoinTableId},
      );
    `;
    return { kind: "concrete", fieldName, decl, init };
  });

  // Add Polymorphic
  const polymorphic: Relation[] = meta.polymorphics.map((p) => {
    const { fieldName, notNull, fieldType } = p;
    const maybeOptional = notNull ? "never" : "undefined";
    const decl = code`${PolymorphicReference}<${entity.type}, ${fieldType}, ${maybeOptional}>`;
    const init = code`${hasOnePolymorphic}()`;
    return { kind: "concrete", fieldName, decl, init };
  });

  // Add `lazy` primitives, which are exposed as `LazyField`s instead of getters/setters
  const lazy: Relation[] = meta.primitives
    .filter((p) => p.lazy)
    .map((p) => {
      const { fieldName, fieldType, notNull } = p;
      const maybeOptional = notNull ? "" : " | undefined";
      const decl = code`${LazyField}<${entity.type}, ${fieldType}${maybeOptional}>`;
      const init = code`${hasLazyField}()`;
      return { kind: "concrete", fieldName, decl, init };
    });

  return [
    o2m,
    o2mBase,
    lo2m,
    m2o,
    m2oBase,
    m2oRecursive,
    m2mRecursive,
    o2o,
    o2oBase,
    m2m,
    m2mBase,
    m2mEnum,
    m2mEnumBase,
    lm2m,
    polymorphic,
    lazy,
  ].flat();
}

/** Makes the field required if there is a `NOT NULL` and no db-or-config default. */
function maybeOptionalOrDefault(
  field: PrimitiveField | EnumField | PgEnumField | ManyToOneField | PolymorphicField,
): string {
  const hasDefault =
    (field.kind !== "m2o" && field.kind !== "poly" && fieldHasDefaultValue(field)) || field.hasConfigDefault;
  return !field.notNull || hasDefault ? "?" : "";
}

function maybeUnionNull(notNull: boolean): string {
  return notNull ? "" : " | null";
}

function maybeUndefined(notNull: boolean): string {
  return notNull ? "" : " | undefined";
}

function undefinedOrNever(notNull: boolean): string {
  return notNull ? "never" : "undefined";
}

function nullOrNever(notNull: boolean): string {
  return notNull ? "never" : "null";
}

/** Returns the nowUTC call for the deleted-at field's generated timestamp type. */
function nowUTCCall(config: Config, field: PrimitiveField): Code {
  if (!config.temporal) return code`${nowUTC}()`;
  switch (field.columnType) {
    case "date":
      return code`${nowUTC}("plainDate")`;
    case "timestamp without time zone":
      return code`${nowUTC}("plainDateTime")`;
    case "timestamp with time zone":
      return code`${nowUTC}("zonedDateTime")`;
    default:
      return fail(`Unsupported deleted-at column type ${field.columnType}`);
  }
}

/** Prefixes the comment with a newline, so it gets its own line. */
function maybeComment(comment: string | undefined): string {
  return comment ? ` ${comment}\n` : "";
}

/**
 * Renders a field's `.md` doc (plus its `@generated` tag) as a bare JSDoc block, or `""` if undocumented.
 *
 * Reuses the same {@link buildJSDocBlock} formatter the `.md` sync uses for hand-written `Entity.ts`
 * members. Used directly before a getter template (which supplies its own leading newline), so the
 * JSDoc lands immediately above the getter with no intervening blank line.
 */
function fieldDocBlock(fieldDocs: Record<string, string>, fieldName: string, entityName: string): string {
  const doc = fieldDocs[fieldName];
  return doc ? buildJSDocBlock(`${doc}\n${generatedTag(entityName)}`, 0) : "";
}

/** Like {@link fieldDocBlock} but wrapped in newlines, i.e. for inline `readonly x = ...` relation decls. */
function relationDocBlock(fieldDocs: Record<string, string>, fieldName: string, entityName: string): string {
  const block = fieldDocBlock(fieldDocs, fieldName, entityName);
  return block ? `\n${block}\n` : "";
}

export function getIdType(config: Config) {
  switch (config.idType) {
    case "untagged-string":
    case "tagged-string":
    case undefined:
      return "string";
    case "number":
      return "number";
    default:
      return assertNever(config.idType);
  }
}

/** Generates the body of `idMaybe`, formatting `__values.id` (`DbId`) into the entity's public ID type. */
function generateIdMaybeBody(config: Config, meta: EntityDbMetadata, entity: Entity): Code {
  if (!config.idType || config.idType === "tagged-string") {
    return code`return this.idTaggedMaybe;`;
  }
  const isInt = meta.primaryKey.columnType === "int";
  // `number` entities coerce `bigint` strings with `Number`; `untagged-string` entities coerce `int` numbers with `String`.
  const coerce =
    config.idType === "number" && !isInt
      ? "Number"
      : config.idType === "untagged-string" && isInt
        ? "String"
        : undefined;
  if (coerce) {
    return code`const id = this.idDbMaybe; return id === undefined ? undefined : (${coerce}(id) as ${entity.idName});`;
  }
  return code`return this.idDbMaybe as ${entity.idName} | undefined;`;
}

/** Generates the body of `idTaggedMaybe`, caching the tagged string on tagged-string entity types. */
function generateIdTaggedMaybeBody(config: Config, readIndexes: ReadonlyMap<string, number>, metadata: Import): Code {
  if (!config.idType || config.idType === "tagged-string") {
    const { word, bit } = fieldReadSlot(readIndexes, "id");
    // Check the warm bit so `idTaggedMaybe` still runs `idDbMaybe` and its read hooks after `resetReadFields`, failed reads, or trusted reads.
    return code`
      if ((this.${word} & ${bit}) !== 0 && this.__taggedId !== undefined) return this.__taggedId;
      const id = this.idDbMaybe;
      return id === undefined ? undefined : (this.__taggedId ??= ${keyToTaggedId}(${metadata}, id)!);
    `;
  }
  return code`
    const id = this.idDbMaybe;
    return id === undefined ? undefined : ${keyToTaggedId}(${metadata}, id);
  `;
}

/** Generates a getter that calls getColdField only while the field is cold. */
function fieldReadExpression(indexes: ReadonlyMap<string, number>, fieldName: string): Code {
  const { index, word, bit } = fieldReadSlot(indexes, fieldName);
  return code`(this.${word} & ${bit}) !== 0 ? this.__values.${fieldName} : ${getColdField}(this, "${fieldName}", ${index})`;
}

/** Returns the read index, `__readFields*` word name, and bit mask for `fieldName`. */
function fieldReadSlot(
  indexes: ReadonlyMap<string, number>,
  fieldName: string,
): { index: number; word: string; bit: number } {
  const index = fieldIndex(indexes, fieldName);
  // Each word holds 32 warm bits. Pass the index to getColdField so markReadField sets the bit we test here.
  // I.e. index 33 uses __readFields1 and a mask of 2.
  return {
    index,
    bit: 1 << (index & 31),
    word: index < 32 ? "__readFields" : `__readFields${index >>> 5}`,
  };
}

/** Generated getters and setters use the same index across an inheritance family. */
function fieldIndex(indexes: ReadonlyMap<string, number>, fieldName: string): number {
  return indexes.get(fieldName) ?? fail(`Missing field index for ${fieldName}`);
}
