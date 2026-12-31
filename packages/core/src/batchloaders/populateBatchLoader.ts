import { getDbId, getForeignKeyDbId, getInstanceData } from "src/BaseEntity.ts";
import { type BatchLoader } from "src/batchloaders/BatchLoader.ts";
import { loadBatchLoader } from "src/batchloaders/loadBatchLoader.ts";
import { type ManyToManyBatchKey, manyToManyBatchLoader } from "src/batchloaders/manyToManyBatchLoader.ts";
import { oneToManyBatchLoader } from "src/batchloaders/oneToManyBatchLoader.ts";
import { oneToOneBatchLoader } from "src/batchloaders/oneToOneBatchLoader.ts";
import { queueSqlJoinLoad } from "src/batchloaders/sqlJoinBatchLoader.ts";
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
import { hintKey } from "src/normalizeHints.ts";
import { hasBeforeGetField } from "src/PluginManager.ts";
import { getRelationFromMaybePolyKey } from "src/reactivity/reactiveHints.ts";
import { EMPTY_FROZEN, fail, maybeDedupe } from "src/utils.ts";

export const populateOperation = "populate";

/**
 * Returns the `BatchLoader` for populating `hint` on entities of type `meta`.
 *
 * Each `(meta, hint, forceReload)` combination gets its own batch so `populateBatchLoader` compiles `hint` once for
 * the whole batch. Separate batches also prevent a derived relation's `.load()` from deadlocking when it calls
 * `em.populate` for its own dependencies. Concurrent calls with different hints still coalesce overlapping SQL
 * queries at the relation batchloaders.
 *
 * I.e. `em.populate(a1, "books")` and `em.populate(a2, { books: "reviews" })` run in separate populate batches, but
 * both hit the same `oneToManyBatchLoader` tick. Joist loads both authors in one `books` query, and only `a2`'s
 * books go on to load `reviews`.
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
      noBeforeGetField: (api.pluginManager.fieldReadHooks & hasBeforeGetField) === 0,
      forceReload: opts.forceReload,
      opts,
    };
    await populateCompiledLayer(ctx, entities, plan);
  });
}

/** `populateCompiledLayer` passes this shared batch state to each step populator. */
type PopulateContext = {
  readonly em: EntityManager;
  readonly api: EntityManagerInternalApi;
  readonly noBeforeGetField: boolean;
  readonly forceReload: boolean | undefined;
  readonly opts: { forceReload?: boolean };
};

/**
 * Defines how `populateCompiledLayer` populates one `CompiledHintStep` kind across a batch of entities.
 *
 * Each step kind puts its per-entity loops in synchronous `load` and `collectChildren` methods. Synchronous methods
 * let V8 avoid async-function overhead in the hot loops while `populateCompiledLayer` stays generic.
 */
type StepPopulator<S extends CompiledHintStep = CompiledHintStep> = {
  /** Queues unloaded relations for `entities` into `promises`, wiring results once each batch settles. */
  load(ctx: PopulateContext, entities: readonly Entity[], step: S, promises: Promise<unknown>[]): void;
  /**
   * Returns the unique loaded child entities of `step` across unique `entities` so the next layer can populate
   * `step.nested`.
   */
  collectChildren(ctx: PopulateContext, entities: readonly Entity[], step: S): readonly Entity[];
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
    const step = steps[s];
    stepPopulators[step.kind].load(ctx, entities, step as never, promises);
  }
  if (promises.length > 0) await Promise.all(promises);

  let nestedPromises: Promise<void>[] | undefined;
  for (let s = 0; s < steps.length; s++) {
    const step = steps[s];
    if (step.nested === undefined) continue;
    const nextEntities = stepPopulators[step.kind].collectChildren(ctx, entities, step as never);
    if (nextEntities.length === 0) continue;
    (nestedPromises ??= []).push(populateCompiledLayer(ctx, nextEntities, step.nested));
  }
  if (nestedPromises !== undefined) await Promise.all(nestedPromises);
}

