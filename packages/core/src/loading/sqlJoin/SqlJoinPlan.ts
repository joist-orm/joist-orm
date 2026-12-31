import type { EntityMetadata, OneToManyField, OneToOneField } from "src/EntityMetadata.ts";
import type {
  CompiledHintPlan,
  CompiledM2mStep,
  CompiledM2oStep,
  CompiledO2mStep,
  CompiledO2oStep,
} from "src/loading/CompiledHintPlan.ts";

/**
 * First-hop query at index `0` of a `SqlJoinPlan` for an `m2o` step (e.g. `author` in
 * `em.populate(books, { author: { books: "reviews" } })`).
 *
 * Because each already-loaded `Book` holds `author_id` in memory, nested queries (`queries[1..N]`) run in
 * parallel with `authors` using those `author_id` values directly as `$1`, without joining back to `books`.
 */
export type SqlJoinM2oRootQuery = {
  readonly kind: "m2o";
  readonly parentQueryIndex: undefined;
  readonly step: CompiledM2oStep;
  /** True when a later `o2m`, `o2o`, or `m2m` query in `SqlJoinPlan.queries` uses this query as its parent. */
  hasChildren: boolean;
};

/**
 * SQL-join query for an `o2m` or `o2o` relation in a `SqlJoinPlan`.
 *
 * When `parentQueryIndex === 0` under a root `m2o` step (`queries[0].kind === "m2o"`), the query filters
 * the child table directly without an intermediate `INNER JOIN`.
 */
export type SqlJoinReverseFkQuery = {
  readonly kind: "o2m" | "o2o";
  /**
   * Index of the parent query in `SqlJoinPlan.queries`, or `undefined` for index `0` (the first-hop step).
   *
   * `deliverSqlJoinLoad` walks `queries` forward from index `1` to read parent entities delivered by
   * `queries[parentQueryIndex]`, and `appendParentJoins` walks `parentQueryIndex` backward to build the
   * `INNER JOIN` chain back to index `0`. I.e. for `Author -> books -> reviews -> comment`:
   * - `queries[0]` is `books` (`parentQueryIndex: undefined`, loaded via `oneToManyBatchLoader`),
   * - `queries[1]` is `reviews` (`parentQueryIndex: 0`, `hasChildren: true`),
   * - `queries[2]` is `comment` (`parentQueryIndex: 1`).
   */
  readonly parentQueryIndex: number | undefined;
  readonly step: CompiledO2mStep | CompiledO2oStep;
  /** `BatchLoader` cache key for nested queries (`i >= 1`); unused (`""`) on index `0`. */
  readonly batchKey: string;
  /** True when a later `o2m`, `o2o`, or `m2m` query in `SqlJoinPlan.queries` uses this query as its parent. */
  hasChildren: boolean;
};

/**
 * SQL-join query for a nested `m2m` relation whose join table filters or joins back to the root IDs.
 *
 * When `parentQueryIndex === 0` under a root `m2o` step (`queries[0].kind === "m2o"`), the query filters
 * the join table directly without an intermediate `INNER JOIN`.
 */
export type SqlJoinM2mQuery = {
  readonly kind: "m2m";
  /** Index of the parent query in `SqlJoinPlan.queries`. */
  readonly parentQueryIndex: number;
  readonly step: CompiledM2mStep;
  readonly batchKey: string;
};

/**
 * Leaf SQL-join query that pre-hydrates target entities into `IdentityMap` with `WHERE EXISTS`.
 *
 * `sqlJoinEntityBatchLoader` starts the `EXISTS` subquery at `queries[parentQueryIndex]`'s table (as `_sj0`),
 * correlates `_sj0.<fkColumn> = target.id`, and walks `parentQueryIndex` up to `queries[0]` to emit any remaining
 * `INNER JOIN`s and the root `= ANY($1)` filter:
 *
 * - Nested `m2o` on hop 1 (`Author -> books -> publisher`): `queries[0]` is `books`; `publisher` has
 *   `parentQueryIndex: 0`, `fkColumn: "publisher_id"`, emitting:
 *   `SELECT p.* FROM publishers p WHERE EXISTS (SELECT 1 FROM books _sj0 WHERE _sj0.publisher_id = p.id AND _sj0.author_id = ANY($1))`
 * - Nested `m2o` on hop 2 (`Author -> books -> reviews -> critic`): `queries[0]` is `books`, `queries[1]` is
 *   `book_reviews`; `critic` has `parentQueryIndex: 1`, `fkColumn: "critic_id"`, emitting:
 *   `SELECT c.* FROM critics c WHERE EXISTS (SELECT 1 FROM book_reviews _sj0 JOIN books _sj1 ON _sj0.book_id = _sj1.id WHERE _sj0.critic_id = c.id AND _sj1.author_id = ANY($1))`
 * - Nested `m2m` target (`Author -> books -> tags`): `queries[0]` is `books`, `queries[1]` is the
 *   `books_to_tags` `m2m` query; `Tag` has `parentQueryIndex: 1`, `fkColumn: "tag_id"`, emitting:
 *   `SELECT t.* FROM tags t WHERE EXISTS (SELECT 1 FROM books_to_tags _sj0 JOIN books _sj1 ON _sj0.book_id = _sj1.id WHERE _sj0.tag_id = t.id AND _sj1.author_id = ANY($1))`
 *
 * Entity queries need no parent delivery step (`review.critic` peeks `IdentityMap`, and `JoinRows.loadRows` reads
 * pre-hydrated `m2m` targets from `IdentityMap`) and never have children in this plan.
 */
