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
  type Entity,
  EntityManager,
  newT1Book,
  type T1Author,
  type T1AuthorId,
  type T1AuthorOrder,
  type T1Book,
  t1BookMeta,
} from "../entities";

export type T1BookId = Flavor<number, "T1Book">;

export interface T1BookFields {
  id: { kind: "primitive"; type: number; unique: true; nullable: never };
  title: { kind: "primitive"; type: string; unique: false; nullable: never; derived: false };
  author: { kind: "m2o"; type: T1Author; nullable: never; derived: false };
}

export interface T1BookColumns {
  id: { fieldName: "id"; type: IdOf<T1Book>; entity: T1Book; nullable: false; insert: "optional"; update: false };
  title: { type: string; fieldName: "title"; nullable: false; insert: "required"; update: true };
  authorId: {
    type: IdOf<T1Author>;
    entity: T1Author;
    fieldName: "author";
    nullable: false;
    insert: "required";
    update: true;
  };
}

export interface T1BookOpts {
  title: string;
  author: T1Author | T1AuthorId;
}

export interface T1BookIdsOpts {
  authorId?: T1AuthorId | null;
}

export interface T1BookFilter {
  id?: ValueFilter<T1BookId, never> | null;
  title?: ValueFilter<string, never>;
  author?: EntityFilter<T1Author, T1AuthorId, FilterOf<T1Author>, never>;
}

export interface T1BookGraphQLFilter {
  id?: ValueGraphQLFilter<T1BookId>;
  title?: ValueGraphQLFilter<string>;
  author?: EntityGraphQLFilter<T1Author, T1AuthorId, GraphQLFilterOf<T1Author>, never>;
  authorId?: ValueGraphQLFilter<T1AuthorId>;
}

export interface T1BookOrder {
  id?: OrderBy;
  title?: OrderBy;
  author?: T1AuthorOrder;
}

export interface T1BookFactoryExtras {
}

export interface T1BookScopes {
}

export type T1BookScope = Scope<T1Book, T1BookScopes>;

export const t1BookConfig = new ConfigApi<T1Book, Context>();

export const t1BookScope = newScopeFn<T1Book, T1BookScope>("T1Book");

t1BookConfig.addRule(newRequiredRule("title"));
t1BookConfig.addRule(newRequiredRule("author"));

declare module "joist-core" {
  interface TypeMap {
    T1Book: {
      entityType: T1Book;
      filterType: T1BookFilter;
      gqlFilterType: T1BookGraphQLFilter;
      orderType: T1BookOrder;
      optsType: T1BookOpts;
      fieldsType: T1BookFields;
      columnsType: T1BookColumns;
      inheritanceType: never;
      supportsEmExecute: true;
      optIdsType: T1BookIdsOpts;
      factoryExtrasType: T1BookFactoryExtras;
      factoryOptsType: Parameters<typeof newT1Book>[1];
    };
  }
}

export abstract class T1BookCodegen extends BaseEntity<EntityManager, number, number> implements Entity {
  static readonly tagName = "tb";
  static readonly metadata: EntityMetadata<T1Book>;

  declare readonly __type: { 0: "T1Book" };

  readonly author: ManyToOneReference<T1Book, T1Author, never> = hasOne();

  get id(): T1BookId {
    return this.idMaybe ?? failNoIdYet("T1Book");
  }

  get idMaybe(): T1BookId | undefined {
    return this.idDbMaybe as T1BookId | undefined;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("T1Book");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    const id = this.idDbMaybe;
    return id === undefined ? undefined : keyToTaggedId(t1BookMeta, id);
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
  set(opts: Partial<T1BookOpts>): void {
    setOpts(this as any as T1Book, opts);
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
  setPartial(opts: PartialOrNull<T1BookOpts>): void {
    setOpts(this as any as T1Book, opts as OptsOf<T1Book>, { partial: true });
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
  setDeepPartial(opts: DeepPartialOrNull<T1Book>): Promise<void> {
    return updatePartial(this as any as T1Book, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<T1Book> {
    return newChangesProxy(this) as any;
  }

  /**
   * Traverse from this entity using a lens, and load the result.
   *
   * @see {@link https://joist-orm.io/advanced/lenses | Lens Traversal} on the Joist docs
   */
  load<U, V>(fn: (lens: Lens<T1Book>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as T1Book, fn, opts);
  }

  populate<const H extends LoadHint<T1Book>>(
    opts: { hint: H & ValidLoadHint<T1Book, H>; forceReload?: boolean },
  ): Promise<Loaded<T1Book, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<T1Book>>(hint: H & ValidLoadHint<T1Book, H>): Promise<Loaded<T1Book, H>>;
  populate<const H extends LoadHint<T1Book>, V>(
    opts: { hint: H & ValidLoadHint<T1Book, H>; forceReload?: boolean },
    fn: (tb: Loaded<T1Book, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<T1Book>, V>(
    hint: H & ValidLoadHint<T1Book, H>,
    fn: (tb: Loaded<T1Book, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<T1Book>, V>(
    hintOrOpts: any,
    fn?: (tb: Loaded<T1Book, H>) => V,
  ): Promise<Loaded<T1Book, H> | V> {
    return this.em.populate(this as any as T1Book, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<T1Book>>(hint: H): this is Loaded<T1Book, H> {
    return isLoaded(this as any as T1Book, hint);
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
  toJSON<const H extends ToJsonHint<T1Book>>(hint: H & ValidJsonHint<T1Book, H>): Promise<JsonPayload<T1Book, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
