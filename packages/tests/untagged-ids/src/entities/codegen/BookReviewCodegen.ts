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
  type Author,
  type AuthorId,
  type AuthorOrder,
  type BookReview,
  bookReviewMeta,
  type Entity,
  EntityManager,
  newBookReview,
} from "../entities";

export type BookReviewId = Flavor<string, "BookReview">;

export interface BookReviewFields {
  id: { kind: "primitive"; type: string; unique: true; nullable: never };
  rating: { kind: "primitive"; type: number; unique: false; nullable: never; derived: false };
  book: { kind: "m2o"; type: Author; nullable: never; derived: false };
}

export interface BookReviewColumns {
  id: {
    fieldName: "id";
    type: IdOf<BookReview>;
    entity: BookReview;
    nullable: false;
    insert: "required";
    update: false;
  };
  rating: { type: number; fieldName: "rating"; nullable: false; insert: "required"; update: true };
  bookId: { type: IdOf<Author>; entity: Author; fieldName: "book"; nullable: false; insert: "required"; update: true };
}

export interface BookReviewOpts {
  rating: number;
  book: Author | AuthorId;
}

export interface BookReviewIdsOpts {
  bookId?: AuthorId | null;
}

export interface BookReviewFilter {
  id?: ValueFilter<BookReviewId, never> | null;
  rating?: ValueFilter<number, never>;
  book?: EntityFilter<Author, AuthorId, FilterOf<Author>, never>;
}

export interface BookReviewGraphQLFilter {
  id?: ValueGraphQLFilter<BookReviewId>;
  rating?: ValueGraphQLFilter<number>;
  book?: EntityGraphQLFilter<Author, AuthorId, GraphQLFilterOf<Author>, never>;
  bookId?: ValueGraphQLFilter<AuthorId>;
}

export interface BookReviewOrder {
  id?: OrderBy;
  rating?: OrderBy;
  book?: AuthorOrder;
}

export interface BookReviewFactoryExtras {
}

export interface BookReviewScopes {
}

export type BookReviewScope = Scope<BookReview, BookReviewScopes>;

export const bookReviewConfig = new ConfigApi<BookReview, Context>();

export const bookReviewScope = newScopeFn<BookReview, BookReviewScope>("BookReview");

bookReviewConfig.addRule(newRequiredRule("rating"));
bookReviewConfig.addRule(newRequiredRule("book"));

declare module "joist-core" {
  interface TypeMap {
    BookReview: {
      entityType: BookReview;
      filterType: BookReviewFilter;
      gqlFilterType: BookReviewGraphQLFilter;
      orderType: BookReviewOrder;
      optsType: BookReviewOpts;
      fieldsType: BookReviewFields;
      columnsType: BookReviewColumns;
      inheritanceType: never;
      supportsEmExecute: true;
      optIdsType: BookReviewIdsOpts;
      factoryExtrasType: BookReviewFactoryExtras;
      factoryOptsType: Parameters<typeof newBookReview>[1];
    };
  }
}

export abstract class BookReviewCodegen extends BaseEntity<EntityManager, string, string> implements Entity {
  static readonly tagName = "br";
  static readonly metadata: EntityMetadata<BookReview>;

  declare readonly __type: { 0: "BookReview" };

  readonly book: ManyToOneReference<BookReview, Author, never> = hasOne();

  get id(): BookReviewId {
    return this.idMaybe ?? failNoIdYet("BookReview");
  }

  get idMaybe(): BookReviewId | undefined {
    return this.idDbMaybe as BookReviewId | undefined;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("BookReview");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    const id = this.idDbMaybe;
    return id === undefined ? undefined : keyToTaggedId(bookReviewMeta, id);
  }

  get idDbMaybe(): string | undefined {
    return (this.__readFields & 2) !== 0 ? this.__values.id : getColdField(this, "id", 1);
  }

  get rating(): number {
    return (this.__readFields & 4) !== 0 ? this.__values.rating : getColdField(this, "rating", 2);
  }

  set rating(rating: number) {
    setField(this, 2, rating);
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
  set(opts: Partial<BookReviewOpts>): void {
    setOpts(this as any as BookReview, opts);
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
  setPartial(opts: PartialOrNull<BookReviewOpts>): void {
    setOpts(this as any as BookReview, opts as OptsOf<BookReview>, { partial: true });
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
  setDeepPartial(opts: DeepPartialOrNull<BookReview>): Promise<void> {
    return updatePartial(this as any as BookReview, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<BookReview> {
    return newChangesProxy(this) as any;
  }

  /**
   * Traverse from this entity using a lens, and load the result.
   *
   * @see {@link https://joist-orm.io/advanced/lenses | Lens Traversal} on the Joist docs
   */
  load<U, V>(fn: (lens: Lens<BookReview>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as BookReview, fn, opts);
  }

  populate<const H extends LoadHint<BookReview>>(
    opts: { hint: H & ValidLoadHint<BookReview, H>; forceReload?: boolean },
  ): Promise<Loaded<BookReview, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<BookReview>>(
    hint: H & ValidLoadHint<BookReview, H>,
  ): Promise<Loaded<BookReview, H>>;
  populate<const H extends LoadHint<BookReview>, V>(
    opts: { hint: H & ValidLoadHint<BookReview, H>; forceReload?: boolean },
    fn: (br: Loaded<BookReview, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<BookReview>, V>(
    hint: H & ValidLoadHint<BookReview, H>,
    fn: (br: Loaded<BookReview, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<BookReview>, V>(
    hintOrOpts: any,
    fn?: (br: Loaded<BookReview, H>) => V,
  ): Promise<Loaded<BookReview, H> | V> {
    return this.em.populate(this as any as BookReview, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<BookReview>>(hint: H): this is Loaded<BookReview, H> {
    return isLoaded(this as any as BookReview, hint);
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
  toJSON<const H extends ToJsonHint<BookReview>>(
    hint: H & ValidJsonHint<BookReview, H>,
  ): Promise<JsonPayload<BookReview, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
