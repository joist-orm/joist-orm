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
  hasManyToMany,
  hasOne,
  hasOneToOne,
  hasRecursiveChildren,
  hasRecursiveParents,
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
  nowUTC,
  type OneToOneReference,
  type OptsOf,
  type OrderBy,
  type PartialOrNull,
  type ReactiveField,
  type ReadOnlyCollection,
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
  type Book,
  type BookAdvance,
  type BookAdvanceId,
  bookMeta,
  type BookReview,
  type BookReviewId,
  type Comment,
  type CommentId,
  type CommentOrder,
  type Entity,
  EntityManager,
  type Image,
  type ImageId,
  newBook,
  type Tag,
  type TagId,
} from "../entities";

export type BookId = Flavor<string, "Book">;

export interface BookFields {
  id: { kind: "primitive"; type: string; unique: true; nullable: never };
  title: { kind: "primitive"; type: string; unique: false; nullable: never; derived: false };
  order: { kind: "primitive"; type: number; unique: false; nullable: never; derived: false };
  notes: { kind: "primitive"; type: string; unique: false; nullable: never; derived: false };
  acknowledgements: { kind: "primitive"; type: string; unique: false; nullable: undefined; derived: false };
  authorsNickNames: { kind: "primitive"; type: string; unique: false; nullable: undefined; derived: false };
  search: { kind: "primitive"; type: string; unique: false; nullable: undefined; derived: true };
  deletedAt: { kind: "primitive"; type: Date; unique: false; nullable: undefined; derived: false };
  createdAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  updatedAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  author: { kind: "m2o"; type: Author; nullable: never; derived: false };
  prequel: { kind: "m2o"; type: Book; nullable: undefined; derived: false };
  randomComment: { kind: "m2o"; type: Comment; nullable: undefined; derived: false };
  reviewer: { kind: "m2o"; type: Author; nullable: undefined; derived: false };
  tags: { kind: "m2m"; type: Tag };
  advances: { kind: "o2m"; type: BookAdvance };
  reviews: { kind: "o2m"; type: BookReview };
  comments: { kind: "o2m"; type: Comment };
  sequel: { kind: "o2o"; type: Book };
  currentDraftAuthor: { kind: "o2o"; type: Author };
  favoriteAuthor: { kind: "o2o"; type: Author };
  image: { kind: "o2o"; type: Image };
}

export interface BookColumns {
  id: { fieldName: "id"; type: IdOf<Book>; entity: Book; nullable: false; insert: "optional"; update: false };
  title: { type: string; fieldName: "title"; nullable: false; insert: "required"; update: true };
  order: { type: number; fieldName: "order"; nullable: false; insert: "optional"; update: true };
  notes: { type: string; fieldName: "notes"; nullable: false; insert: "required"; update: true };
  acknowledgements: { type: string; fieldName: "acknowledgements"; nullable: true; insert: "optional"; update: true };
  authorsNickNames: { type: string; fieldName: "authorsNickNames"; nullable: true; insert: "optional"; update: true };
  search: { type: string; fieldName: "search"; nullable: true; insert: "optional"; update: true };
  deletedAt: { type: Date; fieldName: "deletedAt"; nullable: true; insert: "optional"; update: true };
  createdAt: { type: Date; fieldName: "createdAt"; nullable: false; insert: "optional"; update: true };
  updatedAt: { type: Date; fieldName: "updatedAt"; nullable: false; insert: "optional"; update: true };
  authorId: {
    type: IdOf<Author>;
    entity: Author;
    fieldName: "author";
    nullable: false;
    insert: "required";
    update: true;
  };
  prequelId: { type: IdOf<Book>; entity: Book; fieldName: "prequel"; nullable: true; insert: "optional"; update: true };
  randomCommentId: {
    type: IdOf<Comment>;
    entity: Comment;
    fieldName: "randomComment";
    nullable: true;
    insert: "optional";
    update: true;
  };
  reviewerId: {
    type: IdOf<Author>;
    entity: Author;
    fieldName: "reviewer";
    nullable: true;
    insert: "optional";
    update: true;
  };
}

