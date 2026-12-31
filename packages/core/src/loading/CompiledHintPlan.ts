import {
  type EntityMetadata,
  type Field,
  type ManyToManyField,
  type OneToManyField,
  type OneToOneField,
  getBaseMeta,
  getMetadataForField,
} from "src/EntityMetadata.ts";
import { type ManyToManyLike } from "src/flush/JoinRows.ts";
import { type LoadHint } from "src/loading/loadHints.ts";
import { hintKey } from "src/normalizeHints.ts";
import { isPolyHint } from "src/reactivity/reactiveHints.ts";
import { hasAnyKey } from "src/utils.ts";

/**
 * Precompiled traversal steps for an `(EntityMetadata, LoadHint)` pair.
 *
 * `isLoaded`, `isLoadedForRecalc`, `areAllLoadedForPopulate`, and `populateBatchLoader` walk these steps with
 * indexed loops instead of calling `Object.entries` and reading `meta.allFields` on every entity.
 *
 * Plans use a two-tier cache:
 * - Tier 1 (`objectPlans` `WeakMap`): O(1) reference hit for module-level hints and derived-field `loadHint`s,
 *   with zero stringification.
 * - Tier 2 (`keyedPlans` per-`EntityMetadata` `Map`): on a Tier 1 miss, looks up the plan by `hintKey(hint)`
 *   (capped per entity type) so repeated inline literals in resolvers or loops reuse the compiled plan instead
 *   of rebuilding steps. String hints share this map, bounded to fields defined on `meta`.
 *
 * Only forward `LoadHint`s use this compiler (`ReactiveField` and `hasProperty` hit it indirectly via their static
 * `convertToLoadHint` outputs). `ReactionsManager` instead compiles `ReactiveHint` trees at boot into linear
 * `string[]` reverse paths (`reverseReactiveHint`) because `followReverseHint` walks one hop at a time and must
 * union in historical values (`referenceHistory`, `removed()`).
 */
export type CompiledHintPlan = {
  /**
   * Entity metadata for this plan, or `undefined` when the parent step has no `otherMetadata` or the root list mixes
   * unrelated entity types. When `meta` is `undefined`, `compileStep` emits `"other"` steps.
   */
  readonly meta: EntityMetadata | undefined;
  /** True when the original hint was an object (`{ a: {} }`); `isLoaded` skips non-loadable keys on object hints. */
  readonly isObject: boolean;
  readonly steps: readonly CompiledHintStep[];
};

/**
 * Specialized step for a non-derived `m2o` field.
 *
 * Unlike `o2m`/`o2o`/`m2m`, an `m2o` stores its FK directly on the owning row. Caching `columnName` and
 * `otherMeta` lets walkers peek the raw FK and look up the target in `IdentityMap` without instantiating
 * a `ManyToOneReference` wrapper.
 */
export type CompiledM2oStep = {
  readonly kind: "m2o";
  readonly key: string;
  readonly columnName: string;
  readonly otherMeta: EntityMetadata;
  /** False when the field sets `assertUnchanged`, so callers read through `getField` for read-drift checks. */
  readonly canPeek: boolean;
  readonly nested: CompiledHintPlan | undefined;
  /**
   * SQL-join plan that loads nested SQL relations in parallel with this step, or `undefined` when ineligible
   * (see `compileM2oSqlJoinPlan`).
   */
  sqlJoinPlan: SqlJoinPlan | undefined;
};

/**
 * Specialized step for an `o2m` field. Carries `ownerMeta` and `field` so `populateBatchLoader` calls
 * `oneToManyBatchLoader` without instantiating wrappers.
 */
export type CompiledO2mStep = {
  readonly kind: "o2m";
  readonly key: string;
  readonly ownerMeta: EntityMetadata;
  readonly field: OneToManyField;
  /** True when `.get` hides soft-deleted members on this collection. */
  readonly excludeSoftDeleted: boolean;
  readonly nested: CompiledHintPlan | undefined;
  /**
   * SQL-join plan that loads nested SQL relations in parallel with this step, or `undefined` when ineligible
   * (see `compileSqlJoinPlan`).
   */
  sqlJoinPlan: SqlJoinPlan | undefined;
};

