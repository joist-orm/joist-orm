import type DataLoader from "dataloader";
import type { Entity } from "src/Entity.ts";
import { type EntityManager, type MaybeAbstractEntityConstructor, getEmInternalApi } from "src/EntityManager.ts";
import { type Field, getMetadata } from "src/EntityMetadata.ts";
import { maybeAddNotSoftDeleted } from "src/queries/entityQueryUtils.ts";
import { type ParsedFindQuery, addTablePerClassJoinsAndClassTag } from "src/queries/find/QueryParser.ts";
import type { ColumnCondition } from "src/queries/parsedConditions.ts";
import type { Column } from "src/serde/columns.ts";
import { abbreviation, groupBy } from "src/utils.ts";

export const findByUniqueOperation = "find-by-unique";

export function findByUniqueDataLoader<T extends Entity>(
  em: EntityManager,
  type: MaybeAbstractEntityConstructor<T>,
  field: Field,
  softDeletes: "include" | "exclude",
): DataLoader<any, unknown | undefined> {
  const batchKey = `${type.name}-${field.fieldName}-${softDeletes}`;
  return em.getLoader(findByUniqueOperation, batchKey, async (values) => {
    const meta = getMetadata(type);
    const alias = abbreviation(meta.tableName);

    const conditions: ColumnCondition[] = [];
    const query: ParsedFindQuery = {
      selects: [`${alias}.*`],
      tables: [{ alias, join: "primary", table: meta.tableName }],
      condition: { kind: "exp", op: "and", conditions },
      orderBys: [],
    };

    addTablePerClassJoinsAndClassTag(query, meta, alias, true);
    maybeAddNotSoftDeleted(conditions, meta, alias, softDeletes);

    let column: Column;
    switch (field.kind) {
      case "primitive":
        column = field.serde.columns[0];
        conditions.push({
          kind: "column",
          alias,
          column: column.columnName,
          dbType: column.dbType,
          cond: { kind: "in", value: values.map((v) => column.mapToDb(v)) },
        });
        break;
      default:
        throw new Error(`Unsupported field ${field.fieldName}`);
    }

    const rows = await getEmInternalApi(em).executeFind(meta, findByUniqueOperation, query, {});

    const rowsByValue = groupBy(rows, (row) => row[column.columnName]);

    // Re-order the output by the batched input
    return values.map((value) => {
      const result = rowsByValue.get(value) ?? [];
      return result[0];
    });
  });
}
