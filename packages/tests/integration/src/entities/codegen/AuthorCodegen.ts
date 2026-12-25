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
  hasMany,
  hasManyToMany,
  hasOne,
  hasOneToOne,
  hasReactiveManyToManyOtherSide,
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
  type ReactiveManyToMany,
  type ReactiveManyToManyOtherSide,
  type ReactiveReference,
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
import { Address, address, AddressSchema, Quotes, quotes } from "src/entities/types";
import { assert } from "superstruct";
import { z } from "zod";
import {
  type Author,
  authorMeta,
  type AuthorSchedule,
  type AuthorScheduleId,
  type Book,
  type BookId,
  type BookOrder,
  BookRange,
  type BookReview,
  type BookReviewId,
  Color,
  ColorDetails,
  Colors,
  type Comment,
  type CommentId,
  type Entity,
  EntityManager,
  FavoriteShape,
  type Image,
  type ImageId,
  type LargePublisher,
  type LargePublisherId,
  newAuthor,
  type Publisher,
  type PublisherId,
  type PublisherOrder,
  type SmallPublisher,
  type SmallPublisherId,
  type Tag,
  type TagId,
  type TaskNew,
  type TaskNewId,
  type User,
  type UserId,
} from "../entities";

export type AuthorId = Flavor<string, "Author">;

export interface AuthorFields {
  id: { kind: "primitive"; type: string; unique: true; nullable: never };
  firstName: { kind: "primitive"; type: string; unique: false; nullable: never; derived: false };
  lastName: { kind: "primitive"; type: string; unique: false; nullable: undefined; derived: false };
  ssn: { kind: "primitive"; type: string; unique: true; nullable: undefined; derived: false };
  initials: { kind: "primitive"; type: string; unique: false; nullable: never; derived: true };
  numberOfBooks: { kind: "primitive"; type: number; unique: false; nullable: never; derived: true };
  bookComments: { kind: "primitive"; type: string; unique: false; nullable: undefined; derived: true };
  isPopular: { kind: "primitive"; type: boolean; unique: false; nullable: undefined; derived: false };
  age: { kind: "primitive"; type: number; unique: false; nullable: undefined; derived: false };
  graduated: { kind: "primitive"; type: Date; unique: false; nullable: undefined; derived: false };
  nickNames: { kind: "primitive"; type: string[]; unique: false; nullable: undefined; derived: false };
  nickNamesUpper: { kind: "primitive"; type: string[]; unique: false; nullable: undefined; derived: true };
  wasEverPopular: { kind: "primitive"; type: boolean; unique: false; nullable: undefined; derived: false };
  isFunny: { kind: "primitive"; type: boolean; unique: false; nullable: never; derived: false };
  mentorNames: { kind: "primitive"; type: string; unique: false; nullable: undefined; derived: true };
  menteeNames: { kind: "primitive"; type: string; unique: false; nullable: undefined; derived: true };
  address: { kind: "primitive"; type: Address; unique: false; nullable: undefined; derived: false };
  businessAddress: {
    kind: "primitive";
    type: z.input<typeof AddressSchema>;
    unique: false;
    nullable: undefined;
    derived: false;
  };
  quotes: { kind: "primitive"; type: Quotes; unique: false; nullable: undefined; derived: false };
  numberOfAtoms: { kind: "primitive"; type: bigint; unique: false; nullable: undefined; derived: false };
  deletedAt: { kind: "primitive"; type: Date; unique: false; nullable: undefined; derived: false };
  numberOfPublicReviews: { kind: "primitive"; type: number; unique: false; nullable: undefined; derived: true };
  numberOfPublicReviews2: { kind: "primitive"; type: number; unique: false; nullable: undefined; derived: true };
  tagsOfAllBooks: { kind: "primitive"; type: string; unique: false; nullable: undefined; derived: true };
  search: { kind: "primitive"; type: string; unique: false; nullable: undefined; derived: true };
  imageFileName: { kind: "primitive"; type: string; unique: false; nullable: undefined; derived: true };
  certificate: { kind: "primitive"; type: Uint8Array; unique: false; nullable: undefined; derived: false };
  createdAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  updatedAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  rangeOfBooks: { kind: "enum"; type: BookRange; nullable: undefined; accessors: keyof typeof BookRange };
  favoriteColors: { kind: "enum"; type: Color[]; nullable: never };
  favoriteShape: { kind: "enum"; type: FavoriteShape; nullable: undefined; native: true };
  currentDraftBook: { kind: "m2o"; type: Book; nullable: undefined; derived: false };
  favoriteBook: { kind: "m2o"; type: Book; nullable: undefined; derived: true };
  mentor: { kind: "m2o"; type: Author; nullable: undefined; derived: false };
  publisher: { kind: "m2o"; type: Publisher; nullable: undefined; derived: false };
  rootMentor: { kind: "m2o"; type: Author; nullable: undefined; derived: true };
  mentorsClosure: { kind: "m2m"; type: Author };
  menteesClosure: { kind: "m2m"; type: Author };
  tags: { kind: "m2m"; type: Tag };
  bestReviews: { kind: "m2m"; type: BookReview };
  mentees: { kind: "o2m"; type: Author };
  books: { kind: "o2m"; type: Book };
  reviewerBooks: { kind: "o2m"; type: Book };
  authoredTasks: { kind: "o2m"; type: TaskNew };
  schedules: { kind: "o2m"; type: AuthorSchedule };
  comments: { kind: "o2m"; type: Comment };
  tasks: { kind: "o2m"; type: TaskNew };
  spotlightAuthorPublishers: { kind: "o2m"; type: Publisher };
  image: { kind: "o2o"; type: Image };
  userOneToOne: { kind: "o2o"; type: User };
}

