import type { EntityMetadata, ManyToOneField, OneToManyField, OneToOneField } from "src/EntityMetadata.ts";
import type {
  CompiledHintPlan,
  CompiledM2mStep,
  CompiledO2mStep,
  CompiledO2oStep,
} from "src/loading/CompiledHintPlan.ts";

/**
 * A chain of tables and columns from a nested query back to the batch's root IDs.
 * Joist uses this path to load nested rows without waiting for earlier queries to return intermediate IDs.
 *
 * I.e. for `Author → books → reviews`, the reviews query starts at `book_reviews.book_id`.
 * `buildJoinTables` follows `parent` to `books.author_id`, producing
 * `JOIN books ON book_reviews.book_id = books.id WHERE books.author_id = ANY($1)`.
 */
export type SqlJoinPath = {
  readonly tableName: string;
  readonly column: string;
  /** Join `column` to this table's `id`. When `parent` is undefined, filter `column` by the root IDs instead. */
  readonly parent: SqlJoinPath | undefined;
  /**
   * Postgres type of the root IDs in `$1`, i.e. `int` or `uuid`. An `m2o` first hop uses the target's ID type;
   * an `o2m` or `o2o` first hop uses the owner's ID type.
   */
  readonly rootIdDbType: string;
  /** Root-to-child path for batching, i.e. `books.author_id>book_reviews.book_id`. */
  readonly key: string;
  /** Number of tables in the path, including the starting table. */
  readonly depth: number;
};

/** A nested query that delivers relation members to their parent entities after the SQL batch returns. */
type RelationQuery = {
  readonly path: SqlJoinPath;
  /** Concurrent hints with the same batch key share one SQL query, even if their descendants differ. */
  readonly batchKey: string;
  /**
   * Index of the query in `SqlJoinPlan.queries` that supplies the parent entities.
   * `undefined` means the ordinary first-hop loader supplies them.
   *
   * `deliverSqlJoinLoad` walks `queries` forward, so each parent query precedes its children.
   * I.e. for `Author → books → reviews → comment`:
   * - The ordinary loader fetches `books` outside the plan.
   * - `queries[0]` delivers `reviews` to those books (`parentIndex: undefined`, `hasChildren: true`).
   * - `queries[1]` delivers `comment` to the reviews from `queries[0]` (`parentIndex: 0`).
   *
   * Joist can start all three queries together because `buildJoinTables` follows `path` back to the author IDs.
   */
  readonly parentIndex: number | undefined;
};

/**
 * Load `o2m` or `o2o` children through the foreign key on the child table.
 * Immediately below an `m2o` root, `path.parent` is undefined because the batch already has the target IDs.
 * Joist filters the child table directly without an intermediate `INNER JOIN`.
 */
export type SqlJoinReverseFkQuery = RelationQuery & {
  readonly kind: "o2m" | "o2o";
  readonly step: CompiledO2mStep | CompiledO2oStep;
  /** Collect the delivered entities only when a later relation needs them as parents. */
  hasChildren: boolean;
};

/**
 * Load the links for an `m2m` collection from its join table. A separate entity query normally loads the targets
 * in parallel so `JoinRows.loadRows` can find them in the identity map during delivery.
 *
 * Immediately below an `m2o` root, `path.parent` is undefined. Joist filters the join table directly by the
 * target IDs without an intermediate `INNER JOIN`. I.e. for `BookReview → book → tags`, the reviews already hold
 * the book IDs, so the query only needs `WHERE books_to_tags.book_id = ANY($1)`.
 */
export type SqlJoinM2mQuery = RelationQuery & {
  readonly kind: "m2m";
  readonly step: CompiledM2mStep;
};

/**
 * Load shared `m2o` or `m2m` targets into the identity map with `WHERE EXISTS`. The subquery starts at
 * `path.tableName` as `_sj0`, matches `_sj0.<fkColumn> = target.id`, then follows the path to the root IDs.
 *
 * I.e. `sqlJoinEntityBatchLoader` builds these subqueries for critics (`c`) and tags (`t`):
 *
 * - `Book → reviews → critic` (`m2o`): `book_reviews` holds both the critic FK and the root book IDs.
 *   `SELECT 1 FROM book_reviews _sj0 WHERE _sj0.critic_id = c.id AND _sj0.book_id = ANY($1)`
 * - `Author → books → reviews → critic` (`m2o`): join through `books` to reach the author IDs.
 *   `SELECT 1 FROM book_reviews _sj0 JOIN books _sj1 ON _sj0.book_id = _sj1.id
 *    WHERE _sj0.critic_id = c.id AND _sj1.author_id = ANY($1)`
 * - `Author → books → tags` (`m2m`): the join table holds the tag FK.
 *   `SELECT 1 FROM books_to_tags _sj0 JOIN books _sj1 ON _sj0.book_id = _sj1.id
 *    WHERE _sj0.tag_id = t.id AND _sj1.author_id = ANY($1)`
 *
 * Even if a critic wrote several reviews, the outer query returns that critic once. These queries have no
 * delivery step or descendants. The `m2o` populator and `JoinRows.loadRows` read targets from the identity map,
 * and `populateCompiledLayer` continues with any deeper hints.
 */
