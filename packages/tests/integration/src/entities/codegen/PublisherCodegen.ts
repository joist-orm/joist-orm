import {
  BaseEntity,
  type Changes,
  type Collection,
  ConfigApi,
  type DeepPartialOrNull,
  type EntityFilter,
  type EntityGraphQLFilter,
  type EntityMetadata,
  type EnumCollection,
  failNoIdYet,
  type FieldsOf,
  type FilterOf,
  type Flavor,
  getColdField,
  type GraphQLFilterOf,
  hasEnumCollection,
  hasMany,
  hasManyToMany,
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
  nowUTC,
  type OptsOf,
  type OrderBy,
  type PartialOrNull,
  type ReactiveField,
  type ReactiveReference,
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
import {
  type Author,
  type AuthorId,
  type AuthorOrder,
  type BookAdvance,
  type BookAdvanceId,
  Color,
  type Comment,
  type CommentId,
  type Entity,
  EntityManager,
  type Image,
  type ImageId,
  type LargePublisher,
  newPublisher,
  type Publisher,
  type PublisherGroup,
  type PublisherGroupId,
  type PublisherGroupOrder,
  publisherMeta,
  PublisherSize,
  PublisherSizeDetails,
  PublisherSizes,
  PublisherStatus,
  PublisherStatusDetails,
  PublisherStatuses,
  PublisherType,
  PublisherTypeDetails,
  PublisherTypes,
  type SmallPublisher,
  type SmallPublisherGroup,
  type SmallPublisherGroupId,
  type Tag,
  type TagId,
  type TaskOld,
  type TaskOldId,
} from "../entities";

export type PublisherId = Flavor<string, "Publisher">;

export interface PublisherFields {
  id: { kind: "primitive"; type: string; unique: true; nullable: never };
  name: { kind: "primitive"; type: string; unique: false; nullable: never; derived: false };
  latitude: { kind: "primitive"; type: number; unique: false; nullable: undefined; derived: false };
  longitude: { kind: "primitive"; type: number; unique: false; nullable: undefined; derived: false };
  hugeNumber: { kind: "primitive"; type: number; unique: false; nullable: undefined; derived: false };
  numberOfBookReviews: { kind: "primitive"; type: number; unique: false; nullable: never; derived: true };
  deletedAt: { kind: "primitive"; type: Date; unique: false; nullable: undefined; derived: false };
  titlesOfFavoriteBooks: { kind: "primitive"; type: string; unique: false; nullable: undefined; derived: true };
  bookAdvanceTitlesSnapshot: { kind: "primitive"; type: string; unique: false; nullable: undefined; derived: true };
  numberOfBookAdvancesSnapshot: { kind: "primitive"; type: string; unique: false; nullable: undefined; derived: true };
  baseSyncDefault: { kind: "primitive"; type: string; unique: false; nullable: never; derived: false };
  baseAsyncDefault: { kind: "primitive"; type: string; unique: false; nullable: never; derived: false };
  createdAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  updatedAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  favoriteAuthorName: { kind: "primitive"; type: string; unique: false; nullable: undefined; derived: true };
  rating: { kind: "primitive"; type: number; unique: false; nullable: undefined; derived: false };
  size: { kind: "enum"; type: PublisherSize; nullable: undefined };
  status: { kind: "enum"; type: PublisherStatus; nullable: undefined; accessors: keyof typeof PublisherStatus };
  type: { kind: "enum"; type: PublisherType; nullable: never };
  favoriteAuthor: { kind: "m2o"; type: Author; nullable: undefined; derived: true };
  group: { kind: "m2o"; type: PublisherGroup; nullable: undefined; derived: false };
  spotlightAuthor: { kind: "m2o"; type: Author; nullable: undefined; derived: false };
  tags: { kind: "m2m"; type: Tag };
  tasks: { kind: "m2m"; type: TaskOld };
  logoColors: { kind: "m2mEnum"; type: Color };
  authors: { kind: "o2m"; type: Author };
  bookAdvances: { kind: "o2m"; type: BookAdvance };
  comments: { kind: "o2m"; type: Comment };
  images: { kind: "o2m"; type: Image };
}

export interface PublisherColumns {
  id: { fieldName: "id"; type: IdOf<Publisher>; entity: Publisher; nullable: false; insert: "optional"; update: false };
  name: { type: string; fieldName: "name"; nullable: false; insert: "required"; update: true };
  latitude: { type: number; fieldName: "latitude"; nullable: true; insert: "optional"; update: true };
  longitude: { type: number; fieldName: "longitude"; nullable: true; insert: "optional"; update: true };
  hugeNumber: { type: number; fieldName: "hugeNumber"; nullable: true; insert: "optional"; update: true };
  numberOfBookReviews: {
    type: number;
    fieldName: "numberOfBookReviews";
    nullable: false;
    insert: "optional";
    update: true;
  };
  deletedAt: { type: Date; fieldName: "deletedAt"; nullable: true; insert: "optional"; update: true };
  titlesOfFavoriteBooks: {
    type: string;
    fieldName: "titlesOfFavoriteBooks";
    nullable: true;
    insert: "optional";
    update: true;
  };
  bookAdvanceTitlesSnapshot: {
    type: string;
    fieldName: "bookAdvanceTitlesSnapshot";
    nullable: true;
    insert: "optional";
    update: true;
  };
  numberOfBookAdvancesSnapshot: {
    type: string;
    fieldName: "numberOfBookAdvancesSnapshot";
    nullable: true;
    insert: "optional";
    update: true;
  };
  baseSyncDefault: { type: string; fieldName: "baseSyncDefault"; nullable: false; insert: "required"; update: true };
  baseAsyncDefault: { type: string; fieldName: "baseAsyncDefault"; nullable: false; insert: "required"; update: true };
  createdAt: { type: Date; fieldName: "createdAt"; nullable: false; insert: "optional"; update: true };
  updatedAt: { type: Date; fieldName: "updatedAt"; nullable: false; insert: "optional"; update: true };
  favoriteAuthorName: {
    type: string;
    fieldName: "favoriteAuthorName";
    nullable: true;
    insert: "optional";
    update: true;
  };
  rating: { type: number; fieldName: "rating"; nullable: true; insert: "optional"; update: true };
  sizeId: { type: PublisherSize; fieldName: "size"; nullable: true; insert: "optional"; update: true };
  statusId: { type: PublisherStatus; fieldName: "status"; nullable: true; insert: "optional"; update: true };
  typeId: { type: PublisherType; fieldName: "type"; nullable: false; insert: "optional"; update: true };
  favoriteAuthorId: {
    type: IdOf<Author>;
    entity: Author;
    fieldName: "favoriteAuthor";
    nullable: true;
    insert: "optional";
    update: true;
  };
  groupId: {
    type: IdOf<PublisherGroup>;
    entity: PublisherGroup;
    fieldName: "group";
    nullable: true;
    insert: "optional";
    update: true;
  };
  spotlightAuthorId: {
    type: IdOf<Author>;
    entity: Author;
    fieldName: "spotlightAuthor";
    nullable: true;
    insert: "optional";
    update: true;
  };
}

export interface PublisherOpts {
  name: string;
  latitude?: number | null;
  longitude?: number | null;
  hugeNumber?: number | null;
  deletedAt?: Date | null;
  baseSyncDefault?: string;
  baseAsyncDefault?: string;
  rating?: number | null;
  size?: PublisherSize | null;
  status?: PublisherStatus | null;
  type?: PublisherType;
  group?: PublisherGroup | PublisherGroupId | null;
  spotlightAuthor?: Author | AuthorId | null;
  authors?: Author[];
  bookAdvances?: BookAdvance[];
  comments?: Comment[];
  images?: Image[];
  tags?: Tag[];
  tasks?: TaskOld[];
  logoColors?: Color[];
}

export interface PublisherIdsOpts {
  groupId?: PublisherGroupId | null;
  spotlightAuthorId?: AuthorId | null;
  authorIds?: AuthorId[] | null;
  bookAdvanceIds?: BookAdvanceId[] | null;
  commentIds?: CommentId[] | null;
  imageIds?: ImageId[] | null;
  tagIds?: TagId[] | null;
  taskIds?: TaskOldId[] | null;
}

export interface PublisherFilter {
  id?: ValueFilter<PublisherId, never> | null;
  name?: ValueFilter<string, never>;
  latitude?: ValueFilter<number, null>;
  longitude?: ValueFilter<number, null>;
  hugeNumber?: ValueFilter<number, null>;
  numberOfBookReviews?: ValueFilter<number, never>;
  deletedAt?: ValueFilter<Date, null>;
  titlesOfFavoriteBooks?: ValueFilter<string, null>;
  bookAdvanceTitlesSnapshot?: ValueFilter<string, null>;
  numberOfBookAdvancesSnapshot?: ValueFilter<string, null>;
  baseSyncDefault?: ValueFilter<string, never>;
  baseAsyncDefault?: ValueFilter<string, never>;
  createdAt?: ValueFilter<Date, never>;
  updatedAt?: ValueFilter<Date, never>;
  favoriteAuthorName?: ValueFilter<string, null>;
  rating?: ValueFilter<number, null>;
  size?: ValueFilter<PublisherSize, null>;
  status?: ValueFilter<PublisherStatus, null>;
  type?: ValueFilter<PublisherType, never>;
  favoriteAuthor?: EntityFilter<Author, AuthorId, FilterOf<Author>, null>;
  group?: EntityFilter<PublisherGroup, PublisherGroupId, FilterOf<PublisherGroup>, null>;
  groupSmallPublisherGroup?: EntityFilter<
    SmallPublisherGroup,
    SmallPublisherGroupId,
    FilterOf<SmallPublisherGroup>,
    null
  >;
  spotlightAuthor?: EntityFilter<Author, AuthorId, FilterOf<Author>, null>;
  authors?: EntityFilter<Author, AuthorId, FilterOf<Author>, null | undefined>;
  bookAdvances?: EntityFilter<BookAdvance, BookAdvanceId, FilterOf<BookAdvance>, null | undefined>;
  comments?: EntityFilter<Comment, CommentId, FilterOf<Comment>, null | undefined>;
  images?: EntityFilter<Image, ImageId, FilterOf<Image>, null | undefined>;
  tags?: EntityFilter<Tag, TagId, FilterOf<Tag>, null | undefined>;
  tasks?: EntityFilter<TaskOld, TaskOldId, FilterOf<TaskOld>, null | undefined>;
  logoColors?: ValueFilter<Color, null | undefined>;
}

export interface PublisherGraphQLFilter {
  id?: ValueGraphQLFilter<PublisherId>;
  name?: ValueGraphQLFilter<string>;
  latitude?: ValueGraphQLFilter<number>;
  longitude?: ValueGraphQLFilter<number>;
  hugeNumber?: ValueGraphQLFilter<number>;
  numberOfBookReviews?: ValueGraphQLFilter<number>;
  deletedAt?: ValueGraphQLFilter<Date>;
  titlesOfFavoriteBooks?: ValueGraphQLFilter<string>;
  bookAdvanceTitlesSnapshot?: ValueGraphQLFilter<string>;
  numberOfBookAdvancesSnapshot?: ValueGraphQLFilter<string>;
  baseSyncDefault?: ValueGraphQLFilter<string>;
  baseAsyncDefault?: ValueGraphQLFilter<string>;
  createdAt?: ValueGraphQLFilter<Date>;
  updatedAt?: ValueGraphQLFilter<Date>;
  favoriteAuthorName?: ValueGraphQLFilter<string>;
  rating?: ValueGraphQLFilter<number>;
  size?: ValueGraphQLFilter<PublisherSize>;
  status?: ValueGraphQLFilter<PublisherStatus>;
  type?: ValueGraphQLFilter<PublisherType>;
  favoriteAuthor?: EntityGraphQLFilter<Author, AuthorId, GraphQLFilterOf<Author>, null>;
  favoriteAuthorId?: ValueGraphQLFilter<AuthorId>;
  group?: EntityGraphQLFilter<PublisherGroup, PublisherGroupId, GraphQLFilterOf<PublisherGroup>, null>;
  groupId?: ValueGraphQLFilter<PublisherGroupId>;
  groupSmallPublisherGroup?: EntityGraphQLFilter<
    SmallPublisherGroup,
    SmallPublisherGroupId,
    GraphQLFilterOf<SmallPublisherGroup>,
    null
  >;
  spotlightAuthor?: EntityGraphQLFilter<Author, AuthorId, GraphQLFilterOf<Author>, null>;
  spotlightAuthorId?: ValueGraphQLFilter<AuthorId>;
  authors?: EntityGraphQLFilter<Author, AuthorId, GraphQLFilterOf<Author>, null | undefined>;
  bookAdvances?: EntityGraphQLFilter<BookAdvance, BookAdvanceId, GraphQLFilterOf<BookAdvance>, null | undefined>;
  comments?: EntityGraphQLFilter<Comment, CommentId, GraphQLFilterOf<Comment>, null | undefined>;
  images?: EntityGraphQLFilter<Image, ImageId, GraphQLFilterOf<Image>, null | undefined>;
  tags?: EntityGraphQLFilter<Tag, TagId, GraphQLFilterOf<Tag>, null | undefined>;
  tasks?: EntityGraphQLFilter<TaskOld, TaskOldId, GraphQLFilterOf<TaskOld>, null | undefined>;
  logoColors?: ValueGraphQLFilter<Color>;
}

export interface PublisherOrder {
  id?: OrderBy;
  name?: OrderBy;
  latitude?: OrderBy;
  longitude?: OrderBy;
  hugeNumber?: OrderBy;
  numberOfBookReviews?: OrderBy;
  deletedAt?: OrderBy;
  titlesOfFavoriteBooks?: OrderBy;
  bookAdvanceTitlesSnapshot?: OrderBy;
  numberOfBookAdvancesSnapshot?: OrderBy;
  baseSyncDefault?: OrderBy;
  baseAsyncDefault?: OrderBy;
  createdAt?: OrderBy;
  updatedAt?: OrderBy;
  favoriteAuthorName?: OrderBy;
  rating?: OrderBy;
  size?: OrderBy;
  status?: OrderBy;
  type?: OrderBy;
  favoriteAuthor?: AuthorOrder;
  group?: PublisherGroupOrder;
  spotlightAuthor?: AuthorOrder;
}

export interface PublisherFactoryExtras {
  withNumberOfBookReviews?: number;
  withTitlesOfFavoriteBooks?: string | null;
  withBookAdvanceTitlesSnapshot?: string | null;
  withNumberOfBookAdvancesSnapshot?: string | null;
  withFavoriteAuthorName?: string | null;
  withStatus?: PublisherStatus | null;
}

export interface PublisherScopes {
}

export type PublisherScope = Scope<Publisher, PublisherScopes>;

export const publisherConfig = new ConfigApi<Publisher, Context>();

export const publisherScope = newScopeFn<Publisher, PublisherScope>("Publisher");

publisherConfig.addRule(newRequiredRule("name"));
publisherConfig.addRule("numberOfBookReviews", newRequiredRule("numberOfBookReviews"));
publisherConfig.addRule(newRequiredRule("baseSyncDefault"));
publisherConfig.addRule(newRequiredRule("baseAsyncDefault"));
publisherConfig.addRule(newRequiredRule("createdAt"));
publisherConfig.addRule(newRequiredRule("updatedAt"));
publisherConfig.addRule(newRequiredRule("type"));
publisherConfig.setDefault("numberOfBookReviews", 0);
publisherConfig.setDefault("type", PublisherType.Big);

declare module "joist-core" {
  interface TypeMap {
    Publisher: {
      entityType: Publisher;
      filterType: PublisherFilter;
      gqlFilterType: PublisherGraphQLFilter;
      orderType: PublisherOrder;
      optsType: PublisherOpts;
      fieldsType: PublisherFields;
      columnsType: PublisherColumns;
      inheritanceType: "cti";
      supportsEmExecute: false;
      optIdsType: PublisherIdsOpts;
      factoryExtrasType: PublisherFactoryExtras;
      factoryOptsType: Parameters<typeof newPublisher>[1];
    };
  }
}

export abstract class PublisherCodegen extends BaseEntity<EntityManager, string, number> implements Entity {
  static readonly tagName = "p";
  static readonly metadata: EntityMetadata<Publisher>;

  declare readonly __type: { 0: "Publisher" };

  /**
   * Example of a ReactiveReference in an entity with subtypes.
   * @generated Publisher.md
   */
  abstract readonly favoriteAuthor: ReactiveReference<Publisher, Author, undefined>;
  readonly authors: Collection<Publisher, Author> = hasMany();
  readonly bookAdvances: Collection<Publisher, BookAdvance> = hasMany();
  readonly comments: Collection<Publisher, Comment> = hasMany();
  readonly images: Collection<Publisher, Image> = hasMany();
  readonly group: ManyToOneReference<Publisher, PublisherGroup, undefined> = hasOne();
  readonly spotlightAuthor: ManyToOneReference<Publisher, Author, undefined> = hasOne();
  readonly tags: Collection<Publisher, Tag> = hasManyToMany(); // publishers_to_tags publisher_id tag_id
  readonly tasks: Collection<Publisher, TaskOld> = hasManyToMany(); // tasks_to_publishers publisher_id task_id
  readonly logoColors: EnumCollection<Publisher, Color> = hasEnumCollection(); // publisher_logo_colors publisher_id logo_color_id

  get id(): PublisherId {
    return this.idMaybe ?? failNoIdYet("Publisher");
  }

  get idMaybe(): PublisherId | undefined {
    return this.idTaggedMaybe;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("Publisher");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    if ((this.__readFields & 4096) !== 0 && this.__taggedId !== undefined) {
      return this.__taggedId;
    }
    const id = this.idDbMaybe;
    return id === undefined ? undefined : (this.__taggedId ??= keyToTaggedId(publisherMeta, id)!);
  }

  get idDbMaybe(): number | undefined {
    return (this.__readFields & 4096) !== 0 ? this.__values.id : getColdField(this, "id", 12);
  }

  get name(): string {
    return (this.__readFields & 32768) !== 0 ? this.__values.name : getColdField(this, "name", 15);
  }

  set name(name: string) {
    setField(this, 15, name);
  }

  get latitude(): number | undefined {
    return (this.__readFields & 8192) !== 0 ? this.__values.latitude : getColdField(this, "latitude", 13);
  }

  set latitude(latitude: number | undefined) {
    setField(this, 13, latitude);
  }

  get longitude(): number | undefined {
    return (this.__readFields & 16384) !== 0 ? this.__values.longitude : getColdField(this, "longitude", 14);
  }

  set longitude(longitude: number | undefined) {
    setField(this, 14, longitude);
  }

  get hugeNumber(): number | undefined {
    return (this.__readFields & 2048) !== 0 ? this.__values.hugeNumber : getColdField(this, "hugeNumber", 11);
  }

  set hugeNumber(hugeNumber: number | undefined) {
    setField(this, 11, hugeNumber);
  }
  /**
   * Example of a reactive query.
   * @generated Publisher.md
   */
  abstract readonly numberOfBookReviews: ReactiveField<Publisher, number>;

  get deletedAt(): Date | undefined {
    return (this.__readFields & 128) !== 0 ? this.__values.deletedAt : getColdField(this, "deletedAt", 7);
  }

  set deletedAt(deletedAt: Date | undefined) {
    setField(this, 7, deletedAt);
  }
  /**
   * Example of a ReactiveField reacting to ReactiveReferences (where a.favoriteBook is a unique).
   * @generated Publisher.md
   */
  abstract readonly titlesOfFavoriteBooks: ReactiveField<Publisher, string | undefined>;
  /**
   * Example of a RF that uses a lot of read-only hints, it should recalc only when p.name itself changes.
   * @generated Publisher.md
   */
  abstract readonly bookAdvanceTitlesSnapshot: ReactiveField<Publisher, string | undefined>;
  /**
   * Example of a RF that uses solely a o2m read-only hints, it should recalc only when p.name itself changes.
   * @generated Publisher.md
   */
  abstract readonly numberOfBookAdvancesSnapshot: ReactiveField<Publisher, string | undefined>;

  get baseSyncDefault(): string {
    return (this.__readFields & 4) !== 0 ? this.__values.baseSyncDefault : getColdField(this, "baseSyncDefault", 2);
  }

  set baseSyncDefault(baseSyncDefault: string) {
    setField(this, 2, baseSyncDefault);
  }

  get baseAsyncDefault(): string {
    return (this.__readFields & 2) !== 0 ? this.__values.baseAsyncDefault : getColdField(this, "baseAsyncDefault", 1);
  }

  set baseAsyncDefault(baseAsyncDefault: string) {
    setField(this, 1, baseAsyncDefault);
  }

  get createdAt(): Date {
    return (this.__readFields & 64) !== 0 ? this.__values.createdAt : getColdField(this, "createdAt", 6);
  }

  get updatedAt(): Date {
    return (this.__readFields & 67108864) !== 0 ? this.__values.updatedAt : getColdField(this, "updatedAt", 26);
  }
  /**
   * Example of a ReactiveField reacting to ReactiveReferences (where p.favoriteAuthor is not unique) .
   * @generated Publisher.md
   */
  abstract readonly favoriteAuthorName: ReactiveField<Publisher, string | undefined>;

  get rating(): number | undefined {
    return (this.__readFields & 262144) !== 0 ? this.__values.rating : getColdField(this, "rating", 18);
  }

  set rating(rating: number | undefined) {
    setField(this, 18, rating);
  }

  get size(): PublisherSize | undefined {
    return (this.__readFields & 2097152) !== 0 ? this.__values.size : getColdField(this, "size", 21);
  }

  get sizeDetails(): PublisherSizeDetails | undefined {
    return this.size ? PublisherSizes.getByCode(this.size) : undefined;
  }

  set size(size: PublisherSize | undefined) {
    setField(this, 21, size);
  }

  get isSizeSmall(): boolean {
    return this.size === PublisherSize.Small;
  }

  get isSizeLarge(): boolean {
    return this.size === PublisherSize.Large;
  }

  get status(): PublisherStatus | undefined {
    return (this.__readFields & 8388608) !== 0 ? this.__values.status : getColdField(this, "status", 23);
  }

  get statusDetails(): PublisherStatusDetails | undefined {
    return this.status ? PublisherStatuses.getByCode(this.status) : undefined;
  }

  set status(status: PublisherStatus | undefined) {
    setField(this, 23, status);
  }

  get isDraft(): boolean {
    return this.status === PublisherStatus.Draft;
  }

  get isActive(): boolean {
    return this.status === PublisherStatus.Active;
  }

  get type(): PublisherType {
    return (this.__readFields & 33554432) !== 0 ? this.__values.type : getColdField(this, "type", 25);
  }

  get typeDetails(): PublisherTypeDetails {
    return PublisherTypes.getByCode(this.type);
  }

  set type(type: PublisherType) {
    setField(this, 25, type);
  }

  get isTypeSmall(): boolean {
    return this.type === PublisherType.Small;
  }

  get isTypeBig(): boolean {
    return this.type === PublisherType.Big;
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
  set(opts: Partial<PublisherOpts>): void {
    setOpts(this as any as Publisher, opts);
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
  setPartial(opts: PartialOrNull<PublisherOpts>): void {
    setOpts(this as any as Publisher, opts as OptsOf<Publisher>, { partial: true });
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
  setDeepPartial(opts: DeepPartialOrNull<Publisher>): Promise<void> {
    return updatePartial(this as any as Publisher, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<
    Publisher,
    | keyof (FieldsOf<Publisher> & RelationsOf<Publisher>)
    | keyof (FieldsOf<LargePublisher> & RelationsOf<LargePublisher>)
    | keyof (FieldsOf<SmallPublisher> & RelationsOf<SmallPublisher>)
  > {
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
  load<U, V>(fn: (lens: Lens<Publisher>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as Publisher, fn, opts);
  }

  populate<const H extends LoadHint<Publisher>>(
    opts: { hint: H & ValidLoadHint<Publisher, H>; forceReload?: boolean },
  ): Promise<Loaded<Publisher, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<Publisher>>(hint: H & ValidLoadHint<Publisher, H>): Promise<Loaded<Publisher, H>>;
  populate<const H extends LoadHint<Publisher>, V>(
    opts: { hint: H & ValidLoadHint<Publisher, H>; forceReload?: boolean },
    fn: (p: Loaded<Publisher, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<Publisher>, V>(
    hint: H & ValidLoadHint<Publisher, H>,
    fn: (p: Loaded<Publisher, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<Publisher>, V>(
    hintOrOpts: any,
    fn?: (p: Loaded<Publisher, H>) => V,
  ): Promise<Loaded<Publisher, H> | V> {
    return this.em.populate(this as any as Publisher, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<Publisher>>(hint: H): this is Loaded<Publisher, H> {
    return isLoaded(this as any as Publisher, hint);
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
  toJSON<const H extends ToJsonHint<Publisher>>(
    hint: H & ValidJsonHint<Publisher, H>,
  ): Promise<JsonPayload<Publisher, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
