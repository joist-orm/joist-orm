import { mkdir, mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import path from "path";

import { type Config, type FieldConfig, config, isFieldIgnored, loadConfig, writeConfig } from "./config.ts";
import { makeEntity } from "./EntityDbMetadata.ts";

describe("config", () => {
  it("defaults existing configs to codemod version 0", () => {
    expect(config.parse({}).codemodVersion).toEqual(0);
  });

  it("accepts custom and delimiterless tagged ids", () => {
    expect(config.parse({ tagDelimiter: "_" }).tagDelimiter).toEqual("_");
    expect(config.parse({ tagDelimiter: "" }).tagDelimiter).toEqual("");
  });

  it("loads and rewrites legacy configs without the deprecated version key", async () => {
    const originalCwd = process.cwd();
    const dir = await mkdtemp(path.join(tmpdir(), "joist-config-"));

    try {
      process.chdir(dir);
      await writeFile("joist-config.json", JSON.stringify({ version: "2.0.3" }));

      const loaded = await loadConfig();
      expect(loaded.codemodVersion).toEqual(0);

      await writeConfig(loaded);
      const written = JSON.parse((await readFile("joist-config.json")).toString()) as Record<string, unknown>;
      expect(written).toMatchObject({ codemodVersion: 0 });
      expect("version" in written).toEqual(false);
      expect("paginationStyle" in written).toEqual(false);
    } finally {
      process.chdir(originalCwd);
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("writes limit pagination as an explicit override", async () => {
    const originalCwd = process.cwd();
    const dir = await mkdtemp(path.join(tmpdir(), "joist-config-"));

    try {
      process.chdir(dir);
      await writeConfig(config.parse({ paginationStyle: "limit" }));
      const written = JSON.parse((await readFile("joist-config.json")).toString()) as Record<string, unknown>;
      expect(written).toMatchObject({ paginationStyle: "limit" });
    } finally {
      process.chdir(originalCwd);
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("reads allowImportingTsExtensions from the nearest JSONC tsconfig", async () => {
    const originalCwd = process.cwd();
    const dir = await mkdtemp(path.join(tmpdir(), "joist-config-"));
    const projectDir = path.join(dir, "packages", "app");

    try {
      await mkdir(projectDir, { recursive: true });
      await writeFile(
        path.join(dir, "tsconfig.json"),
        `{
          // TypeScript permits comments and trailing commas in tsconfig files.
          "compilerOptions": {
            "allowImportingTsExtensions": true,
          },
        }`,
      );
      process.chdir(projectDir);

      const loaded = await loadConfig();

      expect(loaded.allowImportingTsExtensions).toEqual(true);
    } finally {
      process.chdir(originalCwd);
      await rm(dir, { recursive: true, force: true });
    }
  });

  describe("isFieldIgnored", () => {
    // A little hack to test the case of `ignore: false`, since it is actually defined as `ignore?: true`
    const falseAsTrue = false as boolean as true;

    it.each([
      ["does not ignore when no config is provided", newAuthorConfig()],
      ["does not ignore when FieldConfig for fieldName is not specified", newAuthorConfig({})],
      ["does not ignore when FieldConfig.fieldName has ignore unset", newAuthorConfig({ fieldName: {} })],
      [
        "does not ignore when FieldConfig.fieldName has ignore: false",
        newAuthorConfig({ fieldName: { ignore: falseAsTrue } }),
      ],
    ])("%s", (_message: string, config: Config) => {
      expect(isFieldIgnored(config, makeEntity("Author"), "fieldName", true)).toEqual(false);
    });

    it("indicates the field is ignored when the field is not required and configured with ignore: true", () => {
      expect(
        isFieldIgnored(
          newAuthorConfig({ shouldIgnore: { ignore: true } }),
          makeEntity("Author"),
          "shouldIgnore",
          false,
        ),
      ).toEqual(true);
    });

    it("indicates the field is ignored when the field is required but has a default value and configured with ignore: true", () => {
      expect(
        isFieldIgnored(
          newAuthorConfig({ shouldIgnore: { ignore: true } }),
          makeEntity("Author"),
          "shouldIgnore",
          true,
          true,
        ),
      ).toEqual(true);
    });

    it("fails if the ignored key is not nullable", async () => {
      await expect(async () =>
        isFieldIgnored(
          newAuthorConfig({ shouldNotIgnore: { ignore: true } }),
          makeEntity("Author"),
          "shouldNotIgnore",
          true,
        ),
      ).rejects.toThrow(
        "notNull field Author.shouldNotIgnore cannot be ignored. Alter the column to be optional or have a default value prior to ignoring it.",
      );
    });
  });

  it("rejects read drift protection on derived getters", () => {
    // Given a derived getter without an ordinary generated field getter
    const input = {
      entities: { Author: { tag: "a", fields: { initials: { derived: "sync", assertUnchanged: true } } } },
    };
    // When validating the config
    function validate() {
      return config.parse(input);
    }
    // Then codegen rejects the unsupported protection instead of silently ignoring it
    expect(validate).toThrow("assertUnchanged requires a non-derived, non-lazy, non-ignored field");
  });

  it("rejects read drift protection on lazy fields", () => {
    // Given a lazy field accessed through a property rather than a generated scalar getter
    const input = { entities: { Author: { tag: "a", fields: { notes: { lazy: true, assertUnchanged: true } } } } };
    // When validating the config
    function validate() {
      return config.parse(input);
    }
    // Then codegen rejects the unsupported protection
    expect(validate).toThrow("assertUnchanged requires a non-derived, non-lazy, non-ignored field");
  });

  it("rejects read drift protection on ignored fields", () => {
    // Given an ignored column with no generated getter
    const input = { entities: { Author: { tag: "a", fields: { notes: { ignore: true, assertUnchanged: true } } } } };
    // When validating the config
    function validate() {
      return config.parse(input);
    }
    // Then codegen rejects the unsupported protection
    expect(validate).toThrow("assertUnchanged requires a non-derived, non-lazy, non-ignored field");
  });

  it("rejects row-level read drift protection on ReactiveFields", () => {
    // Given a ReactiveField with a row-level assertion, which `em.assertUnchanged(entity)` already provides
    const input = {
      entities: { Author: { tag: "a", fields: { numberOfBooks: { derived: "async", assertUnchanged: true } } } },
    };
    // When validating the config
    function validate() {
      return config.parse(input);
    }
    // Then codegen only allows field-scoped protection of its stored column
    expect(validate).toThrow("on a derived async field");
  });

  it("rejects field-scoped read drift protection on derived getters", () => {
    // Given a derived getter, whose value comes from its calculation, not its stored column
    const input = {
      entities: { Author: { tag: "a", fields: { initials: { derived: "sync", assertUnchanged: "field" } } } },
    };
    // When validating the config
    function validate() {
      return config.parse(input);
    }
    // Then codegen rejects it, because reading the getter never reads the column it would protect
    expect(validate).toThrow("assertUnchanged requires a non-derived, non-lazy, non-ignored field");
  });

  it("rejects a legacy delimiter that would turn client IDs into database IDs", () => {
    // Given a project that lists the reserved client ID separator as a legacy delimiter
    const input = { tagDelimiter: "", legacyTagDelimiter: "#" };
    // When codegen reads the requested formats
    const result = config.safeParse(input);
    // Then it rejects the reserved separator
    expect(result.error?.issues[0].message).toEqual(
      "ID delimiters cannot contain letters, digits or # during migration",
    );
  });
});

function newAuthorConfig(fields?: Record<string, FieldConfig>): Config {
  return config.parse({
    entities: { Author: { tag: "a", fields } },
  });
}
