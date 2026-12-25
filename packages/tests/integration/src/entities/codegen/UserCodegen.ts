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
  type FieldsOf,
  type FilterOf,
  type Flavor,
  getColdField,
  type GraphQLFilterOf,
  hasMany,
  hasManyToMany,
  hasOne,
  hasOnePolymorphic,
  hasRecursiveM2m,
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
  type ReadOnlyCollection,
  type RelationsOf,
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
import type { IpAddress, PasswordValue } from "src/entities/types";
import {
  type AdminUser,
  type AdminUserId,
  type Author,
  type AuthorId,
  type AuthorOrder,
  type Comment,
  type CommentId,
  type Entity,
  EntityManager,
  LargePublisher,
  newUser,
  SmallPublisher,
  type User,
  userMeta,
} from "../entities";

export type UserId = Flavor<string, "User">;

export type UserFavoritePublisher = LargePublisher | SmallPublisher;
export function getUserFavoritePublisherConstructors(): MaybeAbstractEntityConstructor<UserFavoritePublisher>[] {
  return [LargePublisher, SmallPublisher];
}
export function isUserFavoritePublisher(maybeEntity: unknown): maybeEntity is UserFavoritePublisher {
  return isEntity(maybeEntity) && getUserFavoritePublisherConstructors().some((type) => maybeEntity instanceof type);
}

export interface UserFields {
  id: { kind: "primitive"; type: string; unique: true; nullable: never };
  name: { kind: "primitive"; type: string; unique: false; nullable: never; derived: false };
  email: { kind: "primitive"; type: string; unique: false; nullable: never; derived: false };
  ipAddress: { kind: "primitive"; type: IpAddress; unique: false; nullable: undefined; derived: false };
  password: { kind: "primitive"; type: PasswordValue; unique: false; nullable: undefined; derived: false };
  bio: { kind: "primitive"; type: string; unique: false; nullable: never; derived: false };
  originalEmail: { kind: "primitive"; type: string; unique: false; nullable: never; derived: false };
  trialPeriod: { kind: "primitive"; type: string; unique: false; nullable: undefined; derived: false };
  createdAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  updatedAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  passwordHistory: { kind: "primitive"; type: PasswordValue[]; unique: false; nullable: undefined; derived: false };
  authorManyToOne: { kind: "m2o"; type: Author; nullable: undefined; derived: false };
  manager: { kind: "m2o"; type: User; nullable: undefined; derived: false };
  favoritePublisher: { kind: "poly"; type: UserFavoritePublisher; nullable: undefined };
  likedComments: { kind: "m2m"; type: Comment };
  relatedFromUsers: { kind: "m2m"; type: User };
  relatedToUsers: { kind: "m2m"; type: User };
  parents: { kind: "m2m"; type: User };
  children: { kind: "m2m"; type: User };
  koreanFromUsers: { kind: "m2m"; type: User };
  koreanToUsers: { kind: "m2m"; type: User };
  createdComments: { kind: "o2m"; type: Comment };
  directs: { kind: "o2m"; type: User };
}

export interface UserColumns {
  id: { fieldName: "id"; type: IdOf<User>; entity: User; nullable: false; insert: "optional"; update: false };
  name: { type: string; fieldName: "name"; nullable: false; insert: "required"; update: true };
  email: { type: string; fieldName: "email"; nullable: false; insert: "required"; update: true };
  ipAddress: { type: IpAddress; fieldName: "ipAddress"; nullable: true; insert: "optional"; update: true };
  password: { type: PasswordValue; fieldName: "password"; nullable: true; insert: "optional"; update: true };
  bio: { type: string; fieldName: "bio"; nullable: false; insert: "optional"; update: true };
  originalEmail: { type: string; fieldName: "originalEmail"; nullable: false; insert: "required"; update: true };
  trialPeriod: { type: string; fieldName: "trialPeriod"; nullable: true; insert: "optional"; update: true };
  createdAt: { type: Date; fieldName: "createdAt"; nullable: false; insert: "optional"; update: true };
  updatedAt: { type: Date; fieldName: "updatedAt"; nullable: false; insert: "optional"; update: true };
  passwordHistory: {
    type: PasswordValue[];
    fieldName: "passwordHistory";
    nullable: true;
    insert: "optional";
    update: true;
  };
  authorId: {
    type: IdOf<Author>;
    entity: Author;
    fieldName: "authorManyToOne";
    nullable: true;
    insert: "optional";
    update: true;
  };
  managerId: { type: IdOf<User>; entity: User; fieldName: "manager"; nullable: true; insert: "optional"; update: true };
  favoritePublisherLargeId: {
    fieldName: never;
    type: IdOf<LargePublisher>;
    entity: LargePublisher;
    nullable: true;
    insert: "never";
    update: false;
  };
  favoritePublisherSmallId: {
    fieldName: never;
    type: IdOf<SmallPublisher>;
    entity: SmallPublisher;
    nullable: true;
    insert: "never";
    update: false;
  };
}

