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
  hasOnePolymorphic,
  type IdOf,
  isEntity,
  isLoaded,
  type JsonPayload,
  keyToTaggedId,
  type Lens,
  type Loaded,
  type LoadHint,
  loadLens,
  type ManyToOneReference,
  type MaybeAbstractEntityConstructor,
  newChangesProxy,
  newRequiredRule,
  newScopeFn,
  type OptsOf,
  type OrderBy,
  type PartialOrNull,
  type PolymorphicReference,
  type ReactiveField,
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
  type AdminUser,
  type AdminUserId,
  Author,
  Book,
  type BookId,
  BookReview,
  ChildGroup,
  type Comment,
  commentMeta,
  type Entity,
  EntityManager,
  newComment,
  ParentGroup,
  Publisher,
  type Task,
  TaskOld,
  type User,
  type UserId,
  type UserOrder,
} from "../entities";

export type CommentId = Flavor<string, "Comment">;

export type CommentParent = Author | Book | BookReview | Publisher | TaskOld;
export function getCommentParentConstructors(): MaybeAbstractEntityConstructor<CommentParent>[] {
  return [Author, Book, BookReview, Publisher, TaskOld];
}
export function isCommentParent(maybeEntity: unknown): maybeEntity is CommentParent {
  return isEntity(maybeEntity) && getCommentParentConstructors().some((type) => maybeEntity instanceof type);
}
export type CommentScopePoly = ChildGroup | ParentGroup;
export function getCommentScopePolyConstructors(): MaybeAbstractEntityConstructor<CommentScopePoly>[] {
  return [ChildGroup, ParentGroup];
}
export function isCommentScopePoly(maybeEntity: unknown): maybeEntity is CommentScopePoly {
  return isEntity(maybeEntity) && getCommentScopePolyConstructors().some((type) => maybeEntity instanceof type);
}

export interface CommentFields {
  id: { kind: "primitive"; type: string; unique: true; nullable: never };
  parentTaggedId: { kind: "primitive"; type: string; unique: false; nullable: undefined; derived: true };
  parentTags: { kind: "primitive"; type: string; unique: false; nullable: never; derived: true };
  text: { kind: "primitive"; type: string; unique: false; nullable: undefined; derived: false };
  createdAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  updatedAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  user: { kind: "m2o"; type: User; nullable: undefined; derived: false };
  parent: { kind: "poly"; type: CommentParent; nullable: never };
  scope: { kind: "poly"; type: CommentScopePoly; nullable: undefined };
  likedByUsers: { kind: "m2m"; type: User };
  books: { kind: "o2m"; type: Book };
}

export interface CommentColumns {
  id: { fieldName: "id"; type: IdOf<Comment>; entity: Comment; nullable: false; insert: "optional"; update: false };
  parentTaggedId: { type: string; fieldName: "parentTaggedId"; nullable: true; insert: "optional"; update: true };
  parentTags: { type: string; fieldName: "parentTags"; nullable: false; insert: "required"; update: true };
  text: { type: string; fieldName: "text"; nullable: true; insert: "optional"; update: true };
  createdAt: { type: Date; fieldName: "createdAt"; nullable: false; insert: "optional"; update: true };
  updatedAt: { type: Date; fieldName: "updatedAt"; nullable: false; insert: "optional"; update: true };
  userId: { type: IdOf<User>; entity: User; fieldName: "user"; nullable: true; insert: "optional"; update: true };
  parentAuthorId: {
    fieldName: never;
    type: IdOf<Author>;
    entity: Author;
    nullable: true;
    insert: "never";
    update: false;
  };
  parentBookId: { fieldName: never; type: IdOf<Book>; entity: Book; nullable: true; insert: "never"; update: false };
  parentBookReviewId: {
    fieldName: never;
    type: IdOf<BookReview>;
    entity: BookReview;
    nullable: true;
    insert: "never";
    update: false;
  };
  parentPublisherId: {
    fieldName: never;
    type: IdOf<Publisher>;
    entity: Publisher;
    nullable: true;
    insert: "never";
    update: false;
  };
  parentTaskId: { fieldName: never; type: IdOf<Task>; entity: Task; nullable: true; insert: "never"; update: false };
  scopeChildGroupId: {
    fieldName: never;
    type: IdOf<ChildGroup>;
    entity: ChildGroup;
    nullable: true;
    insert: "never";
    update: false;
  };
  scopeParentGroupId: {
    fieldName: never;
    type: IdOf<ParentGroup>;
    entity: ParentGroup;
    nullable: true;
    insert: "never";
    update: false;
  };
}

export interface CommentOpts {
  text?: string | null;
  user?: User | UserId | null;
  parent: CommentParent;
  scope?: CommentScopePoly;
  books?: Book[];
  likedByUsers?: User[];
}

