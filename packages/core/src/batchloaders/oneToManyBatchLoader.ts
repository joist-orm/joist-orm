import { getDbId, getForeignKeyDbId } from "src/BaseEntity.ts";
import { type BatchLoader } from "src/batchloaders/BatchLoader.ts";
import { type Entity } from "src/Entity.ts";
import { type EntityManager, getEmInternalApi } from "src/EntityManager.ts";
import {
  type DbId,
  type EntityMetadata,
  type OneToManyField,
  type ParsedFindQuery,
  addTablePerClassJoinsAndClassTag,
} from "src/index.ts";
import { EMPTY_FROZEN, abbreviation, maybeDedupe } from "src/utils.ts";

export const oneToManyLoadOperation = "o2m-load";

/** Batches child queries for `oneMeta`'s `o2m` field without requiring `OneToManyCollection` wrappers. */
export function oneToManyBatchLoader(
  em: EntityManager,
  oneMeta: EntityMetadata,
  o2m: OneToManyField,
): BatchLoader<Entity> {
  const { fieldName, otherFieldName } = o2m;
  const batchKey = `${oneMeta.tableName}-${fieldName}`;
  return em.getBatchLoader(oneToManyLoadOperation, batchKey, async (rawParents) => {
    // Dedupe so duplicate parents do not call `delivery.deliver` twice and falsely invalidate caches.
    const parents = maybeDedupe(rawParents);
    const meta = o2m.otherMetadata();

    const keys = new Array<DbId>(parents.length);
    for (let i = 0; i < parents.length; i++) {
      keys[i] = getDbId(parents[i])!;
    }

    const alias = abbreviation(meta.tableName);
    const other = meta.allFields[otherFieldName];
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

    const api = getEmInternalApi(em);
    const rowData = await api.executeFindRowData(meta, oneToManyLoadOperation, query, {});
    const children = api.hydrateAndFinalize(meta.cstr, rowData);

    // When the batch finds no children, share `EMPTY_FROZEN` with every owner and skip grouping.
    if (children.length === 0) {
      const delivery = api.loadedRelations.startDelivery(o2m);
      for (let i = 0; i < parents.length; i++) {
        delivery.deliver(parents[i], EMPTY_FROZEN);
      }
      delivery.finish();
      return;
    }

    // Group children by owner. Starting each owner with `[child]` allocates an exact capacity-1 array
    // (avoiding `[]` + `.push()`'s default capacity of 4 in V8) for single-child owners.
    const isPoly = other.kind === "poly";
    const childrenByOwnerId = new Map<DbId, Entity[]>();
    // Use indexes, because `for...of` allocates an object per child until V8 optimizes this function.
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      // An already-loaded child's owner may have changed in memory (e.g. `b1.author.set(a2)` or `undefined`),
      // so skip unset owners here. The loop below delivers relations only for owners in this batch.
      const ownerDbId = getForeignKeyDbId(child, oneMeta, otherFieldName, o2m.otherColumnName, isPoly);
      if (ownerDbId !== undefined) {
        const list = childrenByOwnerId.get(ownerDbId);
        if (list !== undefined) {
          list.push(child);
        } else {
          childrenByOwnerId.set(ownerDbId, [child]);
        }
      }
    }

    // V8 over-allocates arrays that grow via `.push()`, and `OneToManyCollection._buildView` freezes them
    // in place, which retains the extra slots. Trim each multi-child list to an exact-sized array before
    // delivering it. Use `forEach` instead of `for (const [k, v] of map)` because destructuring map
    // entries allocates ~232 bytes per owner in this `async` function.
    childrenByOwnerId.forEach(trimList);

    // Owners with no children share `EMPTY_FROZEN` so `a1.books` marks itself loaded without allocating `[]`.
    const delivery = api.loadedRelations.startDelivery(o2m);
    for (let i = 0; i < parents.length; i++) {
      delivery.deliver(parents[i], childrenByOwnerId.get(keys[i]) ?? EMPTY_FROZEN);
    }
    delivery.finish();
  });
}

/**
 * Replaces a multi-child list with an exact-sized `PACKED_ELEMENTS` copy to drop `.push()` slack.
 *
 * Uses `(list, ownerId, map)` order to match `Map.prototype.forEach`'s `(value, key, map)` callback signature so
 * callers can pass `map.forEach(trimList)` directly without allocating a closure.
 */
export function trimList<U>(list: U[], ownerId: DbId, map: Map<DbId, U[]>): void {
  if (list.length > 1) {
    map.set(ownerId, [...list]);
  }
}