export interface BookOpts {
  title: string;
  order?: number;
  notes?: string;
  acknowledgements?: string | null;
  authorsNickNames?: string | null;
  deletedAt?: Date | null;
  author?: Author | AuthorId;
  prequel?: Book | BookId | null;
  randomComment?: Comment | CommentId | null;
  reviewer?: Author | AuthorId | null;
  sequel?: Book | null;
  currentDraftAuthor?: Author | null;
  favoriteAuthor?: Author | null;
  image?: Image | null;
  advances?: BookAdvance[];
  reviews?: BookReview[];
  comments?: Comment[];
  tags?: Tag[];
}

export interface BookIdsOpts {
  authorId?: AuthorId | null;
  prequelId?: BookId | null;
  randomCommentId?: CommentId | null;
  reviewerId?: AuthorId | null;
  sequelId?: BookId | null;
  currentDraftAuthorId?: AuthorId | null;
  favoriteAuthorId?: AuthorId | null;
  imageId?: ImageId | null;
  advanceIds?: BookAdvanceId[] | null;
  reviewIds?: BookReviewId[] | null;
  commentIds?: CommentId[] | null;
  tagIds?: TagId[] | null;
}

export interface BookFilter {
  id?: ValueFilter<BookId, never> | null;
  title?: ValueFilter<string, never>;
  order?: ValueFilter<number, never>;
  notes?: ValueFilter<string, never>;
  acknowledgements?: ValueFilter<string, null>;
  authorsNickNames?: ValueFilter<string, null>;
  search?: ValueFilter<string, null>;
  deletedAt?: ValueFilter<Date, null>;
  createdAt?: ValueFilter<Date, never>;
  updatedAt?: ValueFilter<Date, never>;
  author?: EntityFilter<Author, AuthorId, FilterOf<Author>, never>;
  prequel?: EntityFilter<Book, BookId, FilterOf<Book>, null>;
  randomComment?: EntityFilter<Comment, CommentId, FilterOf<Comment>, null>;
  reviewer?: EntityFilter<Author, AuthorId, FilterOf<Author>, null>;
  sequel?: EntityFilter<Book, BookId, FilterOf<Book>, null | undefined>;
  currentDraftAuthor?: EntityFilter<Author, AuthorId, FilterOf<Author>, null | undefined>;
  favoriteAuthor?: EntityFilter<Author, AuthorId, FilterOf<Author>, null | undefined>;
  image?: EntityFilter<Image, ImageId, FilterOf<Image>, null | undefined>;
  advances?: EntityFilter<BookAdvance, BookAdvanceId, FilterOf<BookAdvance>, null | undefined>;
  reviews?: EntityFilter<BookReview, BookReviewId, FilterOf<BookReview>, null | undefined>;
  comments?: EntityFilter<Comment, CommentId, FilterOf<Comment>, null | undefined>;
  tags?: EntityFilter<Tag, TagId, FilterOf<Tag>, null | undefined>;
}

export interface BookGraphQLFilter {
  id?: ValueGraphQLFilter<BookId>;
  title?: ValueGraphQLFilter<string>;
  order?: ValueGraphQLFilter<number>;
  notes?: ValueGraphQLFilter<string>;
  acknowledgements?: ValueGraphQLFilter<string>;
  authorsNickNames?: ValueGraphQLFilter<string>;
  search?: ValueGraphQLFilter<string>;
  deletedAt?: ValueGraphQLFilter<Date>;
  createdAt?: ValueGraphQLFilter<Date>;
  updatedAt?: ValueGraphQLFilter<Date>;
  author?: EntityGraphQLFilter<Author, AuthorId, GraphQLFilterOf<Author>, never>;
  authorId?: ValueGraphQLFilter<AuthorId>;
  prequel?: EntityGraphQLFilter<Book, BookId, GraphQLFilterOf<Book>, null>;
  prequelId?: ValueGraphQLFilter<BookId>;
  randomComment?: EntityGraphQLFilter<Comment, CommentId, GraphQLFilterOf<Comment>, null>;
  randomCommentId?: ValueGraphQLFilter<CommentId>;
  reviewer?: EntityGraphQLFilter<Author, AuthorId, GraphQLFilterOf<Author>, null>;
  reviewerId?: ValueGraphQLFilter<AuthorId>;
  sequel?: EntityGraphQLFilter<Book, BookId, GraphQLFilterOf<Book>, null | undefined>;
  currentDraftAuthor?: EntityGraphQLFilter<Author, AuthorId, GraphQLFilterOf<Author>, null | undefined>;
  favoriteAuthor?: EntityGraphQLFilter<Author, AuthorId, GraphQLFilterOf<Author>, null | undefined>;
  image?: EntityGraphQLFilter<Image, ImageId, GraphQLFilterOf<Image>, null | undefined>;
  advances?: EntityGraphQLFilter<BookAdvance, BookAdvanceId, GraphQLFilterOf<BookAdvance>, null | undefined>;
  reviews?: EntityGraphQLFilter<BookReview, BookReviewId, GraphQLFilterOf<BookReview>, null | undefined>;
  comments?: EntityGraphQLFilter<Comment, CommentId, GraphQLFilterOf<Comment>, null | undefined>;
  tags?: EntityGraphQLFilter<Tag, TagId, GraphQLFilterOf<Tag>, null | undefined>;
}

