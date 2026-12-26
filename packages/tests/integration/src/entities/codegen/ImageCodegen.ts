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
  type Book,
  type BookId,
  type BookOrder,
  type Entity,
  EntityManager,
  type Image,
  imageMeta,
  ImageType,
  ImageTypeDetails,
  ImageTypes,
  type LargePublisher,
  type LargePublisherId,
  newImage,
  type Publisher,
  type PublisherId,
  type PublisherOrder,
  type SmallPublisher,
  type SmallPublisherId,
} from "../entities";

export type ImageId = Flavor<string, "Image">;

export interface ImageFields {
  id: { kind: "primitive"; type: string; unique: true; nullable: never };
  fileName: { kind: "primitive"; type: string; unique: false; nullable: never; derived: false };
  createdAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  updatedAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  type: { kind: "enum"; type: ImageType; nullable: never; accessors: keyof typeof ImageType };
  author: { kind: "m2o"; type: Author; nullable: undefined; derived: false };
  book: { kind: "m2o"; type: Book; nullable: undefined; derived: false };
  publisher: { kind: "m2o"; type: Publisher; nullable: undefined; derived: false };
}

export interface ImageColumns {
  id: { fieldName: "id"; type: IdOf<Image>; entity: Image; nullable: false; insert: "optional"; update: false };
  fileName: { type: string; fieldName: "fileName"; nullable: false; insert: "required"; update: true };
  createdAt: { type: Date; fieldName: "createdAt"; nullable: false; insert: "optional"; update: true };
  updatedAt: { type: Date; fieldName: "updatedAt"; nullable: false; insert: "optional"; update: true };
  typeId: { type: ImageType; fieldName: "type"; nullable: false; insert: "required"; update: true };
  authorId: {
    type: IdOf<Author>;
    entity: Author;
    fieldName: "author";
    nullable: true;
    insert: "optional";
    update: true;
  };
  bookId: { type: IdOf<Book>; entity: Book; fieldName: "book"; nullable: true; insert: "optional"; update: true };
  publisherId: {
    type: IdOf<Publisher>;
    entity: Publisher;
    fieldName: "publisher";
    nullable: true;
    insert: "optional";
    update: true;
  };
}

export interface ImageOpts {
  fileName: string;
  type: ImageType;
  author?: Author | AuthorId | null;
  book?: Book | BookId | null;
  publisher?: Publisher | PublisherId | null;
}

export interface ImageIdsOpts {
  authorId?: AuthorId | null;
  bookId?: BookId | null;
  publisherId?: PublisherId | null;
}

export interface ImageFilter {
  id?: ValueFilter<ImageId, never> | null;
  fileName?: ValueFilter<string, never>;
  createdAt?: ValueFilter<Date, never>;
  updatedAt?: ValueFilter<Date, never>;
  type?: ValueFilter<ImageType, never>;
  author?: EntityFilter<Author, AuthorId, FilterOf<Author>, null>;
  book?: EntityFilter<Book, BookId, FilterOf<Book>, null>;
  publisher?: EntityFilter<Publisher, PublisherId, FilterOf<Publisher>, null>;
  publisherLargePublisher?: EntityFilter<LargePublisher, LargePublisherId, FilterOf<LargePublisher>, null>;
  publisherSmallPublisher?: EntityFilter<SmallPublisher, SmallPublisherId, FilterOf<SmallPublisher>, null>;
}

export interface ImageGraphQLFilter {
  id?: ValueGraphQLFilter<ImageId>;
  fileName?: ValueGraphQLFilter<string>;
  createdAt?: ValueGraphQLFilter<Date>;
  updatedAt?: ValueGraphQLFilter<Date>;
  type?: ValueGraphQLFilter<ImageType>;
  author?: EntityGraphQLFilter<Author, AuthorId, GraphQLFilterOf<Author>, null>;
  authorId?: ValueGraphQLFilter<AuthorId>;
  book?: EntityGraphQLFilter<Book, BookId, GraphQLFilterOf<Book>, null>;
  bookId?: ValueGraphQLFilter<BookId>;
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
}

export interface ImageOrder {
  id?: OrderBy;
  fileName?: OrderBy;
  createdAt?: OrderBy;
  updatedAt?: OrderBy;
  type?: OrderBy;
  author?: AuthorOrder;
  book?: BookOrder;
  publisher?: PublisherOrder;
}

export interface ImageFactoryExtras {
  withType?: ImageType;
}

export interface ImageScopes {
}

export type ImageScope = Scope<Image, ImageScopes>;

export const imageConfig = new ConfigApi<Image, Context>();

export const imageScope = newScopeFn<Image, ImageScope>("Image");

