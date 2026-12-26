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
  hasManyToMany,
  type IdOf,
  isLoaded,
  type JsonPayload,
  keyToTaggedId,
  type Lens,
  type Loaded,
  type LoadHint,
  loadLens,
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
  type Book,
  type BookId,
  type DatabaseOwner,
  type DatabaseOwnerId,
  type Entity,
  EntityManager,
  newTag,
  type Tag,
  tagMeta,
} from "../entities";

export type TagId = Flavor<string, "Tag">;

export interface TagFields {
  id: { kind: "primitive"; type: string; unique: true; nullable: never };
  title: { kind: "primitive"; type: string; unique: false; nullable: never; derived: false };
  authors: { kind: "m2m"; type: Author };
  books: { kind: "m2m"; type: Book };
  databaseOwners: { kind: "m2m"; type: DatabaseOwner };
}

export interface TagColumns {
  id: { fieldName: "id"; type: IdOf<Tag>; entity: Tag; nullable: false; insert: "optional"; update: false };
  title: { type: string; fieldName: "title"; nullable: false; insert: "required"; update: true };
}

export interface TagOpts {
  title: string;
  authors?: Author[];
  books?: Book[];
  databaseOwners?: DatabaseOwner[];
}

export interface TagIdsOpts {
  authorIds?: AuthorId[] | null;
  bookIds?: BookId[] | null;
  databaseOwnerIds?: DatabaseOwnerId[] | null;
}

export interface TagFilter {
  id?: ValueFilter<TagId, never> | null;
  title?: ValueFilter<string, never>;
  authors?: EntityFilter<Author, AuthorId, FilterOf<Author>, null | undefined>;
  books?: EntityFilter<Book, BookId, FilterOf<Book>, null | undefined>;
  databaseOwners?: EntityFilter<DatabaseOwner, DatabaseOwnerId, FilterOf<DatabaseOwner>, null | undefined>;
}

export interface TagGraphQLFilter {
  id?: ValueGraphQLFilter<TagId>;
  title?: ValueGraphQLFilter<string>;
  authors?: EntityGraphQLFilter<Author, AuthorId, GraphQLFilterOf<Author>, null | undefined>;
  books?: EntityGraphQLFilter<Book, BookId, GraphQLFilterOf<Book>, null | undefined>;
  databaseOwners?: EntityGraphQLFilter<
    DatabaseOwner,
    DatabaseOwnerId,
    GraphQLFilterOf<DatabaseOwner>,
    null | undefined
  >;
}

export interface TagOrder {
  id?: OrderBy;
  title?: OrderBy;
}

export interface TagFactoryExtras {
}

export interface TagScopes {
}

export type TagScope = Scope<Tag, TagScopes>;

export const tagConfig = new ConfigApi<Tag, Context>();

export const tagScope = newScopeFn<Tag, TagScope>("Tag");

tagConfig.addRule(newRequiredRule("title"));

declare module "joist-core" {
  interface TypeMap {
    Tag: {
      entityType: Tag;
      filterType: TagFilter;
      gqlFilterType: TagGraphQLFilter;
      orderType: TagOrder;
      optsType: TagOpts;
      fieldsType: TagFields;
      columnsType: TagColumns;
      inheritanceType: never;
      supportsEmExecute: true;
      optIdsType: TagIdsOpts;
      factoryExtrasType: TagFactoryExtras;
      factoryOptsType: Parameters<typeof newTag>[1];
    };
  }
}

export abstract class TagCodegen extends BaseEntity<EntityManager, string, number> implements Entity {
  static readonly tagName = "t";
  static readonly metadata: EntityMetadata<Tag>;

  declare readonly __type: { 0: "Tag" };

  readonly authors: Collection<Tag, Author> = hasManyToMany(); // author_to_tags tagId authorId
  readonly books: Collection<Tag, Book> = hasManyToMany(); // book_to_tags tagId bookId
  readonly databaseOwners: Collection<Tag, DatabaseOwner> = hasManyToMany(); // database_owner_to_tags tagId databaseOwnerId

  get id(): TagId {
    return this.idMaybe ?? failNoIdYet("Tag");
  }

  get idMaybe(): TagId | undefined {
    return this.idTaggedMaybe;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("Tag");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    if ((this.__readFields & 1) !== 0 && this.__taggedId !== undefined) {
      return this.__taggedId;
    }
    const id = this.idDbMaybe;
    return id === undefined ? undefined : (this.__taggedId ??= keyToTaggedId(tagMeta, id)!);
  }

  get idDbMaybe(): number | undefined {
    return (this.__readFields & 1) !== 0 ? this.__values.id : getColdField(this, "id", 0);
  }

  get title(): string {
    return (this.__readFields & 2) !== 0 ? this.__values.title : getColdField(this, "title", 1);
  }

  set title(title: string) {
    setField(this, 1, title);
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
  set(opts: Partial<TagOpts>): void {
    setOpts(this as any as Tag, opts);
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
  setPartial(opts: PartialOrNull<TagOpts>): void {
    setOpts(this as any as Tag, opts as OptsOf<Tag>, { partial: true });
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
  setDeepPartial(opts: DeepPartialOrNull<Tag>): Promise<void> {
    return updatePartial(this as any as Tag, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<Tag> {
    return newChangesProxy(this) as any;
  }

  /**
   * Traverse from this entity using a lens, and load the result.
   *
   * @see {@link https://joist-orm.io/advanced/lenses | Lens Traversal} on the Joist docs
   */
  load<U, V>(fn: (lens: Lens<Tag>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as Tag, fn, opts);
  }

  populate<const H extends LoadHint<Tag>>(
    opts: { hint: H & ValidLoadHint<Tag, H>; forceReload?: boolean },
  ): Promise<Loaded<Tag, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<Tag>>(hint: H & ValidLoadHint<Tag, H>): Promise<Loaded<Tag, H>>;
  populate<const H extends LoadHint<Tag>, V>(
    opts: { hint: H & ValidLoadHint<Tag, H>; forceReload?: boolean },
    fn: (t: Loaded<Tag, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<Tag>, V>(hint: H & ValidLoadHint<Tag, H>, fn: (t: Loaded<Tag, H>) => V): Promise<V>;
  populate<const H extends LoadHint<Tag>, V>(
    hintOrOpts: any,
    fn?: (t: Loaded<Tag, H>) => V,
  ): Promise<Loaded<Tag, H> | V> {
    return this.em.populate(this as any as Tag, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<Tag>>(hint: H): this is Loaded<Tag, H> {
    return isLoaded(this as any as Tag, hint);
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
  toJSON<const H extends ToJsonHint<Tag>>(hint: H & ValidJsonHint<Tag, H>): Promise<JsonPayload<Tag, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