export type SqlJoinEntityQuery = {
  readonly kind: "entity";
  readonly path: SqlJoinPath;
  readonly batchKey: string;
  readonly targetMeta: EntityMetadata;
  /** The foreign key on `path.tableName` points to the target entity. */
  readonly fkColumn: string;
};

/** One nested query in a `SqlJoinPlan`. */
export type SqlJoinQuery = SqlJoinReverseFkQuery | SqlJoinM2mQuery | SqlJoinEntityQuery;

/**
 * Precompiled SQL-join plan for an `m2o`, `o2m`, or `o2o` step.
 *
 * The ordinary loader handles the first hop outside `queries` so it can still batch with standalone loads.
 * `queueSqlJoinLoad` starts all nested queries in parallel with that first hop using the same root IDs:
 * - `o2m`, `o2o`, and `m2m` queries fetch children or join rows for later delivery to their parents.
 * - Leaf `entity` queries use `WHERE EXISTS` to hydrate `m2o` and `m2m` targets in the identity map.
 *
 * For `o2m` and `o2o`, nested queries join back to the owner's IDs. For `m2o`, the owner already holds the
 * target ID, so nested queries can use that ID directly. I.e. for `Book → author → books`, Joist uses
 * the books' `author_id` values to query `authors.id` and `books.author_id` in parallel without joining `authors`.
 *
 * SQL can finish in any order. `deliverSqlJoinLoad` walks `queries` once from index 0 after all queries return.
 * Each relation reads its parents from the first hop or an earlier query (`parentIndex < queryIndex`).
 *
 * After delivery, `populateCompiledLayer` still walks the full hint. It reuses loaded relations and fetches
 * any missing relations for cached children, skipped steps, or hints beyond the join depth limit.
 */
export type SqlJoinPlan = {
  readonly queries: readonly SqlJoinQuery[];
  /** False when every query hydrates the identity map directly, so delivery can skip collecting first-hop entities. */
  readonly needsRootEntities: boolean;
};

// Bound the number of intermediate joins so deep hints don't produce wide multi-way joins.
const MAX_SQL_JOIN_HOPS = 3;

type Parent = {
  readonly meta: EntityMetadata;
  /** A root m2o already supplies its target IDs, so its children need no intermediate join. */
  readonly path: SqlJoinPath | undefined;
  /** The previous hop loaded this back-reference's target. Undefined for an m2o root. */
  readonly backRef: string | undefined;
  /** Undefined for the ordinary first hop. */
  readonly index: number | undefined;
};

/**
 * Compile the part of `nested` that can load in parallel with `field`. Return `undefined` if the first hop
 * cannot support a join or no nested steps qualify.
 *
 * I.e. for `em.populate(authors, { books: { reviews: "critic" } })`, the ordinary loader fetches books.
 * `queries[0]` loads reviews by joining through books, and `queries[1]` loads critics via `WHERE EXISTS`.
 * Both queries filter on `books.author_id` using the same author IDs as the first hop.
 *
 * For `em.populate(books, { author: { publisher: {}, books: "reviews" } })`, `loadBatchLoader` loads authors
 * by the books' `author_id` values. The nested queries use those same IDs:
 * - `queries[0]` finds publishers via `EXISTS` on `authors`, filtering `authors.id = ANY($1)`.
 * - `queries[1]` loads books with `books.author_id = ANY($1)`.
 * - `queries[2]` joins reviews to books and applies the same filter on `books.author_id`.
 */
export function compileSqlJoinPlan(
  ownerMeta: EntityMetadata,
  field: ManyToOneField | OneToManyField | OneToOneField,
  nested: CompiledHintPlan | undefined,
): SqlJoinPlan | undefined {
  if (!nested) return undefined;
  let root: Parent;
  if (field.kind === "m2o") {
    // Nested queries filter by ID alone. The ordinary loader can check the STI discriminator.
    const meta = field.otherMetadata();
    if (meta.stiDiscriminatorValue !== undefined) return undefined;
    root = { meta, path: undefined, backRef: undefined, index: undefined };
  } else {
    const meta = reverseFkTarget(field);
    if (!meta) return undefined;
    const path = joinPath(undefined, meta.tableName, field.otherColumnName, ownerMeta.idDbType);
    root = { meta, path, backRef: field.otherFieldName, index: undefined };
  }

  const queries: SqlJoinQuery[] = [];
  const needsRootEntities = collectQueries(root, nested, queries);
  return queries.length ? { queries, needsRootEntities } : undefined;
}

