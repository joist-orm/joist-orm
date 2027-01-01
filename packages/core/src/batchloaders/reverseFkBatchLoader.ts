import { getDbId, getForeignKeyDbId } from "src/BaseEntity.ts";
import type { BatchLoader } from "src/batchloaders/BatchLoader.ts";
import { buildEntityLoadQuery } from "src/batchloaders/loadBatchLoader.ts";
import type { Entity } from "src/Entity.ts";
import { type EntityManager, type EntityManagerInternalApi, getEmInternalApi } from "src/EntityManager.ts";
import type { EntityMetadata, OneToManyField, OneToOneField } from "src/EntityMetadata.ts";
import type { DbId } from "src/keys.ts";
import type { ParsedTable } from "src/queries/find/QueryParser.ts";
import type { ColumnCondition } from "src/queries/parsedConditions.ts";
import { EMPTY_FROZEN, abbreviation, groupByExact, maybeDedupe } from "src/utils.ts";

export const oneToManyLoadOperation = "o2m-load";
export const oneToOneLoadOperation = "o2o-load";
const operations = { o2m: oneToManyLoadOperation, o2o: oneToOneLoadOperation } as const;

/** Load children by their foreign key without creating collection or reference wrappers. */
export function reverseFkBatchLoader(
  em: EntityManager,
  ownerMeta: EntityMetadata,
  field: OneToManyField | OneToOneField,
): BatchLoader<Entity> {
  const batchKey = `${ownerMeta.tableName}-${field.fieldName}`;
  return em.getBatchLoader(operations[field.kind], batchKey, async (rawParents) => {
    // Deliver each parent once. A second delivery would invalidate caches even if the relation hasn't changed.
    const parents = maybeDedupe(rawParents);
    const keys = new Array<DbId>(parents.length);
    for (let i = 0; i < parents.length; i++) keys[i] = getDbId(parents[i])!;

    // Use the field's alias suffix because a CTI base table may hold the inherited foreign key.
    const meta = field.otherMetadata();
    const alias = abbreviation(meta.tableName);
    const other = meta.allFields[field.otherFieldName];
    const api = getEmInternalApi(em);
    const byOwner = await loadReverseFkChildren(
      api,
      ownerMeta,
      field,
      [{ alias, join: "primary", table: meta.tableName }],
      {
        kind: "column",
        alias: `${alias}${other.aliasSuffix}`,
        column: field.otherColumnName,
        dbType: ownerMeta.idDbType,
        cond: { kind: "in", value: keys },
      },
    );

    // Owners with no children share `EMPTY_FROZEN` so we can mark each relation loaded without allocating `[]`.
    const delivery = api.loadedRelations.startDelivery(field);
    for (let i = 0; i < parents.length; i++) {
      delivery.deliver(parents[i], byOwner?.get(keys[i]) ?? EMPTY_FROZEN);
    }
    delivery.finish();
  });
}

/**
 * Load children and group them by their current owner's database ID, including unflushed changes to the owner.
 * Return `undefined` when SQL finds no children. Direct loads deliver immediately, while nested loads wait
 * for all queries in the plan (see `queueSqlJoinLoad`).
 */
export async function loadReverseFkChildren(
  api: EntityManagerInternalApi,
  ownerMeta: EntityMetadata,
  field: OneToManyField | OneToOneField,
  tables: ParsedTable[],
  filter: ColumnCondition,
): Promise<Map<DbId, Entity[]> | undefined> {
  const meta = field.otherMetadata();
  // Collections need stable ordering. Each one-to-one reference holds at most one child.
  const query = buildEntityLoadQuery(meta, tables, filter, field.kind === "o2m");
  const rowData = await api.executeFindRowData(meta, operations[field.kind], query, {});
  const children = api.hydrateAndFinalize(meta.cstr, rowData);
  return groupChildrenByOwner(children, ownerMeta, field);
}

/** Group children by their current owner, including unflushed edits. Return `undefined` when SQL finds no children. */
export function groupChildrenByOwner(
  children: readonly Entity[],
  ownerMeta: EntityMetadata,
  field: OneToManyField | OneToOneField,
): Map<DbId, Entity[]> | undefined {
  const len = children.length;
  if (len === 0) return undefined;
  const { otherFieldName, otherColumnName } = field;
  const isPoly = field.otherMetadata().allFields[otherFieldName].kind === "poly";
  if (field.kind === "o2o" || len === 1) {
    const byOwner = new Map<DbId, Entity[]>();
    for (let i = 0; i < len; i++) {
      const child = children[i];
      // A caller may have reassigned the child or cleared its FK in memory. Skip unset owners here.
      // The delivery loop only looks up owners in this batch.
      const id = getForeignKeyDbId(child, ownerMeta, otherFieldName, otherColumnName, isPoly);
      if (id === undefined) continue;
      // A one-to-one reference holds one child. Keep the last one if several rows share an owner.
      byOwner.set(id, [child]);
    }
    return byOwner;
  }

  // Allocate each owner's child array once at its exact length because collections freeze it in place.
  return groupByExact(children, (child) =>
    getForeignKeyDbId(child, ownerMeta, otherFieldName, otherColumnName, isPoly),
  );
}
