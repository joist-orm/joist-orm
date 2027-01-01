import type DataLoader from "dataloader";
import { getForeignKeyDbId } from "src/BaseEntity.ts";
import { buildEntityLoadQuery } from "src/batchloaders/loadBatchLoader.ts";
import type { Entity } from "src/Entity.ts";
import { type EntityManager, getEmInternalApi } from "src/EntityManager.ts";
import type { DbId } from "src/keys.ts";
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

      const otherMeta = collection.otherMeta;
      const alias = abbreviation(otherMeta.tableName);
      const otherColumnName = collection.otherColumnName;
      const otherField = otherMeta.allFields[collection.otherFieldName];
      // Use the field's alias suffix because a CTI base table may hold the inherited foreign key.
      const fkAlias = `${alias}${otherField.aliasSuffix}`;
      const query = buildEntityLoadQuery(otherMeta, [{ alias, join: "primary", table: otherMeta.tableName }], {
        // Or together `where (id = X and author_id = Y)`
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
              dbType: otherMeta.idDbType,
              cond: { kind: "eq", value: key.otherId },
            },
            {
              kind: "column",
              alias: fkAlias,
              column: otherColumnName,
              dbType: collection.meta.idDbType,
              cond: { kind: "eq", value: key.ownerId },
            },
          ],
        })),
      });

      const api = getEmInternalApi(em);
      const rowData = await api.executeFindRowData(otherMeta, oneToManyFindOperation, query, {});
      api.hydrateAndFinalize(otherMeta.cstr, rowData);

      const isPoly = otherField.kind === "poly";
      return keys.map((k) => {
        const other = api.getEntityByDbId<U>(otherMeta, k.otherId);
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
