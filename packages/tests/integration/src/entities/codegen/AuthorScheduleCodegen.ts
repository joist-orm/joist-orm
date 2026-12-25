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
  hasRecursiveChildren,
  hasRecursiveParents,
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
  type ReadOnlyCollection,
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
  type AuthorSchedule,
  authorScheduleMeta,
  type Entity,
  EntityManager,
  newAuthorSchedule,
} from "../entities";

export type AuthorScheduleId = Flavor<string, "AuthorSchedule">;

export interface AuthorScheduleFields {
  id: { kind: "primitive"; type: string; unique: true; nullable: never };
  overview: { kind: "primitive"; type: string; unique: false; nullable: undefined; derived: false };
  createdAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  updatedAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  author: { kind: "m2o"; type: Author; nullable: never; derived: false };
  parent: { kind: "m2o"; type: AuthorSchedule; nullable: undefined; derived: false };
  children: { kind: "o2m"; type: AuthorSchedule };
}

export interface AuthorScheduleColumns {
  id: {
    fieldName: "id";
    type: IdOf<AuthorSchedule>;
    entity: AuthorSchedule;
    nullable: false;
    insert: "optional";
    update: false;
  };
  overview: { type: string; fieldName: "overview"; nullable: true; insert: "optional"; update: true };
  createdAt: { type: Date; fieldName: "createdAt"; nullable: false; insert: "optional"; update: true };
  updatedAt: { type: Date; fieldName: "updatedAt"; nullable: false; insert: "optional"; update: true };
  authorId: {
    type: IdOf<Author>;
    entity: Author;
    fieldName: "author";
    nullable: false;
    insert: "required";
    update: true;
  };
  parentId: {
    type: IdOf<AuthorSchedule>;
    entity: AuthorSchedule;
    fieldName: "parent";
    nullable: true;
    insert: "optional";
    update: true;
  };
}

export interface AuthorScheduleOpts {
  overview?: string | null;
  author: Author | AuthorId;
  parent?: AuthorSchedule | AuthorScheduleId | null;
  children?: AuthorSchedule[];
}

export interface AuthorScheduleIdsOpts {
  authorId?: AuthorId | null;
  parentId?: AuthorScheduleId | null;
  childIds?: AuthorScheduleId[] | null;
}

export interface AuthorScheduleFilter {
  id?: ValueFilter<AuthorScheduleId, never> | null;
  overview?: ValueFilter<string, null>;
  createdAt?: ValueFilter<Date, never>;
  updatedAt?: ValueFilter<Date, never>;
  author?: EntityFilter<Author, AuthorId, FilterOf<Author>, never>;
  parent?: EntityFilter<AuthorSchedule, AuthorScheduleId, FilterOf<AuthorSchedule>, null>;
  children?: EntityFilter<AuthorSchedule, AuthorScheduleId, FilterOf<AuthorSchedule>, null | undefined>;
}

export interface AuthorScheduleGraphQLFilter {
  id?: ValueGraphQLFilter<AuthorScheduleId>;
  overview?: ValueGraphQLFilter<string>;
  createdAt?: ValueGraphQLFilter<Date>;
  updatedAt?: ValueGraphQLFilter<Date>;
  author?: EntityGraphQLFilter<Author, AuthorId, GraphQLFilterOf<Author>, never>;
  authorId?: ValueGraphQLFilter<AuthorId>;
  parent?: EntityGraphQLFilter<AuthorSchedule, AuthorScheduleId, GraphQLFilterOf<AuthorSchedule>, null>;
  parentId?: ValueGraphQLFilter<AuthorScheduleId>;
  children?: EntityGraphQLFilter<AuthorSchedule, AuthorScheduleId, GraphQLFilterOf<AuthorSchedule>, null | undefined>;
}

export interface AuthorScheduleOrder {
  id?: OrderBy;
  overview?: OrderBy;
  createdAt?: OrderBy;
  updatedAt?: OrderBy;
  author?: AuthorOrder;
  parent?: AuthorScheduleOrder;
}

export interface AuthorScheduleFactoryExtras {
}

export interface AuthorScheduleScopes {
}

export type AuthorScheduleScope = Scope<AuthorSchedule, AuthorScheduleScopes>;

export const authorScheduleConfig = new ConfigApi<AuthorSchedule, Context>();

export const authorScheduleScope = newScopeFn<AuthorSchedule, AuthorScheduleScope>("AuthorSchedule");

authorScheduleConfig.addRule(newRequiredRule("createdAt"));
authorScheduleConfig.addRule(newRequiredRule("updatedAt"));
authorScheduleConfig.addRule(newRequiredRule("author"));