export interface UserOpts {
  name: string;
  email: string;
  ipAddress?: IpAddress | null;
  password?: PasswordValue | null;
  bio?: string;
  originalEmail?: string;
  trialPeriod?: string | null;
  passwordHistory?: PasswordValue[] | null;
  authorManyToOne?: Author | AuthorId | null;
  manager?: User | UserId | null;
  favoritePublisher?: UserFavoritePublisher;
  createdComments?: Comment[];
  directs?: User[];
  likedComments?: Comment[];
  relatedFromUsers?: User[];
  relatedToUsers?: User[];
  parents?: User[];
  children?: User[];
  koreanFromUsers?: User[];
  koreanToUsers?: User[];
}

export interface UserIdsOpts {
  authorManyToOneId?: AuthorId | null;
  managerId?: UserId | null;
  favoritePublisherId?: IdOf<UserFavoritePublisher> | null;
  createdCommentIds?: CommentId[] | null;
  directIds?: UserId[] | null;
  likedCommentIds?: CommentId[] | null;
  relatedFromUserIds?: UserId[] | null;
  relatedToUserIds?: UserId[] | null;
  parentIds?: UserId[] | null;
  childIds?: UserId[] | null;
  koreanFromUserIds?: UserId[] | null;
  koreanToUserIds?: UserId[] | null;
}

export interface UserFilter {
  id?: ValueFilter<UserId, never> | null;
  name?: ValueFilter<string, never>;
  email?: ValueFilter<string, never>;
  ipAddress?: ValueFilter<IpAddress, null>;
  password?: ValueFilter<PasswordValue, null>;
  bio?: ValueFilter<string, never>;
  originalEmail?: ValueFilter<string, never>;
  trialPeriod?: ValueFilter<string, null>;
  createdAt?: ValueFilter<Date, never>;
  updatedAt?: ValueFilter<Date, never>;
  passwordHistory?: ValueFilter<PasswordValue[], null>;
  authorManyToOne?: EntityFilter<Author, AuthorId, FilterOf<Author>, null>;
  manager?: EntityFilter<User, UserId, FilterOf<User>, null>;
  managerAdminUser?: EntityFilter<AdminUser, AdminUserId, FilterOf<AdminUser>, null>;
  createdComments?: EntityFilter<Comment, CommentId, FilterOf<Comment>, null | undefined>;
  directs?: EntityFilter<User, UserId, FilterOf<User>, null | undefined>;
  directsAdminUser?: EntityFilter<AdminUser, AdminUserId, FilterOf<AdminUser>, null>;
  likedComments?: EntityFilter<Comment, CommentId, FilterOf<Comment>, null | undefined>;
  relatedFromUsers?: EntityFilter<User, UserId, FilterOf<User>, null | undefined>;
  relatedToUsers?: EntityFilter<User, UserId, FilterOf<User>, null | undefined>;
  parents?: EntityFilter<User, UserId, FilterOf<User>, null | undefined>;
  children?: EntityFilter<User, UserId, FilterOf<User>, null | undefined>;
  koreanFromUsers?: EntityFilter<User, UserId, FilterOf<User>, null | undefined>;
  koreanToUsers?: EntityFilter<User, UserId, FilterOf<User>, null | undefined>;
  favoritePublisher?: EntityFilter<UserFavoritePublisher, IdOf<UserFavoritePublisher>, never, null>;
  favoritePublisherLargePublisher?: EntityFilter<LargePublisher, IdOf<LargePublisher>, FilterOf<LargePublisher>, null>;
  favoritePublisherSmallPublisher?: EntityFilter<SmallPublisher, IdOf<SmallPublisher>, FilterOf<SmallPublisher>, null>;
}