export interface CommentIdsOpts {
  userId?: UserId | null;
  parentId?: IdOf<CommentParent> | null;
  scopeId?: IdOf<CommentScopePoly> | null;
  bookIds?: BookId[] | null;
  likedByUserIds?: UserId[] | null;
}

export interface CommentFilter {
  id?: ValueFilter<CommentId, never> | null;
  parentTaggedId?: ValueFilter<string, null>;
  parentTags?: ValueFilter<string, never>;
  text?: ValueFilter<string, null>;
  createdAt?: ValueFilter<Date, never>;
  updatedAt?: ValueFilter<Date, never>;
  user?: EntityFilter<User, UserId, FilterOf<User>, null>;
  userAdminUser?: EntityFilter<AdminUser, AdminUserId, FilterOf<AdminUser>, null>;
  books?: EntityFilter<Book, BookId, FilterOf<Book>, null | undefined>;
  likedByUsers?: EntityFilter<User, UserId, FilterOf<User>, null | undefined>;
  parent?: EntityFilter<CommentParent, IdOf<CommentParent>, never, never>;
  parentAuthor?: EntityFilter<Author, IdOf<Author>, FilterOf<Author>, null>;
  parentBook?: EntityFilter<Book, IdOf<Book>, FilterOf<Book>, null>;
  parentBookReview?: EntityFilter<BookReview, IdOf<BookReview>, FilterOf<BookReview>, null>;
  parentPublisher?: EntityFilter<Publisher, IdOf<Publisher>, FilterOf<Publisher>, null>;
  parentTaskOld?: EntityFilter<TaskOld, IdOf<TaskOld>, FilterOf<TaskOld>, null>;
  scope?: EntityFilter<CommentScopePoly, IdOf<CommentScopePoly>, never, null>;
  scopeChildGroup?: EntityFilter<ChildGroup, IdOf<ChildGroup>, FilterOf<ChildGroup>, null>;
  scopeParentGroup?: EntityFilter<ParentGroup, IdOf<ParentGroup>, FilterOf<ParentGroup>, null>;
}

export interface CommentGraphQLFilter {
  id?: ValueGraphQLFilter<CommentId>;
  parentTaggedId?: ValueGraphQLFilter<string>;
  parentTags?: ValueGraphQLFilter<string>;
  text?: ValueGraphQLFilter<string>;
  createdAt?: ValueGraphQLFilter<Date>;
  updatedAt?: ValueGraphQLFilter<Date>;
  user?: EntityGraphQLFilter<User, UserId, GraphQLFilterOf<User>, null>;
  userId?: ValueGraphQLFilter<UserId>;
  userAdminUser?: EntityGraphQLFilter<AdminUser, AdminUserId, GraphQLFilterOf<AdminUser>, null>;
  books?: EntityGraphQLFilter<Book, BookId, GraphQLFilterOf<Book>, null | undefined>;
  likedByUsers?: EntityGraphQLFilter<User, UserId, GraphQLFilterOf<User>, null | undefined>;
  parent?: EntityGraphQLFilter<CommentParent, IdOf<CommentParent>, never, never>;
  parentId?: ValueGraphQLFilter<IdOf<CommentParent>>;
  parentAuthor?: EntityGraphQLFilter<Author, IdOf<Author>, FilterOf<Author>, null>;
  parentBook?: EntityGraphQLFilter<Book, IdOf<Book>, FilterOf<Book>, null>;
  parentBookReview?: EntityGraphQLFilter<BookReview, IdOf<BookReview>, FilterOf<BookReview>, null>;
  parentPublisher?: EntityGraphQLFilter<Publisher, IdOf<Publisher>, FilterOf<Publisher>, null>;
  parentTaskOld?: EntityGraphQLFilter<TaskOld, IdOf<TaskOld>, FilterOf<TaskOld>, null>;
  scope?: EntityGraphQLFilter<CommentScopePoly, IdOf<CommentScopePoly>, never, null>;
  scopeId?: ValueGraphQLFilter<IdOf<CommentScopePoly>>;
  scopeChildGroup?: EntityGraphQLFilter<ChildGroup, IdOf<ChildGroup>, FilterOf<ChildGroup>, null>;
  scopeParentGroup?: EntityGraphQLFilter<ParentGroup, IdOf<ParentGroup>, FilterOf<ParentGroup>, null>;
}

export interface CommentOrder {
  id?: OrderBy;
  parentTaggedId?: OrderBy;
  parentTags?: OrderBy;
  text?: OrderBy;
  createdAt?: OrderBy;
  updatedAt?: OrderBy;
  user?: UserOrder;
}

export interface CommentFactoryExtras {
  withParentTaggedId?: string | null;
  withParentTags?: string;
}

export interface CommentScopes {
}

export type CommentScope = Scope<Comment, CommentScopes>;

export const commentConfig = new ConfigApi<Comment, Context>();

