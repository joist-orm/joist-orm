import { type Entity } from "src/Entity.ts";
import { isLoaded } from "src/index.ts";
import type { LoadHint, Loaded } from "src/loading/loadHints.ts";
import { lazyField } from "src/newEntity.ts";
import { CustomReference, type CustomReferenceOpts } from "src/relations/CustomReference.ts";
import { type Reference } from "src/relations/Reference.ts";

/**
 * Creates a CustomReference that can conditionally walk across references in the object graph.
 *
 * I.e. A BookReview "has one author" through the `review -> book -> author` relation.
 *
 * Because this is based on `CustomReference`, it will work in populates, i.e. `em.populate(review, "author")`.
 */
export function hasOneDerived<
  T extends Entity,
  U extends Entity,
  N extends never | undefined,
  V extends U | N,
  const H extends LoadHint<T>,
>(loadHint: H, get: (entity: Loaded<T, H>) => V): Reference<T, U, N> {
  // Share one options object across all entities so `lazyField` does not allocate closures for each instance.
  const opts: CustomReferenceOpts<T, U, N> = {
    load: (entity, loadOpts) => entity.em.populate(entity, { hint: loadHint, ...loadOpts }),
    get: (entity) => get(entity as Loaded<T, H>),
    isLoaded: (entity) => isLoaded(entity, loadHint as LoadHint<T>),
    loadHint,
  };
  return lazyField((entity: T) => CustomReference.create<T, U, N>(entity, opts));
}