export interface UserGraphQLFilter {
  id?: ValueGraphQLFilter<UserId>;
  name?: ValueGraphQLFilter<string>;
  email?: ValueGraphQLFilter<string>;
  ipAddress?: ValueGraphQLFilter<IpAddress>;
  password?: ValueGraphQLFilter<PasswordValue>;
  bio?: ValueGraphQLFilter<string>;
  originalEmail?: ValueGraphQLFilter<string>;
  trialPeriod?: ValueGraphQLFilter<string>;
  createdAt?: ValueGraphQLFilter<Date>;
  updatedAt?: ValueGraphQLFilter<Date>;
  passwordHistory?: ValueGraphQLFilter<PasswordValue[]>;
  authorManyToOne?: EntityGraphQLFilter<Author, AuthorId, GraphQLFilterOf<Author>, null>;
  authorManyToOneId?: ValueGraphQLFilter<AuthorId>;
  manager?: EntityGraphQLFilter<User, UserId, GraphQLFilterOf<User>, null>;
  managerId?: ValueGraphQLFilter<UserId>;
  managerAdminUser?: EntityGraphQLFilter<AdminUser, AdminUserId, GraphQLFilterOf<AdminUser>, null>;
  createdComments?: EntityGraphQLFilter<Comment, CommentId, GraphQLFilterOf<Comment>, null | undefined>;
  directs?: EntityGraphQLFilter<User, UserId, GraphQLFilterOf<User>, null | undefined>;
  directsAdminUser?: EntityGraphQLFilter<AdminUser, AdminUserId, GraphQLFilterOf<AdminUser>, null>;
  likedComments?: EntityGraphQLFilter<Comment, CommentId, GraphQLFilterOf<Comment>, null | undefined>;
  relatedFromUsers?: EntityGraphQLFilter<User, UserId, GraphQLFilterOf<User>, null | undefined>;
  relatedToUsers?: EntityGraphQLFilter<User, UserId, GraphQLFilterOf<User>, null | undefined>;
  parents?: EntityGraphQLFilter<User, UserId, GraphQLFilterOf<User>, null | undefined>;
  children?: EntityGraphQLFilter<User, UserId, GraphQLFilterOf<User>, null | undefined>;
  koreanFromUsers?: EntityGraphQLFilter<User, UserId, GraphQLFilterOf<User>, null | undefined>;
  koreanToUsers?: EntityGraphQLFilter<User, UserId, GraphQLFilterOf<User>, null | undefined>;
  favoritePublisher?: EntityGraphQLFilter<UserFavoritePublisher, IdOf<UserFavoritePublisher>, never, null>;
  favoritePublisherId?: ValueGraphQLFilter<IdOf<UserFavoritePublisher>>;
  favoritePublisherLargePublisher?: EntityGraphQLFilter<
    LargePublisher,
    IdOf<LargePublisher>,
    FilterOf<LargePublisher>,
    null
  >;
  favoritePublisherSmallPublisher?: EntityGraphQLFilter<
    SmallPublisher,
    IdOf<SmallPublisher>,
    FilterOf<SmallPublisher>,
    null
  >;
}

export interface UserOrder {
  id?: OrderBy;
  name?: OrderBy;
  email?: OrderBy;
  ipAddress?: OrderBy;
  password?: OrderBy;
  bio?: OrderBy;
  originalEmail?: OrderBy;
  trialPeriod?: OrderBy;
  createdAt?: OrderBy;
  updatedAt?: OrderBy;
  passwordHistory?: OrderBy;
  authorManyToOne?: AuthorOrder;
  manager?: UserOrder;
}

export interface UserFactoryExtras {
}

export interface UserScopes {
}

export type UserScope = Scope<User, UserScopes>;

export const userConfig = new ConfigApi<User, Context>();

export const userScope = newScopeFn<User, UserScope>("User");

