import type { Entity } from "src/Entity.ts";
import { getEmInternalApi } from "src/EntityManager.ts";

type Preloadable = { entity: Entity; fieldName: string; isLoaded: boolean; hasBeenSet?: boolean };

/** Returns whether the relation can use preloaded data instead of querying the database. */
export function isPreloaded(relation: Preloadable): boolean {
  // once a relation is loaded, ignore its preloaded data b/c it might be stale/missing post-preload
  // mutations; unless this is em.refresh which clears the preload cache & so then it really does
  // have the latest data
  return (!relation.isLoaded || relation.entity.em.isRefreshing) && lookup(relation) !== undefined;
}

/** Returns the preloaded data and invalidates caches that depend on the relation's previous value. */
export function getPreloadedForLoad<U>(relation: Preloadable): U[] | undefined {
  const values = lookup<U>(relation);
  // Replacing a loaded relation can change the members of a cached custom or recursive collection.
  if (values) getEmInternalApi(relation.entity.em).cacheManager.invalidateForceReload(relation);
  return values;
}

/** Looks up the relation's preloaded rows without invalidating caches. */
function lookup<U>(relation: Preloadable): U[] | undefined {
  const { entity, fieldName } = relation;
  // New entities have no database rows to preload. An empty array means a query found no members.
  if (entity.isNewEntity) return undefined;
  return getEmInternalApi(entity.em).getPreloadedRelation<U>(entity.idTagged, fieldName);
}
