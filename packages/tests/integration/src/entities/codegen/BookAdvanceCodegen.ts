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
  AdvanceStatus,
  AdvanceStatusDetails,
  AdvanceStatuses,
  type Book,
  type BookAdvance,
  bookAdvanceMeta,
  type BookId,
  type BookOrder,
  type Entity,
  EntityManager,
  type LargePublisher,
  type LargePublisherId,
  newBookAdvance,
  type Publisher,
  type PublisherId,
  type PublisherOrder,
  type SmallPublisher,
  type SmallPublisherId,
} from "../entities";

export type BookAdvanceId = Flavor<string, "BookAdvance">;

export interface BookAdvanceFields {
  id: { kind: "primitive"; type: string; unique: true; nullable: never };
  createdAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  updatedAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  status: { kind: "enum"; type: AdvanceStatus; nullable: never; accessors: keyof typeof AdvanceStatus };
  book: { kind: "m2o"; type: Book; nullable: never; derived: false };
  publisher: { kind: "m2o"; type: Publisher; nullable: never; derived: false };
}

export interface BookAdvanceColumns {
  id: {
    fieldName: "id";
    type: IdOf<BookAdvance>;
    entity: BookAdvance;
    nullable: false;
    insert: "optional";
    update: false;
  };
  createdAt: { type: Date; fieldName: "createdAt"; nullable: false; insert: "optional"; update: true };
  updatedAt: { type: Date; fieldName: "updatedAt"; nullable: false; insert: "optional"; update: true };
  statusId: { type: AdvanceStatus; fieldName: "status"; nullable: false; insert: "required"; update: true };
  bookId: { type: IdOf<Book>; entity: Book; fieldName: "book"; nullable: false; insert: "required"; update: true };
  publisherId: {
    type: IdOf<Publisher>;
    entity: Publisher;
    fieldName: "publisher";
    nullable: false;
    insert: "required";
    update: true;
  };
}

export interface BookAdvanceOpts {
  status: AdvanceStatus;
  book: Book | BookId;
  publisher: Publisher | PublisherId;
}

export interface BookAdvanceIdsOpts {
  bookId?: BookId | null;
  publisherId?: PublisherId | null;
}

export interface BookAdvanceFilter {
  id?: ValueFilter<BookAdvanceId, never> | null;
  createdAt?: ValueFilter<Date, never>;
  updatedAt?: ValueFilter<Date, never>;
  status?: ValueFilter<AdvanceStatus, never>;
  book?: EntityFilter<Book, BookId, FilterOf<Book>, never>;
  publisher?: EntityFilter<Publisher, PublisherId, FilterOf<Publisher>, never>;
  publisherLargePublisher?: EntityFilter<LargePublisher, LargePublisherId, FilterOf<LargePublisher>, never>;
  publisherSmallPublisher?: EntityFilter<SmallPublisher, SmallPublisherId, FilterOf<SmallPublisher>, never>;
}

export interface BookAdvanceGraphQLFilter {
  id?: ValueGraphQLFilter<BookAdvanceId>;
  createdAt?: ValueGraphQLFilter<Date>;
  updatedAt?: ValueGraphQLFilter<Date>;
  status?: ValueGraphQLFilter<AdvanceStatus>;
  book?: EntityGraphQLFilter<Book, BookId, GraphQLFilterOf<Book>, never>;
  bookId?: ValueGraphQLFilter<BookId>;
  publisher?: EntityGraphQLFilter<Publisher, PublisherId, GraphQLFilterOf<Publisher>, never>;
  publisherId?: ValueGraphQLFilter<PublisherId>;
  publisherLargePublisher?: EntityGraphQLFilter<
    LargePublisher,
    LargePublisherId,
    GraphQLFilterOf<LargePublisher>,
    never
  >;
  publisherSmallPublisher?: EntityGraphQLFilter<
    SmallPublisher,
    SmallPublisherId,
    GraphQLFilterOf<SmallPublisher>,
    never
  >;
}

export interface BookAdvanceOrder {
  id?: OrderBy;
  createdAt?: OrderBy;
  updatedAt?: OrderBy;
  status?: OrderBy;
  book?: BookOrder;
  publisher?: PublisherOrder;
}

export interface BookAdvanceFactoryExtras {
  withStatus?: AdvanceStatus;
}

export interface BookAdvanceScopes {
}

export type BookAdvanceScope = Scope<BookAdvance, BookAdvanceScopes>;

export const bookAdvanceConfig = new ConfigApi<BookAdvance, Context>();

export const bookAdvanceScope = newScopeFn<BookAdvance, BookAdvanceScope>("BookAdvance");

bookAdvanceConfig.addRule(newRequiredRule("createdAt"));
bookAdvanceConfig.addRule(newRequiredRule("updatedAt"));
bookAdvanceConfig.addRule(newRequiredRule("status"));
bookAdvanceConfig.addRule(newRequiredRule("book"));
bookAdvanceConfig.addRule(newRequiredRule("publisher"));

