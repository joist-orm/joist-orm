import {
  type EntityMetadata,
  type Field,
  type ManyToManyField,
  type OneToManyField,
  type OneToOneField,
  getBaseMeta,
  getMetadataForField,
} from "src/EntityMetadata.ts";
import type { ManyToManyLike } from "src/flush/JoinRows.ts";
import type { LoadHint } from "src/loading/loadHints.ts";
import { type SqlJoinPlan, compileM2oSqlJoinPlan, compileSqlJoinPlan } from "src/loading/sqlJoin/SqlJoinPlan.ts";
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