userConfig.addRule(newRequiredRule("name"));
userConfig.addRule(newRequiredRule("email"));
userConfig.addRule(newRequiredRule("bio"));
userConfig.addRule(newRequiredRule("originalEmail"));
userConfig.addRule(newRequiredRule("createdAt"));
userConfig.addRule(newRequiredRule("updatedAt"));
userConfig.setDefault("bio", "");

declare module "joist-core" {
  interface TypeMap {
    User: {
      entityType: User;
      filterType: UserFilter;
      gqlFilterType: UserGraphQLFilter;
      orderType: UserOrder;
      optsType: UserOpts;
      fieldsType: UserFields;
      columnsType: UserColumns;
      inheritanceType: "cti";
      supportsEmExecute: false;
      optIdsType: UserIdsOpts;
      factoryExtrasType: UserFactoryExtras;
      factoryOptsType: Parameters<typeof newUser>[1];
    };
  }
}

export abstract class UserCodegen extends BaseEntity<EntityManager, string, number> implements Entity {
  static readonly tagName = "u";
  static readonly metadata: EntityMetadata<User>;

  declare readonly __type: { 0: "User" };

  readonly createdComments: Collection<User, Comment> = hasMany();
  readonly directs: Collection<User, User> = hasMany();
  readonly authorManyToOne: ManyToOneReference<User, Author, undefined> = hasOne();
  readonly manager: ManyToOneReference<User, User, undefined> = hasOne();
  readonly relatedFromUsersRecursive: ReadOnlyCollection<User, User> = hasRecursiveM2m(
    "relatedFromUsers",
    "relatedToUsersRecursive",
  );
  readonly relatedToUsersRecursive: ReadOnlyCollection<User, User> = hasRecursiveM2m(
    "relatedToUsers",
    "relatedFromUsersRecursive",
  );
  readonly parentsRecursive: ReadOnlyCollection<User, User> = hasRecursiveM2m("parents", "childrenRecursive");
  readonly childrenRecursive: ReadOnlyCollection<User, User> = hasRecursiveM2m("children", "parentsRecursive");
  readonly koreanFromUsersRecursive: ReadOnlyCollection<User, User> = hasRecursiveM2m(
    "koreanFromUsers",
    "koreanToUsersRecursive",
  );
  readonly koreanToUsersRecursive: ReadOnlyCollection<User, User> = hasRecursiveM2m(
    "koreanToUsers",
    "koreanFromUsersRecursive",
  );
  readonly likedComments: Collection<User, Comment> = hasManyToMany(); // users_to_comments liked_by_user_id comment_id
  readonly relatedFromUsers: Collection<User, User> = hasManyToMany(); // users_related_to_users_for_testing_long_index_name_clash related_from_user_id related_to_user_id
  readonly relatedToUsers: Collection<User, User> = hasManyToMany(); // users_related_to_users_for_testing_long_index_name_clash related_to_user_id related_from_user_id
  readonly parents: Collection<User, User> = hasManyToMany(); // users_to_parents child_id parent_id
  readonly children: Collection<User, User> = hasManyToMany(); // users_to_parents parent_id child_id
  readonly koreanFromUsers: Collection<User, User> = hasManyToMany(); // users_to_users_관련_사용자_with_long_index_clash korean_index_from_user_id korean_index_to_user_id
  readonly koreanToUsers: Collection<User, User> = hasManyToMany(); // users_to_users_관련_사용자_with_long_index_clash korean_index_to_user_id korean_index_from_user_id
  readonly favoritePublisher: PolymorphicReference<User, UserFavoritePublisher, undefined> = hasOnePolymorphic();

  get id(): UserId {
    return this.idMaybe ?? failNoIdYet("User");
  }

  get idMaybe(): UserId | undefined {
    return this.idTaggedMaybe;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("User");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    if ((this.__readFields & 32) !== 0 && this.__taggedId !== undefined) {
      return this.__taggedId;
    }
    const id = this.idDbMaybe;
    return id === undefined ? undefined : (this.__taggedId ??= keyToTaggedId(userMeta, id)!);
  }

  get idDbMaybe(): number | undefined {
    return (this.__readFields & 32) !== 0 ? this.__values.id : getColdField(this, "id", 5);
  }