declare module "joist-core" {
  interface TypeMap {
    BookAdvance: {
      entityType: BookAdvance;
      filterType: BookAdvanceFilter;
      gqlFilterType: BookAdvanceGraphQLFilter;
      orderType: BookAdvanceOrder;
      optsType: BookAdvanceOpts;
      fieldsType: BookAdvanceFields;
      columnsType: BookAdvanceColumns;
      inheritanceType: never;
      supportsEmExecute: true;
      optIdsType: BookAdvanceIdsOpts;
      factoryExtrasType: BookAdvanceFactoryExtras;
      factoryOptsType: Parameters<typeof newBookAdvance>[1];
    };
  }
}

export abstract class BookAdvanceCodegen extends BaseEntity<EntityManager, string, number> implements Entity {
  static readonly tagName = "ba";
  static readonly metadata: EntityMetadata<BookAdvance>;

  declare readonly __type: { 0: "BookAdvance" };

  readonly book: ManyToOneReference<BookAdvance, Book, never> = hasOne();
  readonly publisher: ManyToOneReference<BookAdvance, Publisher, never> = hasOne();

  get id(): BookAdvanceId {
    return this.idMaybe ?? failNoIdYet("BookAdvance");
  }

  get idMaybe(): BookAdvanceId | undefined {
    return this.idTaggedMaybe;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("BookAdvance");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    if ((this.__readFields & 4) !== 0 && this.__taggedId !== undefined) {
      return this.__taggedId;
    }
    const id = this.idDbMaybe;
    return id === undefined ? undefined : (this.__taggedId ??= keyToTaggedId(bookAdvanceMeta, id)!);
  }

  get idDbMaybe(): number | undefined {
    return (this.__readFields & 4) !== 0 ? this.__values.id : getColdField(this, "id", 2);
  }

  get createdAt(): Date {
    return (this.__readFields & 2) !== 0 ? this.__values.createdAt : getColdField(this, "createdAt", 1);
  }

  get updatedAt(): Date {
    return (this.__readFields & 32) !== 0 ? this.__values.updatedAt : getColdField(this, "updatedAt", 5);
  }

  get status(): AdvanceStatus {
    return (this.__readFields & 16) !== 0 ? this.__values.status : getColdField(this, "status", 4);
  }

  get statusDetails(): AdvanceStatusDetails {
    return AdvanceStatuses.getByCode(this.status);
  }

  set status(status: AdvanceStatus) {
    setField(this, 4, status);
  }

  get isPending(): boolean {
    return this.status === AdvanceStatus.Pending;
  }

  get isSigned(): boolean {
    return this.status === AdvanceStatus.Signed;
  }

  get isPaid(): boolean {
    return this.status === AdvanceStatus.Paid;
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
  set(opts: Partial<BookAdvanceOpts>): void {
    setOpts(this as any as BookAdvance, opts);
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
  setPartial(opts: PartialOrNull<BookAdvanceOpts>): void {
    setOpts(this as any as BookAdvance, opts as OptsOf<BookAdvance>, { partial: true });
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
  setDeepPartial(opts: DeepPartialOrNull<BookAdvance>): Promise<void> {
    return updatePartial(this as any as BookAdvance, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<BookAdvance> {
    return newChangesProxy(this) as any;
  }

  /**
   * Traverse from this entity using a lens, and load the result.
   *
   * @see {@link https://joist-orm.io/advanced/lenses | Lens Traversal} on the Joist docs
   */
  load<U, V>(fn: (lens: Lens<BookAdvance>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as BookAdvance, fn, opts);
  }

  populate<const H extends LoadHint<BookAdvance>>(
    opts: { hint: H & ValidLoadHint<BookAdvance, H>; forceReload?: boolean },
  ): Promise<Loaded<BookAdvance, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<BookAdvance>>(
    hint: H & ValidLoadHint<BookAdvance, H>,
  ): Promise<Loaded<BookAdvance, H>>;
  populate<const H extends LoadHint<BookAdvance>, V>(
    opts: { hint: H & ValidLoadHint<BookAdvance, H>; forceReload?: boolean },
    fn: (ba: Loaded<BookAdvance, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<BookAdvance>, V>(
    hint: H & ValidLoadHint<BookAdvance, H>,
    fn: (ba: Loaded<BookAdvance, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<BookAdvance>, V>(
    hintOrOpts: any,
    fn?: (ba: Loaded<BookAdvance, H>) => V,
  ): Promise<Loaded<BookAdvance, H> | V> {
    return this.em.populate(this as any as BookAdvance, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<BookAdvance>>(hint: H): this is Loaded<BookAdvance, H> {
    return isLoaded(this as any as BookAdvance, hint);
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
  toJSON<const H extends ToJsonHint<BookAdvance>>(
    hint: H & ValidJsonHint<BookAdvance, H>,
  ): Promise<JsonPayload<BookAdvance, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
