import { getDbId, getForeignKeyDbId, getInstanceData } from "src/BaseEntity.ts";
import { type BatchLoader } from "src/batchloaders/BatchLoader.ts";
import { loadBatchLoader } from "src/batchloaders/loadBatchLoader.ts";
import { type ManyToManyBatchKey, manyToManyBatchLoader } from "src/batchloaders/manyToManyBatchLoader.ts";
import { reverseFkBatchLoader } from "src/batchloaders/reverseFkBatchLoader.ts";
import { type Entity } from "src/Entity.ts";
import { type EntityManager, type EntityManagerInternalApi, getEmInternalApi } from "src/EntityManager.ts";
import { type EntityMetadata, getBaseMeta } from "src/EntityMetadata.ts";
import { type DbId } from "src/keys.ts";
import {
  type CompiledHintPlan,
  type CompiledHintStep,
  type CompiledM2mStep,
  type CompiledM2oStep,
  type CompiledO2mStep,
  type CompiledO2oStep,
  type CompiledOtherStep,
  compileHintPlan,
} from "src/loading/CompiledHintPlan.ts";
import { type LoadHint, isUnloadedM2o, m2oNotPeekable, peekCompiledM2o } from "src/loading/loadHints.ts";
import { queueSqlJoinLoad } from "src/loading/sqlJoin/sqlJoinLoader.ts";
import { hintKey } from "src/normalizeHints.ts";
import { hasBeforeGetField } from "src/PluginManager.ts";
import { getRelationFromMaybePolyKey } from "src/reactivity/reactiveHints.ts";
import { EMPTY_FROZEN, assertNever, fail, maybeDedupe } from "src/utils.ts";

export const populateOperation = "populate";

/**
 * Returns the `BatchLoader` for populating `hint` on entities of type `meta`.
 *
 * Each `(meta, hint, forceReload)` combination gets its own batch so `populateBatchLoader` compiles `hint` once for
 * the whole batch. Separate batches also prevent a derived relation's `.load()` from deadlocking when it calls
 * `em.populate` for its own dependencies. Concurrent calls with different hints still coalesce overlapping SQL
 * queries at the relation batchloaders.
 *
 * I.e. two hints can share a first-hop query in `reverseFkBatchLoader` even when only one requests a second hop.
 * Joist loads the second hop only for the first-hop children of that caller.
 */
export function populateBatchLoader(
  em: EntityManager,
  meta: EntityMetadata,
  hint: LoadHint<any>,
  opts: { forceReload?: boolean } = {},
): BatchLoader<Entity> {
  const batchKey = `${meta.tagName}:${hintKey(hint)}:${opts.forceReload}`;
  return em.getBatchLoader(populateOperation, batchKey, async (batch) => {
    const entities = maybeDedupe(batch);
    if (entities.length === 0) return;
    const api = getEmInternalApi(em);
    // Find the common metadata across `entities` (see `resolvePlanMeta`). Otherwise `compileHintPlan` would
    // specialize steps for a single subtype. Sibling subtypes (i.e. `SmallPublisher`, `LargePublisher`) or unrelated
    // types would then read missing columns or hit the wrong batchloader.
    const planMeta = resolvePlanMeta(entities);
    const plan = compileHintPlan(planMeta, hint);
    const ctx: PopulateContext = {
      em,
      api,
      // A peek treats a cached target as loaded, so `forceReload` would skip the requested database read.
      // It also bypasses `entity[key]`, so plugins would miss the `beforeGetField` hook.
      canPeek: !opts.forceReload && (api.pluginManager.fieldReadHooks & hasBeforeGetField) === 0,
      opts,
    };
    await populateCompiledLayer(ctx, entities, plan);
  });
}

/** `populateCompiledLayer` shares this batch state across all steps and nested layers. */
type PopulateContext = {
  readonly em: EntityManager;
  readonly api: EntityManagerInternalApi;
  readonly canPeek: boolean;
  readonly opts: { forceReload?: boolean };
};

