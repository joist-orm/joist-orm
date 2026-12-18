import type { Entity } from "src/Entity.ts";
import { getEmInternalApi } from "src/EntityManager.ts";

type Preloadable = { entity: Entity; fieldName: string; isLoaded: boolean };

/** Only em.refresh clears prior batches before reloading. A standalone forceReload needs fresh rows. */
export function isPreloaded(relation: Preloadable): boolean {
  return (!relation.isLoaded || relation.entity.em.isRefreshing) && lookup(relation) !== undefined;
}

/** Replacing a loaded relation can change the members of a cached custom or recursive collection. */
export function getPreloadedForLoad<U>(relation: Preloadable): U[] | undefined {
  const values = lookup<U>(relation);
  if (values && relation.isLoaded) getEmInternalApi(relation.entity.em).isLoadedCache.resetNaive();
  return values;
}

/** New entities have no database rows to preload. An empty array means a query found no members. */
function lookup<U>(relation: Preloadable): U[] | undefined {
  const { entity, fieldName } = relation;
  if (entity.isNewEntity) return undefined;
  return getEmInternalApi(entity.em).getPreloadedRelation<U>(entity.idTagged, fieldName);
}
