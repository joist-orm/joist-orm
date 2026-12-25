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
  type ChildItem,
  type ChildItemId,
  type Entity,
  EntityManager,
  newParentItem,
  type ParentGroup,
  type ParentGroupId,
  type ParentGroupOrder,
  type ParentItem,
  parentItemMeta,
} from "../entities";

export type ParentItemId = Flavor<string, "ParentItem">;

export interface ParentItemFields {
  id: { kind: "primitive"; type: string; unique: true; nullable: never };
  name: { kind: "primitive"; type: string; unique: false; nullable: undefined; derived: false };
  createdAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  updatedAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  parentGroup: { kind: "m2o"; type: ParentGroup; nullable: never; derived: false };
  childItems: { kind: "o2m"; type: ChildItem };
}

export interface ParentItemColumns {
  id: {
    fieldName: "id";
    type: IdOf<ParentItem>;
    entity: ParentItem;
    nullable: false;
    insert: "optional";
    update: false;
  };
  name: { type: string; fieldName: "name"; nullable: true; insert: "optional"; update: true };
  createdAt: { type: Date; fieldName: "createdAt"; nullable: false; insert: "optional"; update: true };
  updatedAt: { type: Date; fieldName: "updatedAt"; nullable: false; insert: "optional"; update: true };
  parentGroupId: {
    type: IdOf<ParentGroup>;
    entity: ParentGroup;
    fieldName: "parentGroup";
    nullable: false;
    insert: "required";
    update: true;
  };
}

export interface ParentItemOpts {
  name?: string | null;
  parentGroup: ParentGroup | ParentGroupId;
  childItems?: ChildItem[];
}

export interface ParentItemIdsOpts {
  parentGroupId?: ParentGroupId | null;
  childItemIds?: ChildItemId[] | null;
}

export interface ParentItemFilter {
  id?: ValueFilter<ParentItemId, never> | null;
  name?: ValueFilter<string, null>;
  createdAt?: ValueFilter<Date, never>;
  updatedAt?: ValueFilter<Date, never>;
  parentGroup?: EntityFilter<ParentGroup, ParentGroupId, FilterOf<ParentGroup>, never>;
  childItems?: EntityFilter<ChildItem, ChildItemId, FilterOf<ChildItem>, null | undefined>;
}

export interface ParentItemGraphQLFilter {
  id?: ValueGraphQLFilter<ParentItemId>;
  name?: ValueGraphQLFilter<string>;
  createdAt?: ValueGraphQLFilter<Date>;
  updatedAt?: ValueGraphQLFilter<Date>;
  parentGroup?: EntityGraphQLFilter<ParentGroup, ParentGroupId, GraphQLFilterOf<ParentGroup>, never>;
  parentGroupId?: ValueGraphQLFilter<ParentGroupId>;
  childItems?: EntityGraphQLFilter<ChildItem, ChildItemId, GraphQLFilterOf<ChildItem>, null | undefined>;
}

export interface ParentItemOrder {
  id?: OrderBy;
  name?: OrderBy;
  createdAt?: OrderBy;
  updatedAt?: OrderBy;
  parentGroup?: ParentGroupOrder;
}

export interface ParentItemFactoryExtras {
}

export interface ParentItemScopes {
}

export type ParentItemScope = Scope<ParentItem, ParentItemScopes>;

export const parentItemConfig = new ConfigApi<ParentItem, Context>();

export const parentItemScope = newScopeFn<ParentItem, ParentItemScope>("ParentItem");

parentItemConfig.addRule(newRequiredRule("createdAt"));
parentItemConfig.addRule(newRequiredRule("updatedAt"));
parentItemConfig.addRule(newRequiredRule("parentGroup"));

declare module "joist-core" {
  interface TypeMap {
    ParentItem: {
      entityType: ParentItem;
      filterType: ParentItemFilter;
      gqlFilterType: ParentItemGraphQLFilter;
      orderType: ParentItemOrder;
      optsType: ParentItemOpts;
      fieldsType: ParentItemFields;
      columnsType: ParentItemColumns;
      inheritanceType: never;
      supportsEmExecute: true;
      optIdsType: ParentItemIdsOpts;
      factoryExtrasType: ParentItemFactoryExtras;
      factoryOptsType: Parameters<typeof newParentItem>[1];
    };
  }
}

export abstract class ParentItemCodegen extends BaseEntity<EntityManager, string, number> implements Entity {
  static readonly tagName = "pi";
  static readonly metadata: EntityMetadata<ParentItem>;

  declare readonly __type: { 0: "ParentItem" };

  readonly childItems: Collection<ParentItem, ChildItem> = hasMany();
  readonly parentGroup: ManyToOneReference<ParentItem, ParentGroup, never> = hasOne();

  get id(): ParentItemId {
    return this.idMaybe ?? failNoIdYet("ParentItem");
  }

  get idMaybe(): ParentItemId | undefined {
    return this.idTaggedMaybe;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("ParentItem");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    if ((this.__readFields & 2) !== 0 && this.__taggedId !== undefined) {
      return this.__taggedId;
    }
    const id = this.idDbMaybe;
    return id === undefined ? undefined : (this.__taggedId ??= keyToTaggedId(parentItemMeta, id)!);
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
    return (this.__readFields & 16) !== 0 ? this.__values.updatedAt : getColdField(this, "updatedAt", 4);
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
  set(opts: Partial<ParentItemOpts>): void {
    setOpts(this as any as ParentItem, opts);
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
  setPartial(opts: PartialOrNull<ParentItemOpts>): void {
    setOpts(this as any as ParentItem, opts as OptsOf<ParentItem>, { partial: true });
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
  setDeepPartial(opts: DeepPartialOrNull<ParentItem>): Promise<void> {
    return updatePartial(this as any as ParentItem, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<ParentItem> {
    return newChangesProxy(this) as any;
  }

  /**
   * Traverse from this entity using a lens, and load the result.
   *
   * @see {@link https://joist-orm.io/advanced/lenses | Lens Traversal} on the Joist docs
   */
  load<U, V>(fn: (lens: Lens<ParentItem>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as ParentItem, fn, opts);
  }

  populate<const H extends LoadHint<ParentItem>>(
    opts: { hint: H & ValidLoadHint<ParentItem, H>; forceReload?: boolean },
  ): Promise<Loaded<ParentItem, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<ParentItem>>(
    hint: H & ValidLoadHint<ParentItem, H>,
  ): Promise<Loaded<ParentItem, H>>;
  populate<const H extends LoadHint<ParentItem>, V>(
    opts: { hint: H & ValidLoadHint<ParentItem, H>; forceReload?: boolean },
    fn: (pi: Loaded<ParentItem, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<ParentItem>, V>(
    hint: H & ValidLoadHint<ParentItem, H>,
    fn: (pi: Loaded<ParentItem, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<ParentItem>, V>(
    hintOrOpts: any,
    fn?: (pi: Loaded<ParentItem, H>) => V,
  ): Promise<Loaded<ParentItem, H> | V> {
    return this.em.populate(this as any as ParentItem, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<ParentItem>>(hint: H): this is Loaded<ParentItem, H> {
    return isLoaded(this as any as ParentItem, hint);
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
  toJSON<const H extends ToJsonHint<ParentItem>>(
    hint: H & ValidJsonHint<ParentItem, H>,
  ): Promise<JsonPayload<ParentItem, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
