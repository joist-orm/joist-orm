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
  type Entity,
  EntityManager,
  newT1Author,
  type T1Author,
  t1AuthorMeta,
  type T1Book,
  type T1BookId,
} from "../entities";

export type T1AuthorId = Flavor<number, "T1Author">;

export interface T1AuthorFields {
  id: { kind: "primitive"; type: number; unique: true; nullable: never };
  firstName: { kind: "primitive"; type: string; unique: false; nullable: never; derived: false };
  t1Books: { kind: "o2m"; type: T1Book };
}

export interface T1AuthorColumns {
  id: { fieldName: "id"; type: IdOf<T1Author>; entity: T1Author; nullable: false; insert: "optional"; update: false };
  firstName: { type: string; fieldName: "firstName"; nullable: false; insert: "required"; update: true };
}

export interface T1AuthorOpts {
  firstName: string;
  t1Books?: T1Book[];
}

export interface T1AuthorIdsOpts {
  t1BookIds?: T1BookId[] | null;
}

export interface T1AuthorFilter {
  id?: ValueFilter<T1AuthorId, never> | null;
  firstName?: ValueFilter<string, never>;
  t1Books?: EntityFilter<T1Book, T1BookId, FilterOf<T1Book>, null | undefined>;
}

export interface T1AuthorGraphQLFilter {
  id?: ValueGraphQLFilter<T1AuthorId>;
  firstName?: ValueGraphQLFilter<string>;
  t1Books?: EntityGraphQLFilter<T1Book, T1BookId, GraphQLFilterOf<T1Book>, null | undefined>;
}

export interface T1AuthorOrder {
  id?: OrderBy;
  firstName?: OrderBy;
}

export interface T1AuthorFactoryExtras {
}

export interface T1AuthorScopes {
}

export type T1AuthorScope = Scope<T1Author, T1AuthorScopes>;

export const t1AuthorConfig = new ConfigApi<T1Author, Context>();

export const t1AuthorScope = newScopeFn<T1Author, T1AuthorScope>("T1Author");

t1AuthorConfig.addRule(newRequiredRule("firstName"));

declare module "joist-core" {
  interface TypeMap {
    T1Author: {
      entityType: T1Author;
      filterType: T1AuthorFilter;
      gqlFilterType: T1AuthorGraphQLFilter;
      orderType: T1AuthorOrder;
      optsType: T1AuthorOpts;
      fieldsType: T1AuthorFields;
      columnsType: T1AuthorColumns;
      inheritanceType: never;
      supportsEmExecute: true;
      optIdsType: T1AuthorIdsOpts;
      factoryExtrasType: T1AuthorFactoryExtras;
      factoryOptsType: Parameters<typeof newT1Author>[1];
    };
  }
}

export abstract class T1AuthorCodegen extends BaseEntity<EntityManager, number, number> implements Entity {
  static readonly tagName = "ta";
  static readonly metadata: EntityMetadata<T1Author>;

  declare readonly __type: { 0: "T1Author" };

  readonly t1Books: Collection<T1Author, T1Book> = hasMany();

  get id(): T1AuthorId {
    return this.idMaybe ?? failNoIdYet("T1Author");
  }

  get idMaybe(): T1AuthorId | undefined {
    return this.idDbMaybe as T1AuthorId | undefined;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("T1Author");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    const id = this.idDbMaybe;
    return id === undefined ? undefined : keyToTaggedId(t1AuthorMeta, id);
  }

  get idDbMaybe(): number | undefined {
    return (this.__readFields & 2) !== 0 ? this.__values.id : getColdField(this, "id", 1);
  }

  get firstName(): string {
    return (this.__readFields & 1) !== 0 ? this.__values.firstName : getColdField(this, "firstName", 0);
  }

  set firstName(firstName: string) {
    setField(this, 0, firstName);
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
  set(opts: Partial<T1AuthorOpts>): void {
    setOpts(this as any as T1Author, opts);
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
  setPartial(opts: PartialOrNull<T1AuthorOpts>): void {
    setOpts(this as any as T1Author, opts as OptsOf<T1Author>, { partial: true });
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
  setDeepPartial(opts: DeepPartialOrNull<T1Author>): Promise<void> {
    return updatePartial(this as any as T1Author, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<T1Author> {
    return newChangesProxy(this) as any;
  }

  /**
   * Traverse from this entity using a lens, and load the result.
   *
   * @see {@link https://joist-orm.io/advanced/lenses | Lens Traversal} on the Joist docs
   */
  load<U, V>(fn: (lens: Lens<T1Author>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as T1Author, fn, opts);
  }

  populate<const H extends LoadHint<T1Author>>(
    opts: { hint: H & ValidLoadHint<T1Author, H>; forceReload?: boolean },
  ): Promise<Loaded<T1Author, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<T1Author>>(hint: H & ValidLoadHint<T1Author, H>): Promise<Loaded<T1Author, H>>;
  populate<const H extends LoadHint<T1Author>, V>(
    opts: { hint: H & ValidLoadHint<T1Author, H>; forceReload?: boolean },
    fn: (ta: Loaded<T1Author, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<T1Author>, V>(
    hint: H & ValidLoadHint<T1Author, H>,
    fn: (ta: Loaded<T1Author, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<T1Author>, V>(
    hintOrOpts: any,
    fn?: (ta: Loaded<T1Author, H>) => V,
  ): Promise<Loaded<T1Author, H> | V> {
    return this.em.populate(this as any as T1Author, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<T1Author>>(hint: H): this is Loaded<T1Author, H> {
    return isLoaded(this as any as T1Author, hint);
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
  toJSON<const H extends ToJsonHint<T1Author>>(hint: H & ValidJsonHint<T1Author, H>): Promise<JsonPayload<T1Author, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
