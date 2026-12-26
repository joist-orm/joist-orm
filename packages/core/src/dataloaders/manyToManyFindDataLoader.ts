import type DataLoader from "dataloader";
import type { Entity } from "src/Entity.ts";
import type { EntityManager } from "src/EntityManager.ts";
import { type DbId, normalizeDbId } from "src/keys.ts";
import type { ParsedFindQuery } from "src/queries/find/QueryParser.ts";
import type { ManyToManyCollection } from "src/relations/ManyToManyCollection.ts";
import type { ManyToManyLargeCollection } from "src/relations/ManyToManyLargeCollection.ts";
import { abbreviation } from "src/utils.ts";

export const manyToManyFindOperation = "m2m-find";

/** Batch key identifying a single `(column1=id1, column2=id2)` join-row lookup. */
export interface ManyToManyFindKey {
  column1: string;
  id1: DbId;
  column2: string;
  id2: DbId;
}

/** Batches m2m.find/include calls (i.e. that don't fully load the m2m relation). */
export function manyToManyFindDataLoader<T extends Entity, U extends Entity>(
  em: EntityManager,
  collection: ManyToManyCollection<T, U> | ManyToManyLargeCollection<T, U>,
): DataLoader<ManyToManyFindKey, boolean, string> {
  return em.getLoader(manyToManyFindOperation, collection.joinTableName, (keys) => load(collection, keys), {
    cacheKeyFn: (key) => m2mPairKey(key.column1, key.id1, key.column2, key.id2),
  });
}

async function load<T extends Entity, U extends Entity>(
  collection: ManyToManyCollection<T, U> | ManyToManyLargeCollection<T, U>,
  keys: ReadonlyArray<ManyToManyFindKey>,
): Promise<boolean[]> {
  const { joinTableName } = collection;
  const { em } = collection.entity;

  const alias = abbreviation(joinTableName);
  const query: ParsedFindQuery = {
    selects: [`"${alias}".*`],
    tables: [{ alias, join: "primary", table: joinTableName }],
    // Or together `where (tag_id = X and book_id = Y)` or `(book_id = B and tag_id = A)`
    condition: {
      kind: "exp",
      op: "or",
      conditions: keys.map((key) => {
        // Pick the right meta i.e. tag_id --> TagMeta or book_id --> BookMeta
        const [meta1, meta2] =
          collection.columnName === key.column1
            ? [collection.meta, collection.otherMeta]
            : [collection.otherMeta, collection.meta];
        return {
          kind: "exp",
          op: "and",
          conditions: [
            {
              kind: "column",
              alias,
              column: key.column1,
              dbType: meta1.idDbType,
              cond: { kind: "eq", value: key.id1 },
            },
            {
              kind: "column",
              alias,
              column: key.column2,
              dbType: meta2.idDbType,
              cond: { kind: "eq", value: key.id2 },
            },
          ],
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

  const rows = await em["executeFind"](collection.otherMeta, manyToManyFindOperation, query, {});

  const column1 = collection.columnName;
  const column2 = collection.otherColumnName;
  const meta1 = collection.meta;
  const meta2 = collection.otherMeta;

  // Canonicalize the column order so lookups from either side of the join table match one key.
  const found = new Set<string>();
  for (const dbRow of rows) {
    const id1 = normalizeDbId(meta1, dbRow[column1]);
    const id2 = normalizeDbId(meta2, dbRow[column2]);
    if (id1 !== undefined && id2 !== undefined) {
      found.add(m2mPairKey(column1, id1, column2, id2));
    }
  }

  return keys.map((key) => found.has(m2mPairKey(key.column1, key.id1, key.column2, key.id2)));
}

/** Builds an order-independent, delimiter-safe cache key for a join-table `(col, id)` pair. */
function m2mPairKey(colA: string, idA: DbId, colB: string, idB: DbId): string {
  // Sort by column name so lookups from either side produce the same key.
  // Length-prefix the first ID so `|` or `:` in a `text` PK cannot shift the `|` boundary.
  if (colA <= colB) {
    const aStr = String(idA);
    return `${colA}:${aStr.length}:${aStr}|${colB}:${idB}`;
  } else {
    const bStr = String(idB);
    return `${colB}:${bStr.length}:${bStr}|${colA}:${idA}`;
  }
}