/** Populates one layer of `plan` for every entity in `entities`, then recurses into any nested steps. */
async function populateCompiledLayer(
  ctx: PopulateContext,
  entities: readonly Entity[],
  plan: CompiledHintPlan,
): Promise<void> {
  const { steps } = plan;
  const promises: Promise<unknown>[] = [];
  for (let s = 0; s < steps.length; s++) {
    loadStep(ctx, entities, steps[s], promises);
  }
  if (promises.length > 0) await Promise.all(promises);

  let nestedPromises: Promise<void>[] | undefined;
  for (let s = 0; s < steps.length; s++) {
    const step = steps[s];
    if (step.nested === undefined) continue;
    const nextEntities = collectChildren(ctx, entities, step);
    if (nextEntities.length === 0) continue;
    (nestedPromises ??= []).push(populateCompiledLayer(ctx, nextEntities, step.nested));
  }
  if (nestedPromises !== undefined) await Promise.all(nestedPromises);
}

/**
 * Queue loads for one step across the batch. Each loader wires up its results when its batch settles.
 * Keep the per-entity loops here and in `collectChildren` synchronous to avoid async-function overhead in V8.
 */
function loadStep(
  ctx: PopulateContext,
  entities: readonly Entity[],
  step: CompiledHintStep,
  promises: Promise<unknown>[],
): void {
  switch (step.kind) {
    case "m2o":
      return loadM2o(ctx, entities, step, promises);
    case "o2m":
    case "o2o":
      return loadReverseFk(ctx, entities, step, promises);
    case "m2m":
      return loadM2m(ctx, entities, step, promises);
    case "other":
      return loadOther(ctx, entities, step, promises);
    default:
      return assertNever(step);
  }
}

/** Load missing targets by FK, then preload any existing reference wrappers. */
function loadM2o(
  ctx: PopulateContext,
  entities: readonly Entity[],
  step: CompiledM2oStep,
  promises: Promise<unknown>[],
): void {
  const { em, api, canPeek, opts } = ctx;
  let dbIds: DbId[] | undefined;
  let relationsToPreload: { preload(): void }[] | undefined;
  let peekedM2oEntities: Entity[] | undefined;

  for (let i = 0; i < entities.length; i++) {
    const entity = entities[i];
    // Peek uncreated `m2o`s directly from the identity map to avoid allocating `ManyToOneReference` wrappers.
    if (canPeek) {
      const peeked = peekCompiledM2o(entity, step, api);
      if (peeked !== m2oNotPeekable) {
        if (isUnloadedM2o(peeked)) {
          (dbIds ??= []).push(peeked);
          (peekedM2oEntities ??= []).push(entity);
        }
        continue;
      }
    }
    const relation = (entity as any)[step.key];
    if (isAlreadyLoadedOrPreloaded(relation, opts.forceReload)) continue;
    if (!entity.isNewEntity) {
      const dbId = getForeignKeyDbId(entity, step.otherMeta, step.key, step.columnName);
      if (dbId !== undefined) {
        (dbIds ??= []).push(dbId);
        (relationsToPreload ??= []).push(relation);
        continue;
      }
    }
    promises.push(relation.load(opts));
  }

  if (dbIds !== undefined) {
    const runSqlJoin = step.sqlJoinPlan !== undefined && canRunSqlJoinLoad(ctx);
    // Deduplicate once up front when running SQL joins so fan-in `m2o` batches do not copy duplicate IDs into
    // every SQL-join `BatchLoader` and `collectEntitiesByDbIds`.
    const ids = runSqlJoin ? maybeDedupe(dbIds) : dbIds;
    const firstHopPromise = loadBatchLoader(em, step.otherMeta)
      .loadAll(ids)
      .then(() => {
        if (relationsToPreload !== undefined) preloadAll(relationsToPreload);
        if (peekedM2oEntities !== undefined) checkNotFoundM2os(api, step, peekedM2oEntities);
      });
    // Queue nested SQL-join queries alongside this load for the unloaded target IDs (`ids`). Targets already in
    // `IdentityMap` stay out of `ids` and `collectEntitiesByDbIds`, so `deliverSqlJoinLoad` does not mark their
    // nested relations empty. `populateCompiledLayer` still walks those cached targets and loads their unloaded
    // nested relations.
    if (runSqlJoin) {
      queueSqlJoinLoad(
        em,
        api,
        step.sqlJoinPlan!,
        ids,
        firstHopPromise,
        () => collectEntitiesByDbIds(api, step.otherMeta, ids),
        promises,
      );
    } else {
      promises.push(firstHopPromise);
    }
  }
}

