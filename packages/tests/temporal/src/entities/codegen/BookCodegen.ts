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
  nowUTC,
  type OptsOf,
  type OrderBy,
  type PartialOrNull,
  type Scope,
  setField,
  setOpts,
  type TaggedId,
  Temporal,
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
  bookMeta,
  type Entity,
  EntityManager,
  newBook,
} from "../entities";

export type BookId = Flavor<string, "Book">;

export interface BookFields {
  id: { kind: "primitive"; type: string; unique: true; nullable: never };
  title: { kind: "primitive"; type: string; unique: false; nullable: never; derived: false };
  publishedAt: { kind: "primitive"; type: Temporal.ZonedDateTime; unique: false; nullable: never; derived: false };
  timestampTzs: { kind: "primitive"; type: Temporal.ZonedDateTime[]; unique: false; nullable: never; derived: false };
  maybeTimestampTzs: {
    kind: "primitive";
    type: Temporal.ZonedDateTime[];
    unique: false;
    nullable: undefined;
    derived: false;
  };
  createdAt: { kind: "primitive"; type: Temporal.ZonedDateTime; unique: false; nullable: never; derived: true };
  updatedAt: { kind: "primitive"; type: Temporal.ZonedDateTime; unique: false; nullable: never; derived: true };
  deletedAt: { kind: "primitive"; type: Temporal.ZonedDateTime; unique: false; nullable: undefined; derived: false };
  author: { kind: "m2o"; type: Author; nullable: never; derived: false };
}

export interface BookColumns {
  id: { fieldName: "id"; type: IdOf<Book>; entity: Book; nullable: false; insert: "optional"; update: false };
  title: { type: string; fieldName: "title"; nullable: false; insert: "required"; update: true };
  publishedAt: {
    type: Temporal.ZonedDateTime;
    fieldName: "publishedAt";
    nullable: false;
    insert: "required";
    update: true;
  };
  timestampTzs: {
    type: Temporal.ZonedDateTime[];
    fieldName: "timestampTzs";
    nullable: false;
    insert: "optional";
    update: true;
  };
  maybeTimestampTzs: {
    type: Temporal.ZonedDateTime[];
    fieldName: "maybeTimestampTzs";
    nullable: true;
    insert: "optional";
    update: true;
  };
  createdAt: {
    type: Temporal.ZonedDateTime;
    fieldName: "createdAt";
    nullable: false;
    insert: "optional";
    update: true;
  };
  updatedAt: {
    type: Temporal.ZonedDateTime;
    fieldName: "updatedAt";
    nullable: false;
    insert: "optional";
    update: true;
  };
  deletedAt: { type: Temporal.ZonedDateTime; fieldName: "deletedAt"; nullable: true; insert: "optional"; update: true };
  authorId: {
    type: IdOf<Author>;
    entity: Author;
    fieldName: "author";
    nullable: false;
    insert: "required";
    update: true;
  };
}

export interface BookOpts {
  title: string;
  publishedAt: Temporal.ZonedDateTime;
  timestampTzs: Temporal.ZonedDateTime[];
  maybeTimestampTzs?: Temporal.ZonedDateTime[] | null;
  deletedAt?: Temporal.ZonedDateTime | null;
  author: Author | AuthorId;
}

export interface BookIdsOpts {
  authorId?: AuthorId | null;
}

export interface BookFilter {
  id?: ValueFilter<BookId, never> | null;
  title?: ValueFilter<string, never>;
  publishedAt?: ValueFilter<Temporal.ZonedDateTime, never>;
  timestampTzs?: ValueFilter<Temporal.ZonedDateTime[], never>;
  maybeTimestampTzs?: ValueFilter<Temporal.ZonedDateTime[], null>;
  createdAt?: ValueFilter<Temporal.ZonedDateTime, never>;
  updatedAt?: ValueFilter<Temporal.ZonedDateTime, never>;
  deletedAt?: ValueFilter<Temporal.ZonedDateTime, null>;
  author?: EntityFilter<Author, AuthorId, FilterOf<Author>, never>;
}

