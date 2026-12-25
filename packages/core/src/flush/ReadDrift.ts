import { getDbId } from "src/BaseEntity.ts";
import { type Entity, isEntity } from "src/Entity.ts";
import type { EntityManager } from "src/EntityManager.ts";
import { getBaseMeta, getMetadata } from "src/EntityMetadata.ts";
import { getField } from "src/fields.ts";
import { type DbId, normalizeDbId } from "src/keys.ts";
import type { LoadHint } from "src/loading/loadHints.ts";
import { normalizeHint } from "src/normalizeHints.ts";
import { kq } from "src/queries/sql/keywords.ts";
import { getRelationFromMaybePolyKey } from "src/reactivity/reactiveHints.ts";
import { BasePropertyImpl } from "src/relations/hasProperty.ts";
import { failIfAnyRejected } from "src/utils.ts";

/** A read-only entity changed after it was loaded; retry the unit of work in a fresh EM. */
export class ReadDriftError extends Error {
  constructor(readonly drifts: readonly ReadDrift[]) {
    super(
      `Read drift: ${drifts.map((d) => `${d.id} expected ${d.expected}, actual ${d.actual ?? "deleted"}`).join("; ")}`,
    );
    this.name = "ReadDriftError";
  }
}

export type ReadDrift = { id: string; expected: string; actual: string | undefined };

/**
 * Locks read-only dependencies in table/id order and checks the same version used by oplocks.
 *
 * Written entities are excluded. For the remaining entities, updatedAt is the value
 * loaded from the database or saved by an earlier successful flush.
 */
export async function checkReadDrift(
  em: EntityManager,
  readSet: Set<Entity>,
  written: Set<Entity>,
  checked: Set<Entity>,
): Promise<void> {
  const tables = new Map<string, Entity[]>();
  for (const entity of readSet) {
    if (entity.isNewEntity || entity.isDeletedEntity || written.has(entity) || checked.has(entity)) continue;
    const meta = getBaseMeta(getMetadata(entity));
    const group = tables.get(meta.tableName) ?? [];
    group.push(entity);
    tables.set(meta.tableName, group);
  }

  // Submit in table order on the same transaction connection so pipelining preserves lock order.
  const checks = [...tables.keys()].sort().map((table) => checkTableReadDrift(em, tables.get(table)!, checked));
  // Drain every queued query before an error can start transaction rollback.
  const drifts = failIfAnyRejected(await Promise.allSettled(checks)).flat();
  if (drifts.length > 0) throw new ReadDriftError(drifts);
}

/** Asserts each row reached by an already-populated hint, not collection membership or predicates. */
export function assertHintUnchanged<T extends Entity>(entity: T, hint: LoadHint<T>): void {
  entity.em.assertUnchanged(entity);
  for (const [key, subHint] of Object.entries(normalizeHint(hint))) {
    const relation = getRelationFromMaybePolyKey(entity, key);
    // Skip `.get` because we only need to check the property's dependencies.
    // I.e. for `author.numberOfBooks2`, follow the load hint to check each book without counting them.
    if (relation instanceof BasePropertyImpl) {
      assertHintUnchanged(entity, relation.loadHint);
      continue;
    }
    if (!relation || typeof relation !== "object" || !("get" in relation)) continue;
    const value: unknown = relation.get;
    const values: unknown[] = Array.isArray(value) ? value : [value];
    for (const reached of values) {
      if (isEntity(reached)) assertHintUnchanged(reached, subHint);
    }
  }
}

/**
 * Locks one table's asserted rows and compares their versions using the existing timestamp serde.
 *
 * Decode returned versions without hydrating entities, so the EM retains the loaded data used by domain logic.
 */
async function checkTableReadDrift(em: EntityManager, entities: Entity[], checked: Set<Entity>): Promise<ReadDrift[]> {
  const meta = getBaseMeta(getMetadata(entities[0]));
  const fieldName = meta.timestampFields!.updatedAt!;
  const versionColumn = meta.allFields[fieldName].serde!.columns[0];
  const idColumn = meta.allFields.id.serde!.columns[0];
  const ids = entities.map((e) => getDbId(e)!);
  const { rows } = await em.driver.executeQuery(
    em,
    `SELECT ${kq(idColumn.columnName)} AS id, ${kq(versionColumn.columnName)} AS version FROM ${kq(meta.tableName)} WHERE ${kq(idColumn.columnName)} = ANY(?) ORDER BY ${kq(idColumn.columnName)} FOR SHARE`,
    [ids],
  );

  const drifts: ReadDrift[] = [];
  const versions = new Map<DbId, unknown>(rows.map((row) => [normalizeDbId(meta, row.id)!, row.version]));
  for (const entity of entities) {
    const expectedVersion = getField(entity, fieldName, true);
    const expected = String(versionColumn.mapToDbValue(expectedVersion));
    const raw = versions.get(getDbId(entity)!);
    // A concurrent delete leaves no row in the locking query's results, so there is no version to decode.
    const actualValue = raw === undefined ? undefined : versionColumn.mapFromDb(raw);
    const actual = actualValue === undefined ? undefined : String(versionColumn.mapToDbValue(actualValue));
    if (actualValue === undefined || versionKey(expectedVersion) !== versionKey(actualValue)) {
      drifts.push({ id: entity.idTagged, expected, actual });
    }
    checked.add(entity);
  }
  return drifts;
}

/** Returns a key to compare `updatedAt` values by instant, because a `Temporal.ZonedDateTime` also has a timezone. */
export function versionKey(value: unknown): number | bigint | string {
  if (value instanceof Date) return value.getTime();
  if (value && typeof value === "object" && "epochNanoseconds" in value) return value.epochNanoseconds as bigint;
  return String(value);
}
