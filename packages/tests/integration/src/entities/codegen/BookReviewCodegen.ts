import {
  BaseEntity,
  type BooleanFilter,
  type BooleanGraphQLFilter,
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
  hasManyToMany,
  hasOne,
  hasOneToOne,
  hasReactiveManyToManyOtherSide,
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
  type OneToOneReference,
  type OptsOf,
  type OrderBy,
  type PartialOrNull,
  type ReactiveField,
  type ReactiveManyToManyOtherSide,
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
  type Book,
  type BookId,
  type BookOrder,
  type BookReview,
  bookReviewMeta,
  type Comment,
  type CommentId,
  type Critic,
  type CriticId,
  type CriticOrder,
  type Entity,
  EntityManager,
  newBookReview,
  type Tag,
  type TagId,
} from "../entities";

export type BookReviewId = Flavor<string, "BookReview">;

export interface BookReviewFields {
  id: { kind: "primitive"; type: string; unique: true; nullable: never };
  rating: { kind: "primitive"; type: number; unique: false; nullable: never; derived: false };
  isPublic: { kind: "primitive"; type: boolean; unique: false; nullable: never; derived: true };
  isTest: { kind: "primitive"; type: boolean; unique: false; nullable: never; derived: true };
  isTestChain: { kind: "primitive"; type: boolean; unique: false; nullable: never; derived: true };
  createdAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  updatedAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  book: { kind: "m2o"; type: Book; nullable: never; derived: false };
  critic: { kind: "m2o"; type: Critic; nullable: undefined; derived: false };
  tags: { kind: "m2m"; type: Tag };
  bestReviewAuthors: { kind: "m2m"; type: Author };
  comment: { kind: "o2o"; type: Comment };
}

export interface BookReviewColumns {
  id: {
    fieldName: "id";
    type: IdOf<BookReview>;
    entity: BookReview;
    nullable: false;
    insert: "optional";
    update: false;
  };
  rating: { type: number; fieldName: "rating"; nullable: false; insert: "required"; update: true };
  isPublic: { type: boolean; fieldName: "isPublic"; nullable: false; insert: "required"; update: true };
  isTest: { type: boolean; fieldName: "isTest"; nullable: false; insert: "required"; update: true };
  isTestChain: { type: boolean; fieldName: "isTestChain"; nullable: false; insert: "required"; update: true };
  createdAt: { type: Date; fieldName: "createdAt"; nullable: false; insert: "optional"; update: true };
  updatedAt: { type: Date; fieldName: "updatedAt"; nullable: false; insert: "optional"; update: true };
  bookId: { type: IdOf<Book>; entity: Book; fieldName: "book"; nullable: false; insert: "required"; update: true };
  criticId: {
    type: IdOf<Critic>;
    entity: Critic;
    fieldName: "critic";
    nullable: true;
    insert: "optional";
    update: true;
  };
}

export interface BookReviewOpts {
  rating: number;
  book: Book | BookId;
  critic?: Critic | CriticId | null;
  comment?: Comment | null;
  tags?: Tag[];
}

export interface BookReviewIdsOpts {
  bookId?: BookId | null;
  criticId?: CriticId | null;
  commentId?: CommentId | null;
  tagIds?: TagId[] | null;
}

export interface BookReviewFilter {
  id?: ValueFilter<BookReviewId, never> | null;
  rating?: ValueFilter<number, never>;
  isPublic?: BooleanFilter<never>;
  isTest?: BooleanFilter<never>;
  isTestChain?: BooleanFilter<never>;
  createdAt?: ValueFilter<Date, never>;
  updatedAt?: ValueFilter<Date, never>;
  book?: EntityFilter<Book, BookId, FilterOf<Book>, never>;
  critic?: EntityFilter<Critic, CriticId, FilterOf<Critic>, null>;
  comment?: EntityFilter<Comment, CommentId, FilterOf<Comment>, null | undefined>;
  tags?: EntityFilter<Tag, TagId, FilterOf<Tag>, null | undefined>;
  bestReviewAuthors?: EntityFilter<Author, AuthorId, FilterOf<Author>, null | undefined>;
}

