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
  type Child,
  type ChildGroup,
  type ChildGroupId,
  childMeta,
  type Entity,
  EntityManager,
  newChild,
} from "../entities";

export type ChildId = Flavor<string, "Child">;

export interface ChildFields {
  id: { kind: "primitive"; type: string; unique: true; nullable: never };
  name: { kind: "primitive"; type: string; unique: false; nullable: undefined; derived: false };
  createdAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  updatedAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  groups: { kind: "o2m"; type: ChildGroup };
}

export interface ChildColumns {
  id: { fieldName: "id"; type: IdOf<Child>; entity: Child; nullable: false; insert: "optional"; update: false };
  name: { type: string; fieldName: "name"; nullable: true; insert: "optional"; update: true };
  createdAt: { type: Date; fieldName: "createdAt"; nullable: false; insert: "optional"; update: true };
  updatedAt: { type: Date; fieldName: "updatedAt"; nullable: false; insert: "optional"; update: true };
}

export interface ChildOpts {
  name?: string | null;
  groups?: ChildGroup[];
}

export interface ChildIdsOpts {
  groupIds?: ChildGroupId[] | null;
}

export interface ChildFilter {
  id?: ValueFilter<ChildId, never> | null;
  name?: ValueFilter<string, null>;
  createdAt?: ValueFilter<Date, never>;
  updatedAt?: ValueFilter<Date, never>;
  groups?: EntityFilter<ChildGroup, ChildGroupId, FilterOf<ChildGroup>, null | undefined>;
}

export interface ChildGraphQLFilter {
  id?: ValueGraphQLFilter<ChildId>;
  name?: ValueGraphQLFilter<string>;
  createdAt?: ValueGraphQLFilter<Date>;
  updatedAt?: ValueGraphQLFilter<Date>;
  groups?: EntityGraphQLFilter<ChildGroup, ChildGroupId, GraphQLFilterOf<ChildGroup>, null | undefined>;
}

export interface ChildOrder {
  id?: OrderBy;
  name?: OrderBy;
  createdAt?: OrderBy;
  updatedAt?: OrderBy;
}

export interface ChildFactoryExtras {
}

export interface ChildScopes {
}

export type ChildScope = Scope<Child, ChildScopes>;

export const childConfig = new ConfigApi<Child, Context>();

export const childScope = newScopeFn<Child, ChildScope>("Child");

childConfig.addRule(newRequiredRule("createdAt"));
childConfig.addRule(newRequiredRule("updatedAt"));

declare module "joist-core" {
  interface TypeMap {
    Child: {
      entityType: Child;
      filterType: ChildFilter;
      gqlFilterType: ChildGraphQLFilter;
      orderType: ChildOrder;
      optsType: ChildOpts;
      fieldsType: ChildFields;
      columnsType: ChildColumns;
      inheritanceType: never;
      supportsEmExecute: true;
      optIdsType: ChildIdsOpts;
      factoryExtrasType: ChildFactoryExtras;
      factoryOptsType: Parameters<typeof newChild>[1];
    };
  }
}

export abstract class ChildCodegen extends BaseEntity<EntityManager, string, number> implements Entity {
  static readonly tagName = "child";
  static readonly metadata: EntityMetadata<Child>;

  declare readonly __type: { 0: "Child" };

  readonly groups: Collection<Child, ChildGroup> = hasMany();

  get id(): ChildId {
    return this.idMaybe ?? failNoIdYet("Child");
  }

  get idMaybe(): ChildId | undefined {
    return this.idTaggedMaybe;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("Child");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    if ((this.__readFields & 2) !== 0 && this.__taggedId !== undefined) {
      return this.__taggedId;
    }
    const id = this.idDbMaybe;
    return id === undefined ? undefined : (this.__taggedId ??= keyToTaggedId(childMeta, id)!);
  }

  get idDbMaybe(): number | undefined {
    return (this.__readFields & 2) !== 0 ? this.__values.id : getColdField(this, "id", 1);
  }

  get name(): string | undefined {
    return (this.__readFields & 4) !== 0 ? this.__values.name : getColdField(this, "name", 2);
  }

  set name(name: string | undefined) {
    setField(this, 2, name);
  }

  get createdAt(): Date {
    return (this.__readFields & 1) !== 0 ? this.__values.createdAt : getColdField(this, "createdAt", 0);
  }

  get updatedAt(): Date {
    return (this.__readFields & 8) !== 0 ? this.__values.updatedAt : getColdField(this, "updatedAt", 3);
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
  set(opts: Partial<ChildOpts>): void {
    setOpts(this as any as Child, opts);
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
  setPartial(opts: PartialOrNull<ChildOpts>): void {
    setOpts(this as any as Child, opts as OptsOf<Child>, { partial: true });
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
  setDeepPartial(opts: DeepPartialOrNull<Child>): Promise<void> {
    return updatePartial(this as any as Child, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<Child> {
    return newChangesProxy(this) as any;
  }

  /**
   * Traverse from this entity using a lens, and load the result.
   *
   * @see {@link https://joist-orm.io/advanced/lenses | Lens Traversal} on the Joist docs
   */
  load<U, V>(fn: (lens: Lens<Child>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as Child, fn, opts);
  }

  populate<const H extends LoadHint<Child>>(
    opts: { hint: H & ValidLoadHint<Child, H>; forceReload?: boolean },
  ): Promise<Loaded<Child, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<Child>>(hint: H & ValidLoadHint<Child, H>): Promise<Loaded<Child, H>>;
  populate<const H extends LoadHint<Child>, V>(
    opts: { hint: H & ValidLoadHint<Child, H>; forceReload?: boolean },
    fn: (child: Loaded<Child, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<Child>, V>(
    hint: H & ValidLoadHint<Child, H>,
    fn: (child: Loaded<Child, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<Child>, V>(
    hintOrOpts: any,
    fn?: (child: Loaded<Child, H>) => V,
  ): Promise<Loaded<Child, H> | V> {
    return this.em.populate(this as any as Child, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<Child>>(hint: H): this is Loaded<Child, H> {
    return isLoaded(this as any as Child, hint);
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
  toJSON<const H extends ToJsonHint<Child>>(hint: H & ValidJsonHint<Child, H>): Promise<JsonPayload<Child, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
