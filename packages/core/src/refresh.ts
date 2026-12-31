import { getDbId } from "src/BaseEntity.ts";
import { loadBatchLoader } from "src/batchloaders/loadBatchLoader.ts";
import { type Entity, isEntity } from "src/Entity.ts";
import { type EntityManager, appendStack } from "src/EntityManager.ts";
import { getMetadata } from "src/EntityMetadata.ts";
import { getRelations } from "src/index.ts";
import { isDeleted } from "src/InstanceData.ts";
import { type AbstractRelationImpl } from "src/relations/AbstractRelationImpl.ts";
import { CustomCollection } from "src/relations/CustomCollection.ts";
import { CustomReference } from "src/relations/CustomReference.ts";
import { ReactiveManyToManyImpl } from "src/relations/ReactiveManyToMany.ts";
import { ReactiveReferenceImpl } from "src/relations/ReactiveReference.ts";
import { isReadOnlyCollection } from "src/relations/ReadOnlyCollection.ts";
import { partition } from "src/utils.ts";

/**
 * Refreshes `initialEntities` and their relations from the database.
 *
 * Runs in three phases:
 * 1. Snapshot loaded relations on `initialEntities`, re-fetch their rows, and force-reload built-in relations.
 * 2. When `deepLoad` is true, crawl newly discovered entities from built-in relations without re-fetching their
 *    just-hydrated rows or passing `forceReload`.
 * 3. Refresh custom, reactive, and recursive relations once every built-in relation is fresh.
 */
export async function refreshEntities(
  em: EntityManager<any, any, any>,
  initialEntities: readonly Entity[],
  opts: { deepLoad: boolean; refreshAll: boolean },
): Promise<void> {
  const { deepLoad, refreshAll } = opts;
  // Snapshot and deduplicate `initialEntities` before any `await`, because `refreshAll` passes the live
  // `IdentityMap.entities` array, which grows as Step 1 hydrates newly discovered rows.
  const seen = new Set<Entity>(initialEntities);
  const customToRefresh: AbstractRelationImpl<any, any>[] = [];

  // 1. Refresh pre-existing entities first because only they can hold stale row data or loaded relations.
  // `em.populate` can load an m2o target without instantiating the m2o reference object. Call `getRelations`
  // before refreshing each entity's row so we instantiate those references and check `isLoaded` against the
  // pre-refresh FKs. Otherwise, suppose `em.populate(b1, "author")` loaded `a1` without creating `b1.author`,
  // and another process changed `author_id` to an unloaded `a2`. If we refreshed `b1`'s row first,
  // `b1.author.isLoaded` would return false and we would skip loading `a2`.
  const initialEntries = [...seen]
    .filter((e) => getDbId(e) !== undefined && !e.isDeletedEntity)
    .map((entity) => ({
      entity,
      relations: getRelations(entity).filter((r) => deepLoad || r.isLoaded),
    }));
  await Promise.all(
    initialEntries.map((entry) => {
      const { entity } = entry;
      const dbId = getDbId(entity)!;
      const loader = loadBatchLoader(em, getMetadata(entity), true);
      return loader.load(dbId).catch(function refresh(err) {
        throw appendStack(err, new Error());
      });
    }),
  );

  // Defer custom, reactive, and recursive relations until every built-in pass finishes. Otherwise a custom
  // relation could read an unrefreshed built-in relation or query deeper relations before `deepLoad` loads them.
  const [initialCustom, initialBuiltin] = partition(
    initialEntries.filter((entry) => !isDeleted(entry.entity)).flatMap((entry) => entry.relations),
    isCustomRelation,
  );
  customToRefresh.push(...initialCustom);
  await loadRefreshBuiltins(initialBuiltin, initialCustom, refreshAll, true);

  // 2. If deep loading, crawl newly discovered entities from built-in relations until no new entities arrive.
  // Each entity discovered here was just hydrated from Postgres, so skip re-fetching its row and omit
  // `forceReload` on its relations. We skip crawling custom, reactive, and recursive relations because they
  // derive from built-in relations, which this loop already walks.
  if (deepLoad) {
    let todo = collectUnseenTargets(initialBuiltin, seen);
    while (todo.length > 0) {
      const relations = todo
        .filter((e) => getDbId(e) !== undefined && !e.isDeletedEntity)
        .flatMap((entity) => getRelations(entity));
      const [custom, builtin] = partition(relations, isCustomRelation);
      customToRefresh.push(...custom);
      await loadRefreshBuiltins(builtin, custom, refreshAll, false);
      todo = collectUnseenTargets(builtin, seen);
    }
  }

  // 3. Refresh custom, reactive, and recursive relations once every built-in relation is fresh.
  // A partial refresh (`em.refresh(author)`) passes `forceReload: true` because step 1 skipped intermediate
  // entities (i.e. `author.books`, whose `reviews` may be stale). A whole-EM refresh already refreshed every
  // loaded built-in relation above, so we skip `forceReload: true` to avoid duplicate queries. We call
  // `recalc()` on reactive relations because `load()` without `forceReload` would return stored values.
  await Promise.all(
    customToRefresh.map((r) => {
      if (!refreshAll) {
        return r.load({ forceReload: true });
      } else if (r instanceof ReactiveReferenceImpl || r instanceof ReactiveManyToManyImpl) {
        return r.recalc();
      } else {
        return r.load();
      }
    }),
  );
}

