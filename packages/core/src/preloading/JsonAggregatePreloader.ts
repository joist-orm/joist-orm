import { getDbId } from "src/BaseEntity.ts";
import { type Entity, isEntity } from "src/Entity.ts";
import { getEmInternalApi } from "src/EntityManager.ts";
import { type EntityMetadata, type ManyToManyEnumField, getMetadata, getMetadataForField } from "src/EntityMetadata.ts";
import type { ManyToManyLike } from "src/flush/JoinRows.ts";
import { type DbId } from "src/keys.ts";
import type { EntityOrId, HintNode } from "src/loading/HintTree.ts";
import type { LoadHint, NestedLoadHint } from "src/loading/loadHints.ts";
import { type JoinResult, type PreloadHydrator, type PreloadPlugin } from "src/plugins/PreloadPlugin.ts";
import { canPreload } from "src/preloading/canPreload.ts";
import { partitionHint } from "src/preloading/partitionHint.ts";
import { ConditionBuilder } from "src/queries/ConditionBuilder.ts";
import {
  type JoinTable,
  type LateralJoinTable,
  type ParsedFindQuery,
  getTables,
} from "src/queries/find/QueryParser.ts";
import { AliasAssigner } from "src/queries/sql/AliasAssigner.ts";
import { kq, kqDot } from "src/queries/sql/keywords.ts";
import { type RowData } from "src/RowData.ts";
import { EMPTY_FROZEN, fail } from "src/utils.ts";

/**
 * A PreloadPlugin implementation that uses `CROSS LATERAL JOIN` and `json_aggregate`
 * to preload/reduce a subtree of data while still being a single row of data.
 */
export class JsonAggregatePreloader implements PreloadPlugin {
  partitionHint(
    meta: EntityMetadata | undefined,
    hint: LoadHint<any>,
  ): [NestedLoadHint<any> | undefined, NestedLoadHint<any> | undefined] {
    return partitionHint(meta, hint);
  }

  addPreloading<T extends Entity>(
    meta: EntityMetadata,
    root: HintNode<T>,
    query: ParsedFindQuery,
  ): PreloadHydrator | undefined {
    const assigner = new AliasAssigner(query);

    // Get the existing primary alias
    const alias = getTables(query)[0].alias;
    const joins = calcLateralJoins(assigner, { tree: root, alias, meta }, root, alias, meta);
    // If there are no sql-based preload in the hints, just return
    if (joins.length === 0) return undefined;

    // Include the aggregate `_b1._ as _prequel`, `_c._ as _randomComment`
    for (const { alias, relationAlias, join } of joins) {
      query.selects.push({
        sql: `${kqDot(alias, "_")} as ${kq(relationAlias)}`,
        aliases: [alias],
        bindings: [],
      });
      query.tables.push(join);
    }

    return (rows, entities) => {
      for (let i = 0; i < entities.length; i++) {
        const parent = entities[i];
        for (const { relationAlias, hydrator } of joins) {
          hydrator(parent, parent, readRowValue(rows, i, relationAlias) ?? EMPTY_FROZEN);
        }
      }
    };
  }

  getPreloadJoins<T extends Entity>(meta: EntityMetadata, root: HintNode<T>, query: ParsedFindQuery): JoinResult[] {
    const assigner = new AliasAssigner(query);

    // Get the existing primary alias
    const alias = getTables(query)[0].alias;
    const joins = calcLateralJoins(assigner, { tree: root, alias, meta }, root, alias, meta);
    // If there are no sql-based preload in the hints, just return

    // Adapt our json aggregate joins to the higher-level JoinResult
    return joins.map((join) => {
      return {
        selects: [{ value: kqDot(join.alias, "_"), as: join.relationAlias }],
        join: join.join,
        hydrator: (rows, entities) => {
          for (let i = 0; i < entities.length; i++) {
            const parent = entities[i];
            join.hydrator(parent, parent, readRowValue(rows, i, join.relationAlias) ?? EMPTY_FROZEN);
          }
        },
      };
    });
  }
}

