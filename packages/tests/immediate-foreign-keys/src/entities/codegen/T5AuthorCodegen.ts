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
  newT5Author,
  type T5Author,
  t5AuthorMeta,
  type T5Book,
  type T5BookId,
} from "../entities";

export type T5AuthorId = Flavor<number, "T5Author">;

export interface T5AuthorFields {
  id: { kind: "primitive"; type: number; unique: true; nullable: never };
  firstName: { kind: "primitive"; type: string; unique: false; nullable: never; derived: false };
  t5Books: { kind: "o2m"; type: T5Book };
}

export interface T5AuthorColumns {
  id: { fieldName: "id"; type: IdOf<T5Author>; entity: T5Author; nullable: false; insert: "optional"; update: false };
  firstName: { type: string; fieldName: "firstName"; nullable: false; insert: "required"; update: true };
}

export interface T5AuthorOpts {
  firstName: string;
  t5Books?: T5Book[];
}

export interface T5AuthorIdsOpts {
  t5BookIds?: T5BookId[] | null;
}

export interface T5AuthorFilter {
  id?: ValueFilter<T5AuthorId, never> | null;
  firstName?: ValueFilter<string, never>;
  t5Books?: EntityFilter<T5Book, T5BookId, FilterOf<T5Book>, null | undefined>;
}

export interface T5AuthorGraphQLFilter {
  id?: ValueGraphQLFilter<T5AuthorId>;
  firstName?: ValueGraphQLFilter<string>;
  t5Books?: EntityGraphQLFilter<T5Book, T5BookId, GraphQLFilterOf<T5Book>, null | undefined>;
}

export interface T5AuthorOrder {
  id?: OrderBy;
  firstName?: OrderBy;
}

export interface T5AuthorFactoryExtras {
}

export interface T5AuthorScopes {
}

export type T5AuthorScope = Scope<T5Author, T5AuthorScopes>;

export const t5AuthorConfig = new ConfigApi<T5Author, Context>();

export const t5AuthorScope = newScopeFn<T5Author, T5AuthorScope>("T5Author");

t5AuthorConfig.addRule(newRequiredRule("firstName"));

declare module "joist-core" {
  interface TypeMap {
    T5Author: {
      entityType: T5Author;
      filterType: T5AuthorFilter;
      gqlFilterType: T5AuthorGraphQLFilter;
      orderType: T5AuthorOrder;
      optsType: T5AuthorOpts;
      fieldsType: T5AuthorFields;
      columnsType: T5AuthorColumns;
      inheritanceType: never;
      supportsEmExecute: true;
      optIdsType: T5AuthorIdsOpts;
      factoryExtrasType: T5AuthorFactoryExtras;
      factoryOptsType: Parameters<typeof newT5Author>[1];
    };
  }
}

export abstract class T5AuthorCodegen extends BaseEntity<EntityManager, number, number> implements Entity {
  static readonly tagName = "t5Author";
  static readonly metadata: EntityMetadata<T5Author>;

  declare readonly __type: { 0: "T5Author" };

  readonly t5Books: Collection<T5Author, T5Book> = hasMany();

  get id(): T5AuthorId {
    return this.idMaybe ?? failNoIdYet("T5Author");
  }

  get idMaybe(): T5AuthorId | undefined {
    return this.idDbMaybe as T5AuthorId | undefined;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("T5Author");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    const id = this.idDbMaybe;
    return id === undefined ? undefined : keyToTaggedId(t5AuthorMeta, id);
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
  set(opts: Partial<T5AuthorOpts>): void {
    setOpts(this as any as T5Author, opts);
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
  setPartial(opts: PartialOrNull<T5AuthorOpts>): void {
    setOpts(this as any as T5Author, opts as OptsOf<T5Author>, { partial: true });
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
  setDeepPartial(opts: DeepPartialOrNull<T5Author>): Promise<void> {
    return updatePartial(this as any as T5Author, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<T5Author> {
    return newChangesProxy(this) as any;
  }

  /**
   * Traverse from this entity using a lens, and load the result.
   *
   * @see {@link https://joist-orm.io/advanced/lenses | Lens Traversal} on the Joist docs
   */
  load<U, V>(fn: (lens: Lens<T5Author>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as T5Author, fn, opts);
  }

  populate<const H extends LoadHint<T5Author>>(
    opts: { hint: H & ValidLoadHint<T5Author, H>; forceReload?: boolean },
  ): Promise<Loaded<T5Author, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<T5Author>>(hint: H & ValidLoadHint<T5Author, H>): Promise<Loaded<T5Author, H>>;
  populate<const H extends LoadHint<T5Author>, V>(
    opts: { hint: H & ValidLoadHint<T5Author, H>; forceReload?: boolean },
    fn: (t5Author: Loaded<T5Author, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<T5Author>, V>(
    hint: H & ValidLoadHint<T5Author, H>,
    fn: (t5Author: Loaded<T5Author, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<T5Author>, V>(
    hintOrOpts: any,
    fn?: (t5Author: Loaded<T5Author, H>) => V,
  ): Promise<Loaded<T5Author, H> | V> {
    return this.em.populate(this as any as T5Author, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<T5Author>>(hint: H): this is Loaded<T5Author, H> {
    return isLoaded(this as any as T5Author, hint);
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
  toJSON<const H extends ToJsonHint<T5Author>>(hint: H & ValidJsonHint<T5Author, H>): Promise<JsonPayload<T5Author, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