/**
 * Specialized step for an `o2o` field. Carries `ownerMeta` and `field` so `populateBatchLoader` calls
 * `oneToOneBatchLoader` without instantiating wrappers.
 */
export type CompiledO2oStep = {
  readonly kind: "o2o";
  readonly key: string;
  readonly ownerMeta: EntityMetadata;
  readonly field: OneToOneField;
  readonly nested: CompiledHintPlan | undefined;
  /**
   * SQL-join plan that loads nested SQL relations in parallel with this step, or `undefined` when ineligible
   * (see `compileSqlJoinPlan`).
   */
  sqlJoinPlan: SqlJoinPlan | undefined;
};

/**
 * Specialized step for an `m2m` field. Carries `m2mMeta` so `populateBatchLoader` calls `manyToManyBatchLoader`
 * without instantiating wrappers.
 */
export type CompiledM2mStep = {
  readonly kind: "m2m";
  readonly key: string;
  readonly field: ManyToManyField;
  readonly otherMeta: EntityMetadata;
  readonly m2mMeta: ManyToManyLike;
  /** True when `.get` hides soft-deleted members on this collection. */
  readonly excludeSoftDeleted: boolean;
  readonly nested: CompiledHintPlan | undefined;
};

/**
 * Walkers resolve this fallback step on each entity when `compileStep` cannot specialize the key.
 *
 * Covers polymorphic keys, subtype-only fields, derived relations, properties, non-loadable keys, and plans without
 * `meta`.
 */
export type CompiledOtherStep = {
  readonly kind: "other";
  readonly key: string;
  readonly isPoly: boolean;
  readonly nested: CompiledHintPlan | undefined;
};

export type CompiledHintStep =
  | CompiledM2oStep
  | CompiledO2mStep
  | CompiledO2oStep
  | CompiledM2mStep
  | CompiledOtherStep;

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

// Tier 1: Fast identity lookup for stable hint objects (i.e. module-level constants and derived-field `loadHint`s)
// with zero stringification; `WeakMap` lets inline literals GC. Stores one plan directly, upgrading to a `Map` only
// if the same hint object runs against multiple types (i.e. `SmallPublisher` and `LargePublisher`).
const objectPlans = new WeakMap<object, CompiledHintPlan | Map<EntityMetadata, CompiledHintPlan>>();
// Tier 2: Fallback for inline object/array literals that allocate a fresh reference each call, plus string hints.
// Keyed per entity type by field name or `hintKey(hint)` (JSON starting with `{`/`[`, so it cannot collide with fields).
const keyedPlans = new WeakMap<EntityMetadata, Map<string, CompiledHintPlan>>();
const MAX_KEYED_PLANS = 500;

