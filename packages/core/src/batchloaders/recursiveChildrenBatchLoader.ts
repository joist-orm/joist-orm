import { getDbId } from "src/BaseEntity.ts";
import { type BatchLoader } from "src/batchloaders/BatchLoader.ts";
import { buildEntityLoadQuery } from "src/batchloaders/loadBatchLoader.ts";
import { groupChildrenByOwner } from "src/batchloaders/reverseFkBatchLoader.ts";
import { getMetadataForType } from "src/configure.ts";
import { type Entity } from "src/Entity.ts";
import { type EntityManager, getEmInternalApi } from "src/EntityManager.ts";
import { type OneToManyField, type OneToOneField, kq } from "src/index.ts";
import { type RecursiveChildrenCollectionImpl } from "src/relations/RecursiveCollection.ts";
import { EMPTY_FROZEN, abbreviation } from "src/utils.ts";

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
    const columnName = o2m.otherColumnName;

    const alias = abbreviation(meta.tableName);
    const cteAlias = `${alias}_cte`;
    const query = buildEntityLoadQuery(meta, [
      // Select from the entity table and join the CTE so `buildEntityLoadQuery` omits lazy columns and adds CTI joins.
      { alias, join: "primary", table: meta.tableName },
      { alias: cteAlias, join: "inner", table: cteAlias, col1: `${kq(alias)}.id`, col2: `${cteAlias}.id` },
    ]);
    query.ctes = [
      {
        alias: cteAlias,
        query: {
          kind: "raw",
          // b is our base case, which is the immediate children of the parents, and r is the
          // recursive case of finding their children.
          sql: `
             SELECT b.id, b.${columnName} FROM ${kq(meta.tableName)} b WHERE b.${columnName} = ANY(?)
             UNION
             SELECT r.id, r.${columnName} FROM ${kq(meta.tableName)} r JOIN ${cteAlias} ON r.${columnName} = ${cteAlias}.id
            `,
          // RecursiveChildrenCollectionImpl won't call `.load` on new entities, so we can assume entities have an id
          bindings: [parents.map((e) => getDbId(e)!)],
        },
        recursive: true,
      },
    ];

    const api = getEmInternalApi(em);
    const rowData = await api.executeFindRowData(meta, recursiveChildrenOperation, query, {});
    const entities = api.hydrateAndFinalize(meta.cstr, rowData);

    // Group the loaded children by their current parent, honoring unflushed FK edits (see `groupChildrenByOwner`).
    const entitiesById = groupChildrenByOwner(entities, meta, o2m);

    // Deliver only to parents and descendants covered by this CTE (not an unrelated owner a child was reassigned to
    // in memory). Deduplicate so cycles or overlapping parent/child batches don't deliver twice.
    const delivery = api.loadedRelations.startDelivery(o2m);
    const delivered = new Set<Entity>();
    function deliver(entity: Entity): void {
      if (delivered.has(entity)) return;
      delivered.add(entity);
      const children = entitiesById?.get(getDbId(entity)!);
      if (children !== undefined) {
        delivery.deliver(entity, children);
      } else if (!api.loadedRelations.isLoaded(entity, o2m.fieldName)) {
        // Leave already-loaded relations alone when SQL found no children so in-memory `o2o` edits stay intact.
        delivery.deliver(entity, EMPTY_FROZEN);
      }
    }
    for (let i = 0; i < parents.length; i++) deliver(parents[i]);
    for (let i = 0; i < entities.length; i++) deliver(entities[i]);
    delivery.finish();
  });
}
