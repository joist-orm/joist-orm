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
  newT3Author,
  type T3Author,
  t3AuthorMeta,
  type T3Book,
  type T3BookId,
  type T3BookOrder,
} from "../entities";

export type T3AuthorId = Flavor<number, "T3Author">;

export interface T3AuthorFields {
  id: { kind: "primitive"; type: number; unique: true; nullable: never };
  firstName: { kind: "primitive"; type: string; unique: false; nullable: never; derived: false };
  favoriteBook: { kind: "m2o"; type: T3Book; nullable: never; derived: false };
  t3Books: { kind: "o2m"; type: T3Book };
}

export interface T3AuthorColumns {
  id: { fieldName: "id"; type: IdOf<T3Author>; entity: T3Author; nullable: false; insert: "optional"; update: false };
  firstName: { type: string; fieldName: "firstName"; nullable: false; insert: "required"; update: true };
  favoriteBookId: {
    type: IdOf<T3Book>;
    entity: T3Book;
    fieldName: "favoriteBook";
    nullable: false;
    insert: "required";
    update: true;
  };
}

export interface T3AuthorOpts {
  firstName: string;
  favoriteBook: T3Book | T3BookId;
  t3Books?: T3Book[];
}

export interface T3AuthorIdsOpts {
  favoriteBookId?: T3BookId | null;
  t3BookIds?: T3BookId[] | null;
}

export interface T3AuthorFilter {
  id?: ValueFilter<T3AuthorId, never> | null;
  firstName?: ValueFilter<string, never>;
  favoriteBook?: EntityFilter<T3Book, T3BookId, FilterOf<T3Book>, never>;
  t3Books?: EntityFilter<T3Book, T3BookId, FilterOf<T3Book>, null | undefined>;
}

export interface T3AuthorGraphQLFilter {
  id?: ValueGraphQLFilter<T3AuthorId>;
  firstName?: ValueGraphQLFilter<string>;
  favoriteBook?: EntityGraphQLFilter<T3Book, T3BookId, GraphQLFilterOf<T3Book>, never>;
  favoriteBookId?: ValueGraphQLFilter<T3BookId>;
  t3Books?: EntityGraphQLFilter<T3Book, T3BookId, GraphQLFilterOf<T3Book>, null | undefined>;
}

export interface T3AuthorOrder {
  id?: OrderBy;
  firstName?: OrderBy;
  favoriteBook?: T3BookOrder;
}

export interface T3AuthorFactoryExtras {
}

export interface T3AuthorScopes {
}

export type T3AuthorScope = Scope<T3Author, T3AuthorScopes>;

export const t3AuthorConfig = new ConfigApi<T3Author, Context>();

export const t3AuthorScope = newScopeFn<T3Author, T3AuthorScope>("T3Author");

t3AuthorConfig.addRule(newRequiredRule("firstName"));
t3AuthorConfig.addRule(newRequiredRule("favoriteBook"));

declare module "joist-core" {
  interface TypeMap {
    T3Author: {
      entityType: T3Author;
      filterType: T3AuthorFilter;
      gqlFilterType: T3AuthorGraphQLFilter;
      orderType: T3AuthorOrder;
      optsType: T3AuthorOpts;
      fieldsType: T3AuthorFields;
      columnsType: T3AuthorColumns;
      inheritanceType: never;
      supportsEmExecute: true;
      optIdsType: T3AuthorIdsOpts;
      factoryExtrasType: T3AuthorFactoryExtras;
      factoryOptsType: Parameters<typeof newT3Author>[1];
    };
  }
}

export abstract class T3AuthorCodegen extends BaseEntity<EntityManager, number, number> implements Entity {
  static readonly tagName = "t3Author";
  static readonly metadata: EntityMetadata<T3Author>;

  declare readonly __type: { 0: "T3Author" };

  readonly t3Books: Collection<T3Author, T3Book> = hasMany();
  readonly favoriteBook: ManyToOneReference<T3Author, T3Book, never> = hasOne();

  get id(): T3AuthorId {
    return this.idMaybe ?? failNoIdYet("T3Author");
  }

  get idMaybe(): T3AuthorId | undefined {
    return this.idDbMaybe as T3AuthorId | undefined;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("T3Author");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    const id = this.idDbMaybe;
    return id === undefined ? undefined : keyToTaggedId(t3AuthorMeta, id);
  }

  get idDbMaybe(): number | undefined {
    return (this.__readFields & 4) !== 0 ? this.__values.id : getColdField(this, "id", 2);
  }

  get firstName(): string {
    return (this.__readFields & 2) !== 0 ? this.__values.firstName : getColdField(this, "firstName", 1);
  }

  set firstName(firstName: string) {
    setField(this, 1, firstName);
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
  set(opts: Partial<T3AuthorOpts>): void {
    setOpts(this as any as T3Author, opts);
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
  setPartial(opts: PartialOrNull<T3AuthorOpts>): void {
    setOpts(this as any as T3Author, opts as OptsOf<T3Author>, { partial: true });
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
  setDeepPartial(opts: DeepPartialOrNull<T3Author>): Promise<void> {
    return updatePartial(this as any as T3Author, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<T3Author> {
    return newChangesProxy(this) as any;
  }

  /**
   * Traverse from this entity using a lens, and load the result.
   *
   * @see {@link https://joist-orm.io/advanced/lenses | Lens Traversal} on the Joist docs
   */
  load<U, V>(fn: (lens: Lens<T3Author>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as T3Author, fn, opts);
  }

  populate<const H extends LoadHint<T3Author>>(
    opts: { hint: H & ValidLoadHint<T3Author, H>; forceReload?: boolean },
  ): Promise<Loaded<T3Author, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<T3Author>>(hint: H & ValidLoadHint<T3Author, H>): Promise<Loaded<T3Author, H>>;
  populate<const H extends LoadHint<T3Author>, V>(
    opts: { hint: H & ValidLoadHint<T3Author, H>; forceReload?: boolean },
    fn: (t3Author: Loaded<T3Author, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<T3Author>, V>(
    hint: H & ValidLoadHint<T3Author, H>,
    fn: (t3Author: Loaded<T3Author, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<T3Author>, V>(
    hintOrOpts: any,
    fn?: (t3Author: Loaded<T3Author, H>) => V,
  ): Promise<Loaded<T3Author, H> | V> {
    return this.em.populate(this as any as T3Author, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<T3Author>>(hint: H): this is Loaded<T3Author, H> {
    return isLoaded(this as any as T3Author, hint);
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
  toJSON<const H extends ToJsonHint<T3Author>>(hint: H & ValidJsonHint<T3Author, H>): Promise<JsonPayload<T3Author, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