export interface AuthorColumns {
  id: { fieldName: "id"; type: IdOf<Author>; entity: Author; nullable: false; insert: "optional"; update: false };
  firstName: { type: string; fieldName: "firstName"; nullable: false; insert: "required"; update: true };
  lastName: { type: string; fieldName: "lastName"; nullable: true; insert: "optional"; update: true };
  ssn: { type: string; fieldName: "ssn"; nullable: true; insert: "optional"; update: true };
  initials: { type: string; fieldName: "initials"; nullable: false; insert: "optional"; update: true };
  numberOfBooks: { type: number; fieldName: "numberOfBooks"; nullable: false; insert: "required"; update: true };
  bookComments: { type: string; fieldName: "bookComments"; nullable: true; insert: "optional"; update: true };
  isPopular: { type: boolean; fieldName: "isPopular"; nullable: true; insert: "optional"; update: true };
  age: { type: number; fieldName: "age"; nullable: true; insert: "optional"; update: true };
  graduated: { type: Date; fieldName: "graduated"; nullable: true; insert: "optional"; update: true };
  nickNames: { type: string[]; fieldName: "nickNames"; nullable: true; insert: "optional"; update: true };
  nickNamesUpper: { type: string[]; fieldName: "nickNamesUpper"; nullable: true; insert: "optional"; update: true };
  wasEverPopular: { type: boolean; fieldName: "wasEverPopular"; nullable: true; insert: "optional"; update: true };
  isFunny: { type: boolean; fieldName: "isFunny"; nullable: false; insert: "optional"; update: true };
  mentorNames: { type: string; fieldName: "mentorNames"; nullable: true; insert: "optional"; update: true };
  menteeNames: { type: string; fieldName: "menteeNames"; nullable: true; insert: "optional"; update: true };
  address: { type: Address; fieldName: "address"; nullable: true; insert: "optional"; update: true };
  businessAddress: {
    type: z.input<typeof AddressSchema>;
    fieldName: "businessAddress";
    nullable: true;
    insert: "optional";
    update: true;
  };
  quotes: { type: Quotes; fieldName: "quotes"; nullable: true; insert: "optional"; update: true };
  numberOfAtoms: { type: bigint; fieldName: "numberOfAtoms"; nullable: true; insert: "optional"; update: true };
  deletedAt: { type: Date; fieldName: "deletedAt"; nullable: true; insert: "optional"; update: true };
  numberOfPublicReviews: {
    type: number;
    fieldName: "numberOfPublicReviews";
    nullable: true;
    insert: "optional";
    update: true;
  };
  numberOfPublicReviews2: {
    type: number;
    fieldName: "numberOfPublicReviews2";
    nullable: true;
    insert: "optional";
    update: true;
  };
  tagsOfAllBooks: { type: string; fieldName: "tagsOfAllBooks"; nullable: true; insert: "optional"; update: true };
  search: { type: string; fieldName: "search"; nullable: true; insert: "optional"; update: true };
  imageFileName: { type: string; fieldName: "imageFileName"; nullable: true; insert: "optional"; update: true };
  certificate: { type: Uint8Array; fieldName: "certificate"; nullable: true; insert: "optional"; update: true };
  createdAt: { type: Date; fieldName: "createdAt"; nullable: false; insert: "optional"; update: true };
  updatedAt: { type: Date; fieldName: "updatedAt"; nullable: false; insert: "optional"; update: true };
  rangeOfBooks: { type: BookRange; fieldName: "rangeOfBooks"; nullable: true; insert: "optional"; update: true };
  favoriteColors: { type: Color[]; fieldName: "favoriteColors"; nullable: true; insert: "optional"; update: true };
  favoriteShape: { type: FavoriteShape; fieldName: "favoriteShape"; nullable: true; insert: "optional"; update: true };
  currentDraftBookId: {
    type: IdOf<Book>;
    entity: Book;
    fieldName: "currentDraftBook";
    nullable: true;
    insert: "optional";
    update: true;
  };
  favoriteBookId: {
    type: IdOf<Book>;
    entity: Book;
    fieldName: "favoriteBook";
    nullable: true;
    insert: "optional";
    update: true;
  };
  mentorId: {
    type: IdOf<Author>;
    entity: Author;
    fieldName: "mentor";
    nullable: true;
    insert: "optional";
    update: true;
  };
  publisherId: {
    type: IdOf<Publisher>;
    entity: Publisher;
    fieldName: "publisher";
    nullable: true;
    insert: "optional";
    update: true;
  };
  rootMentorId: {
    type: IdOf<Author>;
    entity: Author;
    fieldName: "rootMentor";
    nullable: true;
    insert: "optional";
    update: true;
  };
  ignoreUsedToBeUseful: { type: boolean; fieldName: never; nullable: true; insert: "optional"; update: true };
  ignoreUsedToBeUsefulRequiredWithDefault: {
    type: boolean;
    fieldName: never;
    nullable: false;
    insert: "optional";
    update: true;
  };
  ignoreEnumFkId: { type: number; fieldName: never; nullable: true; insert: "optional"; update: true };
  ignoreEnumFkRequiredWithDefaultId: {
    type: number;
    fieldName: never;
    nullable: false;
    insert: "optional";
    update: true;
  };
  tsSearch: { type: string; fieldName: never; nullable: true; insert: "never"; update: false };
}

