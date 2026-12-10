import { addColumns, foreignKey } from "joist-migration-utils";
import type { MigrationBuilder } from "node-pg-migrate";

/** Adds a critic's name tag, for testing an AsyncReactiveReference that uses `em.findOrCreate`. */
export function up(b: MigrationBuilder): void {
  addColumns(b, "critics", {
    name_tag_id: foreignKey("tags", { notNull: false }),
  });
}