/** Loads built-in relations for one `em.refresh` pass (plus `ReactiveManyToMany` join rows on whole-EM refresh). */
async function loadRefreshBuiltins(
  builtin: readonly AbstractRelationImpl<any, any>[],
  custom: readonly AbstractRelationImpl<any, any>[],
  refreshAll: boolean,
  forceReload: boolean,
): Promise<void> {
  const loadOpts = forceReload ? ({ forceReload: true } as const) : undefined;
  const loads: Promise<unknown>[] = [];
  for (const r of builtin) {
    // When an unloaded reference's target is already in memory, preload the reference to skip a promise.
    // We still pass already-loaded references to `load(loadOpts)` so the initial pass force-reloads them.
    if (r.isPreloaded && !r.isLoaded) {
      r.preload();
    } else {
      loads.push(r.load(loadOpts));
    }
  }
  // On a whole-EM refresh, reload each `ReactiveManyToMany`'s stored join rows with built-in relations so it
  // shares one query with the inverse side. If `JoinRows` stayed stale, `recalc()` afterward would diff against
  // old rows and queue false pending changes. Partial refreshes skip this because `load({ forceReload: true })`
  // already reloads the join table.
  if (refreshAll) {
    for (const r of custom) {
      if (r instanceof ReactiveManyToManyImpl) {
        loads.push(r.loadJoinRows(forceReload));
      }
    }
  }
  if (loads.length > 0) await Promise.all(loads);
}

/** Collects newly discovered entities from loaded `builtin` relations and marks them in `seen`. */
function collectUnseenTargets(builtin: readonly AbstractRelationImpl<any, any>[], seen: Set<Entity>): Entity[] {
  const next: Entity[] = [];
  for (const r of builtin) {
    if (!("get" in r)) continue;
    const value = (r as any).get;
    if (Array.isArray(value)) {
      for (const v of value) {
        if (isEntity(v) && !seen.has(v)) {
          seen.add(v);
          next.push(v);
        }
      }
    } else if (isEntity(value) && !seen.has(value)) {
      seen.add(value);
      next.push(value);
    }
  }
  return next;
}

function isCustomRelation(r: AbstractRelationImpl<any, any>): boolean {
  return (
    r instanceof CustomCollection ||
    r instanceof CustomReference ||
    r instanceof ReactiveReferenceImpl ||
    r instanceof ReactiveManyToManyImpl ||
    // Recursive collections also walk other relations. Refreshing them alongside an in-flight
    // mentor reference can cache the old ancestor path even after the new mentors arrive.
    isReadOnlyCollection(r)
  );
}
