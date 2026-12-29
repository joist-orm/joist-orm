import { getDbId } from "src/BaseEntity.ts";
import { type BatchLoader } from "src/batchloaders/BatchLoader.ts";
import { type Entity } from "src/Entity.ts";
import { type EntityManager, getEmInternalApi } from "src/EntityManager.ts";
import { type DbId, type ManyToManyLike, type ParsedFindQuery } from "src/index.ts";
import { abbreviation, getOrSet } from "src/utils.ts";

export const manyToManyLoadOperation = "m2m-load";

/** One side of a join-table batch load: the FK column name, the owning entity, and whether to skip the preload cache. */
export type ManyToManyBatchKey = { columnName: string; entity: Entity; skipPreload?: boolean };

/** Batches loads from either side of the same join table. */
export function manyToManyBatchLoader(em: EntityManager, collection: ManyToManyLike): BatchLoader<ManyToManyBatchKey> {
  return em.getBatchLoader(manyToManyLoadOperation, collection.joinTableName, (keys) => loadBatch(collection, keys));
}

async function loadBatch<U extends Entity>(collection: ManyToManyLike, keys: ManyToManyBatchKey[]): Promise<void> {
  const { em } = collection.entity;
  const api = getEmInternalApi(em);
  const joinRows = api.joinRows(collection);

  // Group requested entities by join-table FK column so we build one `column = ANY(...)` per side.
  const columns: Record<string, DbId[]> = {};
  const tuples: [string, Entity][] = new Array(keys.length);
  for (let i = 0; i < keys.length; i++) {
    const { columnName, entity } = keys[i];
    getOrSet(columns, columnName, []).push(getDbId(entity)!);
    tuples[i] = [columnName, entity];
  }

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
        const meta = collection.columnName === columnId ? collection.meta : collection.otherMeta!;
        return {
          kind: "column",
          alias,
          column: columnId,
          dbType: meta.idDbType,
          cond: { kind: "in", value: values },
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

  const rows = await api.executeFind(
    collection.otherMeta!,
    manyToManyLoadOperation,
    query,
    // No LIMIT needed for join rows
    { limit: undefined },
  );
  await joinRows.loadRows(tuples, rows);

  for (let i = 0; i < tuples.length; i++) {
    // Callers like `ReactiveManyToMany._loadFromJoinTable` read straight from `joinRows` and never call `preload()`.
    if (keys[i].skipPreload) continue;
    const [column, entity] = tuples[i];
    // Determine the field name from the column
    const fieldName = column === collection.columnName ? collection.fieldName : collection.otherFieldName!;
    // Pass true to exclude pending additions so the collection can merge or cancel them when it loads.
    const others = joinRows.getOthers(column, entity, true) as readonly U[];
    api.setPreloadedRelation(entity, fieldName, others);
  }
}