export interface BookOrder {
  id?: OrderBy;
  title?: OrderBy;
  order?: OrderBy;
  notes?: OrderBy;
  acknowledgements?: OrderBy;
  authorsNickNames?: OrderBy;
  search?: OrderBy;
  deletedAt?: OrderBy;
  createdAt?: OrderBy;
  updatedAt?: OrderBy;
  author?: AuthorOrder;
  prequel?: BookOrder;
  randomComment?: CommentOrder;
  reviewer?: AuthorOrder;
}

export interface BookFactoryExtras {
  withSearch?: string | null;
}

export interface BookScopes {
  fromLargePubs: BookScope;
}

export type BookScope = Scope<Book, BookScopes>;

export const bookConfig = new ConfigApi<Book, Context>();

export const bookScope = newScopeFn<Book, BookScope>("Book");

bookConfig.addRule(newRequiredRule("title"));
bookConfig.addRule(newRequiredRule("order"));
bookConfig.addRule(newRequiredRule("notes"));
bookConfig.addRule(newRequiredRule("createdAt"));
bookConfig.addRule(newRequiredRule("updatedAt"));
bookConfig.addRule(newRequiredRule("author"));
bookConfig.setDefault("order", 1);

declare module "joist-core" {
  interface TypeMap {
    Book: {
      entityType: Book;
      filterType: BookFilter;
      gqlFilterType: BookGraphQLFilter;
      orderType: BookOrder;
      optsType: BookOpts;
      fieldsType: BookFields;
      columnsType: BookColumns;
      inheritanceType: never;
      supportsEmExecute: true;
      optIdsType: BookIdsOpts;
      factoryExtrasType: BookFactoryExtras;
      factoryOptsType: Parameters<typeof newBook>[1];
    };
  }
}

export abstract class BookCodegen extends BaseEntity<EntityManager, string, number> implements Entity {
  static readonly tagName = "b";
  static readonly metadata: EntityMetadata<Book>;

  declare readonly __type: { 0: "Book" };

  readonly advances: Collection<Book, BookAdvance> = hasMany();
  readonly reviews: Collection<Book, BookReview> = hasMany();
  readonly comments: Collection<Book, Comment> = hasMany();
  readonly author: ManyToOneReference<Book, Author, never> = hasOne();
  readonly prequel: ManyToOneReference<Book, Book, undefined> = hasOne();
  readonly randomComment: ManyToOneReference<Book, Comment, undefined> = hasOne();
  readonly reviewer: ManyToOneReference<Book, Author, undefined> = hasOne();
  readonly prequelsRecursive: ReadOnlyCollection<Book, Book> = hasRecursiveParents("prequel", "sequelsRecursive");
  readonly sequelsRecursive: ReadOnlyCollection<Book, Book> = hasRecursiveChildren("sequel", "prequelsRecursive");
  readonly sequel: OneToOneReference<Book, Book> = hasOneToOne();
  readonly currentDraftAuthor: OneToOneReference<Book, Author> = hasOneToOne();
  readonly favoriteAuthor: OneToOneReference<Book, Author> = hasOneToOne();
  readonly image: OneToOneReference<Book, Image> = hasOneToOne();
  readonly tags: Collection<Book, Tag> = hasManyToMany(); // books_to_tags book_id tag_id

  get id(): BookId {
    return this.idMaybe ?? failNoIdYet("Book");
  }

  get idMaybe(): BookId | undefined {
    return this.idTaggedMaybe;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("Book");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    if ((this.__readFields & 32) !== 0 && this.__taggedId !== undefined) {
      return this.__taggedId;
    }
    const id = this.idDbMaybe;
    return id === undefined ? undefined : (this.__taggedId ??= keyToTaggedId(bookMeta, id)!);
  }

