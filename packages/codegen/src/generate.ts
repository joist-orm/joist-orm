import { readdir } from "fs/promises";
import { createRequire } from "node:module";

import { type CodegenFile, code, def, imp } from "ts-poet";

import { generateMetadataDocsFile, loadEntityDocs, syncDocs } from "./docs/index.ts";
import { findAllEntityScopes } from "./findEntityScopes.ts";
import { generateEntitiesFile } from "./generateEntitiesFile.ts";
import { generateEntityCodegenFile, getIdType } from "./generateEntityCodegenFile.ts";
import { generateEntityFile } from "./generateEntityFile.ts";
import { generateEntityTestFile } from "./generateEntityTestFile.ts";
import { generateEnumFile } from "./generateEnumFile.ts";
import { generateFactoriesFiles } from "./generateFactoriesFiles.ts";
import { generateColumnDeclarations, generateMetadataFile } from "./generateMetadataFile.ts";
import { generatePgEnumFile } from "./generatePgEnumFile.ts";
import { type Config, type DbMetadata } from "./index.ts";
import { Entity, JoistEntityManager, configureMetadata, setRuntimeConfig } from "./symbols.ts";
import { merge, tableToEntityName } from "./utils.ts";

const runtimeRequire = createRequire(import.meta.url);

export type DPrintOptions = Record<string, unknown>;

/**
 * Provides an API for hooking into the codegen build step.
 */
export interface CodegenPlugin {
  run(config: Config, dbMeta: DbMetadata): Promise<CodegenFile>;
}

/** Generates our `${Entity}` and `${Entity}Codegen` files based on the `db` schema. */
export async function generateFiles(config: Config, dbMeta: DbMetadata): Promise<CodegenFile[]> {
  const { entities, enums, pgEnums } = dbMeta;
  const entityNames = entities.map((meta) => meta.entity.name);

  // Find existing entities so that, besides just using `overwrite: false`, we can completely
  // skip making test files except for the _first_ time we create an entity. This achieves
  // `.history`-like "create once" behavior without the need for the `.history` file.
  const files = await readExistingFiles(config);

  // Sync documentation: backfill .md from existing JSDocs, then sync MD -> JSDoc
  if (config.docs) {
    await syncDocs(config.entitiesDirectory, entityNames);
  }

  // Load the .md docs once (post-sync) to inject into codegen JSDocs and the runtime metadata-docs.ts
  const entityDocs =
    config.docs || config.outputDocs ? await loadEntityDocs(config.entitiesDirectory, entityNames) : {};

  const scopeMembersByEntity = await findAllEntityScopes(
    config,
    entities.map((meta) => meta.entity),
  );

  const entityFiles = entities
    .map((meta) => {
      const entityName = meta.entity.name;
      const hasEntityFile = files.includes(`${entityName}.ts`);
      return [
        {
          name: `./codegen/${entityName}Codegen.ts`,
          contents: generateEntityCodegenFile(
            config,
            dbMeta,
            meta,
            scopeMembersByEntity[entityName] ?? [],
            config.docs ? entityDocs[entityName] : undefined,
          ),
          overwrite: true,
        },
        ...(hasEntityFile
          ? []
          : [{ name: `${entityName}.ts`, contents: generateEntityFile(config, meta), overwrite: false }]),
        ...(hasEntityFile || config.scaffoldTests === false
          ? []
          : [{ name: `${entityName}.test.ts`, contents: generateEntityTestFile(config, meta), overwrite: false }]),
      ];
    })
    .reduce(merge, []);

  const enumFiles = Object.values(enums)
    .map((enumData) => {
      const enumName = tableToEntityName(config, enumData.table);
      return [
        {
          name: `./enums/${enumName}.ts`,
          contents: generateEnumFile(config, enumData, enumName),
          overwrite: true,
        },
      ];
    })
    .reduce(merge, []);
  const pgEnumFiles = Object.values(pgEnums)
    .map((enumData) => {
      return [
        {
          name: `./enums/${enumData.name}.ts`,
          contents: generatePgEnumFile(config, enumData),
          overwrite: true,
        },
      ];
    })
    .reduce(merge, []);

  const contextType = config.contextType ? imp(`t:${config.contextType}`) : "{}";
  const txnType = config.transactionType ? imp(`t:${config.transactionType}`) : "unknown";
  const maybeTagDelimiter =
    config.tagDelimiter === undefined
      ? code``
      : code`tagDelimiter: ${config.tagDelimiter === "" ? "undefined" : JSON.stringify(config.tagDelimiter)},`;

  const metadataFile: CodegenFile = {
    name: "./codegen/metadata.ts",
    contents: code`
      ${setRuntimeConfig}({
        temporal: ${config.temporal ? { timeZone: typeof config.temporal === "boolean" ? "UTC" : config.temporal.timeZone } : "false"},
        ${maybeTagDelimiter}
        ${config.legacyTagDelimiter === undefined ? code`` : code`legacyTagDelimiter: ${JSON.stringify(config.legacyTagDelimiter)},`}
      });
      
      export class ${def("EntityManager")} extends ${JoistEntityManager}<${contextType}, Entity, ${txnType}> {}

      export interface ${def("Entity")} extends ${Entity} {
        id: ${getIdType(config)};
        em: EntityManager;
      }

      ${entities.map((meta) => generateColumnDeclarations(config, dbMeta, meta))}
      ${entities.map((meta) => generateMetadataFile(config, dbMeta, meta))}

      export const allMetadata = [${entities.map((meta) => meta.entity.metaName).join(", ")}];
      ${configureMetadata}(allMetadata);
    `,
    overwrite: true,
    toStringOpts: { dprintOptions: { lineWidth: 400 } },
  };

  const enumsTables = Object.values(enums)
    .map(({ table }) => table)
    .sort((a, b) => a.name.localeCompare(b.name));

  const entitiesFile: CodegenFile = {
    name: "./entities.ts",
    contents: generateEntitiesFile(config, entities, enumsTables, Object.values(pgEnums)),
    overwrite: true,
    toStringOpts: { dprintOptions: { "module.sortExportDeclarations": "maintain" } },
  };

  const factoriesFiles: CodegenFile[] = generateFactoriesFiles(entities);

  const esmExt = config.esm ? (config.allowImportingTsExtensions ? ".ts" : ".js") : "";
  const indexFile: CodegenFile = {
    name: "./index.ts",
    contents: code`export * from "./entities${esmExt}"`,
    overwrite: false,
  };

  // Look for modules to require and call the exported `.run(Config, DbMeta)` method
  const pluginFiles: CodegenFile[] = (
    await Promise.all(
      (config.codegenPlugins ?? []).map((p) => {
        const plugin = runtimeRequire(p) as CodegenPlugin;
        return plugin.run(config, dbMeta);
      }),
    )
  ).flat();

  // Generate metadata-docs.ts if enabled
  const docsFile = config.outputDocs ? generateMetadataDocsFile(dbMeta, entityDocs) : undefined;

  return [
    ...entityFiles,
    ...enumFiles,
    ...pgEnumFiles,
    entitiesFile,
    ...factoriesFiles,
    metadataFile,
    ...(docsFile ? [docsFile] : []),
    indexFile,
    ...pluginFiles,
  ];
}

/** Reads the `entitiesDirectory` but just ignores if it doesn't exist yet. */
async function readExistingFiles(config: Config): Promise<string[]> {
  try {
    return await readdir(config.entitiesDirectory);
  } catch (e) {
    return [];
  }
}