/** Compiles `(meta, hint)` into cached traversal steps. */
export function compileHintPlan(meta: EntityMetadata | undefined, hint: LoadHint<any>): CompiledHintPlan {
  if (typeof hint === "string") {
    // `keyedPlans` lives for the whole process because `EntityMetadata` is static. Skip caching strings not in
    // `meta.allFields` (i.e. `"parent@Book"` or a typo like `"bookss"`) so arbitrary strings cannot leak memory.
    if (meta === undefined || meta.allFields[hint] === undefined) {
      return { meta, isObject: false, steps: [compileStep(meta, hint, undefined)] };
    }
    let byKey = keyedPlans.get(meta);
    let plan = byKey?.get(hint);
    if (plan === undefined) {
      if (byKey === undefined) {
        byKey = new Map();
        keyedPlans.set(meta, byKey);
      }
      plan = { meta, isObject: false, steps: [compileStep(meta, hint, undefined)] };
      byKey.set(hint, plan);
    }
    return plan;
  }

  if (typeof hint !== "object" || hint === null) {
    throw new Error(`Unexpected hint ${hint}`);
  }

  // Skip both caches when `meta` is unknown (i.e. a polymorphic/custom parent field or a root list mixing
  // unrelated types like `[author, book]`), where every step falls back to `"other"`.
  if (meta === undefined) return compileObjectPlan(undefined, hint);

  const cached = objectPlans.get(hint);
  if (cached !== undefined) {
    if (cached instanceof Map) {
      let plan = cached.get(meta);
      if (plan === undefined) {
        plan = getOrCompileKeyedPlan(meta, hint);
        cached.set(meta, plan);
      }
      return plan;
    }
    if (cached.meta === meta) return cached;
    // Upgrade from a single cached plan to a per-`EntityMetadata` map when callers reuse the same
    // hint object across subtypes or unrelated entity types (i.e. `SmallPublisher` and `LargePublisher`).
    const plan = getOrCompileKeyedPlan(meta, hint);
    const map = new Map<EntityMetadata, CompiledHintPlan>();
    map.set(cached.meta!, cached);
    map.set(meta, plan);
    objectPlans.set(hint, map);
    return plan;
  }

  // Store the plan in both tiers since we don't know yet whether `hint` is a stable reference or a
  // fresh inline literal: `objectPlans` gives stable references an O(1) WeakMap hit next time (and lets
  // literals GC), while `keyedPlans` inside `getOrCompileKeyedPlan` lets future inline literals reuse it.
  const plan = getOrCompileKeyedPlan(meta, hint);
  objectPlans.set(hint, plan);
  return plan;
}

/** Returns whether `field`'s `.get` view filters out soft-deleted members. */
export function fieldExcludesSoftDeleted(field: Field | undefined, otherMeta?: EntityMetadata): boolean {
  if (field === undefined || (field.kind !== "o2m" && field.kind !== "m2m")) return false;
  if (field.softDeletes === "include") return false;
  return getBaseMeta(otherMeta ?? field.otherMetadata()).timestampFields?.deletedAt !== undefined;
}

/** Returns a compiled plan for an object/array hint, reusing a cached Tier 2 plan for `meta` when present. */
function getOrCompileKeyedPlan(meta: EntityMetadata, hint: object): CompiledHintPlan {
  const key = hintKey(hint);
  let byKey = keyedPlans.get(meta);
  let plan = byKey?.get(key);
  if (plan !== undefined) return plan;
  plan = compileObjectPlan(meta, hint);
  if (byKey === undefined) {
    byKey = new Map();
    keyedPlans.set(meta, byKey);
  }
  // Cap per-entity JSON keys so dynamically generated hints cannot grow the cache unboundedly.
  if (byKey.size < MAX_KEYED_PLANS) {
    byKey.set(key, plan);
  }
  return plan;
}

/** Compiles an array or object `hint` into a fresh `CompiledHintPlan`. */
function compileObjectPlan(meta: EntityMetadata | undefined, hint: object): CompiledHintPlan {
  const steps: CompiledHintStep[] = [];
  if (Array.isArray(hint)) {
    for (let i = 0; i < hint.length; i++) {
      const key = hint[i];
      if (typeof key !== "string") throw new Error(`Unexpected hint ${key}`);
      steps.push(compileStep(meta, key, undefined));
    }
    return { meta, isObject: false, steps };
  }
  const obj = hint as Record<string, LoadHint<any> | undefined>;
  for (const key in obj) {
    const nestedHint = obj[key];
    // Skip explicit `undefined` entries so `{ books: undefined }` matches `JSON.stringify` in `hintKey`
    // and cannot poison the cached plan for `{}`.
    if (nestedHint === undefined) continue;
    steps.push(compileStep(meta, key, nestedHint));
  }
  return { meta, isObject: true, steps };
}