  get idDbMaybe(): number | undefined {
    return (this.__readFields & 32) !== 0 ? this.__values.id : getColdField(this, "id", 5);
  }

  get title(): string {
    return (this.__readFields & 4096) !== 0 ? this.__values.title : getColdField(this, "title", 12);
  }

  set title(title: string) {
    setField(this, 12, title);
  }

  get order(): number {
    return (this.__readFields & 128) !== 0 ? this.__values.order : getColdField(this, "order", 7);
  }

  set order(order: number) {
    setField(this, 7, order);
  }

  get notes(): string {
    return (this.__readFields & 64) !== 0 ? this.__values.notes : getColdField(this, "notes", 6);
  }

  set notes(notes: string) {
    setField(this, 6, notes);
  }

  get acknowledgements(): string | undefined {
    return (this.__readFields & 1) !== 0 ? this.__values.acknowledgements : getColdField(this, "acknowledgements", 0);
  }

  set acknowledgements(acknowledgements: string | undefined) {
    setField(this, 0, acknowledgements);
  }

  get authorsNickNames(): string | undefined {
    return (this.__readFields & 4) !== 0 ? this.__values.authorsNickNames : getColdField(this, "authorsNickNames", 2);
  }

  set authorsNickNames(authorsNickNames: string | undefined) {
    setField(this, 2, authorsNickNames);
  }
  /**
   * For testing accessing `book.author.get` when it's undefined.
   * @generated Book.md
   */
  abstract readonly search: ReactiveField<Book, string | undefined>;

  get deletedAt(): Date | undefined {
    return (this.__readFields & 16) !== 0 ? this.__values.deletedAt : getColdField(this, "deletedAt", 4);
  }

  set deletedAt(deletedAt: Date | undefined) {
    setField(this, 4, deletedAt);
  }

  get createdAt(): Date {
    return (this.__readFields & 8) !== 0 ? this.__values.createdAt : getColdField(this, "createdAt", 3);
  }

  get updatedAt(): Date {
    return (this.__readFields & 8192) !== 0 ? this.__values.updatedAt : getColdField(this, "updatedAt", 13);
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
  set(opts: Partial<BookOpts>): void {
    setOpts(this as any as Book, opts);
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
  setPartial(opts: PartialOrNull<BookOpts>): void {
    setOpts(this as any as Book, opts as OptsOf<Book>, { partial: true });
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
  setDeepPartial(opts: DeepPartialOrNull<Book>): Promise<void> {
    return updatePartial(this as any as Book, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<Book> {
    return newChangesProxy(this) as any;
  }

  get isSoftDeletedEntity(): boolean {
    return this.deletedAt !== undefined;
  }

  softDelete(): void {
    if (this.isSoftDeletedEntity) {
      return;
    }
    this.deletedAt = nowUTC();
  }

  /**
   * Traverse from this entity using a lens, and load the result.
   *
   * @see {@link https://joist-orm.io/advanced/lenses | Lens Traversal} on the Joist docs
   */
  load<U, V>(fn: (lens: Lens<Book>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as Book, fn, opts);
  }

  populate<const H extends LoadHint<Book>>(
    opts: { hint: H & ValidLoadHint<Book, H>; forceReload?: boolean },
  ): Promise<Loaded<Book, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<Book>>(hint: H & ValidLoadHint<Book, H>): Promise<Loaded<Book, H>>;
  populate<const H extends LoadHint<Book>, V>(
    opts: { hint: H & ValidLoadHint<Book, H>; forceReload?: boolean },
    fn: (b: Loaded<Book, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<Book>, V>(
    hint: H & ValidLoadHint<Book, H>,
    fn: (b: Loaded<Book, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<Book>, V>(
    hintOrOpts: any,
    fn?: (b: Loaded<Book, H>) => V,
  ): Promise<Loaded<Book, H> | V> {
    return this.em.populate(this as any as Book, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<Book>>(hint: H): this is Loaded<Book, H> {
    return isLoaded(this as any as Book, hint);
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
  toJSON<const H extends ToJsonHint<Book>>(hint: H & ValidJsonHint<Book, H>): Promise<JsonPayload<Book, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