/** Decodes an array-of-arrays of children entries, and stores them the `parent`'s relation. */
type AggregateJsonHydrator = (root: Entity, parent: Entity, arrays: readonly unknown[][]) => void;

/**
 * For a given hint tree `hint`, finds all SQL-able relations and preloads them.
 *
 * Specifically we use `json_agg` & `json_build_array` to `CROSS LATERAL JOIN`
 * children/grand children back as arbitrarily-deeply nested arrays, and then
 * stash the results in the `EntityManager` `joinLoadedRelations` cache, which
 * each join-instrumented relation will check before making its SQL calls.
 *
 * https://sqlfum.pt/?n=60&indent=2&spaces=1&simplify=1&align=0&case=lower&sql=c2VsZWN0IGEuaWQsIGIuXyBhcyBiLCBjMS5fIGFzIGMxLCBhMS5fIGFzIGExIGZyb20gYXV0aG9ycyBhIGNyb3NzIGpvaW4gbGF0ZXJhbCAoIHNlbGVjdCBqc29uX2FnZyhqc29uX2J1aWxkX2FycmF5KGIuaWQsIGIudGl0bGUsIGIuIm9yZGVyIiwgYi5kZWxldGVkX2F0LCBiLmNyZWF0ZWRfYXQsIGIudXBkYXRlZF9hdCwgYi5hdXRob3JfaWQsIGJyLl8pKSBhcyBfIGZyb20gYm9va3MgYiBjcm9zcyBqb2luIGxhdGVyYWwgKCBzZWxlY3QganNvbl9hZ2coanNvbl9idWlsZF9hcnJheShici5pZCwgYnIucmF0aW5nLCBici5pc19wdWJsaWMsIGJyLmlzX3Rlc3QsIGJyLmNyZWF0ZWRfYXQsIGJyLnVwZGF0ZWRfYXQsIGJyLmJvb2tfaWQsIGMuXykpIGFzIF8gZnJvbSBib29rX3Jldmlld3MgYnIgY3Jvc3Mgam9pbiBsYXRlcmFsICggc2VsZWN0IGpzb25fYWdnKGpzb25fYnVpbGRfYXJyYXkoYy5pZCwgYy50ZXh0LCBjLmNyZWF0ZWRfYXQsIGMudXBkYXRlZF9hdCwgYy51c2VyX2lkLCBjLnBhcmVudF9hdXRob3JfaWQsIGMucGFyZW50X2Jvb2tfaWQsIGMucGFyZW50X2Jvb2tfcmV2aWV3X2lkLCBjLnBhcmVudF9wdWJsaXNoZXJfaWQpKSBhcyBfIGZyb20gY29tbWVudHMgYyB3aGVyZSBjLnBhcmVudF9ib29rX3Jldmlld19pZCA9IGJyLmlkICkgYyB3aGVyZSBici5ib29rX2lkID0gYi5pZCApIGJyIHdoZXJlIGIuYXV0aG9yX2lkID0gYS5pZCApIGIgY3Jvc3Mgam9pbiBsYXRlcmFsICggc2VsZWN0IGpzb25fYWdnKGpzb25fYnVpbGRfYXJyYXkoYzEuaWQsIGMxLnRleHQsIGMxLmNyZWF0ZWRfYXQsIGMxLnVwZGF0ZWRfYXQsIGMxLnVzZXJfaWQsIGMxLnBhcmVudF9hdXRob3JfaWQsIGMxLnBhcmVudF9ib29rX2lkLCBjMS5wYXJlbnRfYm9va19yZXZpZXdfaWQsIGMxLnBhcmVudF9wdWJsaXNoZXJfaWQpKSBhcyBfIGZyb20gY29tbWVudHMgYzEgd2hlcmUgYzEucGFyZW50X2F1dGhvcl9pZCA9IGEuaWQgKSBjMSBjcm9zcyBqb2luIGxhdGVyYWwgKCBzZWxlY3QganNvbl9hZ2coanNvbl9idWlsZF9hcnJheShhMS5pZCwgYTEuZmlyc3RfbmFtZSwgYTEubGFzdF9uYW1lLCBhMS5zc24sIGExLmluaXRpYWxzLCBhMS5udW1iZXJfb2ZfYm9va3MsIGExLmJvb2tfY29tbWVudHMsIGExLmlzX3BvcHVsYXIsIGExLmFnZSwgYTEuZ3JhZHVhdGVkLCBhMS5uaWNrX25hbWVzLCBhMS53YXNfZXZlcl9wb3B1bGFyLCBhMS5hZGRyZXNzLCBhMS5idXNpbmVzc19hZGRyZXNzLCBhMS5xdW90ZXMsIGExLm51bWJlcl9vZl9hdG9tcywgYTEuZGVsZXRlZF9hdCwgYTEubnVtYmVyX29mX3B1YmxpY19yZXZpZXdzLCBhMS4ibnVtYmVyT2ZQdWJsaWNSZXZpZXdzMiIsIGExLnRhZ3Nfb2ZfYWxsX2Jvb2tzLCBhMS5jcmVhdGVkX2F0LCBhMS51cGRhdGVkX2F0LCBhMS5mYXZvcml0ZV9zaGFwZSwgYTEuZmF2b3JpdGVfY29sb3JzLCBhMS5tZW50b3JfaWQsIGExLmN1cnJlbnRfZHJhZnRfYm9va19pZCwgYTEuZmF2b3JpdGVfYm9va19pZCwgYTEucHVibGlzaGVyX2lkKSkgYXMgXyBmcm9tIGF1dGhvcnMgYTEgd2hlcmUgYTEuaWQgPSBhLm1lbnRvcl9pZCApIGExIHdoZXJlIGEuaWQgPSAxOw%3D%3D
 */

