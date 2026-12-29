import { getDbId, getForeignKeyDbId } from "src/BaseEntity.ts";
import { type BatchLoader } from "src/batchloaders/BatchLoader.ts";
import { type Entity } from "src/Entity.ts";
import { type EntityManager, getEmInternalApi } from "src/EntityManager.ts";
import { type OneToOneField, getMetadata } from "src/EntityMetadata.ts";
import { type DbId, type ParsedFindQuery, addTablePerClassJoinsAndClassTag } from "src/index.ts";
import { type OneToOneReferenceImpl } from "src/relations/OneToOneReference.ts";
import { EMPTY_FROZEN, abbreviation } from "src/utils.ts";

export const oneToOneLoadOperation = "o2o-load";

export function oneToOneBatchLoader<T extends Entity, U extends Entity>(
  em: EntityManager,
  reference: OneToOneReferenceImpl<T, U>,
): BatchLoader<Entity> {
  const meta = getMetadata(reference.entity);
  const batchKey = `${meta.tableName}-${reference.fieldName}`;
  return em.getBatchLoader(oneToOneLoadOperation, batchKey, async (parents) => {
    const { otherMeta, otherFieldName } = reference;

    const keys = new Array<DbId>(parents.length);
    for (let i = 0; i < parents.length; i++) keys[i] = getDbId(parents[i])!;

    const alias = abbreviation(otherMeta.tableName);
    const o2o = meta.allFields[reference.fieldName] as OneToOneField;
    const other = otherMeta.allFields[reference.otherFieldName];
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
    const childByOwnerId = new Map<DbId, U>();
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      const ownerDbId = getForeignKeyDbId(child, meta, otherFieldName, o2o.otherColumnName, isPoly);
      if (ownerDbId !== undefined) childByOwnerId.set(ownerDbId, child);
    }

    for (let i = 0; i < parents.length; i++) {
      const found = childByOwnerId.get(keys[i]);
      api.setPreloadedRelation(parents[i], reference.fieldName as string, found ? [found] : EMPTY_FROZEN);
    }
  });
}