/** Let derived, polymorphic, and custom relations load their own dependencies. */
function loadOther(
  ctx: PopulateContext,
  entities: readonly Entity[],
  step: CompiledOtherStep,
  promises: Promise<unknown>[],
): void {
  const { opts } = ctx;
  for (let i = 0; i < entities.length; i++) {
    const entity = entities[i];
    const relation = step.isPoly ? getRelationFromMaybePolyKey(entity, step.key) : (entity as any)[step.key];
    if (!relation || typeof relation.load !== "function") {
      if (step.isPoly) continue;
      throw new Error(`Invalid load hint '${step.key}' on ${entity}`);
    }
    if (isAlreadyLoadedOrPreloaded(relation, opts.forceReload)) continue;
    // Derived relations and properties customize populate loading via `PopulateLoadable.loadForPopulate`.
    promises.push(
      typeof relation.loadForPopulate === "function" ? relation.loadForPopulate(opts) : relation.load(opts),
    );
  }
}

/**
 * Load `step.key` for persisted entities that haven't loaded it yet. `forceReload` includes those that have.
 * Each batch key pairs an entity with its join-table FK column so both sides can share one query.
 *
 * I.e. `book.tags` queues the book with `book_id`, while `tag.books` queues the tag with `tag_id`.
 */
function loadM2m(
  ctx: PopulateContext,
  entities: readonly Entity[],
  step: CompiledM2mStep,
  promises: Promise<unknown>[],
): void {
  const { key, m2mMeta } = step;
  let keys: ManyToManyBatchKey[] | undefined;
  for (let i = 0; i < entities.length; i++) {
    const entity = entities[i];
    if (needsRelationLoad(ctx, entity, key)) (keys ??= []).push({ columnName: m2mMeta.columnName, entity });
  }
  if (keys) promises.push(manyToManyBatchLoader(ctx.em, m2mMeta).loadAll(keys));
}

/**
 * Queues unloaded `o2m` or `o2o` relations for `entities` in one `loadAll()` batch call.
 *
 * The batchloader delivers results directly to existing relation wrappers or stores them in `#loadedRelations` for
 * uninstantiated relations.
 */
function loadReverseFk(
  ctx: PopulateContext,
  entities: readonly Entity[],
  step: CompiledO2mStep | CompiledO2oStep,
  promises: Promise<unknown>[],
): void {
  const { em, api } = ctx;
  let parents: Entity[] | undefined;
  for (let i = 0; i < entities.length; i++) {
    const entity = entities[i];
    if (needsRelationLoad(ctx, entity, step.key)) (parents ??= []).push(entity);
  }
  if (!parents) return;

  const loader = reverseFkBatchLoader(em, step.ownerMeta, step.field);
  const firstHopPromise = loader.loadAll(parents);
  // Queue nested SQL-join queries alongside this load for `parents` (the persisted roots that have not loaded
  // this relation yet). Already-loaded roots stay out of `parents` so `deliverSqlJoinLoad` skips their cached
  // children (which another transaction may have moved in Postgres), and `populateCompiledLayer` loads any
  // unloaded nested relations for those roots per hop.
  if (step.sqlJoinPlan !== undefined && canRunSqlJoinLoad(ctx)) {
    const rootDbIds = new Array<DbId>(parents.length);
    for (let i = 0; i < parents.length; i++) rootDbIds[i] = getDbId(parents[i])!;
    queueSqlJoinLoad(
      em,
      api,
      step.sqlJoinPlan,
      rootDbIds,
      firstHopPromise,
      () => collectChildren(ctx, parents, step),
      promises,
    );
  } else {
    promises.push(firstHopPromise);
  }
}