/** Compiles one hint entry (`key` and its optional `nestedHint`) against `meta`. */
function compileStep(
  meta: EntityMetadata | undefined,
  key: string,
  nestedHint: LoadHint<any> | undefined,
): CompiledHintStep {
  const isPoly = isPolyHint(key);
  const field = !isPoly ? meta?.allFields[key] : undefined;
  const otherMeta = field !== undefined && "otherMetadata" in field ? field.otherMetadata() : undefined;
  const nested =
    nestedHint !== undefined && !isEmptyHint(nestedHint) ? compileHintPlan(otherMeta, nestedHint) : undefined;

  // Derived `m2o` and `m2m` fields (such as `ReactiveReference` and `ReactiveManyToMany`) load through `loadStored()`
  // instead of SQL batch loaders, so they fall through to `"other"`.
  if (field !== undefined && meta !== undefined && otherMeta !== undefined) {
    if (field.kind === "m2o" && !field.derived) {
      const step: CompiledM2oStep = {
        kind: "m2o",
        key,
        columnName: field.serde.columns[0].columnName,
        otherMeta,
        canPeek: !field.assertUnchanged,
        nested,
        sqlJoinPlan: undefined,
      };
      if (nested !== undefined) step.sqlJoinPlan = compileM2oSqlJoinPlan(step, nested);
      return step;
    }
    if (field.kind === "o2m") {
      const ownerMeta = getMetadataForField(meta, key);
      const step: CompiledO2mStep = {
        kind: "o2m",
        key,
        ownerMeta,
        field,
        excludeSoftDeleted: fieldExcludesSoftDeleted(field, otherMeta),
        nested,
        sqlJoinPlan: undefined,
      };
      if (nested !== undefined) step.sqlJoinPlan = compileSqlJoinPlan(step, nested);
      return step;
    }
    if (field.kind === "o2o") {
      const ownerMeta = getMetadataForField(meta, key);
      const step: CompiledO2oStep = {
        kind: "o2o",
        key,
        ownerMeta,
        field,
        nested,
        sqlJoinPlan: undefined,
      };
      if (nested !== undefined) step.sqlJoinPlan = compileSqlJoinPlan(step, nested);
      return step;
    }
    if (field.kind === "m2m" && !field.derived) {
      const ownerMeta = getMetadataForField(meta, key);
      return {
        kind: "m2m",
        key,
        field,
        otherMeta,
        excludeSoftDeleted: fieldExcludesSoftDeleted(field, otherMeta),
        m2mMeta: {
          joinTableName: field.joinTableName,
          columnName: field.columnNames[0],
          otherColumnName: field.columnNames[1],
          fieldName: field.fieldName,
          meta: ownerMeta,
          otherFieldName: field.otherFieldName,
          otherMeta,
          hasJoinTableId: field.hasJoinTableId,
        },
        nested,
      };
    }
  }

  return { kind: "other", key, isPoly, nested };
}

/**
 * Returns whether `hint` requests no nested relations, i.e. `{}` or `[]`.
 *
 * I.e. for `{ author: { books: {} } }`, `{}` asks for nothing past `books`, so callers stop at `books`
 * instead of iterating the books.
 */
function isEmptyHint(hint: unknown): boolean {
  if (Array.isArray(hint)) return hint.length === 0;
  return typeof hint === "object" && hint !== null && !hasAnyKey(hint);
}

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
function compileM2oSqlJoinPlan(firstHopStep: CompiledM2oStep, nested: CompiledHintPlan): SqlJoinPlan | undefined {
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
function compileSqlJoinPlan(
  firstHopStep: CompiledO2mStep | CompiledO2oStep,
  nested: CompiledHintPlan,
): SqlJoinPlan | undefined {
  const childMeta = eligibleReverseFkTargetMeta(firstHopStep.field);
  if (childMeta === undefined) return undefined;
  const firstHopQuery: SqlJoinReverseFkQuery = {
    kind: firstHopStep.kind,
    parentQueryIndex: undefined,
    step: firstHopStep,
    // Index 0 runs through `oneToManyBatchLoader`/`oneToOneBatchLoader` directly, not `sqlJoinBatchLoader`.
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
