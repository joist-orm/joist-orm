import { existsSync, promises as fs, readFileSync } from "fs";
import { dirname, join } from "path";

import { createFromBuffer } from "@dprint/formatter";
import { getPath } from "@dprint/json";
import { groupBy } from "joist-utils";
import { type ParseError, parse } from "jsonc-parser";
import { z } from "zod";

import { getLatestCodemodVersion } from "./codemods/index.ts";
import { type DbMetadata, type Entity, type EntityDbMetadata } from "./EntityDbMetadata.ts";
import { getStiEntities } from "./inheritance.ts";
import { logger } from "./logger.ts";
import { fail, sortKeys, trueIfResolved } from "./utils.ts";

const jsonFormatter = createFromBuffer(readFileSync(getPath()));

const fieldConfig = z
  .object({
    // For getters & ReactiveFields
    derived: z.optional(z.union([z.literal("sync"), z.literal("async")])),
    protected: z.optional(z.boolean()),
    ignore: z.optional(z.boolean()),
    superstruct: z.optional(z.string()),
    zodSchema: z.optional(z.string()),
    type: z.optional(z.string()),
    serde: z.optional(z.string()),
    stiDiscriminator: z.optional(z.record(z.string(), z.string())),
    stiType: z.optional(z.union([z.string(), z.array(z.string())])),
    // Allow subclasses to mark fields as required
    notNull: z.optional(z.boolean()),
    // Allow overriding scanEntities default detection for fields with defaults added by helpers
    hasDefault: z.optional(z.boolean()),
    // Exclude a (large jsonb/text) column from the default SELECT and expose it as a lazy-loaded LazyField
    lazy: z.optional(z.boolean()),
    /**
     * Mark the entity for read locking whenever the field's value is read.
     *
     * `true` asserts the whole row is unchanged, and `"field"` asserts only this field's column value.
     */
    assertUnchanged: z.optional(z.union([z.boolean(), z.literal("field")])),
  })
  .strict()
  // A ReactiveField's `.get` reads its stored column only when it doesn't recompute, so `"field"` can
  // assert that column's value. Derived getters (`"sync"`) never read their column, so they stay rejected.
  // `true` stays rejected on every derived field, as before `"field"` existed, because a row assertion
  // doesn't need the field: `em.assertUnchanged(entity)` already protects the whole row.
  .refine(
    (field) =>
      !field.assertUnchanged ||
      (!field.lazy &&
        !field.ignore &&
        (!field.derived || (field.derived === "async" && field.assertUnchanged === "field"))),
    {
      message:
        'assertUnchanged requires a non-derived, non-lazy, non-ignored field, or "field" on a derived async field',
      path: ["assertUnchanged"],
    },
  );

export type FieldConfig = z.infer<typeof fieldConfig>;

const relationConfig = z
  .object({
    // For ReactiveReferences
    derived: z.optional(z.literal("async")),
    polymorphic: z.optional(z.union([z.literal("notNull"), z.literal(true)])),
    large: z.optional(z.boolean()),
    orderBy: z.optional(z.string()),
    /**
     * Controls whether this collection's `.get`/`.load` hide soft-deleted entities.
     *
     * Defaults to `"exclude"` (soft-deleted entities are hidden); set to `"include"` to have
     * this specific o2m/m2m always return soft-deleted entities from `.get`/`.load`.
     */
    softDeletes: z.optional(z.union([z.literal("include"), z.literal("exclude")])),
    // Allow pushing m2o/m2m/o2o relations in a base type (Task) down to a subtype (TaskOld)
    stiType: z.optional(z.union([z.string(), z.array(z.string())])),
    /**
     * Allow specializing a base type relation (SmallPublisher.group: SmallPublisherGroup).
     *
     * Self-referential FKs also support `subType: "self"` that means each subtype will point
     * at its own subtype.
     */
    subType: z.optional(z.string()),
    /** Allow skipping self-referential fields getting a `...Recursive` relation. */
    skipRecursiveRelations: z.optional(z.boolean()),
    // Allow marking m2o FKs as required on subclasses
    notNull: z.optional(z.boolean()),
    // Allow overriding scanEntities default detection for fields with defaults added by helpers
    hasDefault: z.optional(z.boolean()),
  })
  .strict();