/** Returns whether `em.populate` can run parallel SQL-join loads for `ctx` instead of per-hop loading. */
function canRunSqlJoinLoad(ctx: PopulateContext): boolean {
  return (
    // SQL-join delivery skips loaded relations and writes directly to `#loadedRelations`, bypassing field hooks.
    ctx.canPeek &&
    // Postgres does not have uncommitted writes or percolation edits yet, so SQL joins would miss moved children.
    !ctx.api.hasPendingWrites &&
    ctx.api.pendingPercolate.isEmpty &&
    // Joined intermediate tables bypass `beforeFind` hooks for those intermediate entity types.
    !ctx.api.pluginManager.hasHook("beforeFind")
  );
}

/** Return the unique loaded children of these unique parents so the next layer can populate `step.nested`. */
function collectChildren(ctx: PopulateContext, entities: readonly Entity[], step: CompiledHintStep): readonly Entity[] {
  switch (step.kind) {
    case "m2o": {
      const { api, canPeek } = ctx;
      const next = new Set<Entity>();
      for (let i = 0; i < entities.length; i++) {
        const entity = entities[i];
        if (canPeek) {
          const peeked = peekCompiledM2o(entity, step, api);
          if (peeked !== m2oNotPeekable) {
            if (isUnloadedM2o(peeked)) fail(`${entity}.${step.key} was not loaded during populate`);
            if (peeked !== undefined) next.add(peeked);
            continue;
          }
        }
        const child = (entity as any)[step.key].getWithDeleted;
        if (child != null) next.add(child);
      }
      return next.size === 0 ? EMPTY_FROZEN : [...next];
    }
    case "o2m": {
      // Each child's FK points to at most one parent, and `entities` are unique, so push straight into an array
      // without allocating a `Set`.
      const next: Entity[] = [];
      for (let i = 0; i < entities.length; i++) {
        const entity = entities[i];
        // `getMembersOrFail` reads `loadedMembers` or `#loadedRelations` directly to avoid sorting and freezing `.get`
        // views while keeping deleted rows (see `getRawChildValue`).
        const members = ctx.api.loadedRelations.getMembersOrFail(entity, step.key);
        if (Array.isArray(members)) {
          for (let j = 0; j < members.length; j++) next.push(members[j]);
        } else {
          members.forEach((e) => next.push(e));
        }
      }
      return next;
    }
    case "o2o": {
      // Each child's FK points to at most one parent, and `entities` are unique, so skip allocating a `Set`.
      const next: Entity[] = [];
      for (let i = 0; i < entities.length; i++) {
        const child = ctx.api.loadedRelations.getOneOrFail(entities[i], step.key);
        if (child != null) next.push(child);
      }
      return next;
    }
    case "m2m": {
      const next = new Set<Entity>();
      for (let i = 0; i < entities.length; i++) {
        addChildren(next, ctx.api.loadedRelations.getMembersOrFail(entities[i], step.key));
      }
      return next.size === 0 ? EMPTY_FROZEN : [...next];
    }
    case "other": {
      const next = new Set<Entity>();
      for (let i = 0; i < entities.length; i++) {
        addChildren(next, getRawChildValue(entities[i], step));
      }
      return next.size === 0 ? EMPTY_FROZEN : [...next];
    }
  }
}

/** Skip new entities even on `forceReload` because they have no database rows to load. */
function needsRelationLoad(ctx: PopulateContext, entity: Entity, key: string): boolean {
  return (
    !getInstanceData(entity).isNewEntity && (ctx.opts.forceReload || !ctx.api.loadedRelations.isLoaded(entity, key))
  );
}

/**
 * Returns `true` if `relation` is already loaded (unless `forceReload` is true). Otherwise calls `preload()`
 * synchronously and returns `true` if preloaded data is available.
 */
function isAlreadyLoadedOrPreloaded(relation: any, forceReload: boolean | undefined): boolean {
  if (relation.isLoaded && !forceReload) return true;
  if (relation.isPreloaded) {
    relation.preload();
    return true;
  }
  return false;
}

/** Calls `preload()` on every queued relation after its batch query finishes. */
function preloadAll(relations: readonly { preload(): void }[]): void {
  for (let i = 0; i < relations.length; i++) {
    relations[i].preload();
  }
}