imageConfig.addRule(newRequiredRule("fileName"));
imageConfig.addRule(newRequiredRule("createdAt"));
imageConfig.addRule(newRequiredRule("updatedAt"));
imageConfig.addRule(newRequiredRule("type"));

declare module "joist-core" {
  interface TypeMap {
    Image: {
      entityType: Image;
      filterType: ImageFilter;
      gqlFilterType: ImageGraphQLFilter;
      orderType: ImageOrder;
      optsType: ImageOpts;
      fieldsType: ImageFields;
      columnsType: ImageColumns;
      inheritanceType: never;
      supportsEmExecute: true;
      optIdsType: ImageIdsOpts;
      factoryExtrasType: ImageFactoryExtras;
      factoryOptsType: Parameters<typeof newImage>[1];
    };
  }
}

export abstract class ImageCodegen extends BaseEntity<EntityManager, string, number> implements Entity {
  static readonly tagName = "i";
  static readonly metadata: EntityMetadata<Image>;

  declare readonly __type: { 0: "Image" };

  readonly author: ManyToOneReference<Image, Author, undefined> = hasOne();
  readonly book: ManyToOneReference<Image, Book, undefined> = hasOne();
  readonly publisher: ManyToOneReference<Image, Publisher, undefined> = hasOne();

  get id(): ImageId {
    return this.idMaybe ?? failNoIdYet("Image");
  }

  get idMaybe(): ImageId | undefined {
    return this.idTaggedMaybe;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("Image");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    if ((this.__readFields & 16) !== 0 && this.__taggedId !== undefined) {
      return this.__taggedId;
    }
    const id = this.idDbMaybe;
    return id === undefined ? undefined : (this.__taggedId ??= keyToTaggedId(imageMeta, id)!);
  }

  get idDbMaybe(): number | undefined {
    return (this.__readFields & 16) !== 0 ? this.__values.id : getColdField(this, "id", 4);
  }

  get fileName(): string {
    return (this.__readFields & 8) !== 0 ? this.__values.fileName : getColdField(this, "fileName", 3);
  }

  set fileName(fileName: string) {
    setField(this, 3, fileName);
  }

  get createdAt(): Date {
    return (this.__readFields & 4) !== 0 ? this.__values.createdAt : getColdField(this, "createdAt", 2);
  }

  get updatedAt(): Date {
    return (this.__readFields & 128) !== 0 ? this.__values.updatedAt : getColdField(this, "updatedAt", 7);
  }

  get type(): ImageType {
    return (this.__readFields & 64) !== 0 ? this.__values.type : getColdField(this, "type", 6);
  }

  get typeDetails(): ImageTypeDetails {
    return ImageTypes.getByCode(this.type);
  }

  set type(type: ImageType) {
    setField(this, 6, type);
  }

  get isBookImage(): boolean {
    return this.type === ImageType.BookImage;
  }

  get isAuthorImage(): boolean {
    return this.type === ImageType.AuthorImage;
  }

  get isPublisherImage(): boolean {
    return this.type === ImageType.PublisherImage;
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
  set(opts: Partial<ImageOpts>): void {
    setOpts(this as any as Image, opts);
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
  setPartial(opts: PartialOrNull<ImageOpts>): void {
    setOpts(this as any as Image, opts as OptsOf<Image>, { partial: true });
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
  setDeepPartial(opts: DeepPartialOrNull<Image>): Promise<void> {
    return updatePartial(this as any as Image, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<Image> {
    return newChangesProxy(this) as any;
  }

  /**
   * Traverse from this entity using a lens, and load the result.
   *
   * @see {@link https://joist-orm.io/advanced/lenses | Lens Traversal} on the Joist docs
   */
  load<U, V>(fn: (lens: Lens<Image>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as Image, fn, opts);
  }

  populate<const H extends LoadHint<Image>>(
    opts: { hint: H & ValidLoadHint<Image, H>; forceReload?: boolean },
  ): Promise<Loaded<Image, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<Image>>(hint: H & ValidLoadHint<Image, H>): Promise<Loaded<Image, H>>;
  populate<const H extends LoadHint<Image>, V>(
    opts: { hint: H & ValidLoadHint<Image, H>; forceReload?: boolean },
    fn: (i: Loaded<Image, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<Image>, V>(
    hint: H & ValidLoadHint<Image, H>,
    fn: (i: Loaded<Image, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<Image>, V>(
    hintOrOpts: any,
    fn?: (i: Loaded<Image, H>) => V,
  ): Promise<Loaded<Image, H> | V> {
    return this.em.populate(this as any as Image, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<Image>>(hint: H): this is Loaded<Image, H> {
    return isLoaded(this as any as Image, hint);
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
  toJSON<const H extends ToJsonHint<Image>>(hint: H & ValidJsonHint<Image, H>): Promise<JsonPayload<Image, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
