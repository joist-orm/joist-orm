import type { Entity } from "src/Entity.ts";
import { getEmInternalApi } from "src/EntityManager.ts";

type Preloadable = { entity: Entity; fieldName: string; isLoaded: boolean; hasBeenSet?: boolean };

/** Returns whether the relation can use preloaded data instead of querying the database. */
export function isPreloaded(relation: Preloadable): boolean {
  // once a relation is loaded, ignore its preloaded data b/c it might be stale/missing post-preload
  // mutations; unless this is em.refresh which clears the preload cache & so then it really does
  // have the latest data
  const { entity, fieldName } = relation;
  // New entities have no database rows to preload.
  if (entity.isNewEntity) return false;
  // An empty array means a query found no members, so check `!== undefined`.
  return (
    (!relation.isLoaded || entity.em.isRefreshing) &&
    getEmInternalApi(entity.em).getPreloadedRelation(entity, fieldName) !== undefined
  );
}

/**
 * Returns preloaded data via `takePreloadedRelation`, or `undefined` for new or unpreloaded relations.
 * Invalidates caches that depend on the relation's previous value.
 */
export function getPreloadedForLoad<U extends Entity = Entity>(relation: Preloadable): readonly U[] | undefined {
  const { entity, fieldName } = relation;
  // New entities have no database rows to preload.
  if (entity.isNewEntity) return undefined;
  const api = getEmInternalApi(entity.em);
  const values = api.takePreloadedRelation<U>(entity, fieldName);
  // Replacing a loaded relation can change the members of a cached custom or recursive collection.
  if (values) api.cacheManager.invalidateForceReload(relation);
  return values;
}
