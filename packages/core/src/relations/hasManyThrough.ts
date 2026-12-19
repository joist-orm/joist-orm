import {
  type Collection,
  type Entity,
  type Lens,
  getLensPath,
  getMetadata,
  hasCustomCollection,
  isLensLoadedPath,
  lensPathToLoadHint,
  lensToPath,
  loadLensPath,
} from "src/index.ts";

/**
 * Creates a CustomCollection that will walk across references in the object graph.
 *
 * I.e. An Author "has many reviews" through the `author -> books -> reviews` relation.
 *
 * Because this is based on `CustomCollection`, it will work in populates, i.e. `em.populate(author, "reviews")`.
 */
export function hasManyThrough<T extends Entity, U extends Entity>(
  lens: (lens: Lens<T>) => Lens<U, U[]>,
): Collection<T, U> {
  const paths = lensToPath(lens);
  return hasCustomCollection<T, U>({
    load: (entity, opts) => loadLensPath(entity, paths, opts),
    get: (entity) => getLensPath(getMetadata(entity), entity, paths),
    isLoaded: (entity) => isLensLoadedPath(entity, paths),
    loadHint: lensPathToLoadHint<T>(paths),
  });
}
