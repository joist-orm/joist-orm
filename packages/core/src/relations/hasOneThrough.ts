import {
  CustomReference,
  type Entity,
  type Lens,
  type Reference,
  getLensPath,
  getMetadata,
  isLensLoadedPath,
  lensPathToLoadHint,
  lensToPath,
} from "src/index.ts";
import { loadLensPathAsync } from "src/loading/loadLens.ts";
import { lazyField } from "src/newEntity.ts";
import type { CustomReferenceOpts } from "src/relations/CustomReference.ts";

/**
 * Creates a CustomReference that will walk across references in the object graph.
 *
 * I.e. A BookReview "has one author" through the `review -> book -> author` relation.
 *
 * Because this is based on `CustomReference`, it will work in populates, i.e. `em.populate(review, "author")`.
 */
export function hasOneThrough<T extends Entity, U extends Entity, N extends never | undefined, V extends U | N>(
  lens: (lens: Lens<T>) => Lens<V>,
): Reference<T, U, N> {
  const paths = lensToPath(lens);
  const loadHint = lensPathToLoadHint<T>(paths);
  // Share one options object across all entities so `lazyField` does not allocate closures for each instance.
  const opts: CustomReferenceOpts<T, U, N> = {
    // Call `loadLensPathAsync` instead of `loadLensPath` because `CustomReference.load` already checked `isLoaded` and expects a Promise.
    load: (entity, loadOpts) => loadLensPathAsync(getMetadata(entity), entity, paths, loadOpts),
    get: (entity) => getLensPath(getMetadata(entity), entity, paths),
    isLoaded: (entity) => isLensLoadedPath(entity, paths),
    loadHint,
  };
  return lazyField((entity: T) => CustomReference.create<T, U, N>(entity, opts));
}
