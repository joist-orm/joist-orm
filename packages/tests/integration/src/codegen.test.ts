import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

describe("codegen", () => {
  let projectDir: string;

  beforeEach(async () => {
    projectDir = await mkdtemp(join(tmpdir(), "joist-codegen-"));
  });

  afterEach(async () => {
    await rm(projectDir, { recursive: true });
  });

  it("writes a new entity's tag into metadata.ts in the same run that assigns the tag", async () => {
    // Given our config, but without the Tag entity and AdminUser subtype, as if we just added their tables
    const config = JSON.parse(await readFile("joist-config.json", "utf8"));
    delete config.entities.Tag;
    delete config.entities.AdminUser;
    // And AdminUser is a subtype, so it takes its tag from User instead of getting a new one
    // And codegen skips the flush function, so it doesn't replace the one in our test database
    const settings = { createFlushFunction: false, codegenPlugins: [], skills: false };
    await writeFile(join(projectDir, "joist-config.json"), JSON.stringify({ ...config, ...settings }));
    // When we run codegen once
    await promisify(execFile)(process.execPath, [require.resolve("joist-codegen")], { cwd: projectDir });
    // Then codegen used its new tags in both id columns
    const metadata = await readFile(join(projectDir, "src/entities/codegen/metadata.ts"), "utf8");
    expect(findIdTag(metadata, "tagMeta")).toBe("t");
    expect(findIdTag(metadata, "adminUserMeta")).toBe("u");
  });
});

/** Returns the tag in an entity's `id` column, i.e. `t` from `"id": new Column(…, () => tagMeta, new KeySerde("t", …`. */
function findIdTag(metadata: string, metaName: string): string | undefined {
  return metadata.match(new RegExp(`"id": new Column\\("id",[^"]*\\(\\) => ${metaName}, new KeySerde\\("(\\w+)"`))?.[1];
}