export interface BookReviewGraphQLFilter {
  id?: ValueGraphQLFilter<BookReviewId>;
  rating?: ValueGraphQLFilter<number>;
  isPublic?: BooleanGraphQLFilter;
  isTest?: BooleanGraphQLFilter;
  isTestChain?: BooleanGraphQLFilter;
  createdAt?: ValueGraphQLFilter<Date>;
  updatedAt?: ValueGraphQLFilter<Date>;
  book?: EntityGraphQLFilter<Book, BookId, GraphQLFilterOf<Book>, never>;
  bookId?: ValueGraphQLFilter<BookId>;
  critic?: EntityGraphQLFilter<Critic, CriticId, GraphQLFilterOf<Critic>, null>;
  criticId?: ValueGraphQLFilter<CriticId>;
  comment?: EntityGraphQLFilter<Comment, CommentId, GraphQLFilterOf<Comment>, null | undefined>;
  tags?: EntityGraphQLFilter<Tag, TagId, GraphQLFilterOf<Tag>, null | undefined>;
  bestReviewAuthors?: EntityGraphQLFilter<Author, AuthorId, GraphQLFilterOf<Author>, null | undefined>;
}

export interface BookReviewOrder {
  id?: OrderBy;
  rating?: OrderBy;
  isPublic?: OrderBy;
  isTest?: OrderBy;
  isTestChain?: OrderBy;
  createdAt?: OrderBy;
  updatedAt?: OrderBy;
  book?: BookOrder;
  critic?: CriticOrder;
}

export interface BookReviewFactoryExtras {
  withIsPublic?: boolean;
  withIsTest?: boolean;
  withIsTestChain?: boolean;
}

export interface BookReviewScopes {
}

export type BookReviewScope = Scope<BookReview, BookReviewScopes>;

export const bookReviewConfig = new ConfigApi<BookReview, Context>();

export const bookReviewScope = newScopeFn<BookReview, BookReviewScope>("BookReview");

bookReviewConfig.addRule(newRequiredRule("rating"));
bookReviewConfig.addRule("isPublic", newRequiredRule("isPublic"));
bookReviewConfig.addRule("isTest", newRequiredRule("isTest"));
bookReviewConfig.addRule("isTestChain", newRequiredRule("isTestChain"));
bookReviewConfig.addRule(newRequiredRule("createdAt"));
bookReviewConfig.addRule(newRequiredRule("updatedAt"));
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

export abstract class BookReviewCodegen extends BaseEntity<EntityManager, string, number> implements Entity {
  static readonly tagName = "br";
  static readonly metadata: EntityMetadata<BookReview>;

  declare readonly __type: { 0: "BookReview" };

  readonly book: ManyToOneReference<BookReview, Book, never> = hasOne();
  readonly critic: ManyToOneReference<BookReview, Critic, undefined> = hasOne();
  readonly comment: OneToOneReference<BookReview, Comment> = hasOneToOne();
  readonly tags: Collection<BookReview, Tag> = hasManyToMany(); // book_reviews_to_tags book_review_id tag_id
  readonly bestReviewAuthors: ReactiveManyToManyOtherSide<BookReview, Author> = hasReactiveManyToManyOtherSide(); // authors_to_best_reviews book_review_id author_id

  get id(): BookReviewId {
    return this.idMaybe ?? failNoIdYet("BookReview");
  }

  get idMaybe(): BookReviewId | undefined {
    return this.idTaggedMaybe;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("BookReview");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    if ((this.__readFields & 8) !== 0 && this.__taggedId !== undefined) {
      return this.__taggedId;
    }
    const id = this.idDbMaybe;
    return id === undefined ? undefined : (this.__taggedId ??= keyToTaggedId(bookReviewMeta, id)!);
  }

  get idDbMaybe(): number | undefined {
    return (this.__readFields & 8) !== 0 ? this.__values.id : getColdField(this, "id", 3);
  }

  get rating(): number {
    return (this.__readFields & 128) !== 0 ? this.__values.rating : getColdField(this, "rating", 7);
  }

  set rating(rating: number) {
    setField(this, 7, rating);
  }

  abstract readonly isPublic: ReactiveField<BookReview, boolean>;

  abstract readonly isTest: ReactiveField<BookReview, boolean>;

  abstract readonly isTestChain: ReactiveField<BookReview, boolean>;

  get createdAt(): Date {
    return (this.__readFields & 2) !== 0 ? this.__values.createdAt : getColdField(this, "createdAt", 1);
  }

  get updatedAt(): Date {
    return (this.__readFields & 256) !== 0 ? this.__values.updatedAt : getColdField(this, "updatedAt", 8);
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
