import { type BatchLoader } from "src/batchloaders/BatchLoader.ts";
import { type Entity } from "src/Entity.ts";
import { type EntityManager, getEmInternalApi } from "src/EntityManager.ts";
import { type ManyToManyLike, type ParsedFindQuery, keyToNumber } from "src/index.ts";
import { abbreviation, getOrSet } from "src/utils.ts";

export const manyToManyLoadOperation = "m2m-load";

/** Batches loads from either side of the same join table. */
export function manyToManyBatchLoader(em: EntityManager, collection: ManyToManyLike): BatchLoader<string> {
  return em.getBatchLoader(manyToManyLoadOperation, collection.joinTableName, (keys) => loadBatch(collection, keys));
}

async function loadBatch<U extends Entity>(collection: ManyToManyLike, keys: string[]): Promise<void> {
  const { em } = collection.entity;

  const joinRows = getEmInternalApi(em).joinRows(collection);

  // Break out `column_id=string` keys
  const columns: Record<string, string[]> = {};
  const tuples: [string, string][] = [];
  keys.forEach((key) => {
    const [columnId, id] = key.split("=");
    getOrSet(columns, columnId, []).push(id);
    tuples.push([columnId, id]);
  });

  const alias = abbreviation(collection.joinTableName);
  const query: ParsedFindQuery = {
    selects: [`"${alias}".*`],
    tables: [{ alias, join: "primary", table: collection.joinTableName }],
    condition: {
      kind: "exp",
      op: "or",
      conditions: Object.entries(columns).map(([columnId, values]) => {
        // `otherMeta` is only optional because of enum m2ms (EnumCollections), which use their own
        // batch loader, so here it's always an entity-to-entity m2m and `otherMeta` is defined.
        const meta = collection.columnName == columnId ? collection.meta : collection.otherMeta!;
        return {
          kind: "column",
          alias,
          column: columnId,
          dbType: meta.idDbType,
          cond: { kind: "in", value: values.map((id) => keyToNumber(meta, id)!) },
        };
      }),
    },
    // Id-less join tables have no surrogate id to order by, so order by the FK columns instead.
    orderBys: collection.hasJoinTableId
      ? [{ alias, column: "id", order: "ASC" }]
      : [
          { alias, column: collection.columnName, order: "ASC" },
          { alias, column: collection.otherColumnName, order: "ASC" },
        ],
  };

  const rows = await em["executeFind"](
    collection.otherMeta!,
    manyToManyLoadOperation,
    query,
    // No LIMIT needed for join rows
    { limit: undefined },
  );
  await joinRows.loadRows(tuples, rows);

  const api = getEmInternalApi(em);
  for (const [column, id] of tuples) {
    const entity = api.getEntity(id);
    if (!entity) continue;
    // Determine the field name from the column
    const fieldName = column === collection.columnName ? collection.fieldName : collection.otherFieldName!;
    // Pass true to exclude pending additions so the collection can merge or cancel them when it loads.
    const others = joinRows.getOthers(column, entity, true) as U[];
    api.setPreloadedRelation(entity.idTagged!, fieldName, others);
  }
}
