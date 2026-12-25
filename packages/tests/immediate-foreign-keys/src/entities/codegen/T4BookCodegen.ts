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
  type Entity,
  EntityManager,
  newT4Book,
  type T4Author,
  type T4AuthorId,
  type T4AuthorOrder,
  type T4Book,
  t4BookMeta,
} from "../entities";

export type T4BookId = Flavor<number, "T4Book">;

export interface T4BookFields {
  id: { kind: "primitive"; type: number; unique: true; nullable: never };
  title: { kind: "primitive"; type: string; unique: false; nullable: never; derived: false };
  author: { kind: "m2o"; type: T4Author; nullable: never; derived: false };
  t4Authors: { kind: "o2m"; type: T4Author };
}

export interface T4BookColumns {
  id: { fieldName: "id"; type: IdOf<T4Book>; entity: T4Book; nullable: false; insert: "optional"; update: false };
  title: { type: string; fieldName: "title"; nullable: false; insert: "required"; update: true };
  authorId: {
    type: IdOf<T4Author>;
    entity: T4Author;
    fieldName: "author";
    nullable: false;
    insert: "required";
    update: true;
  };
}

export interface T4BookOpts {
  title: string;
  author: T4Author | T4AuthorId;
  t4Authors?: T4Author[];
}

export interface T4BookIdsOpts {
  authorId?: T4AuthorId | null;
  t4AuthorIds?: T4AuthorId[] | null;
}

export interface T4BookFilter {
  id?: ValueFilter<T4BookId, never> | null;
  title?: ValueFilter<string, never>;
  author?: EntityFilter<T4Author, T4AuthorId, FilterOf<T4Author>, never>;
  t4Authors?: EntityFilter<T4Author, T4AuthorId, FilterOf<T4Author>, null | undefined>;
}

export interface T4BookGraphQLFilter {
  id?: ValueGraphQLFilter<T4BookId>;
  title?: ValueGraphQLFilter<string>;
  author?: EntityGraphQLFilter<T4Author, T4AuthorId, GraphQLFilterOf<T4Author>, never>;
  authorId?: ValueGraphQLFilter<T4AuthorId>;
  t4Authors?: EntityGraphQLFilter<T4Author, T4AuthorId, GraphQLFilterOf<T4Author>, null | undefined>;
}

export interface T4BookOrder {
  id?: OrderBy;
  title?: OrderBy;
  author?: T4AuthorOrder;
}

export interface T4BookFactoryExtras {
}

export interface T4BookScopes {
}

export type T4BookScope = Scope<T4Book, T4BookScopes>;

export const t4BookConfig = new ConfigApi<T4Book, Context>();

export const t4BookScope = newScopeFn<T4Book, T4BookScope>("T4Book");

t4BookConfig.addRule(newRequiredRule("title"));
t4BookConfig.addRule(newRequiredRule("author"));

declare module "joist-core" {
  interface TypeMap {
    T4Book: {
      entityType: T4Book;
      filterType: T4BookFilter;
      gqlFilterType: T4BookGraphQLFilter;
      orderType: T4BookOrder;
      optsType: T4BookOpts;
      fieldsType: T4BookFields;
      columnsType: T4BookColumns;
      inheritanceType: never;
      supportsEmExecute: true;
      optIdsType: T4BookIdsOpts;
      factoryExtrasType: T4BookFactoryExtras;
      factoryOptsType: Parameters<typeof newT4Book>[1];
    };
  }
}

export abstract class T4BookCodegen extends BaseEntity<EntityManager, number, number> implements Entity {
  static readonly tagName = "t4Book";
  static readonly metadata: EntityMetadata<T4Book>;

  declare readonly __type: { 0: "T4Book" };

  readonly t4Authors: Collection<T4Book, T4Author> = hasMany();
  readonly author: ManyToOneReference<T4Book, T4Author, never> = hasOne();

  get id(): T4BookId {
    return this.idMaybe ?? failNoIdYet("T4Book");
  }

  get idMaybe(): T4BookId | undefined {
    return this.idDbMaybe as T4BookId | undefined;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("T4Book");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    const id = this.idDbMaybe;
    return id === undefined ? undefined : keyToTaggedId(t4BookMeta, id);
  }

  get idDbMaybe(): number | undefined {
    return (this.__readFields & 2) !== 0 ? this.__values.id : getColdField(this, "id", 1);
  }

  get title(): string {
    return (this.__readFields & 4) !== 0 ? this.__values.title : getColdField(this, "title", 2);
  }

  set title(title: string) {
    setField(this, 2, title);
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
  set(opts: Partial<T4BookOpts>): void {
    setOpts(this as any as T4Book, opts);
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
  setPartial(opts: PartialOrNull<T4BookOpts>): void {
    setOpts(this as any as T4Book, opts as OptsOf<T4Book>, { partial: true });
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
  setDeepPartial(opts: DeepPartialOrNull<T4Book>): Promise<void> {
    return updatePartial(this as any as T4Book, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<T4Book> {
    return newChangesProxy(this) as any;
  }

  /**
   * Traverse from this entity using a lens, and load the result.
   *
   * @see {@link https://joist-orm.io/advanced/lenses | Lens Traversal} on the Joist docs
   */
  load<U, V>(fn: (lens: Lens<T4Book>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as T4Book, fn, opts);
  }

  populate<const H extends LoadHint<T4Book>>(
    opts: { hint: H & ValidLoadHint<T4Book, H>; forceReload?: boolean },
  ): Promise<Loaded<T4Book, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<T4Book>>(hint: H & ValidLoadHint<T4Book, H>): Promise<Loaded<T4Book, H>>;
  populate<const H extends LoadHint<T4Book>, V>(
    opts: { hint: H & ValidLoadHint<T4Book, H>; forceReload?: boolean },
    fn: (t4Book: Loaded<T4Book, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<T4Book>, V>(
    hint: H & ValidLoadHint<T4Book, H>,
    fn: (t4Book: Loaded<T4Book, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<T4Book>, V>(
    hintOrOpts: any,
    fn?: (t4Book: Loaded<T4Book, H>) => V,
  ): Promise<Loaded<T4Book, H> | V> {
    return this.em.populate(this as any as T4Book, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<T4Book>>(hint: H): this is Loaded<T4Book, H> {
    return isLoaded(this as any as T4Book, hint);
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
  toJSON<const H extends ToJsonHint<T4Book>>(hint: H & ValidJsonHint<T4Book, H>): Promise<JsonPayload<T4Book, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
