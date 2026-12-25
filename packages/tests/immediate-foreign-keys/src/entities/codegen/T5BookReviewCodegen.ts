import {
  BaseEntity,
  type Changes,
  ConfigApi,
  type DeepPartialOrNull,
  type EntityFilter,
  type EntityGraphQLFilter,
  type EntityMetadata,
  failNoIdYet,
  type FilterOf,
  type Flavor,
  getColdField,
  type GraphQLFilterOf,
  hasOne,
  type IdOf,
  isLoaded,
  type JsonPayload,
  keyToTaggedId,
  type Lens,
  type Loaded,
  type LoadHint,
  loadLens,
  type ManyToOneReference,
  newChangesProxy,
  newRequiredRule,
  newScopeFn,
  type OptsOf,
  type OrderBy,
  type PartialOrNull,
  type Scope,
  setField,
  setOpts,
  type TaggedId,
  toJSON,
  type ToJsonHint,
  updatePartial,
  type ValidJsonHint,
  type ValidLoadHint,
  type ValueFilter,
  type ValueGraphQLFilter,
} from "joist-orm";
import type { Context } from "src/context";
import {
  type Entity,
  EntityManager,
  newT5BookReview,
  type T5Book,
  type T5BookId,
  type T5BookOrder,
  type T5BookReview,
  t5BookReviewMeta,
} from "../entities";

export type T5BookReviewId = Flavor<number, "T5BookReview">;

export interface T5BookReviewFields {
  id: { kind: "primitive"; type: number; unique: true; nullable: never };
  title: { kind: "primitive"; type: string; unique: false; nullable: never; derived: false };
  book: { kind: "m2o"; type: T5Book; nullable: undefined; derived: false };
}

export interface T5BookReviewColumns {
  id: {
    fieldName: "id";
    type: IdOf<T5BookReview>;
    entity: T5BookReview;
    nullable: false;
    insert: "optional";
    update: false;
  };
  title: { type: string; fieldName: "title"; nullable: false; insert: "required"; update: true };
  bookId: { type: IdOf<T5Book>; entity: T5Book; fieldName: "book"; nullable: true; insert: "optional"; update: true };
}

export interface T5BookReviewOpts {
  title: string;
  book?: T5Book | T5BookId | null;
}

export interface T5BookReviewIdsOpts {
  bookId?: T5BookId | null;
}

export interface T5BookReviewFilter {
  id?: ValueFilter<T5BookReviewId, never> | null;
  title?: ValueFilter<string, never>;
  book?: EntityFilter<T5Book, T5BookId, FilterOf<T5Book>, null>;
}

export interface T5BookReviewGraphQLFilter {
  id?: ValueGraphQLFilter<T5BookReviewId>;
  title?: ValueGraphQLFilter<string>;
  book?: EntityGraphQLFilter<T5Book, T5BookId, GraphQLFilterOf<T5Book>, null>;
  bookId?: ValueGraphQLFilter<T5BookId>;
}

export interface T5BookReviewOrder {
  id?: OrderBy;
  title?: OrderBy;
  book?: T5BookOrder;
}

export interface T5BookReviewFactoryExtras {
}

export interface T5BookReviewScopes {
}

export type T5BookReviewScope = Scope<T5BookReview, T5BookReviewScopes>;

export const t5BookReviewConfig = new ConfigApi<T5BookReview, Context>();

export const t5BookReviewScope = newScopeFn<T5BookReview, T5BookReviewScope>("T5BookReview");

t5BookReviewConfig.addRule(newRequiredRule("title"));

declare module "joist-core" {
  interface TypeMap {
    T5BookReview: {
      entityType: T5BookReview;
      filterType: T5BookReviewFilter;
      gqlFilterType: T5BookReviewGraphQLFilter;
      orderType: T5BookReviewOrder;
      optsType: T5BookReviewOpts;
      fieldsType: T5BookReviewFields;
      columnsType: T5BookReviewColumns;
      inheritanceType: never;
      supportsEmExecute: true;
      optIdsType: T5BookReviewIdsOpts;
      factoryExtrasType: T5BookReviewFactoryExtras;
      factoryOptsType: Parameters<typeof newT5BookReview>[1];
    };
  }
}

export abstract class T5BookReviewCodegen extends BaseEntity<EntityManager, number, number> implements Entity {
  static readonly tagName = "tbr";
  static readonly metadata: EntityMetadata<T5BookReview>;

  declare readonly __type: { 0: "T5BookReview" };

  readonly book: ManyToOneReference<T5BookReview, T5Book, undefined> = hasOne();

  get id(): T5BookReviewId {
    return this.idMaybe ?? failNoIdYet("T5BookReview");
  }

  get idMaybe(): T5BookReviewId | undefined {
    return this.idDbMaybe as T5BookReviewId | undefined;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("T5BookReview");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    const id = this.idDbMaybe;
    return id === undefined ? undefined : keyToTaggedId(t5BookReviewMeta, id);
  }

