import { type Entity } from "src/Entity.ts";
import { lazyField } from "src/newEntity.ts";
import type { Reacted, ShallowReactiveHint } from "src/reactivity/reactiveHints.ts";
import { AbstractPropertyImpl } from "src/relations/AbstractPropertyImpl.ts";
import type { PropertyT } from "src/relations/PropertySymbols.ts";

/**
 * A `ReactiveGetter` is a getter that declares what primitive fields it depends on.
 *
 * This is very similar to a `ReactiveProperty`, except because it's limited to
 * only immediate fields on the entity, it can always have `.get` called, and doesn't
 * need to be loaded.
 *
 * The benefit over a pure getter is that `ReactiveGetter` can be used in reactive
 * rules and reactive fields, which would otherwise need to use `fullNonReactiveAccess`
 * to access getter, and risk missing reactivity.
 */
export interface ReactiveGetter<T extends Entity, V> {
  [PropertyT]: T;
  get: V;
}

/**
 * The opts for one `ReactiveGetter` on one entity type, i.e. `Author.fullName`.
 *
 * That type's entities share one opts object; see `lazyField`.
 */
interface ReactiveGetterOpts<T extends Entity, H extends ShallowReactiveHint<T>, V> {
  readonly fieldName: string;
  readonly hint: H;
  readonly fn: (entity: Reacted<T, H>) => V;
}

/** Creates a `ReactiveGetter`, for simple "getters" that still trackable for reactivity. */
export function hasReactiveGetter<T extends Entity, const H extends ShallowReactiveHint<T>, V>(
  _fieldName: keyof T & string,
  hint: H,
  fn: (entity: Reacted<T, H>) => V,
): ReactiveGetter<T, V> {
  let opts: ReactiveGetterOpts<T, H, V> | undefined;
  return lazyField((entity: T, fieldName: string) => {
    opts ??= { fieldName, hint, fn };
    return new ReactiveGetterImpl(entity, opts);
  });
}

export class ReactiveGetterImpl<T extends Entity, const H extends ShallowReactiveHint<T>, V>
  extends AbstractPropertyImpl<T>
  implements ReactiveGetter<T, V>
{
  declare [PropertyT]: T;

  readonly #opts: ReactiveGetterOpts<T, H, V>;

  constructor(entity: T, opts: ReactiveGetterOpts<T, H, V>) {
    super(entity);
    this.#opts = opts;
  }

  get get(): V {
    return this.#opts.fn(this.entity as any);
  }

  // Internal API

  get fieldName(): string {
    return this.#opts.fieldName;
  }

  get reactiveHint(): H {
    return this.#opts.hint;
  }
}

/** Type guard utility for determining if an entity field is a ReactiveGetter. */
export function isReactiveGetter(maybeReactiveGetter: any): maybeReactiveGetter is ReactiveGetter<any, any> {
  return maybeReactiveGetter instanceof ReactiveGetterImpl;
}
