import { getDbId, getForeignKeyDbId } from "src/BaseEntity.ts";
import { type BatchLoader } from "src/batchloaders/BatchLoader.ts";
import { type Entity } from "src/Entity.ts";
import { type EntityManager, getEmInternalApi } from "src/EntityManager.ts";
import {
  type DbId,
  type OneToManyCollection,
  type OneToManyField,
  type ParsedFindQuery,
  addTablePerClassJoinsAndClassTag,
} from "src/index.ts";
import { abbreviation } from "src/utils.ts";

export const oneToManyLoadOperation = "o2m-load";

export function oneToManyBatchLoader<T extends Entity, U extends Entity>(
  em: EntityManager,
  collection: OneToManyCollection<T, U>,
): BatchLoader<Entity> {
  const { meta: oneMeta, fieldName, otherFieldName } = collection;
  const batchKey = `${oneMeta.tableName}-${fieldName}`;
  return em.getBatchLoader(oneToManyLoadOperation, batchKey, async (parents) => {
    const { otherMeta: meta } = collection;

    const keys = new Array<DbId>(parents.length);
    // Start each owner with an empty list, so that `a1.books` loads as empty if the query finds no books for `a1`.
    const childrenByOwnerId = new Map<DbId, U[]>();
    for (let i = 0; i < parents.length; i++) {
      const dbId = getDbId(parents[i])!;
      keys[i] = dbId;
      childrenByOwnerId.set(dbId, []);
    }

    const alias = abbreviation(meta.tableName);
    const o2m = oneMeta.allFields[collection.fieldName] as OneToManyField;
    const other = meta.allFields[collection.otherFieldName];
    const query: ParsedFindQuery = {
      selects: [`"${alias}".*`],
      tables: [{ alias, join: "primary", table: meta.tableName }],
      condition: {
        kind: "exp",
        op: "and",
        conditions: [
          {
            kind: "column",
            alias: `${alias}${other.aliasSuffix}`,
            column: o2m.otherColumnName,
            dbType: oneMeta.idDbType,
            cond: { kind: "in", value: keys },
          },
        ],
      },
      orderBys: [{ alias, column: "id", order: "ASC" }],
    };

    addTablePerClassJoinsAndClassTag(query, meta, alias, true);

    const rowData = await em["executeFindRowData"](meta, oneToManyLoadOperation, query, {});
    const children = em["hydrateAndFinalize"](meta.cstr, rowData);

    const isPoly = other.kind === "poly";
    // Use indexes, because `for...of` allocates an object per child until V8 optimizes this function
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      // An already-loaded child's owner may have changed in memory (e.g. `b1.author.set(a2)`),
      // so skip children whose current owner isn't in this batch.
      const ownerDbId = getForeignKeyDbId(child, oneMeta, otherFieldName, o2m.otherColumnName, isPoly);
      if (ownerDbId !== undefined) childrenByOwnerId.get(ownerDbId)?.push(child);
    }

    const api = getEmInternalApi(em);
    for (let i = 0; i < parents.length; i++) {
      api.setPreloadedRelation(parents[i], fieldName, childrenByOwnerId.get(keys[i])!);
    }
  });
}
