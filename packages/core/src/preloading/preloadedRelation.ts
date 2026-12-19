import type { Entity } from "src/Entity.ts";
import { getEmInternalApi } from "src/EntityManager.ts";

type Preloadable = { entity: Entity; fieldName: string; isLoaded: boolean };

/** Returns whether the relation can use preloaded data instead of querying the database. */
export function isPreloaded(relation: Preloadable): boolean {
  // If the relation is already loaded, `forceReload` must ignore rows left over from the first load.
  // I.e. if `book.image` was empty, reusing that result would hide a cover another writer just added.
  // `em.refresh()` clears the preload cache first, so we can reuse any rows it fetched with the entity.
  return (!relation.isLoaded || relation.entity.em.isRefreshing) && lookup(relation) !== undefined;
}

/** Returns the preloaded data and invalidates caches that depend on the relation's previous value. */
export function getPreloadedForLoad<U>(relation: Preloadable): U[] | undefined {
  const values = lookup<U>(relation);
  // Replacing a loaded relation can change the members of a cached custom or recursive collection.
  if (values) getEmInternalApi(relation.entity.em).isLoadedCache.resetOnForceReload(relation);
  return values;
}

/** Looks up the relation's preloaded rows without invalidating caches. */
function lookup<U>(relation: Preloadable): U[] | undefined {
  const { entity, fieldName } = relation;
  // New entities have no database rows to preload. An empty array means a query found no members.
  if (entity.isNewEntity) return undefined;
  return getEmInternalApi(entity.em).getPreloadedRelation<U>(entity.idTagged, fieldName);
}