export interface AuthorOpts {
  firstName: string;
  lastName?: string | null;
  ssn?: string | null;
  isPopular?: boolean | null;
  age?: number | null;
  graduated?: Date | null;
  nickNames?: string[] | null;
  wasEverPopular?: boolean | null;
  isFunny?: boolean;
  address?: Address | null;
  businessAddress?: z.input<typeof AddressSchema> | null;
  quotes?: Quotes | null;
  numberOfAtoms?: bigint | null;
  deletedAt?: Date | null;
  certificate?: Uint8Array | null;
  favoriteColors?: Color[];
  favoriteShape?: FavoriteShape | null;
  currentDraftBook?: Book | BookId | null;
  mentor?: Author | AuthorId | null;
  publisher?: Publisher | PublisherId | null;
  image?: Image | null;
  userOneToOne?: User | null;
  mentees?: Author[];
  books?: Book[];
  reviewerBooks?: Book[];
  authoredTasks?: TaskNew[];
  schedules?: AuthorSchedule[];
  comments?: Comment[];
  tasks?: TaskNew[];
  spotlightAuthorPublishers?: Publisher[];
  tags?: Tag[];
}

export interface AuthorIdsOpts {
  currentDraftBookId?: BookId | null;
  mentorId?: AuthorId | null;
  publisherId?: PublisherId | null;
  imageId?: ImageId | null;
  userOneToOneId?: UserId | null;
  menteeIds?: AuthorId[] | null;
  bookIds?: BookId[] | null;
  reviewerBookIds?: BookId[] | null;
  authoredTaskIds?: TaskNewId[] | null;
  scheduleIds?: AuthorScheduleId[] | null;
  commentIds?: CommentId[] | null;
  taskIds?: TaskNewId[] | null;
  spotlightAuthorPublisherIds?: PublisherId[] | null;
  tagIds?: TagId[] | null;
}