/**
 * Given a `parent` like Author, and a hint of `{ books: ..., comments: ... }`, create `CROSS JOIN LATERAL`s
 * that will pull in the `books` & `comments` children.
 */
function calcLateralJoins<I extends EntityOrId>(
  assigner: AliasAssigner,
  root: { tree: HintNode<I>; alias: string; meta: EntityMetadata },
  tree: HintNode<I>,
  parentAlias: string,
  parentMeta: EntityMetadata,
  pathPrefix: string = "",
): AggregateJoinResult[] {
  const results: AggregateJoinResult[] = [];

  // Join in SQL-able hints from parent
  Object.entries(tree.hints).forEach(([key, subTree]) => {
    const field = parentMeta.allFields[key];
    // AsyncProperties don't have fields, which is fine, skip for now...
    if (field && canPreload(parentMeta, field)) {
      // Enum m2ms have no "other" entity to join/hydrate; just aggregate the join table's enum ids.
      if (field.kind === "m2mEnum") {
        results.push(calcEnumLateralJoin(assigner, root, subTree, parentAlias, field, key, pathPrefix));
        return;
      }
      const otherMeta = field.otherMetadata();
      const otherField = otherMeta.allFields[field.otherFieldName];

      // Short table alias for column refs inside the subquery, e.g. `_b1`
      const otherAlias = `_${assigner.getAlias(otherMeta.tableName)}`;
      // Readable path-based column alias for the outer AS clause, e.g. `_books_reviews`
      const pathKey = key.toLowerCase();
      const relationAlias = `_${assigner.getLiteralAlias(`${pathPrefix}${pathKey}`)}`;

      // Do the recursion up-front, so we can work it into our own join/hydrator
      const subJoins = calcLateralJoins(assigner, root, subTree, otherAlias, otherMeta, `${pathPrefix}${pathKey}_`);

      // Get all fields with serdes and flatten out the columns, skipping `lazy` columns (fetched on-demand)
      const columns = Object.values(otherMeta.allFields)
        .filter((f) => f.serde && !(f.kind === "primitive" && f.lazy))
        .flatMap((f) => f.serde!.columns);
      const selects = [
        ...columns.map((c) => kqDot(otherAlias, c.columnName)),
        // We eventually need to handle parent types/subtypes here...
        // Combine any grandchilden
        ...subJoins.map((sb) => kqDot(sb.alias, "_")),
      ];

      const aliasMaybeSuffix = kq(`${parentAlias}${field.aliasSuffix}`);

      const cb = new ConditionBuilder();
      let m2mTable: JoinTable | undefined;
      let m2mAlias: string | undefined;
      if (otherField.kind === "m2o") {
        cb.addRawCondition({
          aliases: [otherAlias, parentAlias],
          condition: `${kqDot(otherAlias, otherField.serde.columns[0].columnName)} = ${kqDot(parentAlias, "id")}`,
          pruneable: true,
        });
      } else if (otherField.kind === "poly") {
        // Get the component that points to us
        // const comp = otherField.components.find((c) => getAllMetas(parentMeta).some((m) => m.cstr === c.otherMetadata().cstr)) ??
        const comp =
          otherField.components.find((c) => parentMeta.cstr === c.otherMetadata().cstr) ??
          fail(`No component found for ${field.fieldName} -> ${otherField.fieldName}`);
        cb.addRawCondition({
          aliases: [otherAlias, parentAlias],
          condition: `${kqDot(otherAlias, comp.columnName)} = ${kqDot(parentAlias, "id")}`,
          pruneable: true,
        });
      } else if (otherField.kind === "o2m" || otherField.kind === "lo2m") {
        cb.addRawCondition({
          aliases: [otherAlias, aliasMaybeSuffix],
          condition: `${kqDot(otherAlias, "id")} = ${aliasMaybeSuffix}.${kq(field.serde!.columns[0].columnName)}`,
          pruneable: true,
        });
      } else if (otherField.kind === "o2o") {
        cb.addRawCondition({
          aliases: [otherAlias, aliasMaybeSuffix],
          condition: `${kqDot(otherAlias, "id")} = ${aliasMaybeSuffix}.${kq(field.serde!.columns[0].columnName)}`,
          pruneable: true,
        });
      } else if (otherField.kind === "m2m") {
        m2mAlias = assigner.getAlias(otherField.joinTableName);
        // Get the m2m row's id to track in JoinRows; id-less tables have no surrogate id.
        if (otherField.hasJoinTableId) selects.unshift(kqDot(m2mAlias, "id"));
        m2mTable = {
          join: "inner",
          table: otherField.joinTableName,
          alias: m2mAlias,
          col1: kqDot(parentAlias, "id"),
          col2: kqDot(m2mAlias, otherField.columnNames[1]),
        };
        cb.addRawCondition({
          aliases: [m2mAlias, otherAlias],
          condition: `${kqDot(m2mAlias, otherField.columnNames[0])} = ${kqDot(otherAlias, "id")}`,
          pruneable: true,
        });
      } else {
        throw new Error(`Unsupported otherField.kind ${otherField.kind}`);
      }

      const needsSubSelect = subTree.entities.size !== root.tree.entities.size;
      if (needsSubSelect) {
        cb.addRawCondition({
          aliases: [root.alias],
          condition: `${kqDot(root.alias, "id")} = ANY(?)`,
          bindings: [
            [...subTree.entities]
              .filter((e) => !isEntity(e) || !e.isNewEntity)
              .map((e) => (isEntity(e) ? getDbId(e)! : e)),
          ],
          pruneable: true,
        });
      }

      // For m2m, order by the join-row's id so preloaded results match the order the lazy batch
      // loader returns (which orders by join-row id). Id-less join tables have no surrogate id,
      // so order by the other entity's FK column (matching the lazy loader & getOthers). Otherwise,
      // order by the target entity's id.
      const orderBy =
        otherField.kind === "m2m" && !otherField.hasJoinTableId
          ? `${kq(m2mAlias!)}.${kq(otherField.columnNames[0])}`
          : `${kq(m2mAlias ?? otherAlias)}.id`;

      const join: LateralJoinTable = {
        join: "lateral",
        alias: otherAlias,
        // Do we need to say which alias we're coming from, to avoid having it pruned?
        // ...maybe not because preloading is always on the primary table?
        fromAlias: "unset",
        table: otherMeta.tableName,
        query: {
          selects: [`json_agg(json_build_array(${selects.join(", ")}) order by ${orderBy}) as _`],
          tables: [
            { join: "primary", table: otherMeta.tableName, alias: otherAlias },
            ...(m2mTable ? [m2mTable] : []),
            ...subJoins.map((sj) => sj.join),
          ],
          condition: cb.toExpressionFilter(),
          orderBys: [],
        },
      };

      // Pre-compute column names so we don't re-read them per entity
      const columnNames = columns.map((c) => c.columnName);
      // If we've snuck the m2m row id into the json array, ignore it (id-less tables have no id)
      const m2mOffset = field.kind === "m2m" && field.hasJoinTableId ? 1 : 0;
      // Skip caching m2os because they resolve lazily from the identity map and never read the preload cache.
      const cacheChildren = field.kind !== "m2o";

      const hydrator: AggregateJsonHydrator = (root, parent, arrays) => {
        const { em } = root;

        // If we had overlapping load hints, i.e. `author.books` for [a1, a2] and `author.comments` for [a1], and
        // we're processing the arrays of comments, but for a root author like `a2` that didn't ask for our load
        // hint, then skip it to keep the relation unloaded.
        if (subTree.entitiesKind === "instances" && !subTree.entities.has(root as any)) return;
        if (subTree.entitiesKind === "ids" && !subTree.entities.has(getDbId(root) as any)) return;

        // We get back an array of [[1, title], [2, title], [3, title]]
        const api = getEmInternalApi(em);
        const children = cacheChildren && arrays.length > 0 ? new Array<Entity>(arrays.length) : undefined;
        for (let idx = 0; idx < arrays.length; idx++) {
          const array = arrays[idx];
          // `columns[0]` is always the `id` column. We map it first to skip building `row` for loaded entities.
          const dbId = columns[0].mapFromJsonAgg(array[m2mOffset]) as DbId;
          let entity = api.getEntityByDbId(otherMeta, dbId);
          if (!entity) {
            const row: Record<string, any> = { [columnNames[0]]: dbId };
            for (let i = 1; i < columns.length; i++) {
              row[columnNames[i]] = columns[i].mapFromJsonAgg(array[m2mOffset + i]);
            }
            entity = (api.hydrate(otherMeta.cstr, [row], { overwriteExisting: false }) as Entity[])[0];
          }
          // Tell the internal JoinRow booking-keeping about this m2m row
          if (field.kind === "m2m") {
            // TODO This `addExisting` needs to be pulled up, out of the `arrays.map`, so we can do a `loadRows`-ish
            // call that passes all now-known m2m rows into JoinRows as a single list, so that it can mark any
            // deleted-from-under-us m2m rows as deleted.
            const m2m = (parent as any)[key];
            api
              .joinRows(m2m)
              .addPreloadedRow(m2m, field.hasJoinTableId ? (array[0] as any) : undefined, parent, entity);
          }
          // Within each child, look for grandchildren
          subJoins.forEach((sub, i) => {
            // array[i] could be null if there are no grandchildren, but still call `sub` to
            // process it so that we store the empty array into the em.joinLoadedRelations, to
            // avoid the relation.load method later doing a SQL for rows we know are not there.
            sub.hydrator(root, entity, (array[m2mOffset + columns.length + i] as any) ?? EMPTY_FROZEN);
          });
          if (children) children[idx] = entity;
        }
        // Cache the entities so `.load`s will see them.
        if (cacheChildren) {
          api.setPreloadedRelation(parent, key, children ?? EMPTY_FROZEN);
        }
      };

      results.push({ alias: otherAlias, relationAlias, join, hydrator });
    }
  });

  return results;
}