declare module "joist-core" {
  interface TypeMap {
    AuthorSchedule: {
      entityType: AuthorSchedule;
      filterType: AuthorScheduleFilter;
      gqlFilterType: AuthorScheduleGraphQLFilter;
      orderType: AuthorScheduleOrder;
      optsType: AuthorScheduleOpts;
      fieldsType: AuthorScheduleFields;
      columnsType: AuthorScheduleColumns;
      inheritanceType: never;
      supportsEmExecute: true;
      optIdsType: AuthorScheduleIdsOpts;
      factoryExtrasType: AuthorScheduleFactoryExtras;
      factoryOptsType: Parameters<typeof newAuthorSchedule>[1];
    };
  }
}

export abstract class AuthorScheduleCodegen extends BaseEntity<EntityManager, string, number> implements Entity {
  static readonly tagName = "authorSchedule";
  static readonly metadata: EntityMetadata<AuthorSchedule>;

  declare readonly __type: { 0: "AuthorSchedule" };

  readonly children: Collection<AuthorSchedule, AuthorSchedule> = hasMany();
  readonly author: ManyToOneReference<AuthorSchedule, Author, never> = hasOne();
  readonly parent: ManyToOneReference<AuthorSchedule, AuthorSchedule, undefined> = hasOne();
  readonly parentsRecursive: ReadOnlyCollection<AuthorSchedule, AuthorSchedule> = hasRecursiveParents(
    "parent",
    "childrenRecursive",
  );
  readonly childrenRecursive: ReadOnlyCollection<AuthorSchedule, AuthorSchedule> = hasRecursiveChildren(
    "children",
    "parentsRecursive",
  );

  get id(): AuthorScheduleId {
    return this.idMaybe ?? failNoIdYet("AuthorSchedule");
  }

  get idMaybe(): AuthorScheduleId | undefined {
    return this.idTaggedMaybe;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("AuthorSchedule");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    if ((this.__readFields & 4) !== 0 && this.__taggedId !== undefined) {
      return this.__taggedId;
    }
    const id = this.idDbMaybe;
    return id === undefined ? undefined : (this.__taggedId ??= keyToTaggedId(authorScheduleMeta, id)!);
  }

  get idDbMaybe(): number | undefined {
    return (this.__readFields & 4) !== 0 ? this.__values.id : getColdField(this, "id", 2);
  }

  get overview(): string | undefined {
    return (this.__readFields & 8) !== 0 ? this.__values.overview : getColdField(this, "overview", 3);
  }

  set overview(overview: string | undefined) {
    setField(this, 3, overview);
  }

  get createdAt(): Date {
    return (this.__readFields & 2) !== 0 ? this.__values.createdAt : getColdField(this, "createdAt", 1);
  }

  get updatedAt(): Date {
    return (this.__readFields & 32) !== 0 ? this.__values.updatedAt : getColdField(this, "updatedAt", 5);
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
  set(opts: Partial<AuthorScheduleOpts>): void {
    setOpts(this as any as AuthorSchedule, opts);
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
  setPartial(opts: PartialOrNull<AuthorScheduleOpts>): void {
    setOpts(this as any as AuthorSchedule, opts as OptsOf<AuthorSchedule>, { partial: true });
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
  setDeepPartial(opts: DeepPartialOrNull<AuthorSchedule>): Promise<void> {
    return updatePartial(this as any as AuthorSchedule, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<AuthorSchedule> {
    return newChangesProxy(this) as any;
  }

  /**
   * Traverse from this entity using a lens, and load the result.
   *
   * @see {@link https://joist-orm.io/advanced/lenses | Lens Traversal} on the Joist docs
   */
  load<U, V>(fn: (lens: Lens<AuthorSchedule>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as AuthorSchedule, fn, opts);
  }

  populate<const H extends LoadHint<AuthorSchedule>>(
    opts: { hint: H & ValidLoadHint<AuthorSchedule, H>; forceReload?: boolean },
  ): Promise<Loaded<AuthorSchedule, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<AuthorSchedule>>(
    hint: H & ValidLoadHint<AuthorSchedule, H>,
  ): Promise<Loaded<AuthorSchedule, H>>;
  populate<const H extends LoadHint<AuthorSchedule>, V>(
    opts: { hint: H & ValidLoadHint<AuthorSchedule, H>; forceReload?: boolean },
    fn: (authorSchedule: Loaded<AuthorSchedule, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<AuthorSchedule>, V>(
    hint: H & ValidLoadHint<AuthorSchedule, H>,
    fn: (authorSchedule: Loaded<AuthorSchedule, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<AuthorSchedule>, V>(
    hintOrOpts: any,
    fn?: (authorSchedule: Loaded<AuthorSchedule, H>) => V,
  ): Promise<Loaded<AuthorSchedule, H> | V> {
    return this.em.populate(this as any as AuthorSchedule, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<AuthorSchedule>>(hint: H): this is Loaded<AuthorSchedule, H> {
    return isLoaded(this as any as AuthorSchedule, hint);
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
  toJSON<const H extends ToJsonHint<AuthorSchedule>>(
    hint: H & ValidJsonHint<AuthorSchedule, H>,
  ): Promise<JsonPayload<AuthorSchedule, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