export const commentScope = newScopeFn<Comment, CommentScope>("Comment");

commentConfig.addRule("parentTags", newRequiredRule("parentTags"));
commentConfig.addRule(newRequiredRule("createdAt"));
commentConfig.addRule(newRequiredRule("updatedAt"));
commentConfig.addRule(newRequiredRule("parent"));

declare module "joist-core" {
  interface TypeMap {
    Comment: {
      entityType: Comment;
      filterType: CommentFilter;
      gqlFilterType: CommentGraphQLFilter;
      orderType: CommentOrder;
      optsType: CommentOpts;
      fieldsType: CommentFields;
      columnsType: CommentColumns;
      inheritanceType: never;
      supportsEmExecute: true;
      optIdsType: CommentIdsOpts;
      factoryExtrasType: CommentFactoryExtras;
      factoryOptsType: Parameters<typeof newComment>[1];
    };
  }
}

export abstract class CommentCodegen extends BaseEntity<EntityManager, string, number> implements Entity {
  static readonly tagName = "comment";
  static readonly metadata: EntityMetadata<Comment>;

  declare readonly __type: { 0: "Comment" };

  readonly books: Collection<Comment, Book> = hasMany();
  readonly user: ManyToOneReference<Comment, User, undefined> = hasOne();
  readonly likedByUsers: Collection<Comment, User> = hasManyToMany(); // users_to_comments comment_id liked_by_user_id
  readonly parent: PolymorphicReference<Comment, CommentParent, never> = hasOnePolymorphic();
  readonly scope: PolymorphicReference<Comment, CommentScopePoly, undefined> = hasOnePolymorphic();

  get id(): CommentId {
    return this.idMaybe ?? failNoIdYet("Comment");
  }

  get idMaybe(): CommentId | undefined {
    return this.idTaggedMaybe;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("Comment");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    if ((this.__readFields & 2) !== 0 && this.__taggedId !== undefined) {
      return this.__taggedId;
    }
    const id = this.idDbMaybe;
    return id === undefined ? undefined : (this.__taggedId ??= keyToTaggedId(commentMeta, id)!);
  }

  get idDbMaybe(): number | undefined {
    return (this.__readFields & 2) !== 0 ? this.__values.id : getColdField(this, "id", 1);
  }

  abstract readonly parentTaggedId: ReactiveField<Comment, string | undefined>;

  abstract readonly parentTags: ReactiveField<Comment, string>;

  get text(): string | undefined {
    return (this.__readFields & 64) !== 0 ? this.__values.text : getColdField(this, "text", 6);
  }

  set text(text: string | undefined) {
    setField(this, 6, text);
  }

  get createdAt(): Date {
    return (this.__readFields & 1) !== 0 ? this.__values.createdAt : getColdField(this, "createdAt", 0);
  }

  get updatedAt(): Date {
    return (this.__readFields & 128) !== 0 ? this.__values.updatedAt : getColdField(this, "updatedAt", 7);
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
  set(opts: Partial<CommentOpts>): void {
    setOpts(this as any as Comment, opts);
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
  setPartial(opts: PartialOrNull<CommentOpts>): void {
    setOpts(this as any as Comment, opts as OptsOf<Comment>, { partial: true });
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
  setDeepPartial(opts: DeepPartialOrNull<Comment>): Promise<void> {
    return updatePartial(this as any as Comment, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<Comment> {
    return newChangesProxy(this) as any;
  }

  /**
   * Traverse from this entity using a lens, and load the result.
   *
   * @see {@link https://joist-orm.io/advanced/lenses | Lens Traversal} on the Joist docs
   */
  load<U, V>(fn: (lens: Lens<Comment>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as Comment, fn, opts);
  }

  populate<const H extends LoadHint<Comment>>(
    opts: { hint: H & ValidLoadHint<Comment, H>; forceReload?: boolean },
  ): Promise<Loaded<Comment, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<Comment>>(hint: H & ValidLoadHint<Comment, H>): Promise<Loaded<Comment, H>>;
  populate<const H extends LoadHint<Comment>, V>(
    opts: { hint: H & ValidLoadHint<Comment, H>; forceReload?: boolean },
    fn: (comment: Loaded<Comment, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<Comment>, V>(
    hint: H & ValidLoadHint<Comment, H>,
    fn: (comment: Loaded<Comment, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<Comment>, V>(
    hintOrOpts: any,
    fn?: (comment: Loaded<Comment, H>) => V,
  ): Promise<Loaded<Comment, H> | V> {
    return this.em.populate(this as any as Comment, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<Comment>>(hint: H): this is Loaded<Comment, H> {
    return isLoaded(this as any as Comment, hint);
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
  toJSON<const H extends ToJsonHint<Comment>>(hint: H & ValidJsonHint<Comment, H>): Promise<JsonPayload<Comment, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