export type RelationConfig = z.infer<typeof relationConfig>;

const uniqueByConfig = z
  .union([z.string(), z.array(z.string()), z.array(z.array(z.string()))])
  .transform(normalizeUniqueByConfig);

const entityConfig = z
  .object({
    tag: z.string(),
    tableName: z.optional(z.string()),
    fields: z.optional(z.record(z.string(), fieldConfig)),
    relations: z.optional(z.record(z.string(), relationConfig)),
    /** Whether this entity should be abstract, e.g. for inheritance a subtype must be instantiated instead of this type. */
    abstract: z.optional(z.boolean()),
    orderBy: z.optional(z.string()),
    uniqueBy: z.optional(uniqueByConfig),
  })
  .strict();

export type EntityConfig = z.infer<typeof entityConfig>;

const timestampConfig = z
  .object({
    /** The names to check for this timestamp, i.e. `created_at` `created`, etc. */
    names: z.array(z.string()),
    /** Whether this timestamp column is required to consider a table an entity, defaults to `false`. */
    required: z.optional(z.boolean()),
  })
  .strict();

export type TimestampConfig = z.infer<typeof timestampConfig>;

export const config = z
  .object({
    /** The _build-time_ database URL for reading database metadata. */
    databaseUrl: z.optional(z.string()),
    /** Your application's request-level `Context` type. */
    contextType: z.optional(z.string()),
    /** Your application's database client's `Transaction` type. */
    transactionType: z.optional(z.string()),
    /**
     * Allows the user to specify the `updated_at` / `created_at` column names to look up, and if they're optional.
     *
     * We default to looking for `updated_at`, `updatedAt`, `created_at`, `createdAt`, and optional to true,
     * e.g. tables are not required to have both timestamp columns to be considered entities.
     *
     * These defaults are the most lenient, to facilitate running Joist against an existing schema and
     * seeing all of your entities, regardless of your previous conventions.
     */
    timestampColumns: z.optional(
      z.object({
        createdAt: z.optional(timestampConfig),
        updatedAt: z.optional(timestampConfig),
        deletedAt: z.optional(timestampConfig),
      }),
    ),
    /**
     * Allows the user to have codegen output `Temporal` types instead of the base JS `Date`
     *
     * Additionally, allows for specifying the default time zone for `Temporal` types when converting dates to/from
     * the database.
     */
    temporal: z.optional(z.union([z.boolean(), z.object({ timeZone: z.string() })])),
    /**
     * By default, we create a `flush_database` function for fast testing.
     *
     * However, if you don't want to use this, or you have your own bespoke function like we do
     * that is more application-aware, then you can disable Joist's out-of-the-box one.
     *
     * If you have more than one test database, you can set `createFlushFunction` to the array
     * of test database names, i.e. `mydb_test_1`, `mydb_test_2`, etc.
     */
    createFlushFunction: z.optional(z.union([z.boolean(), z.array(z.string())])),
    /** Creates a starter test alongside each new entity file unless explicitly disabled. */
    scaffoldTests: z.optional(z.boolean()),
    entitiesDirectory: z.string().default("./src/entities"),
    codegenPlugins: z.optional(z.array(z.string())),
    entities: z.record(z.string(), entityConfig).default({}),
    ignoredTables: z.optional(z.array(z.string())),
    /** The type of entity `id` fields; defaults to `tagged-string`. */
    idType: z.optional(z.union([z.literal("tagged-string"), z.literal("untagged-string"), z.literal("number")])),
    /** The separator between entity tags and ids; defaults to `:`, and `""` disables the separator. */
    tagDelimiter: z.optional(z.string()),
    /** Accept a second separator on input. Use `""` to accept slug IDs. */
    legacyTagDelimiter: z.optional(z.string()),
    /** How we should support non-deferred foreign keys. */
    nonDeferredForeignKeys: z.optional(z.union([z.literal("error"), z.literal("warn"), z.literal("ignore")])),
    /** Enables esm output. */
    esm: z.optional(z.boolean()),
    /** Controls the style of GraphQL pagination scaffolding. */
    paginationStyle: z.optional(z.union([z.literal("cursor"), z.literal("limit")])).default("cursor"),
    /** Enables documentation syncing between .md files and JSDocs. */
    docs: z.optional(z.boolean()),
    /** Installs Joist's bundled Agent Skills into `.claude/skills` and `.agents/skills`; on by default, set `false` to disable. */
    skills: z.optional(z.boolean()),
    /** Output a metadata-docs.ts file with entity/field documentation available at runtime. */
    outputDocs: z.optional(z.boolean()),
    /** Auto-set by probing the project's `tsconfig.json` file. */
    allowImportingTsExtensions: z.optional(z.boolean()),
    /** The latest Joist codemod counter that has been applied to this project. */
    codemodVersion: z.number().int().min(0).default(0),

    /** A list of postgres schemas to use for finding tables */
    schemas: z.optional(z.array(z.string())),
  })
  .strict()
  .refine(
    (c) => c.legacyTagDelimiter === undefined || !/[a-z0-9#]/i.test((c.tagDelimiter ?? ":") + c.legacyTagDelimiter),
    "ID delimiters cannot contain letters, digits or # during migration",
  );

export type Config = z.infer<typeof config> & {
  // We don't persist this, and instead just use it as a cache
  __tableToEntityName?: Record<string, string>;
};

export const ormMaintainedFields = ["createdAt", "updatedAt"];

/** Ensure the user doesn't have any typos in their config. */
export function warnInvalidConfigEntries(config: Config, db: DbMetadata): void {
  const entitiesByName = groupBy(db.entities, (e) => e.name);
  for (const [entityName, entityConfig] of Object.entries(config.entities)) {
    const entities = entitiesByName[entityName];
    if (!entities) {
      logger.warn(`Found config for non-existent entity ${entityName}`);
      continue;
    }
    // We don't have keyBy...
    const [entity] = entities;

    // Check fields
    const fields = [...entity.primitives, ...entity.enums];
    for (const [name, config] of Object.entries(entityConfig.fields || {})) {
      if (config.ignore) continue;
      let field = fields.find((f) => f.fieldName === name);
      // STI types might be in the base type
      if (!field && entity.stiDiscriminatorField) {
        const stiEntities = getStiEntities(db.entities).get(entity.name)?.subTypes;
        field = stiEntities?.flatMap((st) => [...st.primitives, ...st.enums]).find((f) => f.fieldName === name);
      }
      if (!field) logger.warn(`Found config for non-existent field ${entityName}.${name}`);
    }

    // Check relations
    const relations = [
      ...entity.manyToOnes,
      ...entity.oneToManys,
      ...entity.manyToManys,
      ...entity.manyToManyEnums,
      ...entity.oneToOnes,
      ...entity.largeOneToManys,
      ...entity.largeManyToManys,
      ...entity.polymorphics,
    ];
    for (const [name, _] of Object.entries(entityConfig.relations || {})) {
      let relation = relations.find((r) => r.fieldName === name);
      // STI types might be in the subtypes
      if (!relation && entity.stiDiscriminatorField) {
        const stiEntities = getStiEntities(db.entities).get(entity.name)?.subTypes;
        relation = stiEntities
          ?.flatMap((entity) => [
            ...entity.manyToOnes,
            ...entity.oneToManys,
            ...entity.manyToManys,
            ...entity.oneToOnes,
            ...entity.largeOneToManys,
            ...entity.largeManyToManys,
            ...entity.polymorphics,
          ])
          ?.find((f) => f.fieldName === name);
      }
      // CTI subtype specializations (i.e. SmallPublisher.group: SmallPublisherGroup) need to look in the base type
      if (!relation && entity.baseType) {
        const baseType = entity.baseType;
        relation = [
          ...baseType.manyToOnes,
          ...baseType.oneToManys,
          ...baseType.manyToManys,
          ...baseType.oneToOnes,
          ...baseType.largeOneToManys,
          ...baseType.largeManyToManys,
          ...baseType.polymorphics,
        ].find((f) => f.fieldName === name);
      }

      if (!relation) logger.warn(`Found config for non-existent relation ${entityName}.${name}`);
    }

    const uniqueFields = [
      ...entity.primitives,
      ...entity.enums,
      ...entity.pgEnums,
      ...entity.manyToOnes,
      ...entity.polymorphics,
    ];
    for (const uniqueBy of entityConfig.uniqueBy || []) {
      for (const name of uniqueBy) {
        const field = uniqueFields.find((f) => f.fieldName === name);
        if (!field) {
          logger.warn(`Found uniqueBy for non-existent or non-queryable field ${entityName}.${name}`);
        } else if (field.kind === "primitive" && (field.derived || field.customSerde)) {
          logger.warn(`Found uniqueBy for unsupported primitive field ${entityName}.${name}`);
        } else if (field.kind === "enum" && (field.derived || field.isArray)) {
          logger.warn(`Found uniqueBy for unsupported enum field ${entityName}.${name}`);
        }
      }
    }
  }
}

export function isGetterField(config: Config, entity: Entity, fieldName: string): boolean {
  return config.entities[entity.name]?.fields?.[fieldName]?.derived === "sync";
}

export function isReactiveField(config: Config, entity: Entity, fieldName: string): boolean {
  return config.entities[entity.name]?.fields?.[fieldName]?.derived === "async";
}

export function isReactiveReference(config: Config, entity: Entity, fieldName: string): boolean {
  return config.entities[entity.name]?.relations?.[fieldName]?.derived === "async";
}

/** Returns true if this m2m relation is configured as a ReactiveManyToMany (derived: async). */
export function isReactiveManyToMany(config: Config, entity: Entity, fieldName: string): boolean {
  return config.entities[entity.name]?.relations?.[fieldName]?.derived === "async";
}

export function isProtected(config: Config, entity: Entity, fieldName: string): boolean {
  return config.entities[entity.name]?.fields?.[fieldName]?.protected === true;
}

/** Whether a column should be excluded from the default SELECT and exposed as a lazy-loaded `LazyField`. */
export function isLazyField(config: Config, entity: Entity, fieldName: string): boolean {
  return config.entities[entity.name]?.fields?.[fieldName]?.lazy === true;
}

export function serdeConfig(config: Config, entity: Entity, fieldName: string): string | undefined {
  return config.entities[entity.name]?.fields?.[fieldName]?.serde;
}

export function superstructConfig(config: Config, entity: Entity, fieldName: string): string | undefined {
  return config.entities[entity.name]?.fields?.[fieldName]?.superstruct;
}

export function zodSchemaConfig(config: Config, entity: Entity, fieldName: string): string | undefined {
  return config.entities[entity.name]?.fields?.[fieldName]?.zodSchema;
}

export function fieldTypeConfig(config: Config, entity: Entity, fieldName: string): string | undefined {
  return config.entities[entity.name]?.fields?.[fieldName]?.type;
}

export function isLargeCollection(config: Config, entity: Entity, fieldName: string): boolean {
  return config.entities[entity.name]?.relations?.[fieldName]?.large === true;
}

/** Whether a collection should include (or exclude) soft-deleted entities from `.get`/`.load`. */
export function softDeletesConfig(
  config: Config,
  entity: Entity,
  fieldName: string,
): "include" | "exclude" | undefined {
  return config.entities[entity.name]?.relations?.[fieldName]?.softDeletes;
}

export function isFieldIgnored(
  config: Config,
  entity: Entity,
  fieldName: string,
  notNull: boolean = false,
  hasDefault: boolean = false,
): boolean {
  const ignore = config.entities[entity.name]?.fields?.[fieldName]?.ignore === true;
  if (ignore && notNull && !hasDefault) {
    fail(
      `notNull field ${entity.name}.${fieldName} cannot be ignored. Alter the column to be optional or have a default value prior to ignoring it.`,
    );
  }
  return ignore;
}

export function isFieldHasDefault(config: Config, entity: Entity, fieldName: string): boolean {
  const entityConfig = config.entities[entity.name] ?? {};
  const fieldConfig = entityConfig.fields?.[fieldName] ?? entityConfig.relations?.[fieldName] ?? {};
  return fieldConfig.hasDefault === true;
}

const configPath = "./joist-config.json";

export async function loadConfig(): Promise<Config> {
  const exists = await trueIfResolved(fs.access(configPath));
  if (exists) {
    const content = await fs.readFile(configPath);
    const result = config.safeParse(stripLegacyConfigKeys(JSON.parse(content.toString())));
    if (!result.success) {
      throw new Error(
        `Invalid joist-config.json: ${result.error.issues
          .map((ze) => `${ze.path.map(String).join("/")} ${ze.message}`)
          .join("\n")}`,
      );
    }
    result.data.allowImportingTsExtensions ??= projectIsUsingEsmWithImports();
    return result.data;
  }
  // Brand-new projects should not be prompted to run historical codemods.
  const initial = config.parse({ codemodVersion: getLatestCodemodVersion() });
  initial.allowImportingTsExtensions ??= projectIsUsingEsmWithImports();
  return initial;
}

/**
 * Writes the potentially-updated config entry back to `joist-config.json`.
 *
 * We format the output with prettier so it should both a) look nice and b) be deterministic,
 * such that no changes to the config show up as noops to the scm.
 */
export async function writeConfig(config: Config): Promise<void> {
  const sorted: Partial<Config> = sortKeys(config);
  delete sorted.__tableToEntityName;
  delete sorted.allowImportingTsExtensions;
  if (sorted.paginationStyle === "cursor") {
    delete sorted.paginationStyle;
  }
  const input = JSON.stringify(sorted);
  const content = jsonFormatter.formatText({ filePath: "test.json", fileText: input });
  await fs.writeFile(configPath, content);
}

export function stripStiPlaceholders(config: Config, entities: EntityDbMetadata[]): void {
  // Defacto (with today's setup) the config of STI entities lives on the base entity,
  // so don't write confusing subtype-specific entries into the config file.
  // ...hopefully we don't have any code accidentally looking for the STI config...
  for (const entity of entities) {
    if (entity.inheritanceType === "sti" && entity.stiDiscriminatorValue) {
      delete config.entities[entity.name];
    }
  }
}

/** Applies defaults to the timestamp config. */
export function getTimestampConfig(config: Config): {
  updatedAtConf: Required<TimestampConfig>;
  createdAtConf: Required<TimestampConfig>;
  deletedAtConf: Required<TimestampConfig>;
} {
  return {
    createdAtConf: {
      names: ["created_at", "createdAt"],
      required: false,
      ...config?.timestampColumns?.createdAt,
    },
    updatedAtConf: {
      names: ["updated_at", "updatedAt"],
      required: false,
      ...config?.timestampColumns?.updatedAt,
    },
    deletedAtConf: {
      names: ["deleted_at", "deletedAt"],
      required: false,
      ...config?.timestampColumns?.deletedAt,
    },
  };
}

function projectIsUsingEsmWithImports(): boolean {
  // Attempt to find the project's tsconfig.json in the current directory or up the directory hierarchy
  const configPath = findTsConfigFile(process.cwd());
  if (!configPath) {
    return false;
  }
  try {
    // Use jsonc-parser to parse the tsconfig.json file (not the old tsc readConfigFile which was
    // dropped in TypeScript 7), allowing for comments and trailing commas.
    const errors: ParseError[] = [];
    const parsed: unknown = parse(readFileSync(configPath, "utf8"), errors, { allowTrailingComma: true });
    if (errors.length > 0 || typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return false;
    const compilerOptions = (parsed as Record<string, unknown>).compilerOptions;
    return (
      typeof compilerOptions === "object" &&
      compilerOptions !== null &&
      !Array.isArray(compilerOptions) &&
      (compilerOptions as Record<string, unknown>).allowImportingTsExtensions === true
    );
  } catch {
    return false;
  }
}

/** Normalizes `uniqueBy` config sugar into runtime identity candidates. */
function normalizeUniqueByConfig(uniqueBy: string | string[] | string[][]): string[][] {
  if (typeof uniqueBy === "string") return [[uniqueBy]];
  if (uniqueBy.every((field) => typeof field === "string")) return [uniqueBy];
  return uniqueBy;
}

function stripLegacyConfigKeys(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return raw;
  }
  // Accept old configs so the deprecated key disappears on the next write.
  const parsed = { ...(raw as Record<string, unknown>) };
  delete parsed.version;
  return parsed;
}

/** Finds the nearest `tsconfig.json` in `directory` or one of its ancestors. */
function findTsConfigFile(directory: string): string | undefined {
  while (true) {
    const fileName = join(directory, "tsconfig.json");
    if (existsSync(fileName)) return fileName;
    const parent = dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
}
