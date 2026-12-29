import {
  type Collection,
  CustomCollection,
  type Entity,
  type Lens,
  getLensPath,
  getMetadata,
  isLensLoadedPath,
  lensPathToLoadHint,
  lensToPath,
} from "src/index.ts";
import { loadLensPathAsync } from "src/loading/loadLens.ts";
import { lazyField } from "src/newEntity.ts";
import type { CustomCollectionOpts } from "src/relations/CustomCollection.ts";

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
  const loadHint = lensPathToLoadHint<T>(paths);
  // Share one options object across all entities so `lazyField` does not allocate closures for each instance.
  const opts: CustomCollectionOpts<T, U> = {
    // Call `loadLensPathAsync` instead of `loadLensPath`. `CustomCollection.load` already checked `isLoaded`
    // and chains `.then(...)`, which throws if `loadLensPath` returns a non-Promise synchronously.
    load: (entity, loadOpts) => loadLensPathAsync(getMetadata(entity), entity, paths, loadOpts),
    get: (entity) => getLensPath(getMetadata(entity), entity, paths),
    isLoaded: (entity) => isLensLoadedPath(entity, paths),
    loadHint,
  };
  return lazyField((entity: T) => CustomCollection.create<T, U>(entity, opts));
}
