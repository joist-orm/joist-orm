import { type Entity } from "src/Entity.ts";
import { isLoaded } from "src/index.ts";
import type { LoadHint, Loaded } from "src/loading/loadHints.ts";
import { lazyField } from "src/newEntity.ts";
import { CustomReference } from "src/relations/CustomReference.ts";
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
  return lazyField((entity: T) => {
    return CustomReference.create<T, U, N>(entity, {
      load: (entity, opts) => entity.em.populate(entity, { hint: loadHint, ...opts }),
      get: () => get(entity as Loaded<T, H>),
      isLoaded: () => isLoaded(entity, loadHint as LoadHint<T>, true),
      loadHint,
    });
  });
}