  get idDbMaybe(): number | undefined {
    return (this.__readFields & 2) !== 0 ? this.__values.id : getColdField(this, "id", 1);
  }

  get title(): string {
    return (this.__readFields & 4) !== 0 ? this.__values.title : getColdField(this, "title", 2);
  }

  set title(title: string) {
    setField(this, 2, title);
  }

  /**
   * Partial update taking any subset of the entities fields.
   *
   * Unlike `set`, null is used as a marker to mean "unset this field", and undefined
   * is left as untouched.
   *
   * Collections are exhaustively set to the new values, however,
   * {@link https://joist-orm.io/features/partial-update-apis#incremental-collection-updates | Incremental collection updates} are supported.
   *
   * @example
   * ```
   * entity.setPartial({
   *   firstName: 'foo' // updated
   *   lastName: undefined // do nothing
   *   age: null // unset, (i.e. set it as undefined)
   * });
   * ```
   * @see {@link https://joist-orm.io/features/partial-update-apis | Partial Update APIs} on the Joist docs
   */
  set(opts: Partial<T5BookReviewOpts>): void {
    setOpts(this as any as T5BookReview, opts);
  }

  /**
   * Partial update taking any subset of the entities fields.
   *
   * Unlike `set`, null is used as a marker to mean "unset this field", and undefined
   * is left as untouched.
   *
   * Collections are exhaustively set to the new values, however,
   * {@link https://joist-orm.io/features/partial-update-apis#incremental-collection-updates | Incremental collection updates} are supported.
   *
   * @example
   * ```
   * entity.setPartial({
   *   firstName: 'foo' // updated
   *   lastName: undefined // do nothing
   *   age: null // unset, (i.e. set it as undefined)
   * });
   * ```
   * @see {@link https://joist-orm.io/features/partial-update-apis | Partial Update APIs} on the Joist docs
   */
  setPartial(opts: PartialOrNull<T5BookReviewOpts>): void {
    setOpts(this as any as T5BookReview, opts as OptsOf<T5BookReview>, { partial: true });
  }

  /**
   * Partial update taking any nested subset of the entities fields.
   *
   * Unlike `set`, null is used as a marker to mean "unset this field", and undefined
   * is left as untouched.
   *
   * Collections are exhaustively set to the new values, however,
   * {@link https://joist-orm.io/features/partial-update-apis#incremental-collection-updates | Incremental collection updates} are supported.
   *
   * @example
   * ```
   * entity.setDeepPartial({
   *   firstName: 'foo' // updated
   *   lastName: undefined // do nothing
   *   age: null // unset, (i.e. set it as undefined)
   *   books: [{ title: "b1" }], // create a child book
   * });
   * ```
   * @see {@link https://joist-orm.io/features/partial-update-apis | Partial Update APIs} on the Joist docs
   */
  setDeepPartial(opts: DeepPartialOrNull<T5BookReview>): Promise<void> {
    return updatePartial(this as any as T5BookReview, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<T5BookReview> {
    return newChangesProxy(this) as any;
  }

  /**
   * Traverse from this entity using a lens, and load the result.
   *
   * @see {@link https://joist-orm.io/advanced/lenses | Lens Traversal} on the Joist docs
   */
  load<U, V>(fn: (lens: Lens<T5BookReview>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as T5BookReview, fn, opts);
  }

  populate<const H extends LoadHint<T5BookReview>>(
    opts: { hint: H & ValidLoadHint<T5BookReview, H>; forceReload?: boolean },
  ): Promise<Loaded<T5BookReview, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<T5BookReview>>(
    hint: H & ValidLoadHint<T5BookReview, H>,
  ): Promise<Loaded<T5BookReview, H>>;
  populate<const H extends LoadHint<T5BookReview>, V>(
    opts: { hint: H & ValidLoadHint<T5BookReview, H>; forceReload?: boolean },
    fn: (tbr: Loaded<T5BookReview, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<T5BookReview>, V>(
    hint: H & ValidLoadHint<T5BookReview, H>,
    fn: (tbr: Loaded<T5BookReview, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<T5BookReview>, V>(
    hintOrOpts: any,
    fn?: (tbr: Loaded<T5BookReview, H>) => V,
  ): Promise<Loaded<T5BookReview, H> | V> {
    return this.em.populate(this as any as T5BookReview, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<T5BookReview>>(hint: H): this is Loaded<T5BookReview, H> {
    return isLoaded(this as any as T5BookReview, hint);
  }

  /**
   * Build a type-safe, loadable and relation aware POJO from this entity, given a hint.
   *
   * Note: As the hint might load, this returns a Promise
   *
   * @example
   * ```
   * const payload = await a.toJSON({
   *   id: true,
   *   books: { id: true, reviews: { rating: true } }
   * });
   * ```
   * @see {@link https://joist-orm.io/advanced/json-payloads | Json Payloads} on the Joist docs
   */
  toJSON(): object;
  toJSON<const H extends ToJsonHint<T5BookReview>>(
    hint: H & ValidJsonHint<T5BookReview, H>,
  ): Promise<JsonPayload<T5BookReview, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
