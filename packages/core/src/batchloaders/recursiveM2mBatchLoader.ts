import { getDbId } from "src/BaseEntity.ts";
import { type BatchLoader } from "src/batchloaders/BatchLoader.ts";
import { type Entity } from "src/Entity.ts";
import { type EntityManager, getEmInternalApi } from "src/EntityManager.ts";
import {
  type DbId,
  type ManyToManyField,
  type ParsedFindQuery,
  getMetadataForField,
  isLoadedCollection,
  kq,
  kqDot,
  kqStar,
  normalizeDbId,
} from "src/index.ts";
import { type RecursiveM2mCollectionImpl } from "src/relations/RecursiveCollection.ts";
import { abbreviation } from "src/utils.ts";

export const recursiveM2mOperation = "m2m-recursive";

export function recursiveM2mBatchLoader<T extends Entity, U extends Entity>(
  em: EntityManager,
  collection: RecursiveM2mCollectionImpl<T, U>,
): BatchLoader<Entity> {
  let { meta, fieldName } = collection;
  meta = getMetadataForField(meta, collection.m2mFieldName);
  const batchKey = `${meta.tableName}-${fieldName}`;
  return em.getBatchLoader(recursiveM2mOperation, batchKey, async (entities) => {
    const m2mField = meta.allFields[collection.m2mFieldName] as ManyToManyField;
    const { joinTableName, columnNames } = m2mField;
    const thisColumn = columnNames[0];
    const otherColumn = columnNames[1];

    const seedIds = entities.map((e) => getDbId(e)!);

    // Use a recursive CTE to walk the join table and return all join rows for the seed
    // entities and all transitively-reachable entities. We then hydrate every entity on both
    // sides via `api.loadAllByDbId` before calling `joinRows.loadRows`.
    const jt = abbreviation(joinTableName);
    const query: ParsedFindQuery = {
      selects: [kqStar(jt)],
      tables: [{ alias: jt, join: "primary", table: "cte" }],
      orderBys: [{ alias: jt, column: "id", order: "ASC" }],
      ctes: [
        {
          alias: "cte",
          query: {
            kind: "raw",
            // Base case returns full join rows for the seed entities; recursive case
            // follows otherColumn → thisColumn to discover transitively-reachable rows.
            sql: `
              SELECT b.* FROM ${kq(joinTableName)} b WHERE ${kqDot("b", thisColumn)} = ANY(?)
              UNION
              SELECT r.* FROM ${kq(joinTableName)} r JOIN cte ON ${kqDot("r", thisColumn)} = cte.${kq(otherColumn)}
            `,
            bindings: [seedIds],
          },
          recursive: true,
        },
      ],
    };

    const joinTableRows = await em["executeFind"](
      meta,
      recursiveM2mOperation,
      query,
      // No LIMIT needed for join rows
      { limit: undefined },
    );

    // Collect every `DbId` from both sides of the join rows. Entities that only appear
    // on otherColumn (not thisColumn) are leaf nodes with no outgoing connections — since
    // the CTE transitively discovers everything reachable, we know their m2m is empty and
    // can mark it loaded here, avoiding a separate load via findUnloadedCollections.
    const uniqueIds = new Set<DbId>(seedIds);
    for (const row of joinTableRows) {
      uniqueIds.add(normalizeDbId(meta, row[thisColumn])!);
      uniqueIds.add(normalizeDbId(meta, row[otherColumn])!);
    }

    const m2mCollection = (entities[0] as any)[collection.m2mFieldName];
    const joinRows = getEmInternalApi(em).joinRows(m2mCollection);

    // Load all referenced entities first because `joinRows.loadRows` takes `[column, Entity]` tuples.
    const api = getEmInternalApi(em);
    const loadedEntities = await api.loadAllByDbId(meta.cstr, [...uniqueIds]);
    const tuples: [string, Entity][] = loadedEntities.map((entity) => [thisColumn, entity]);
    await joinRows.loadRows(tuples, joinTableRows);

    // Set preloaded relations and call preload() for each entity's m2m collection
    for (const entity of loadedEntities) {
      const others = joinRows.getOthers(thisColumn, entity);
      api.setPreloadedRelation(entity, m2mField.fieldName, others);
      (entity as any)[m2mField.fieldName].preload();
    }

    // Mark any entity whose m2m is still not loaded as having an empty collection (leaf nodes)
    for (const entity of loadedEntities) {
      if (!isLoadedCollection((entity as any)[m2mField.fieldName])) {
        api.setPreloadedRelation(entity, m2mField.fieldName, []);
        (entity as any)[m2mField.fieldName].preload();
      }
    }
  });
}