export interface AuthorFilter {
  id?: ValueFilter<AuthorId, never> | null;
  firstName?: ValueFilter<string, never>;
  lastName?: ValueFilter<string, null>;
  ssn?: ValueFilter<string, null>;
  initials?: ValueFilter<string, never>;
  numberOfBooks?: ValueFilter<number, never>;
  bookComments?: ValueFilter<string, null>;
  isPopular?: BooleanFilter<null>;
  age?: ValueFilter<number, null>;
  graduated?: ValueFilter<Date, null>;
  nickNames?: ValueFilter<string[], null>;
  nickNamesUpper?: ValueFilter<string[], null>;
  wasEverPopular?: BooleanFilter<null>;
  isFunny?: BooleanFilter<never>;
  mentorNames?: ValueFilter<string, null>;
  menteeNames?: ValueFilter<string, null>;
  address?: ValueFilter<Address, null>;
  businessAddress?: ValueFilter<z.input<typeof AddressSchema>, null>;
  quotes?: ValueFilter<Quotes, null>;
  numberOfAtoms?: ValueFilter<bigint, null>;
  deletedAt?: ValueFilter<Date, null>;
  numberOfPublicReviews?: ValueFilter<number, null>;
  numberOfPublicReviews2?: ValueFilter<number, null>;
  tagsOfAllBooks?: ValueFilter<string, null>;
  search?: ValueFilter<string, null>;
  imageFileName?: ValueFilter<string, null>;
  certificate?: ValueFilter<Uint8Array, null>;
  createdAt?: ValueFilter<Date, never>;
  updatedAt?: ValueFilter<Date, never>;
  rangeOfBooks?: ValueFilter<BookRange, null>;
  favoriteColors?: ValueFilter<Color[], null>;
  favoriteShape?: ValueFilter<FavoriteShape, null>;
  currentDraftBook?: EntityFilter<Book, BookId, FilterOf<Book>, null>;
  favoriteBook?: EntityFilter<Book, BookId, FilterOf<Book>, null>;
  mentor?: EntityFilter<Author, AuthorId, FilterOf<Author>, null>;
  publisher?: EntityFilter<Publisher, PublisherId, FilterOf<Publisher>, null>;
  publisherLargePublisher?: EntityFilter<LargePublisher, LargePublisherId, FilterOf<LargePublisher>, null>;
  publisherSmallPublisher?: EntityFilter<SmallPublisher, SmallPublisherId, FilterOf<SmallPublisher>, null>;
  rootMentor?: EntityFilter<Author, AuthorId, FilterOf<Author>, null>;
  image?: EntityFilter<Image, ImageId, FilterOf<Image>, null | undefined>;
  userOneToOne?: EntityFilter<User, UserId, FilterOf<User>, null | undefined>;
  mentees?: EntityFilter<Author, AuthorId, FilterOf<Author>, null | undefined>;
  books?: EntityFilter<Book, BookId, FilterOf<Book>, null | undefined>;
  reviewerBooks?: EntityFilter<Book, BookId, FilterOf<Book>, null | undefined>;
  authoredTasks?: EntityFilter<TaskNew, TaskNewId, FilterOf<TaskNew>, null | undefined>;
  schedules?: EntityFilter<AuthorSchedule, AuthorScheduleId, FilterOf<AuthorSchedule>, null | undefined>;
  comments?: EntityFilter<Comment, CommentId, FilterOf<Comment>, null | undefined>;
  tasks?: EntityFilter<TaskNew, TaskNewId, FilterOf<TaskNew>, null | undefined>;
  spotlightAuthorPublishers?: EntityFilter<Publisher, PublisherId, FilterOf<Publisher>, null | undefined>;
  spotlightAuthorPublishersLargePublisher?: EntityFilter<
    LargePublisher,
    LargePublisherId,
    FilterOf<LargePublisher>,
    null
  >;
  spotlightAuthorPublishersSmallPublisher?: EntityFilter<
    SmallPublisher,
    SmallPublisherId,
    FilterOf<SmallPublisher>,
    null
  >;
  mentorsClosure?: EntityFilter<Author, AuthorId, FilterOf<Author>, null | undefined>;
  menteesClosure?: EntityFilter<Author, AuthorId, FilterOf<Author>, null | undefined>;
  tags?: EntityFilter<Tag, TagId, FilterOf<Tag>, null | undefined>;
  bestReviews?: EntityFilter<BookReview, BookReviewId, FilterOf<BookReview>, null | undefined>;
}

