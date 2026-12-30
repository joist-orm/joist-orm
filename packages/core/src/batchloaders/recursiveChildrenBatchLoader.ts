import { getDbId, getForeignKeyDbId } from "src/BaseEntity.ts";
import { type BatchLoader } from "src/batchloaders/BatchLoader.ts";
import { getMetadataForType } from "src/configure.ts";
import { type Entity } from "src/Entity.ts";
import { type EntityManager, getEmInternalApi } from "src/EntityManager.ts";
import {
  type ManyToOneField,
  type OneToManyField,
  type OneToOneField,
  type ParsedFindQuery,
  addTablePerClassJoinsAndClassTag,
  isLoadedCollection,
  isLoadedOneToOneReference,
  kq,
} from "src/index.ts";
import { type RecursiveChildrenCollectionImpl } from "src/relations/RecursiveCollection.ts";
import { EMPTY_FROZEN, abbreviation, groupBy } from "src/utils.ts";

export const recursiveChildrenOperation = "o2m-recursive";

export function recursiveChildrenBatchLoader<T extends Entity, U extends Entity>(
  em: EntityManager,
  collection: RecursiveChildrenCollectionImpl<T, U>,
): BatchLoader<Entity> {
  let { meta, fieldName } = collection;
  // This could be called from subtypes to get relations defined on the parent. So we need to make sure we are using the
  // correct meta by walking the inheritance tree until we find the meta that actually has the root o2m field
  // We intentionally don't use getMetadataForField here because CTI-specialized fields stay on the subtype metadata,
  // while these raw recursive CTEs need the metadata/table that physically owns the FK column.
  while (!(collection.o2mFieldName in meta.fields) && meta.baseType) meta = getMetadataForType(meta.baseType);
  const batchKey = `${meta.tableName}-${fieldName}`;
  return em.getBatchLoader(recursiveChildrenOperation, batchKey, async (parents) => {
    const o2m = meta.allFields[collection.o2mFieldName] as OneToManyField | OneToOneField;
    const m2o = meta.allFields[o2m.otherFieldName] as ManyToOneField;
    const { columnName } = m2o.serde.columns[0];

    const alias = abbreviation(meta.tableName);
    const query: ParsedFindQuery = {
      selects: [`"${alias}".*`],
      tables: [
        // We still select directly from our table, and join into the CTE so that we
        // can use `addTablePerClassJoinsAndClassTag` to get inheritance added for free.
        { alias, join: "primary", table: meta.tableName },
        {
          alias: `${alias}_cte`,
          join: "inner",
          table: `${alias}_cte`,
          col1: `${kq(alias)}.id`,
          col2: `${alias}_cte.id`,
        },
      ],
      orderBys: [{ alias, column: "id", order: "ASC" }],
      ctes: [
        {
          alias: `${alias}_cte`,
          query: {
            kind: "raw",
            // b is our base case, which is the immediate children of the parents, and r is the
            // recursive case of finding their children.
            sql: `
             SELECT b.id, b.${columnName} FROM ${kq(meta.tableName)} b WHERE b.${columnName} = ANY(?)
             UNION
             SELECT r.id, r.${columnName} FROM ${kq(meta.tableName)} r JOIN ${alias}_cte ON r.${columnName} = ${alias}_cte.id
            `,
            // RecursiveChildrenCollectionImpl won't call `.load` on new entities, so we can assume entities have an id
            bindings: [parents.map((e) => getDbId(e)!)],
          },
          recursive: true,
        },
      ],
    };

    addTablePerClassJoinsAndClassTag(query, meta, alias, true);

    const api = getEmInternalApi(em);
    const rowData = await api.executeFindRowData(meta, recursiveChildrenOperation, query, {});
    const entities = api.hydrateAndFinalize(meta.cstr, rowData);

    // Group the loaded entities by their parent's `DbId`, leaving root entities under `undefined`.
    const entitiesById = groupBy(entities, (entity) => getForeignKeyDbId(entity, meta, m2o.fieldName, columnName));

    // For each found parent, use the preloading infra to inject the children into the relation.
    // Use `forEach` instead of `for (const [k, v] of map)` to avoid per-entry tuple allocations in this `async` loader.
    entitiesById.forEach((children, parentId) => {
      if (parentId !== undefined) {
        const parent = api.getEntityByDbId(meta, parentId)!;
        // `groupBy` grows arrays via `.push()`, so spread into an exact-sized `PACKED_ELEMENTS` array
        // before `OneToManyCollection._buildView` freezes it in place.
        api.setPreloadedRelation(parent, o2m.fieldName, [...children]);
        // I thought we could delay calling this, but currently `em.populate` calls `preload()` explicitly
        (parent as any)[o2m.fieldName].preload();
      }
    });

    // Any entity[o2m] still not loaded must be a leaf which didn't have any children; go ahead and mark it as loaded
    for (const entity of [...parents, ...entities]) {
      if (!isLoadedCollection(entity[o2m.fieldName]) && !isLoadedOneToOneReference(entity[o2m.fieldName])) {
        api.setPreloadedRelation(entity, o2m.fieldName, EMPTY_FROZEN);
        entity[o2m.fieldName].preload();
      }
    }
  });
}
