import {
  BaseEntity,
  type Changes,
  type Collection,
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
  hasMany,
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
  newT5Book,
  type T5Author,
  type T5AuthorId,
  type T5AuthorOrder,
  type T5Book,
  t5BookMeta,
  type T5BookReview,
  type T5BookReviewId,
} from "../entities";

export type T5BookId = Flavor<number, "T5Book">;

export interface T5BookFields {
  id: { kind: "primitive"; type: number; unique: true; nullable: never };
  title: { kind: "primitive"; type: string; unique: false; nullable: never; derived: false };
  author: { kind: "m2o"; type: T5Author; nullable: never; derived: false };
  reviews: { kind: "o2m"; type: T5BookReview };
}

export interface T5BookColumns {
  id: { fieldName: "id"; type: IdOf<T5Book>; entity: T5Book; nullable: false; insert: "optional"; update: false };
  title: { type: string; fieldName: "title"; nullable: false; insert: "required"; update: true };
  authorId: {
    type: IdOf<T5Author>;
    entity: T5Author;
    fieldName: "author";
    nullable: false;
    insert: "required";
    update: true;
  };
}

export interface T5BookOpts {
  title: string;
  author: T5Author | T5AuthorId;
  reviews?: T5BookReview[];
}

export interface T5BookIdsOpts {
  authorId?: T5AuthorId | null;
  reviewIds?: T5BookReviewId[] | null;
}

export interface T5BookFilter {
  id?: ValueFilter<T5BookId, never> | null;
  title?: ValueFilter<string, never>;
  author?: EntityFilter<T5Author, T5AuthorId, FilterOf<T5Author>, never>;
  reviews?: EntityFilter<T5BookReview, T5BookReviewId, FilterOf<T5BookReview>, null | undefined>;
}

export interface T5BookGraphQLFilter {
  id?: ValueGraphQLFilter<T5BookId>;
  title?: ValueGraphQLFilter<string>;
  author?: EntityGraphQLFilter<T5Author, T5AuthorId, GraphQLFilterOf<T5Author>, never>;
  authorId?: ValueGraphQLFilter<T5AuthorId>;
  reviews?: EntityGraphQLFilter<T5BookReview, T5BookReviewId, GraphQLFilterOf<T5BookReview>, null | undefined>;
}

export interface T5BookOrder {
  id?: OrderBy;
  title?: OrderBy;
  author?: T5AuthorOrder;
}

export interface T5BookFactoryExtras {
}

export interface T5BookScopes {
}

export type T5BookScope = Scope<T5Book, T5BookScopes>;

export const t5BookConfig = new ConfigApi<T5Book, Context>();

export const t5BookScope = newScopeFn<T5Book, T5BookScope>("T5Book");

t5BookConfig.addRule(newRequiredRule("title"));
t5BookConfig.addRule(newRequiredRule("author"));

declare module "joist-core" {
  interface TypeMap {
    T5Book: {
      entityType: T5Book;
      filterType: T5BookFilter;
      gqlFilterType: T5BookGraphQLFilter;
      orderType: T5BookOrder;
      optsType: T5BookOpts;
      fieldsType: T5BookFields;
      columnsType: T5BookColumns;
      inheritanceType: never;
      supportsEmExecute: true;
      optIdsType: T5BookIdsOpts;
      factoryExtrasType: T5BookFactoryExtras;
      factoryOptsType: Parameters<typeof newT5Book>[1];
    };
  }
}

export abstract class T5BookCodegen extends BaseEntity<EntityManager, number, number> implements Entity {
  static readonly tagName = "t5Book";
  static readonly metadata: EntityMetadata<T5Book>;

  declare readonly __type: { 0: "T5Book" };

  readonly reviews: Collection<T5Book, T5BookReview> = hasMany();
  readonly author: ManyToOneReference<T5Book, T5Author, never> = hasOne();

  get id(): T5BookId {
    return this.idMaybe ?? failNoIdYet("T5Book");
  }

  get idMaybe(): T5BookId | undefined {
    return this.idDbMaybe as T5BookId | undefined;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("T5Book");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    const id = this.idDbMaybe;
    return id === undefined ? undefined : keyToTaggedId(t5BookMeta, id);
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
  set(opts: Partial<T5BookOpts>): void {
    setOpts(this as any as T5Book, opts);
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
  setPartial(opts: PartialOrNull<T5BookOpts>): void {
    setOpts(this as any as T5Book, opts as OptsOf<T5Book>, { partial: true });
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
  setDeepPartial(opts: DeepPartialOrNull<T5Book>): Promise<void> {
    return updatePartial(this as any as T5Book, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<T5Book> {
    return newChangesProxy(this) as any;
  }

  /**
   * Traverse from this entity using a lens, and load the result.
   *
   * @see {@link https://joist-orm.io/advanced/lenses | Lens Traversal} on the Joist docs
   */
  load<U, V>(fn: (lens: Lens<T5Book>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as T5Book, fn, opts);
  }

  populate<const H extends LoadHint<T5Book>>(
    opts: { hint: H & ValidLoadHint<T5Book, H>; forceReload?: boolean },
  ): Promise<Loaded<T5Book, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<T5Book>>(hint: H & ValidLoadHint<T5Book, H>): Promise<Loaded<T5Book, H>>;
  populate<const H extends LoadHint<T5Book>, V>(
    opts: { hint: H & ValidLoadHint<T5Book, H>; forceReload?: boolean },
    fn: (t5Book: Loaded<T5Book, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<T5Book>, V>(
    hint: H & ValidLoadHint<T5Book, H>,
    fn: (t5Book: Loaded<T5Book, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<T5Book>, V>(
    hintOrOpts: any,
    fn?: (t5Book: Loaded<T5Book, H>) => V,
  ): Promise<Loaded<T5Book, H> | V> {
    return this.em.populate(this as any as T5Book, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<T5Book>>(hint: H): this is Loaded<T5Book, H> {
    return isLoaded(this as any as T5Book, hint);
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
  toJSON<const H extends ToJsonHint<T5Book>>(hint: H & ValidJsonHint<T5Book, H>): Promise<JsonPayload<T5Book, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