export type SqlJoinEntityQuery = {
  readonly kind: "entity";
  /** Index of the query in `SqlJoinPlan.queries` whose table holds `fkColumn`. */
  readonly parentQueryIndex: number;
  readonly targetMeta: EntityMetadata;
  /** Foreign-key column on `queries[parentQueryIndex]`'s table pointing at `targetMeta`'s `id`. */
  readonly fkColumn: string;
  readonly batchKey: string;
};

/** One query node in a `SqlJoinPlan` tree. */
export type SqlJoinQuery = SqlJoinM2oRootQuery | SqlJoinReverseFkQuery | SqlJoinM2mQuery | SqlJoinEntityQuery;

/**
 * Precompiled SQL-join plan for an `m2o`, `o2m`, or `o2o` step.
 *
 * `queueSqlJoinLoad` fires nested queries (`1..N`) in parallel alongside index `0`'s single-hop load using the
 * root IDs:
 * - Index `0` is the first-hop step (`books` in `Author -> books -> reviews`, or `author` in
 *   `Book -> author -> books`), which runs via the normal single-hop batchloader so it still batches with
 *   standalone loads.
 * - Indices `1..N` are nested `o2m`/`o2o`/`m2m` relation queries (which filter or join back to index `0`) and
 *   leaf `entity` queries (which pre-hydrate `m2o` and `m2m` targets into `IdentityMap` via `WHERE EXISTS`).
 *
 * `queries` is ordered parent-before-child (`parentQueryIndex < queryIndex`) for result delivery after the
 * queries return, not for SQL execution: `deliverSqlJoinLoad` walks `queries[1..N]` in one forward pass, and
 * each relation query reads the parent entities delivered by `queries[parentQueryIndex]`.
 *
 * After delivery, `populateCompiledLayer` still walks `step.nested`, reading pre-loaded relations and entities
 * from memory and loading any skipped or deeper steps (such as hints nested under an `m2o`/`m2m` target) per hop.
 */
export type SqlJoinPlan = {
  /**
   * Postgres column type for `$1` in this plan's queries (e.g. `"int"` or `"uuid"`).
   * Matches the target's `id` for an `m2o` step, or the owner's `id` for an `o2m`/`o2o` step.
   */
  readonly rootIdDbType: string;
  readonly queries: readonly SqlJoinQuery[];
};

// `collectSqlJoinQueries` caps the intermediate `INNER JOIN` chain at 3 tables (4 hops past the plan's root
// IDs) so deep hints avoid wide multi-way joins. Deeper steps load naturally when `populateCompiledLayer` walks them.
const MAX_SQL_JOIN_HOPS = 3;

/**
 * Compiles a parallel SQL-join plan for an `m2o` `firstHopStep` (whose FK target IDs are already in memory on the
 * entities being populated) and its `nested` subtree.
 *
 * I.e. for `em.populate(books, { author: { publisher: {}, books: "reviews" } })`, `queries[0]` is `author`
 * (loaded via `loadBatchLoader(em, Author).loadAll(authorIds)`), `queries[1]` is `publishers` (`WHERE EXISTS
 * (SELECT 1 FROM authors _sj0 WHERE _sj0.publisher_id = p.id AND _sj0.id = ANY($1))`), `queries[2]` is `books`
 * (`WHERE b.author_id = ANY($1)`), and `queries[3]` is `book_reviews` (`JOIN books _sj0 ...`).
 *
 * Returns `undefined` when `targetMeta` is an STI subtype or `nested` has zero eligible SQL-join steps.
 */
