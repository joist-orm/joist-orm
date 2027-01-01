import { getDbId } from "src/BaseEntity.ts";
import { type BatchLoader } from "src/batchloaders/BatchLoader.ts";
import { type Entity } from "src/Entity.ts";
import { type EntityManager, getEmInternalApi } from "src/EntityManager.ts";
import { type DbId, type ManyToManyField, type ManyToManyLike, type ParsedFindQuery } from "src/index.ts";
import { abbreviation, getOrSet } from "src/utils.ts";

export const manyToManyLoadOperation = "m2m-load";

/**
 * One side of a join-table batch load: the FK column, the owning entity, and whether to skip
 * `RelationDeliveryBatch.deliver`.
 */
export type ManyToManyBatchKey = { columnName: string; entity: Entity; skipPreload?: boolean };

/** Batches loads from either side of the same join table. */
export function manyToManyBatchLoader(em: EntityManager, collection: ManyToManyLike): BatchLoader<ManyToManyBatchKey> {
  return em.getBatchLoader(manyToManyLoadOperation, collection.joinTableName, (keys) =>
    loadBatch(em, collection, keys),
  );
}

async function loadBatch<U extends Entity>(
  em: EntityManager,
  collection: ManyToManyLike,
  keys: ManyToManyBatchKey[],
): Promise<void> {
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
    orderBys: joinTableOrderBy(collection, alias),
  };

  const rows = await api.executeFind(
    collection.otherMeta!,
    manyToManyLoadOperation,
    query,
    // No LIMIT needed for join rows
    { limit: undefined },
  );
  await joinRows.loadRows(tuples, rows);

  const thisColumn = collection.columnName;
  const thisField = collection.meta.allFields[collection.fieldName] as ManyToManyField;
  const otherField = collection.otherFieldName
    ? (collection.otherMeta!.allFields[collection.otherFieldName] as ManyToManyField)
    : undefined;
  let thisDelivery: ReturnType<typeof api.loadedRelations.startDelivery> | undefined;
  let otherDelivery: ReturnType<typeof api.loadedRelations.startDelivery> | undefined;
  let seenThis: Set<Entity> | undefined;
  let seenOther: Set<Entity> | undefined;

  for (let i = 0; i < tuples.length; i++) {
    // Callers like `ReactiveManyToMany._loadFromJoinTable` read straight from `joinRows` so they skip
    // `loadedRelations.startDelivery`.
    if (keys[i].skipPreload) continue;
    const [column, entity] = tuples[i];
    const isThisSide = column === thisColumn;
    // Dedupe per side so duplicate keys do not call `delivery.deliver` twice and falsely invalidate
    // caches. Separate sets let a self-referential m2m load the same entity from both sides.
    if (tuples.length > 1) {
      const seen = isThisSide ? (seenThis ??= new Set()) : (seenOther ??= new Set());
      if (seen.has(entity)) continue;
      seen.add(entity);
    }
    // Pass true to exclude pending additions so the collection can merge or cancel them when it loads.
    const others = joinRows.getOthers(column, entity, true) as readonly U[];
    if (isThisSide) {
      (thisDelivery ??= api.loadedRelations.startDelivery(thisField)).deliver(entity, others);
    } else {
      (otherDelivery ??= api.loadedRelations.startDelivery(otherField!)).deliver(entity, others);
    }
  }
  thisDelivery?.finish();
  otherDelivery?.finish();
}

/**
 * Build `ORDER BY` clauses so Postgres returns join-table rows in a stable order.
 * Orders by `id`, or by both FK columns when the join table doesn't have an `id` column.
 */
export function joinTableOrderBy(
  collection: { readonly hasJoinTableId: boolean; readonly columnName: string; readonly otherColumnName: string },
  alias: string,
): ParsedFindQuery["orderBys"] {
  return collection.hasJoinTableId
    ? [{ alias, column: "id", order: "ASC" }]
    : [
        { alias, column: collection.columnName, order: "ASC" },
        { alias, column: collection.otherColumnName, order: "ASC" },
      ];
}
