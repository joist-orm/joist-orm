import { getInstanceData } from "src/BaseEntity.ts";
import { type BatchLoader } from "src/batchloaders/BatchLoader.ts";
import { type Entity } from "src/Entity.ts";
import { type EntityManager, getEmInternalApi } from "src/EntityManager.ts";
import { getStoredField } from "src/fields.ts";
import {
  type OneToManyCollection,
  type OneToManyField,
  type ParsedFindQuery,
  addTablePerClassJoinsAndClassTag,
  deTagIds,
  maybeResolveReferenceToId,
} from "src/index.ts";
import { abbreviation, fail } from "src/utils.ts";

export const oneToManyLoadOperation = "o2m-load";

export function oneToManyBatchLoader<T extends Entity, U extends Entity>(
  em: EntityManager,
  collection: OneToManyCollection<T, U>,
): BatchLoader<string> {
  const { meta: oneMeta, fieldName, otherFieldName } = collection;
  const batchKey = `${oneMeta.tableName}-${fieldName}`;
  return em.getBatchLoader(oneToManyLoadOperation, batchKey, async (taggedIds) => {
    const { otherMeta: meta } = collection;

    const keys = deTagIds(oneMeta, taggedIds);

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
            dbType: meta.idDbType,
            cond: { kind: "in", value: keys },
          },
        ],
      },
      orderBys: [{ alias, column: "id", order: "ASC" }],
    };

    addTablePerClassJoinsAndClassTag(query, meta, alias, true);

    const rowData = await em["executeFindRowData"](meta, oneToManyLoadOperation, query, {});
    const entities = em["hydrateAndFinalize"](meta.cstr, rowData);

    // Start each owner with an empty list, so that `a1.books` loads as empty if the query finds no books for `a1`
    const childrenByOwnerId = new Map<string, U[]>();
    // Key the same lists by untagged id, because each row's foreign key is `1` instead of `a:1`, and tagging it would
    // build a string for every child. Keep both maps, because after a comment moves from `a:1` to `b:1`, its owner has
    // the same untagged id.
    const childrenByFk = new Map<string, U[]>();
    for (let i = 0; i < taggedIds.length; i++) {
      const children: U[] = [];
      childrenByOwnerId.set(taggedIds[i], children);
      childrenByFk.set(keys[i], children);
    }

    // Use indexes, because `for...of` allocates an object per child until V8 optimizes this function
    for (let i = 0; i < entities.length; i++) {
      const child = entities[i];
      const instanceData = getInstanceData(child);
      if (instanceData.rowData === rowData) {
        // This query just hydrated the child, so its row has the current owner. Reading the row is faster than the
        // `getStoredField` below, which builds and caches a tagged id for every child.
        //
        // `keys` are strings, but the row's value may be a number, i.e. for an `int` column. V8 reuses the strings of
        // recent numbers, so this rarely allocates.
        const fk = String(instanceData.getColumn(o2m.otherColumnName));
        const children = childrenByFk.get(fk) ?? fail(`${child} has unexpected ${o2m.otherColumnName} ${fk}`);
        children.push(child);
      } else {
        // The child was already in memory, so its owner may have changed since we loaded its row. I.e. after
        // `b1.author.set(a2)`, this query still returns `b1` for `a1`, but `a1.books` should leave it out. If we
        // aren't also loading `a2.books`, then `a2` has no list, and we skip `b1`.
        const ownerId = maybeResolveReferenceToId(getStoredField(child, otherFieldName));
        if (ownerId !== undefined) childrenByOwnerId.get(ownerId)?.push(child);
      }
    }

    const api = getEmInternalApi(em);
    for (let i = 0; i < taggedIds.length; i++) {
      api.setPreloadedRelation(taggedIds[i], fieldName, childrenByOwnerId.get(taggedIds[i])!);
    }
  });
}
