import { getDbId, getForeignKeyDbId } from "src/BaseEntity.ts";
import { type BatchLoader } from "src/batchloaders/BatchLoader.ts";
import { type Entity } from "src/Entity.ts";
import { type EntityManager, getEmInternalApi } from "src/EntityManager.ts";
import { type EntityMetadata, type OneToOneField } from "src/EntityMetadata.ts";
import { type DbId, type ParsedFindQuery, addTablePerClassJoinsAndClassTag } from "src/index.ts";
import { EMPTY_FROZEN, abbreviation, maybeDedupe } from "src/utils.ts";

export const oneToOneLoadOperation = "o2o-load";

/** Batches child queries for `meta`'s `o2o` field without requiring `OneToOneReferenceImpl` wrappers. */
export function oneToOneBatchLoader(em: EntityManager, meta: EntityMetadata, o2o: OneToOneField): BatchLoader<Entity> {
  const { fieldName, otherFieldName } = o2o;
  const batchKey = `${meta.tableName}-${fieldName}`;
  return em.getBatchLoader(oneToOneLoadOperation, batchKey, async (rawParents) => {
    // Dedupe so duplicate parents do not call `delivery.deliver` twice and falsely invalidate caches.
    const parents = maybeDedupe(rawParents);
    const otherMeta = o2o.otherMetadata();

    const keys = new Array<DbId>(parents.length);
    for (let i = 0; i < parents.length; i++) keys[i] = getDbId(parents[i])!;

    const alias = abbreviation(otherMeta.tableName);
    const other = otherMeta.allFields[otherFieldName];
    const query: ParsedFindQuery = {
      selects: [`"${alias}".*`],
      tables: [{ alias, join: "primary", table: otherMeta.tableName }],
      condition: {
        kind: "exp",
        op: "and",
        conditions: [
          {
            kind: "column",
            alias: `${alias}${other.aliasSuffix}`,
            column: o2o.otherColumnName,
            dbType: meta.idDbType,
            cond: { kind: "in", value: keys },
          },
        ],
      },
      orderBys: [],
    };
    addTablePerClassJoinsAndClassTag(query, otherMeta, alias, true);

    const api = getEmInternalApi(em);
    const rowData = await api.executeFindRowData(otherMeta, oneToOneLoadOperation, query, {});
    const children = api.hydrateAndFinalize(otherMeta.cstr, rowData);

    const isPoly = other.kind === "poly";
    const childByOwnerId = new Map<DbId, Entity>();
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      const ownerDbId = getForeignKeyDbId(child, meta, otherFieldName, o2o.otherColumnName, isPoly);
      if (ownerDbId !== undefined) childByOwnerId.set(ownerDbId, child);
    }

    const delivery = api.loadedRelations.startDelivery(o2o);
    for (let i = 0; i < parents.length; i++) {
      const found = childByOwnerId.get(keys[i]);
      delivery.deliver(parents[i], found ? [found] : EMPTY_FROZEN);
    }
    delivery.finish();
  });
}