export interface AuthorGraphQLFilter {
  id?: ValueGraphQLFilter<AuthorId>;
  firstName?: ValueGraphQLFilter<string>;
  lastName?: ValueGraphQLFilter<string>;
  ssn?: ValueGraphQLFilter<string>;
  initials?: ValueGraphQLFilter<string>;
  numberOfBooks?: ValueGraphQLFilter<number>;
  bookComments?: ValueGraphQLFilter<string>;
  isPopular?: BooleanGraphQLFilter;
  age?: ValueGraphQLFilter<number>;
  graduated?: ValueGraphQLFilter<Date>;
  nickNames?: ValueGraphQLFilter<string[]>;
  nickNamesUpper?: ValueGraphQLFilter<string[]>;
  wasEverPopular?: BooleanGraphQLFilter;
  isFunny?: BooleanGraphQLFilter;
  mentorNames?: ValueGraphQLFilter<string>;
  menteeNames?: ValueGraphQLFilter<string>;
  address?: ValueGraphQLFilter<Address>;
  businessAddress?: ValueGraphQLFilter<z.input<typeof AddressSchema>>;
  quotes?: ValueGraphQLFilter<Quotes>;
  numberOfAtoms?: ValueGraphQLFilter<bigint>;
  deletedAt?: ValueGraphQLFilter<Date>;
  numberOfPublicReviews?: ValueGraphQLFilter<number>;
  numberOfPublicReviews2?: ValueGraphQLFilter<number>;
  tagsOfAllBooks?: ValueGraphQLFilter<string>;
  search?: ValueGraphQLFilter<string>;
  imageFileName?: ValueGraphQLFilter<string>;
  certificate?: ValueGraphQLFilter<Uint8Array>;
  createdAt?: ValueGraphQLFilter<Date>;
  updatedAt?: ValueGraphQLFilter<Date>;
  rangeOfBooks?: ValueGraphQLFilter<BookRange>;
  favoriteColors?: ValueGraphQLFilter<Color[]>;
  favoriteShape?: ValueGraphQLFilter<FavoriteShape>;
  currentDraftBook?: EntityGraphQLFilter<Book, BookId, GraphQLFilterOf<Book>, null>;
  currentDraftBookId?: ValueGraphQLFilter<BookId>;
  favoriteBook?: EntityGraphQLFilter<Book, BookId, GraphQLFilterOf<Book>, null>;
  favoriteBookId?: ValueGraphQLFilter<BookId>;
  mentor?: EntityGraphQLFilter<Author, AuthorId, GraphQLFilterOf<Author>, null>;
  mentorId?: ValueGraphQLFilter<AuthorId>;
  publisher?: EntityGraphQLFilter<Publisher, PublisherId, GraphQLFilterOf<Publisher>, null>;
  publisherId?: ValueGraphQLFilter<PublisherId>;
  publisherLargePublisher?: EntityGraphQLFilter<
    LargePublisher,
    LargePublisherId,
    GraphQLFilterOf<LargePublisher>,
    null
  >;
  publisherSmallPublisher?: EntityGraphQLFilter<
    SmallPublisher,
    SmallPublisherId,
    GraphQLFilterOf<SmallPublisher>,
    null
  >;
  rootMentor?: EntityGraphQLFilter<Author, AuthorId, GraphQLFilterOf<Author>, null>;
  rootMentorId?: ValueGraphQLFilter<AuthorId>;
  image?: EntityGraphQLFilter<Image, ImageId, GraphQLFilterOf<Image>, null | undefined>;
  userOneToOne?: EntityGraphQLFilter<User, UserId, GraphQLFilterOf<User>, null | undefined>;
  mentees?: EntityGraphQLFilter<Author, AuthorId, GraphQLFilterOf<Author>, null | undefined>;
  books?: EntityGraphQLFilter<Book, BookId, GraphQLFilterOf<Book>, null | undefined>;
  reviewerBooks?: EntityGraphQLFilter<Book, BookId, GraphQLFilterOf<Book>, null | undefined>;
  authoredTasks?: EntityGraphQLFilter<TaskNew, TaskNewId, GraphQLFilterOf<TaskNew>, null | undefined>;
  schedules?: EntityGraphQLFilter<AuthorSchedule, AuthorScheduleId, GraphQLFilterOf<AuthorSchedule>, null | undefined>;
  comments?: EntityGraphQLFilter<Comment, CommentId, GraphQLFilterOf<Comment>, null | undefined>;
  tasks?: EntityGraphQLFilter<TaskNew, TaskNewId, GraphQLFilterOf<TaskNew>, null | undefined>;
  spotlightAuthorPublishers?: EntityGraphQLFilter<Publisher, PublisherId, GraphQLFilterOf<Publisher>, null | undefined>;
  spotlightAuthorPublishersLargePublisher?: EntityGraphQLFilter<
    LargePublisher,
    LargePublisherId,
    GraphQLFilterOf<LargePublisher>,
    null
  >;
  spotlightAuthorPublishersSmallPublisher?: EntityGraphQLFilter<
    SmallPublisher,
    SmallPublisherId,
    GraphQLFilterOf<SmallPublisher>,
    null
  >;
  mentorsClosure?: EntityGraphQLFilter<Author, AuthorId, GraphQLFilterOf<Author>, null | undefined>;
  menteesClosure?: EntityGraphQLFilter<Author, AuthorId, GraphQLFilterOf<Author>, null | undefined>;
  tags?: EntityGraphQLFilter<Tag, TagId, GraphQLFilterOf<Tag>, null | undefined>;
  bestReviews?: EntityGraphQLFilter<BookReview, BookReviewId, GraphQLFilterOf<BookReview>, null | undefined>;
}

export interface AuthorOrder {
  id?: OrderBy;
  firstName?: OrderBy;
  lastName?: OrderBy;
  ssn?: OrderBy;
  initials?: OrderBy;
  numberOfBooks?: OrderBy;
  bookComments?: OrderBy;
  isPopular?: OrderBy;
  age?: OrderBy;
  graduated?: OrderBy;
  nickNames?: OrderBy;
  nickNamesUpper?: OrderBy;
  wasEverPopular?: OrderBy;
  isFunny?: OrderBy;
  mentorNames?: OrderBy;
  menteeNames?: OrderBy;
  address?: OrderBy;
  businessAddress?: OrderBy;
  quotes?: OrderBy;
  numberOfAtoms?: OrderBy;
  deletedAt?: OrderBy;
  numberOfPublicReviews?: OrderBy;
  numberOfPublicReviews2?: OrderBy;
  tagsOfAllBooks?: OrderBy;
  search?: OrderBy;
  imageFileName?: OrderBy;
  certificate?: OrderBy;
  createdAt?: OrderBy;
  updatedAt?: OrderBy;
  rangeOfBooks?: OrderBy;
  favoriteColors?: OrderBy;
  favoriteShape?: OrderBy;
  currentDraftBook?: BookOrder;
  favoriteBook?: BookOrder;
  mentor?: AuthorOrder;
  publisher?: PublisherOrder;
  rootMentor?: AuthorOrder;
}

export interface AuthorFactoryExtras {
  withNumberOfBooks?: number;
  withBookComments?: string | null;
  withNickNamesUpper?: string[] | null;
  withMentorNames?: string | null;
  withMenteeNames?: string | null;
  withNumberOfPublicReviews?: number | null;
  withNumberOfPublicReviews2?: number | null;
  withTagsOfAllBooks?: string | null;
  withSearch?: string | null;
  withImageFileName?: string | null;
  withRangeOfBooks?: BookRange | null;
}