export function compileM2oSqlJoinPlan(
  firstHopStep: CompiledM2oStep,
  nested: CompiledHintPlan,
): SqlJoinPlan | undefined {
  const targetMeta = firstHopStep.otherMeta;
  // Skip STI subtypes because SQL-join queries omit the STI discriminator filter (see `eligibleReverseFkTargetMeta`).
  if (targetMeta.stiDiscriminatorValue !== undefined) return undefined;
  const firstHopQuery: SqlJoinM2oRootQuery = {
    kind: "m2o",
    parentQueryIndex: undefined,
    step: firstHopStep,
    hasChildren: false,
  };
  return buildSqlJoinPlan(targetMeta.idDbType, firstHopQuery, targetMeta, undefined, 0, "", nested);
}

/**
 * Compiles a parallel SQL-join plan for `firstHopStep` and its `nested` subtree.
 *
 * I.e. for `em.populate(authors, { books: { reviews: "critic" } })`, `queries[0]` is `books` (run via
 * `oneToManyBatchLoader` with `WHERE b.author_id = ANY($1)`), `queries[1]` is `book_reviews`
 * (`JOIN books _sj0 ON br.book_id = _sj0.id WHERE _sj0.author_id = ANY($1)`), and `queries[2]` is `critics`
 * (`WHERE EXISTS (... book_reviews _sj0 JOIN books _sj1 ... WHERE _sj1.author_id = ANY($1))`).
 *
 * Returns `undefined` when `firstHopStep.field` is ineligible or `nested` has zero eligible SQL-join steps.
 */
export function compileSqlJoinPlan(
  firstHopStep: CompiledO2mStep | CompiledO2oStep,
  nested: CompiledHintPlan,
): SqlJoinPlan | undefined {
  const childMeta = eligibleReverseFkTargetMeta(firstHopStep.field);
  if (childMeta === undefined) return undefined;
  const firstHopQuery: SqlJoinReverseFkQuery = {
    kind: firstHopStep.kind,
    parentQueryIndex: undefined,
    step: firstHopStep,
    // Index 0 runs through `oneToManyBatchLoader`/`oneToOneBatchLoader` directly, not `sqlJoinLoader`.
    batchKey: "",
    hasChildren: false,
  };
  return buildSqlJoinPlan(
    firstHopStep.ownerMeta.idDbType,
    firstHopQuery,
    childMeta,
    firstHopStep.field.otherFieldName,
    1,
    `${childMeta.tableName}.${firstHopStep.field.otherColumnName}`,
    nested,
  );
}

/**
 * Builds a `SqlJoinPlan` for `nested` rooted at `firstHopQuery`, or returns `undefined` when `nested` has no
 * eligible SQL-join steps.
 */
function buildSqlJoinPlan(
  rootIdDbType: string,
  firstHopQuery: SqlJoinM2oRootQuery | SqlJoinReverseFkQuery,
  firstHopMeta: EntityMetadata,
  parentBackRefKey: string | undefined,
  initialDepth: number,
  initialChainKey: string,
  nested: CompiledHintPlan,
): SqlJoinPlan | undefined {
  const queries: SqlJoinQuery[] = [firstHopQuery];
  firstHopQuery.hasChildren = collectSqlJoinQueries(
    0,
    firstHopMeta,
    parentBackRefKey,
    initialDepth,
    initialChainKey,
    nested,
    queries,
  );
  if (queries.length === 1) return undefined;
  return { rootIdDbType, queries };
}

/**
 * Returns `field`'s target metadata if a SQL-join can join directly on its table, or `undefined` otherwise.
 *
 * `appendParentJoins` joins only `targetMeta.tableName`, without CTI base tables or STI discriminator filters.
 * This guard skips CTI base-table FKs because the joined alias lacks that column. It also skips STI
 * subtypes because their shared table would match sibling subtypes.
 */
function eligibleReverseFkTargetMeta(field: OneToManyField | OneToOneField): EntityMetadata | undefined {
  const targetMeta = field.otherMetadata();
  const otherField = targetMeta.allFields[field.otherFieldName];
  if (otherField === undefined || otherField.aliasSuffix !== "" || targetMeta.stiDiscriminatorValue !== undefined) {
    return undefined;
  }
  return targetMeta;
}