/**
 * Append nested relation queries and leaf `EXISTS` queries in parent-first order.
 *
 * Return `true` if a direct `o2m`, `o2o`, or `m2m` child needs these parents for delivery. At the root this
 * sets `needsRootEntities`. Deeper in the plan it sets `hasChildren` so `deliverSqlJoinLoad` collects the
 * entities from this query for later delivery. An `entity` leaf only needs the SQL path.
 */
function collectQueries(parent: Parent, plan: CompiledHintPlan, queries: SqlJoinQuery[]): boolean {
  let needsParents = false;
  const { meta, path, index: parentIndex } = parent;
  for (const step of plan.steps) {
    if (step.kind === "o2m" || step.kind === "o2o") {
      const target = reverseFkTarget(step.field);
      if (!target) continue;
      const childPath = joinPath(path, target.tableName, step.field.otherColumnName, meta.idDbType);
      const query: SqlJoinReverseFkQuery = {
        kind: step.kind,
        step,
        path: childPath,
        batchKey: `${step.kind}:${target.type}|${childPath.key}`,
        parentIndex,
        hasChildren: false,
      };
      // Reserve the parent's slot before walking its children so delivery can make one forward pass.
      const index = queries.push(query) - 1;
      needsParents = true;
      // Reverse FKs join on child.fk = parent.id, so each child matches at most one parent without DISTINCT.
      // Joining back through a shared m2o or m2m target could repeat a child for each owner.
      // `populateCompiledLayer` loads hints below those targets on the next layer.
      // At depth three, the next query joins through three intermediate tables.
      if (step.nested && childPath.depth <= MAX_SQL_JOIN_HOPS) {
        const child = { meta: target, path: childPath, backRef: step.field.otherFieldName, index };
        query.hasChildren = collectQueries(child, step.nested, queries);
      }
    } else if (step.kind === "m2o") {
      // The previous hop already loaded the back-reference's target. For deeper hints, `collectChildren`
      // reads the target from memory and `populateCompiledLayer` walks those hints.
      // EXISTS reads the current table directly, so it cannot follow an inherited FK on a CTI base table.
      if (step.key === parent.backRef || meta.allFields[step.key]?.aliasSuffix !== "") continue;
      // For an m2o root we have the target IDs, but EXISTS still needs the target table to read the next FK.
      const source = path ?? joinPath(undefined, meta.tableName, "id", meta.idDbType);
      addEntityQuery(queries, source, step.otherMeta, step.columnName);
    } else if (step.kind === "m2m") {
      const { joinTableName, columnName, otherColumnName } = step.m2mMeta;
      const join = joinPath(path, joinTableName, columnName, meta.idDbType);
      const batchKey = `m2m:${otherColumnName}|${join.key}`;
      queries.push({ kind: "m2m", step, path: join, batchKey, parentIndex });
      needsParents = true;
      addEntityQuery(queries, join, step.otherMeta, otherColumnName);
    }
  }
  return needsParents;
}

/**
 * Return the target metadata when `buildJoinTables` can join directly on the target table, or `undefined` otherwise.
 * A CTI base table can hold the FK, leaving the joined table without that column. An STI subtype shares its
 * table with sibling subtypes, so joining without a discriminator could return rows from those siblings.
 */
function reverseFkTarget(field: OneToManyField | OneToOneField): EntityMetadata | undefined {
  const meta = field.otherMetadata();
  const other = meta.allFields[field.otherFieldName];
  return other?.aliasSuffix === "" && meta.stiDiscriminatorValue === undefined ? meta : undefined;
}

/** Preload shared targets once. Ordinary loaders handle STI subtypes because EXISTS omits the discriminator. */
function addEntityQuery(
  queries: SqlJoinQuery[],
  path: SqlJoinPath,
  targetMeta: EntityMetadata,
  fkColumn: string,
): void {
  if (targetMeta.stiDiscriminatorValue !== undefined) return;
  const batchKey = `exists:${targetMeta.type}:${fkColumn}|${path.key}`;
  queries.push({ kind: "entity", path, targetMeta, fkColumn, batchKey });
}

/** Build the path key in root-to-child order, i.e. `parent.root_id>child.parent_id`. */
function joinPath(parent: SqlJoinPath | undefined, tableName: string, column: string, idDbType: string): SqlJoinPath {
  const segment = `${tableName}.${column}`;
  return {
    tableName,
    column,
    parent,
    rootIdDbType: parent?.rootIdDbType ?? idDbType,
    key: parent ? `${parent.key}>${segment}` : segment,
    depth: (parent?.depth ?? 0) + 1,
  };
}