export interface AuthorScopes {
  adult: AuthorScope;
  active: AuthorScope;
  popular: AuthorScope;
  popularAdult: AuthorScope;
  recentAdults: AuthorScope;
  recentAdultsViaAdult: AuthorScope;
  senior: AuthorScope;
  popularOrSenior: AuthorScope;
  named: (prefix: string) => AuthorScope;
  named2: (prefix: string) => AuthorScope;
  titleOrRated: AuthorScope;
  hasBooks: AuthorScope;
  booksReviewedBy: (reviewer: Author) => AuthorScope;
}

export type AuthorScope = Scope<Author, AuthorScopes>;

export const authorConfig = new ConfigApi<Author, Context>();

export const authorScope = newScopeFn<Author, AuthorScope>("Author");

authorConfig.addRule(newRequiredRule("firstName"));
authorConfig.addRule(newRequiredRule("initials"));
authorConfig.addRule("numberOfBooks", newRequiredRule("numberOfBooks"));
authorConfig.addRule(newRequiredRule("isFunny"));
authorConfig.addRule(newRequiredRule("createdAt"));
authorConfig.addRule(newRequiredRule("updatedAt"));
authorConfig.setDefault("isFunny", false);

declare module "joist-core" {
  interface TypeMap {
    Author: {
      entityType: Author;
      filterType: AuthorFilter;
      gqlFilterType: AuthorGraphQLFilter;
      orderType: AuthorOrder;
      optsType: AuthorOpts;
      fieldsType: AuthorFields;
      columnsType: AuthorColumns;
      inheritanceType: never;
      supportsEmExecute: true;
      optIdsType: AuthorIdsOpts;
      factoryExtrasType: AuthorFactoryExtras;
      factoryOptsType: Parameters<typeof newAuthor>[1];
    };
  }
}

export abstract class AuthorCodegen extends BaseEntity<EntityManager, string, number> implements Entity {
  static readonly tagName = "a";
  static readonly metadata: EntityMetadata<Author>;

  declare protected __readFields1: number;

  declare readonly __type: { 0: "Author" };

  abstract readonly favoriteBook: ReactiveReference<Author, Book, undefined>;
  abstract readonly rootMentor: ReactiveReference<Author, Author, undefined>;
  /**
   * Example of a closure table.
   * @generated Author.md
   */
  abstract readonly menteesClosure: ReactiveManyToMany<Author, Author>; // author_to_mentees_closure mentor_id mentee_id

  /**
   * Example of a ReactiveManyToMany - a derived m2m that auto-calculates its membership.
   * @generated Author.md
   */
  abstract readonly bestReviews: ReactiveManyToMany<Author, BookReview>; // authors_to_best_reviews author_id book_review_id

  readonly mentees: Collection<Author, Author> = hasMany();
  readonly books: Collection<Author, Book> = hasMany();
  readonly reviewerBooks: Collection<Author, Book> = hasMany();
  readonly authoredTasks: Collection<Author, TaskNew> = hasMany();
  readonly schedules: Collection<Author, AuthorSchedule> = hasMany();
  readonly comments: Collection<Author, Comment> = hasMany();
  readonly tasks: Collection<Author, TaskNew> = hasMany();
  readonly spotlightAuthorPublishers: Collection<Author, Publisher> = hasMany();
  readonly currentDraftBook: ManyToOneReference<Author, Book, undefined> = hasOne();
  readonly mentor: ManyToOneReference<Author, Author, undefined> = hasOne();
  /**
   * The publisher this author writes for.
   * @generated Author.md
   */
  readonly publisher: ManyToOneReference<Author, Publisher, undefined> = hasOne();
  readonly mentorsRecursive: ReadOnlyCollection<Author, Author> = hasRecursiveParents("mentor", "menteesRecursive");
  readonly menteesRecursive: ReadOnlyCollection<Author, Author> = hasRecursiveChildren("mentees", "mentorsRecursive");
  readonly image: OneToOneReference<Author, Image> = hasOneToOne();
  readonly userOneToOne: OneToOneReference<Author, User> = hasOneToOne();
  readonly mentorsClosure: ReactiveManyToManyOtherSide<Author, Author> = hasReactiveManyToManyOtherSide(); // author_to_mentees_closure mentee_id mentor_id
  readonly tags: Collection<Author, Tag> = hasManyToMany(); // authors_to_tags author_id tag_id

  get id(): AuthorId {
    return this.idMaybe ?? failNoIdYet("Author");
  }

  get idMaybe(): AuthorId | undefined {
    return this.idTaggedMaybe;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("Author");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    if ((this.__readFields & 8192) !== 0 && this.__taggedId !== undefined) {
      return this.__taggedId;
    }
    const id = this.idDbMaybe;
    return id === undefined ? undefined : (this.__taggedId ??= keyToTaggedId(authorMeta, id)!);
  }