  get name(): string {
    return (this.__readFields & 256) !== 0 ? this.__values.name : getColdField(this, "name", 8);
  }

  set name(name: string) {
    setField(this, 8, name);
  }

  get email(): string {
    return (this.__readFields & 8) !== 0 ? this.__values.email : getColdField(this, "email", 3);
  }

  set email(email: string) {
    setField(this, 3, email);
  }

  get ipAddress(): IpAddress | undefined {
    return (this.__readFields & 64) !== 0 ? this.__values.ipAddress : getColdField(this, "ipAddress", 6);
  }

  set ipAddress(ipAddress: IpAddress | undefined) {
    setField(this, 6, ipAddress);
  }

  get password(): PasswordValue | undefined {
    return (this.__readFields & 1024) !== 0 ? this.__values.password : getColdField(this, "password", 10);
  }

  set password(password: PasswordValue | undefined) {
    setField(this, 10, password);
  }

  get bio(): string {
    return (this.__readFields & 2) !== 0 ? this.__values.bio : getColdField(this, "bio", 1);
  }

  set bio(bio: string) {
    setField(this, 1, bio);
  }

  get originalEmail(): string {
    return (this.__readFields & 512) !== 0 ? this.__values.originalEmail : getColdField(this, "originalEmail", 9);
  }

  set originalEmail(originalEmail: string) {
    setField(this, 9, originalEmail);
  }

  get trialPeriod(): string | undefined {
    return (this.__readFields & 8192) !== 0 ? this.__values.trialPeriod : getColdField(this, "trialPeriod", 13);
  }

  set trialPeriod(trialPeriod: string | undefined) {
    setField(this, 13, trialPeriod);
  }

  get createdAt(): Date {
    return (this.__readFields & 4) !== 0 ? this.__values.createdAt : getColdField(this, "createdAt", 2);
  }

  get updatedAt(): Date {
    return (this.__readFields & 16384) !== 0 ? this.__values.updatedAt : getColdField(this, "updatedAt", 14);
  }

  get passwordHistory(): PasswordValue[] | undefined {
    return (this.__readFields & 2048) !== 0 ? this.__values.passwordHistory : getColdField(this, "passwordHistory", 11);
  }

  set passwordHistory(passwordHistory: PasswordValue[] | undefined) {
    setField(this, 11, passwordHistory);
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
  set(opts: Partial<UserOpts>): void {
    setOpts(this as any as User, opts);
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
  setPartial(opts: PartialOrNull<UserOpts>): void {
    setOpts(this as any as User, opts as OptsOf<User>, { partial: true });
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
  setDeepPartial(opts: DeepPartialOrNull<User>): Promise<void> {
    return updatePartial(this as any as User, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<
    User,
    keyof (FieldsOf<User> & RelationsOf<User>) | keyof (FieldsOf<AdminUser> & RelationsOf<AdminUser>)
  > {
    return newChangesProxy(this) as any;
  }

  /**
   * Traverse from this entity using a lens, and load the result.
   *
   * @see {@link https://joist-orm.io/advanced/lenses | Lens Traversal} on the Joist docs
   */
  load<U, V>(fn: (lens: Lens<User>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as User, fn, opts);
  }

  populate<const H extends LoadHint<User>>(
    opts: { hint: H & ValidLoadHint<User, H>; forceReload?: boolean },
  ): Promise<Loaded<User, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<User>>(hint: H & ValidLoadHint<User, H>): Promise<Loaded<User, H>>;
  populate<const H extends LoadHint<User>, V>(
    opts: { hint: H & ValidLoadHint<User, H>; forceReload?: boolean },
    fn: (u: Loaded<User, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<User>, V>(
    hint: H & ValidLoadHint<User, H>,
    fn: (u: Loaded<User, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<User>, V>(
    hintOrOpts: any,
    fn?: (u: Loaded<User, H>) => V,
  ): Promise<Loaded<User, H> | V> {
    return this.em.populate(this as any as User, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<User>>(hint: H): this is Loaded<User, H> {
    return isLoaded(this as any as User, hint);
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
  toJSON<const H extends ToJsonHint<User>>(hint: H & ValidJsonHint<User, H>): Promise<JsonPayload<User, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
