import type DataLoader from "dataloader";
import { getForeignKeyDbId } from "src/BaseEntity.ts";
import type { Entity } from "src/Entity.ts";
import { type EntityManager, getEmInternalApi } from "src/EntityManager.ts";
import { keyToNumber, toDbId } from "src/keys.ts";
import { type ParsedFindQuery, addTablePerClassJoinsAndClassTag } from "src/queries/find/QueryParser.ts";
import type { OneToManyCollection } from "src/relations/OneToManyCollection.ts";
import type { OneToManyLargeCollection } from "src/relations/OneToManyLargeCollection.ts";
import { abbreviation } from "src/utils.ts";

export const oneToManyFindOperation = "o2m-find";

/** Batches o2m.find/include calls (i.e. that don't fully load the o2m relation). */
export function oneToManyFindDataLoader<T extends Entity, U extends Entity>(
  em: EntityManager,
  collection: OneToManyCollection<T, U> | OneToManyLargeCollection<T, U>,
): DataLoader<string, U | undefined> {
  const { meta } = collection;
  const batchKey = `${meta.tableName}-${collection.fieldName}`;
  return em.getLoader(oneToManyFindOperation, batchKey, async (keys) => {
    const { em } = collection.entity;

    const meta = collection.otherMeta;
    const alias = abbreviation(meta.tableName);
    const query: ParsedFindQuery = {
      selects: [`"${alias}".*`],
      tables: [{ alias, join: "primary", table: meta.tableName }],
      // Or together `where (id = X and book_id = Y)`
      condition: {
        kind: "exp",
        op: "or",
        conditions: keys.map((key) => {
          const [one, two] = key.split(",");
          // columnOne is the `id=`, so is really the "other" side of the o2m
          const [columnOne, idOne] = one.split("=");
          const [columnTwo, idTwo] = two.split("=");
          const [meta1, meta2] = [collection.otherMeta, collection.meta];
          // Pick the right meta i.e. tag_id --> TagMeta or book_id --> BookMeta
          return {
            kind: "exp",
            op: "and",
            conditions: [
              {
                kind: "column",
                alias,
                column: columnOne,
                dbType: meta1.idDbType,
                cond: { kind: "eq", value: keyToNumber(meta1, idOne) },
              },
              {
                kind: "column",
                alias,
                column: columnTwo,
                dbType: meta2.idDbType,
                cond: { kind: "eq", value: keyToNumber(meta2, idTwo) },
              },
            ],
          };
        }),
      },
      orderBys: [{ alias, column: "id", order: "ASC" }],
    };

    addTablePerClassJoinsAndClassTag(query, meta, alias, true);
    // Skip maybeAddOrderBy b/c we're only returning 1 result
    // maybeAddNotSoftDeleted(conditions, meta, alias, "include");

    const rows = await em["executeFind"](collection.otherMeta, oneToManyFindOperation, query, {});
    const api = getEmInternalApi(em);
    api.hydrate(collection.otherMeta.cstr, rows);

    // Decode `id=b:1,author_id=a:1`
    const isPoly = collection.otherMeta.allFields[collection.otherFieldName].kind === "poly";
    return keys.map((k) => {
      const [otherKey, parentKey] = k.split(",");
      const [, otherId] = otherKey.split("=");
      const [otherColumnName, parentId] = parentKey.split("=");
      const other = api.getEntityByDbId<U>(collection.otherMeta, toDbId(collection.otherMeta, otherId)!);
      // We have may fetched `other` for a different parent in our batch
      const ownerDbId =
        other && getForeignKeyDbId(other, collection.meta, collection.otherFieldName, otherColumnName, isPoly);
      const isMine = ownerDbId !== undefined && ownerDbId === toDbId(collection.meta, parentId);
      return isMine ? other : undefined;
    });
  });
}