  get idDbMaybe(): number | undefined {
    return (this.__readFields & 8192) !== 0 ? this.__values.id : getColdField(this, "id", 13);
  }

  /**
   * The author's first name.
   * @generated Author.md
   */
  get firstName(): string {
    return (this.__readFields & 2048) !== 0 ? this.__values.firstName : getColdField(this, "firstName", 11);
  }

  set firstName(firstName: string) {
    setField(this, 11, firstName);
  }

  get lastName(): string | undefined {
    return (this.__readFields & 262144) !== 0 ? this.__values.lastName : getColdField(this, "lastName", 18);
  }

  set lastName(lastName: string | undefined) {
    setField(this, 18, lastName);
  }

  get ssn(): string | undefined {
    return (this.__readFields1 & 2) !== 0 ? this.__values.ssn : getColdField(this, "ssn", 33);
  }

  set ssn(ssn: string | undefined) {
    setField(this, 33, ssn);
  }
  /**
   * Implements the business logic for a (synchronous) persisted derived value.
   * @generated Author.md
   */
  abstract get initials(): string;
  /**
   * Example of a derived async property that can be calculated via a populate hint.
   * @generated Author.md
   */
  abstract readonly numberOfBooks: ReactiveField<Author, number>;
  /**
   * Example of a derived async property that can be calculated via a populate hint through a polymorphic reference.
   * @generated Author.md
   */
  abstract readonly bookComments: ReactiveField<Author, string | undefined>;
  /**
   * Implements a public API for controlling access to a protected field (`wasEverPopular`).
   * @generated Author.md
   */
  get isPopular(): boolean | undefined {
    return (this.__readFields & 131072) !== 0 ? this.__values.isPopular : getColdField(this, "isPopular", 17);
  }

  set isPopular(isPopular: boolean | undefined) {
    setField(this, 17, isPopular);
  }

  get age(): number | undefined {
    return (this.__readFields & 2) !== 0 ? this.__values.age : getColdField(this, "age", 1);
  }

  set age(age: number | undefined) {
    setField(this, 1, age);
  }

  get graduated(): Date | undefined {
    return (this.__readFields & 4096) !== 0 ? this.__values.graduated : getColdField(this, "graduated", 12);
  }

  set graduated(graduated: Date | undefined) {
    setField(this, 12, graduated);
  }

  get nickNames(): string[] | undefined {
    return (this.__readFields & 4194304) !== 0 ? this.__values.nickNames : getColdField(this, "nickNames", 22);
  }

  set nickNames(nickNames: string[] | undefined) {
    setField(this, 22, nickNames);
  }

  abstract readonly nickNamesUpper: ReactiveField<Author, string[] | undefined>;

  get wasEverPopular(): boolean | undefined {
    return (this.__readFields1 & 16) !== 0 ? this.__values.wasEverPopular : getColdField(this, "wasEverPopular", 36);
  }

  protected setWasEverPopular(wasEverPopular: boolean | undefined) {
    setField(this, 36, wasEverPopular);
  }

  get isFunny(): boolean {
    return (this.__readFields & 65536) !== 0 ? this.__values.isFunny : getColdField(this, "isFunny", 16);
  }

  set isFunny(isFunny: boolean) {
    setField(this, 16, isFunny);
  }
  /**
   * Example of a ReactiveField that uses a recursive parent relation.
   * @generated Author.md
   */
  abstract readonly mentorNames: ReactiveField<Author, string | undefined>;
  /**
   * Example of a ReactiveField that uses a recursive child relation.
   * @generated Author.md
   */
  abstract readonly menteeNames: ReactiveField<Author, string | undefined>;

  get address(): Address | undefined {
    return (this.__readFields & 1) !== 0 ? this.__values.address : getColdField(this, "address", 0);
  }

  set address(value: Address | undefined) {
    if (value) {
      assert(value, address);
    }
    setField(this, 0, value);
  }

  get businessAddress(): z.output<typeof AddressSchema> | undefined {
    return (this.__readFields & 8) !== 0 ? this.__values.businessAddress : getColdField(this, "businessAddress", 3);
  }

  set businessAddress(value: z.input<typeof AddressSchema> | undefined) {
    if (value) {
      setField(this, 3, AddressSchema.parse(value));
    } else {
      setField(this, 3, value);
    }
  }

  get quotes(): Quotes | undefined {
    return (this.__readFields & 536870912) !== 0 ? this.__values.quotes : getColdField(this, "quotes", 29);
  }

  set quotes(value: Quotes | undefined) {
    if (value) {
      assert(value, quotes);
    }
    setField(this, 29, value);
  }

  get numberOfAtoms(): bigint | undefined {
    return (this.__readFields & 16777216) !== 0 ? this.__values.numberOfAtoms : getColdField(this, "numberOfAtoms", 24);
  }

  set numberOfAtoms(numberOfAtoms: bigint | undefined) {
    setField(this, 24, numberOfAtoms);
  }

