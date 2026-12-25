import type DataLoader from "dataloader";
import { getForeignKeyDbId } from "src/BaseEntity.ts";
import type { Entity } from "src/Entity.ts";
import { type EntityManager, getEmInternalApi } from "src/EntityManager.ts";
import type { DbId } from "src/keys.ts";
import { type ParsedFindQuery, addTablePerClassJoinsAndClassTag } from "src/queries/find/QueryParser.ts";
import type { OneToManyCollection } from "src/relations/OneToManyCollection.ts";
import type { OneToManyLargeCollection } from "src/relations/OneToManyLargeCollection.ts";
import { abbreviation } from "src/utils.ts";

export const oneToManyFindOperation = "o2m-find";

/** Batch key identifying a single `(otherId, ownerId)` lookup in an `o2m-find` loader. */
export interface OneToManyFindKey {
  otherId: DbId;
  ownerId: DbId;
}

/** Batches o2m.find/include calls (i.e. that don't fully load the o2m relation). */
export function oneToManyFindDataLoader<T extends Entity, U extends Entity>(
  em: EntityManager,
  collection: OneToManyCollection<T, U> | OneToManyLargeCollection<T, U>,
): DataLoader<OneToManyFindKey, U | undefined, string> {
  const { meta } = collection;
  const batchKey = `${meta.tableName}-${collection.fieldName}`;
  return em.getLoader(
    oneToManyFindOperation,
    batchKey,
    async (keys) => {
      const { em } = collection.entity;

      const meta = collection.otherMeta;
      const alias = abbreviation(meta.tableName);
      const otherColumnName = collection.otherColumnName;
      const query: ParsedFindQuery = {
        selects: [`"${alias}".*`],
        tables: [{ alias, join: "primary", table: meta.tableName }],
        // Or together `where (id = X and author_id = Y)`
        condition: {
          kind: "exp",
          op: "or",
          conditions: keys.map((key) => ({
            kind: "exp",
            op: "and",
            conditions: [
              {
                kind: "column",
                alias,
                column: "id",
                dbType: collection.otherMeta.idDbType,
                cond: { kind: "eq", value: key.otherId },
              },
              {
                kind: "column",
                alias,
                column: otherColumnName,
                dbType: collection.meta.idDbType,
                cond: { kind: "eq", value: key.ownerId },
              },
            ],
          })),
        },
        orderBys: [{ alias, column: "id", order: "ASC" }],
      };

      addTablePerClassJoinsAndClassTag(query, meta, alias, true);
      // Skip maybeAddOrderBy b/c we're only returning 1 result
      // maybeAddNotSoftDeleted(conditions, meta, alias, "include");

      const rows = await em["executeFind"](collection.otherMeta, oneToManyFindOperation, query, {});
      const api = getEmInternalApi(em);
      api.hydrate(collection.otherMeta.cstr, rows);

      const isPoly = collection.otherMeta.allFields[collection.otherFieldName].kind === "poly";
      return keys.map((k) => {
        const other = api.getEntityByDbId<U>(collection.otherMeta, k.otherId);
        // We may have fetched `other` for a different parent in our batch
        const ownerDbId =
          other && getForeignKeyDbId(other, collection.meta, collection.otherFieldName, otherColumnName, isPoly);
        const isMine = ownerDbId !== undefined && ownerDbId === k.ownerId;
        return isMine ? other : undefined;
      });
    },
    {
      cacheKeyFn: (key) => {
        // Length-prefix `otherId` so a `:` inside a `text` PK cannot collide with `ownerId`.
        const otherStr = String(key.otherId);
        return `${otherStr.length}:${otherStr}:${key.ownerId}`;
      },
    },
  );
}