export interface BookGraphQLFilter {
  id?: ValueGraphQLFilter<BookId>;
  title?: ValueGraphQLFilter<string>;
  publishedAt?: ValueGraphQLFilter<Temporal.ZonedDateTime>;
  timestampTzs?: ValueGraphQLFilter<Temporal.ZonedDateTime[]>;
  maybeTimestampTzs?: ValueGraphQLFilter<Temporal.ZonedDateTime[]>;
  createdAt?: ValueGraphQLFilter<Temporal.ZonedDateTime>;
  updatedAt?: ValueGraphQLFilter<Temporal.ZonedDateTime>;
  deletedAt?: ValueGraphQLFilter<Temporal.ZonedDateTime>;
  author?: EntityGraphQLFilter<Author, AuthorId, GraphQLFilterOf<Author>, never>;
  authorId?: ValueGraphQLFilter<AuthorId>;
}

export interface BookOrder {
  id?: OrderBy;
  title?: OrderBy;
  publishedAt?: OrderBy;
  timestampTzs?: OrderBy;
  maybeTimestampTzs?: OrderBy;
  createdAt?: OrderBy;
  updatedAt?: OrderBy;
  deletedAt?: OrderBy;
  author?: AuthorOrder;
}

export interface BookFactoryExtras {
}

export interface BookScopes {
}

export type BookScope = Scope<Book, BookScopes>;

export const bookConfig = new ConfigApi<Book, Context>();

export const bookScope = newScopeFn<Book, BookScope>("Book");

bookConfig.addRule(newRequiredRule("title"));
bookConfig.addRule(newRequiredRule("publishedAt"));
bookConfig.addRule(newRequiredRule("timestampTzs"));
bookConfig.addRule(newRequiredRule("createdAt"));
bookConfig.addRule(newRequiredRule("updatedAt"));
bookConfig.addRule(newRequiredRule("author"));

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

  readonly author: ManyToOneReference<Book, Author, never> = hasOne();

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
    if ((this.__readFields & 8) !== 0 && this.__taggedId !== undefined) {
      return this.__taggedId;
    }
    const id = this.idDbMaybe;
    return id === undefined ? undefined : (this.__taggedId ??= keyToTaggedId(bookMeta, id)!);
  }

  get idDbMaybe(): number | undefined {
    return (this.__readFields & 8) !== 0 ? this.__values.id : getColdField(this, "id", 3);
  }

  get title(): string {
    return (this.__readFields & 128) !== 0 ? this.__values.title : getColdField(this, "title", 7);
  }

  set title(title: string) {
    setField(this, 7, title);
  }

  get publishedAt(): Temporal.ZonedDateTime {
    return (this.__readFields & 32) !== 0 ? this.__values.publishedAt : getColdField(this, "publishedAt", 5);
  }

  set publishedAt(publishedAt: Temporal.ZonedDateTime) {
    setField(this, 5, publishedAt);
  }

  get timestampTzs(): Temporal.ZonedDateTime[] {
    return (this.__readFields & 64) !== 0 ? this.__values.timestampTzs : getColdField(this, "timestampTzs", 6);
  }

  set timestampTzs(timestampTzs: Temporal.ZonedDateTime[]) {
    setField(this, 6, timestampTzs);
  }

  get maybeTimestampTzs(): Temporal.ZonedDateTime[] | undefined {
    return (this.__readFields & 16) !== 0
      ? this.__values.maybeTimestampTzs
      : getColdField(this, "maybeTimestampTzs", 4);
  }

  set maybeTimestampTzs(maybeTimestampTzs: Temporal.ZonedDateTime[] | undefined) {
    setField(this, 4, maybeTimestampTzs);
  }

  get createdAt(): Temporal.ZonedDateTime {
    return (this.__readFields & 2) !== 0 ? this.__values.createdAt : getColdField(this, "createdAt", 1);
  }

  get updatedAt(): Temporal.ZonedDateTime {
    return (this.__readFields & 256) !== 0 ? this.__values.updatedAt : getColdField(this, "updatedAt", 8);
  }

  get deletedAt(): Temporal.ZonedDateTime | undefined {
    return (this.__readFields & 4) !== 0 ? this.__values.deletedAt : getColdField(this, "deletedAt", 2);
  }

  set deletedAt(deletedAt: Temporal.ZonedDateTime | undefined) {
    setField(this, 2, deletedAt);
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
    this.deletedAt = nowUTC("zonedDateTime");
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