  get deletedAt(): Date | undefined {
    return (this.__readFields & 128) !== 0 ? this.__values.deletedAt : getColdField(this, "deletedAt", 7);
  }

  set deletedAt(deletedAt: Date | undefined) {
    setField(this, 7, deletedAt);
  }

  abstract readonly numberOfPublicReviews: ReactiveField<Author, number | undefined>;

  abstract readonly numberOfPublicReviews2: ReactiveField<Author, number | undefined>;

  abstract readonly tagsOfAllBooks: ReactiveField<Author, string | undefined>;

  abstract readonly search: ReactiveField<Author, string | undefined>;
  /**
   * Example of a ReactiveField that watches through an o2o relation.
   * @generated Author.md
   */
  abstract readonly imageFileName: ReactiveField<Author, string | undefined>;

  get certificate(): Uint8Array | undefined {
    return (this.__readFields & 16) !== 0 ? this.__values.certificate : getColdField(this, "certificate", 4);
  }

  set certificate(certificate: Uint8Array | undefined) {
    setField(this, 4, certificate);
  }

  get createdAt(): Date {
    return (this.__readFields & 32) !== 0 ? this.__values.createdAt : getColdField(this, "createdAt", 5);
  }

  get updatedAt(): Date {
    return (this.__readFields1 & 8) !== 0 ? this.__values.updatedAt : getColdField(this, "updatedAt", 35);
  }
  /**
   * Example of a derived async enum.
   * @generated Author.md
   */
  abstract readonly rangeOfBooks: ReactiveField<Author, BookRange | undefined>;

  get isFew(): boolean {
    return ((this.__readFields & 1073741824) !== 0
      ? this.__values.rangeOfBooks
      : getColdField(this, "rangeOfBooks", 30)) === BookRange.Few;
  }

  get isLot(): boolean {
    return ((this.__readFields & 1073741824) !== 0
      ? this.__values.rangeOfBooks
      : getColdField(this, "rangeOfBooks", 30)) === BookRange.Lot;
  }

  get favoriteColors(): Color[] {
    return ((this.__readFields & 512) !== 0 ? this.__values.favoriteColors : getColdField(this, "favoriteColors", 9)) ||
      [];
  }

  get favoriteColorsDetails(): ColorDetails[] {
    return this.favoriteColors.map((code) => Colors.getByCode(code));
  }

  set favoriteColors(favoriteColors: Color[]) {
    setField(this, 9, favoriteColors);
  }

  get isRed(): boolean {
    return this.favoriteColors.includes(Color.Red);
  }

  get isGreen(): boolean {
    return this.favoriteColors.includes(Color.Green);
  }

  get isBlue(): boolean {
    return this.favoriteColors.includes(Color.Blue);
  }

  get favoriteShape(): FavoriteShape | undefined {
    return (this.__readFields & 1024) !== 0 ? this.__values.favoriteShape : getColdField(this, "favoriteShape", 10);
  }

  set favoriteShape(favoriteShape: FavoriteShape | undefined) {
    setField(this, 10, favoriteShape);
  }

  get isCircle(): boolean {
    return this.favoriteShape === FavoriteShape.Circle;
  }

  get isSquare(): boolean {
    return this.favoriteShape === FavoriteShape.Square;
  }

  get isTriangle(): boolean {
    return this.favoriteShape === FavoriteShape.Triangle;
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
  set(opts: Partial<AuthorOpts>): void {
    setOpts(this as any as Author, opts);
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
  setPartial(opts: PartialOrNull<AuthorOpts>): void {
    setOpts(this as any as Author, opts as OptsOf<Author>, { partial: true });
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
  setDeepPartial(opts: DeepPartialOrNull<Author>): Promise<void> {
    return updatePartial(this as any as Author, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<Author> {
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
  load<U, V>(fn: (lens: Lens<Author>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as Author, fn, opts);
  }

  populate<const H extends LoadHint<Author>>(
    opts: { hint: H & ValidLoadHint<Author, H>; forceReload?: boolean },
  ): Promise<Loaded<Author, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<Author>>(hint: H & ValidLoadHint<Author, H>): Promise<Loaded<Author, H>>;
  populate<const H extends LoadHint<Author>, V>(
    opts: { hint: H & ValidLoadHint<Author, H>; forceReload?: boolean },
    fn: (a: Loaded<Author, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<Author>, V>(
    hint: H & ValidLoadHint<Author, H>,
    fn: (a: Loaded<Author, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<Author>, V>(
    hintOrOpts: any,
    fn?: (a: Loaded<Author, H>) => V,
  ): Promise<Loaded<Author, H> | V> {
    return this.em.populate(this as any as Author, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<Author>>(hint: H): this is Loaded<Author, H> {
    return isLoaded(this as any as Author, hint);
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
  toJSON<const H extends ToJsonHint<Author>>(hint: H & ValidJsonHint<Author, H>): Promise<JsonPayload<Author, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