const m2oPopulator: StepPopulator<CompiledM2oStep> = {
  load(ctx, entities, step, promises) {
    const { em, api, noBeforeGetField, forceReload, opts } = ctx;
    let dbIds: DbId[] | undefined;
    let relationsToPreload: { preload(): void }[] | undefined;
    let peekedM2oEntities: Entity[] | undefined;

    for (let i = 0; i < entities.length; i++) {
      const entity = entities[i];
      // Peek uncreated `m2o`s directly from the identity map to avoid allocating `ManyToOneReference` wrappers.
      // Skip peeking on `forceReload` (which must bypass the identity map) or when a `beforeGetField` hook must run.
      if (!forceReload && noBeforeGetField) {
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
      if (isAlreadyLoadedOrPreloaded(relation, forceReload)) continue;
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
  },

  collectChildren(ctx, entities, step) {
    const { api, noBeforeGetField, forceReload } = ctx;
    const next = new Set<Entity>();
    for (let i = 0; i < entities.length; i++) {
      const entity = entities[i];
      if (!forceReload && noBeforeGetField) {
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
  },
};

type ReverseRelationStep = CompiledO2mStep | CompiledO2oStep | CompiledM2mStep;

const o2mPopulator: StepPopulator<CompiledO2mStep> = {
  load: loadReverseRelation,
  collectChildren(ctx, entities, step) {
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
  },
};

const o2oPopulator: StepPopulator<CompiledO2oStep> = {
  load: loadReverseRelation,
  collectChildren(ctx, entities, step) {
    // Each child's FK points to at most one parent, and `entities` are unique, so skip allocating a `Set`.
    const next: Entity[] = [];
    for (let i = 0; i < entities.length; i++) {
      const child = ctx.api.loadedRelations.getOneOrFail(entities[i], step.key);
      if (child != null) next.push(child);
    }
    return next;
  },
};

const m2mPopulator: StepPopulator<CompiledM2mStep> = {
  load: loadReverseRelation,
  collectChildren(ctx, entities, step) {
    const next = new Set<Entity>();
    for (let i = 0; i < entities.length; i++) {
      addChildren(next, ctx.api.loadedRelations.getMembersOrFail(entities[i], step.key));
    }
    return next.size === 0 ? EMPTY_FROZEN : [...next];
  },
};

const otherPopulator: StepPopulator<CompiledOtherStep> = {
  load(ctx, entities, step, promises) {
    const { forceReload, opts } = ctx;
    for (let i = 0; i < entities.length; i++) {
      const entity = entities[i];
      const relation = step.isPoly ? getRelationFromMaybePolyKey(entity, step.key) : (entity as any)[step.key];
      if (!relation || typeof relation.load !== "function") {
        if (step.isPoly) continue;
        throw new Error(`Invalid load hint '${step.key}' on ${entity}`);
      }
      if (isAlreadyLoadedOrPreloaded(relation, forceReload)) continue;
      // Derived relations and properties customize populate loading via `PopulateLoadable.loadForPopulate`.
      promises.push(
        typeof relation.loadForPopulate === "function" ? relation.loadForPopulate(opts) : relation.load(opts),
      );
    }
  },

  collectChildren(_ctx, entities, step) {
    const next = new Set<Entity>();
    for (let i = 0; i < entities.length; i++) {
      addChildren(next, getRawChildValue(entities[i], step));
    }
    return next.size === 0 ? EMPTY_FROZEN : [...next];
  },
};

const stepPopulators: {
  [K in CompiledHintStep["kind"]]: StepPopulator<Extract<CompiledHintStep, { kind: K }>>;
} = {
  m2o: m2oPopulator,
  o2m: o2mPopulator,
  o2o: o2oPopulator,
  m2m: m2mPopulator,
  other: otherPopulator,
};

/**
 * Queues unloaded `o2m`, `o2o`, or `m2m` relations for `entities` in one `loadAll()` batch call.
 *
 * The batchloader delivers results directly to existing relation wrappers or stores them in `#loadedRelations` for
 * uninstantiated relations. We skip new entities even on `forceReload` because they have no database rows to load.
 */
function loadReverseRelation(
  ctx: PopulateContext,
  entities: readonly Entity[],
  step: ReverseRelationStep,
  promises: Promise<unknown>[],
): void {
  const { em, api, forceReload } = ctx;
  let parents: Entity[] | undefined;
  let m2mKeys: ManyToManyBatchKey[] | undefined;
  const m2mColumnName = step.kind === "m2m" ? step.m2mMeta.columnName : undefined;

  for (let i = 0; i < entities.length; i++) {
    const entity = entities[i];
    if (getInstanceData(entity).isNewEntity) continue;
    if (!forceReload && api.loadedRelations.isLoaded(entity, step.key)) continue;
    if (m2mColumnName !== undefined) (m2mKeys ??= []).push({ columnName: m2mColumnName, entity });
    else (parents ??= []).push(entity);
  }

  if (step.kind === "m2m") {
    if (m2mKeys !== undefined) promises.push(manyToManyBatchLoader(em, step.m2mMeta).loadAll(m2mKeys));
  } else if (parents !== undefined) {
    const loader =
      step.kind === "o2m"
        ? oneToManyBatchLoader(em, step.ownerMeta, step.field)
        : oneToOneBatchLoader(em, step.ownerMeta, step.field);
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
        () => stepPopulators[step.kind].collectChildren(ctx, parents, step as never),
        promises,
      );
    } else {
      promises.push(firstHopPromise);
    }
  }
}

/** Returns whether `em.populate` can run parallel SQL-join loads for `ctx` instead of per-hop loading. */
function canRunSqlJoinLoad(ctx: PopulateContext): boolean {
  return (
    // SQL-join delivery skips already-loaded relations, so `forceReload` must reload per hop.
    !ctx.forceReload &&
    // SQL-join delivery writes to `#loadedRelations` directly, which would bypass `beforeGetField` hooks.
    ctx.noBeforeGetField &&
    // Postgres does not have uncommitted writes or percolation edits yet, so SQL joins would miss moved children.
    !ctx.api.hasPendingWrites &&
    ctx.api.pendingPercolate.isEmpty &&
    // Joined intermediate tables bypass `beforeFind` hooks for those intermediate entity types.
    !ctx.api.pluginManager.hasHook("beforeFind")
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