/**
 * Walks `plan.steps` under `parentMeta`, appending `o2m`/`o2o`/`m2m` relation queries and leaf `entity`
 * `EXISTS` queries to `queries` in topological order (`parentQueryIndex < queryIndex`).
 *
 * Only `o2m` and `o2o` steps recurse deeper, because their inverse SQL joins are strictly N:1
 * (`child.fk = parent.id`), so every `INNER JOIN` matches at most one parent row without `DISTINCT`.
 * `m2o` and `m2m` steps stop here because recursing past them (e.g. `reviews -> critic -> comments`) would join
 * 1:N (`critics.id = book_reviews.critic_id`) and multiply rows whenever many parents share one target;
 * `populateCompiledLayer` loads anything nested under them on the next layer.
 *
 * Returns `true` if it appends a direct `o2m`, `o2o`, or `m2m` child under `parentQueryIndex`. The parent query
 * stores this flag in `hasChildren` so `deliverReverseFkQuery` knows to collect its children during delivery (and
 * `queueSqlJoinLoad` uses `queries[0].hasChildren` to skip delivery when a plan has only `entity` leaves).
 * `populateCompiledLayer` still loads any skipped step per hop when it walks `plan`.
 */
function collectSqlJoinQueries(
  parentQueryIndex: number,
  parentMeta: EntityMetadata,
  parentBackRefKey: string | undefined,
  depth: number,
  parentChainKey: string,
  plan: CompiledHintPlan,
  queries: SqlJoinQuery[],
): boolean {
  let addedChildForParent = false;

  for (let i = 0; i < plan.steps.length; i++) {
    const step = plan.steps[i];

    // Skip back-ref `m2o`s (i.e. `books.author` or `reviews.book`) because the root input or an earlier hop
    // already hydrates the parent. `m2oPopulator` still peeks the parent from memory and walks any nested hints.
    if (step.kind === "m2o" && step.key === parentBackRefKey) continue;

    if (step.kind === "o2m" || step.kind === "o2o") {
      // Skip CTI base-table FKs and STI targets (see `eligibleReverseFkTargetMeta`).
      const targetMeta = eligibleReverseFkTargetMeta(step.field);
      if (targetMeta === undefined) continue;

      const queryIndex = queries.length;
      const batchKey = `${step.kind}:${targetMeta.type}:${step.field.otherColumnName}|${parentChainKey}`;
      // Reserve this slot before recursing so every descendant gets a higher index than its parent.
      const query: SqlJoinReverseFkQuery = {
        kind: step.kind,
        parentQueryIndex,
        step,
        batchKey,
        hasChildren: false,
      };
      queries.push(query);
      addedChildForParent = true;

      if (step.nested !== undefined && depth < MAX_SQL_JOIN_HOPS) {
        const segment = `${targetMeta.tableName}.${step.field.otherColumnName}`;
        const childChainKey = parentChainKey === "" ? segment : `${parentChainKey}>${segment}`;
        query.hasChildren = collectSqlJoinQueries(
          queryIndex,
          targetMeta,
          step.field.otherFieldName,
          depth + 1,
          childChainKey,
          step.nested,
          queries,
        );
      }
      continue;
    }

    if (step.kind === "m2o") {
      // Skip CTI base-table FKs and STI targets (see `eligibleReverseFkTargetMeta`).
      const parentField = parentMeta.allFields[step.key];
      if (
        parentField === undefined ||
        parentField.aliasSuffix !== "" ||
        step.otherMeta.stiDiscriminatorValue !== undefined
      ) {
        continue;
      }
      const entityChainKey = parentChainKey === "" ? `${parentMeta.tableName}.id` : parentChainKey;
      const batchKey = `exists:${step.otherMeta.type}:${step.columnName}|${entityChainKey}`;
      queries.push({
        kind: "entity",
        parentQueryIndex,
        targetMeta: step.otherMeta,
        fkColumn: step.columnName,
        batchKey,
      });
      continue;
    }

    if (step.kind === "m2m") {
      const { m2mMeta, otherMeta } = step;
      const m2mQueryIndex = queries.length;
      const batchKey = `m2m:${m2mMeta.joinTableName}:${m2mMeta.columnName}:${m2mMeta.otherColumnName}|${parentChainKey}`;
      queries.push({ kind: "m2m", parentQueryIndex, step, batchKey });
      addedChildForParent = true;
      // Pre-hydrate target entities in parallel so `JoinRows.loadRows` finds them in `IdentityMap` without a
      // second round trip. STI targets fall back to `JoinRows.loadRows` because `buildExistsTargetQuery` omits
      // the discriminator filter.
      if (otherMeta.stiDiscriminatorValue === undefined) {
        const segment = `${m2mMeta.joinTableName}.${m2mMeta.columnName}`;
        const entityChainKey = parentChainKey === "" ? segment : `${parentChainKey}>${segment}`;
        queries.push({
          kind: "entity",
          parentQueryIndex: m2mQueryIndex,
          targetMeta: otherMeta,
          fkColumn: m2mMeta.otherColumnName,
          batchKey: `exists:${otherMeta.type}:${m2mMeta.otherColumnName}|${entityChainKey}`,
        });
      }
    }
  }

  return addedChildForParent;
}