/**
 * Preloads uncreated `m2o` relations when the batch query did not return their target.
 *
 * A target row can be missing if another transaction deleted it after the child loaded, Postgres RLS hid it, or
 * the column has no FK constraint. Calling `preload()` caches `undefined` so `.get` does not throw "was not loaded".
 */
function checkNotFoundM2os(api: EntityManagerInternalApi, step: CompiledM2oStep, entities: readonly Entity[]): void {
  const key = step.key;
  for (let i = 0; i < entities.length; i++) {
    const entity = entities[i];
    const peeked = peekCompiledM2o(entity, step, api);
    if (isUnloadedM2o(peeked)) {
      (entity as any)[key].preload();
    } else if (peeked === m2oNotPeekable) {
      // A concurrent caller may have accessed `entity[key]` during the batch load without loading it.
      const rel = (entity as any)[key];
      if (!rel.isLoaded) rel.preload();
    }
  }
}

/** A single loaded child entity or a collection's zero-copy backing array or `Set`. */
type ChildrenEntities = Entity | readonly Entity[] | ReadonlySet<Entity>;

/**
 * Returns the loaded child entity, array, or set for a `CompiledOtherStep`, or `undefined` when the relation is
 * unset or absent.
 *
 * Returns single entities directly instead of wrapping them in an array. Collection results are unsorted backing
 * storage and include deleted members.
 */
function getRawChildValue(entity: Entity, step: CompiledOtherStep): ChildrenEntities | null | undefined {
  const relation = step.isPoly ? getRelationFromMaybePolyKey(entity, step.key) : (entity as any)[step.key];
  if (!relation) return undefined;
  // `loadedMembers` is zero-copy (returns the collection's backing array or `Set` directly), so `em.populate`
  // skips copying, filtering, sorting, and freezing collection views. It includes deleted rows and bypasses
  // visibility hooks, matching `getWithDeleted` in trusted context.
  const members = (relation as { loadedMembers?: readonly Entity[] | ReadonlySet<Entity> }).loadedMembers;
  if (members !== undefined) return members;
  // Population runs in trusted context, so these getters return all values regardless of visibility.
  return "getWithDeleted" in relation ? relation.getWithDeleted : relation.get;
}

/** Adds a single entity, array, or set of entities to `out`, ignoring `null` and `undefined`. */
function addChildren(out: Set<Entity>, value: ChildrenEntities | null | undefined): void {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) out.add(value[i]);
  } else if (value instanceof Set) {
    value.forEach((e) => out.add(e));
  } else if (value != null) {
    out.add(value as Entity);
  }
}

/**
 * Returns the hydrated entities in `IdentityMap` for deduplicated `uniqueDbIds`, skipping IDs with no hydrated
 * entity (see `checkNotFoundM2os`).
 */
function collectEntitiesByDbIds(
  api: EntityManagerInternalApi,
  meta: EntityMetadata,
  uniqueDbIds: readonly DbId[],
): Entity[] {
  const out = new Array<Entity>(uniqueDbIds.length);
  let len = 0;
  for (let i = 0; i < uniqueDbIds.length; i++) {
    const entity = api.getEntityByDbId(meta, uniqueDbIds[i]);
    if (entity !== undefined) out[len++] = entity;
  }
  out.length = len;
  return out;
}

/**
 * Returns the common `EntityMetadata` across non-empty `entities`.
 *
 * Returns `entities[0]`'s metadata when every entity shares it, and `getBaseMeta(firstMeta)` when entities mix
 * subtypes in one hierarchy. Returns `undefined` when entities belong to unrelated root types.
 */
function resolvePlanMeta(entities: readonly Entity[]): EntityMetadata | undefined {
  const firstMeta = getInstanceData(entities[0]).metadata;
  let base: EntityMetadata | undefined;
  for (let i = 1; i < entities.length; i++) {
    const entityMeta = getInstanceData(entities[i]).metadata;
    if (entityMeta === firstMeta) continue;
    base ??= getBaseMeta(firstMeta);
    if (getBaseMeta(entityMeta) !== base) return undefined;
  }
  return base ?? firstMeta;
}
