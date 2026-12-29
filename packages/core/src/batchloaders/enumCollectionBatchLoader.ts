import { getDbId } from "src/BaseEntity.ts";
import { type BatchLoader } from "src/batchloaders/BatchLoader.ts";
import { type Entity } from "src/Entity.ts";
import { type EntityManager, getEmInternalApi } from "src/EntityManager.ts";
import { type ManyToManyLike, type ParsedFindQuery } from "src/index.ts";
import { EMPTY_FROZEN, abbreviation } from "src/utils.ts";

export const enumCollectionLoadOperation = "enum-collection-load";

/** Batches `EnumCollection.load` calls via BatchLoader; keys are the owning entities. */
export function enumCollectionBatchLoader(em: EntityManager, collection: ManyToManyLike): BatchLoader<Entity> {
  return em.getBatchLoader(enumCollectionLoadOperation, collection.joinTableName, (entities) =>
    loadBatch(em, collection, entities),
  );
}

async function loadBatch(em: EntityManager, collection: ManyToManyLike, entities: Entity[]): Promise<void> {
  const { meta, columnName, otherColumnName, joinTableName, hasJoinTableId, fieldName } = collection;
  const api = getEmInternalApi(em);
  const joinRows = api.joinRows(collection);

  const alias = abbreviation(joinTableName);
  const query: ParsedFindQuery = {
    selects: [`"${alias}".*`],
    tables: [{ alias, join: "primary", table: joinTableName }],
    condition: {
      kind: "exp",
      op: "and",
      conditions: [
        {
          kind: "column",
          alias,
          column: columnName,
          dbType: meta.idDbType,
          cond: { kind: "in", value: entities.map((e) => getDbId(e)!) },
        },
      ],
    },
    // Id-less join tables have no surrogate id to order by, so order by the FK columns instead.
    orderBys: hasJoinTableId
      ? [{ alias, column: "id", order: "ASC" }]
      : [
          { alias, column: columnName, order: "ASC" },
          { alias, column: otherColumnName, order: "ASC" },
        ],
  };

  const rows = await api.executeFind(meta, enumCollectionLoadOperation, query, { limit: undefined });
  await joinRows.loadRows(
    entities.map((entity) => [columnName, entity]),
    rows,
  );

  // `EnumCollectionImpl` reads its codes from `JoinRows` and ignores the preloaded array.
  // Pass `EMPTY_FROZEN` only so `EnumCollectionImpl.preload()` marks the collection loaded.
  for (const entity of entities) {
    api.setPreloadedRelation(entity, fieldName, EMPTY_FROZEN);
  }
}