/**
 * Builds the `CROSS JOIN LATERAL` that aggregates an enum-m2m join table (e.g. `publisher_logo_colors`)
 * into a json array of enum ids, e.g. `[[1], [3]]` (or `[[1, id], [3, id]]` for id-ful join tables).
 */
function calcEnumLateralJoin<I extends EntityOrId>(
  assigner: AliasAssigner,
  root: { tree: HintNode<I>; alias: string; meta: EntityMetadata },
  subTree: HintNode<I>,
  parentAlias: string,
  field: ManyToManyEnumField,
  key: string,
  pathPrefix: string,
): AggregateJoinResult {
  const [entityColumn, enumColumn] = field.columnNames;
  const jtAlias = `_${assigner.getAlias(field.joinTableName)}`;
  const relationAlias = `_${assigner.getLiteralAlias(`${pathPrefix}${key.toLowerCase()}`)}`;

  const parts = [kqDot(jtAlias, enumColumn)];
  if (field.hasJoinTableId) parts.push(kqDot(jtAlias, "id"));

  const cb = new ConditionBuilder();
  cb.addRawCondition({
    aliases: [jtAlias, parentAlias],
    condition: `${kqDot(jtAlias, entityColumn)} = ${kqDot(parentAlias, "id")}`,
    pruneable: true,
  });

  const needsSubSelect = subTree.entities.size !== root.tree.entities.size;
  if (needsSubSelect) {
    cb.addRawCondition({
      aliases: [root.alias],
      condition: `${kqDot(root.alias, "id")} = ANY(?)`,
      bindings: [
        [...subTree.entities].filter((e) => !isEntity(e) || !e.isNewEntity).map((e) => (isEntity(e) ? getDbId(e)! : e)),
      ],
      pruneable: true,
    });
  }

  const orderBy = `${kq(jtAlias)}.${kq(field.hasJoinTableId ? "id" : enumColumn)}`;
  const join: LateralJoinTable = {
    join: "lateral",
    alias: jtAlias,
    fromAlias: "unset",
    table: field.joinTableName,
    query: {
      selects: [`json_agg(json_build_array(${parts.join(", ")}) order by ${orderBy}) as _`],
      tables: [{ join: "primary", table: field.joinTableName, alias: jtAlias }],
      condition: cb.toExpressionFilter(),
      orderBys: [],
    },
  };

  const hydrator: AggregateJsonHydrator = (root, parent, arrays) => {
    const { em } = root;
    if (subTree.entitiesKind === "instances" && !subTree.entities.has(root as any)) return;
    if (subTree.entitiesKind === "ids" && !subTree.entities.has(getDbId(root) as any)) return;
    const like: ManyToManyLike = {
      entity: parent,
      joinTableName: field.joinTableName,
      columnName: entityColumn,
      otherColumnName: enumColumn,
      fieldName: key,
      meta: getMetadataForField(getMetadata(parent), key),
      otherEnum: field.enumDetailType,
      hasJoinTableId: field.hasJoinTableId,
    };
    const api = getEmInternalApi(em);
    const joinRows = api.joinRows(like);
    for (const array of arrays) {
      const enumId = array[0] as number;
      joinRows.addPreloadedRow(like, field.hasJoinTableId ? (array[1] as number) : undefined, parent, enumId);
    }
    // Pass `EMPTY_FROZEN` only to mark the collection loaded; see `enumCollectionBatchLoader`.
    api.setPreloadedRelation(parent, key, EMPTY_FROZEN);
  };

  return { alias: jtAlias, relationAlias, join, hydrator };
}

/** A preload-loadable join for a given child, with potentially grand-child joins contained within it. */
type AggregateJoinResult = {
  /** The short table alias used for column references inside the subquery, e.g. `_b1`. */
  alias: string;
  /** The readable relation-name alias used in the outer `AS` clause, e.g. `_prequel`. */
  relationAlias: string;
  /** The SQL for this child's lateral join, which itself might have recursive lateral joins. */
  join: LateralJoinTable;
  /** The hydrator for this child's lateral join, which itself might recursively hydrator subjoins. */
  hydrator: AggregateJsonHydrator;
};

/** Reads one column from either classic POJO rows or a lazy `RowData` result. */
function readRowValue(rows: any[] | RowData, rowIndex: number, columnName: string): any {
  return Array.isArray(rows) ? rows[rowIndex][columnName] : rows.get(rowIndex, columnName);
}
