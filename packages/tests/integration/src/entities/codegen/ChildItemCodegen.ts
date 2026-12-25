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
  type ChildGroup,
  type ChildGroupId,
  type ChildGroupOrder,
  type ChildItem,
  childItemMeta,
  type Entity,
  EntityManager,
  newChildItem,
  type ParentItem,
  type ParentItemId,
  type ParentItemOrder,
} from "../entities";

export type ChildItemId = Flavor<string, "ChildItem">;

export interface ChildItemFields {
  id: { kind: "primitive"; type: string; unique: true; nullable: never };
  name: { kind: "primitive"; type: string; unique: false; nullable: undefined; derived: false };
  createdAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  updatedAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  childGroup: { kind: "m2o"; type: ChildGroup; nullable: never; derived: false };
  parentItem: { kind: "m2o"; type: ParentItem; nullable: never; derived: false };
}

export interface ChildItemColumns {
  id: { fieldName: "id"; type: IdOf<ChildItem>; entity: ChildItem; nullable: false; insert: "optional"; update: false };
  name: { type: string; fieldName: "name"; nullable: true; insert: "optional"; update: true };
  createdAt: { type: Date; fieldName: "createdAt"; nullable: false; insert: "optional"; update: true };
  updatedAt: { type: Date; fieldName: "updatedAt"; nullable: false; insert: "optional"; update: true };
  childGroupId: {
    type: IdOf<ChildGroup>;
    entity: ChildGroup;
    fieldName: "childGroup";
    nullable: false;
    insert: "required";
    update: true;
  };
  parentItemId: {
    type: IdOf<ParentItem>;
    entity: ParentItem;
    fieldName: "parentItem";
    nullable: false;
    insert: "required";
    update: true;
  };
}

export interface ChildItemOpts {
  name?: string | null;
  childGroup: ChildGroup | ChildGroupId;
  parentItem: ParentItem | ParentItemId;
}

export interface ChildItemIdsOpts {
  childGroupId?: ChildGroupId | null;
  parentItemId?: ParentItemId | null;
}

export interface ChildItemFilter {
  id?: ValueFilter<ChildItemId, never> | null;
  name?: ValueFilter<string, null>;
  createdAt?: ValueFilter<Date, never>;
  updatedAt?: ValueFilter<Date, never>;
  childGroup?: EntityFilter<ChildGroup, ChildGroupId, FilterOf<ChildGroup>, never>;
  parentItem?: EntityFilter<ParentItem, ParentItemId, FilterOf<ParentItem>, never>;
}

export interface ChildItemGraphQLFilter {
  id?: ValueGraphQLFilter<ChildItemId>;
  name?: ValueGraphQLFilter<string>;
  createdAt?: ValueGraphQLFilter<Date>;
  updatedAt?: ValueGraphQLFilter<Date>;
  childGroup?: EntityGraphQLFilter<ChildGroup, ChildGroupId, GraphQLFilterOf<ChildGroup>, never>;
  childGroupId?: ValueGraphQLFilter<ChildGroupId>;
  parentItem?: EntityGraphQLFilter<ParentItem, ParentItemId, GraphQLFilterOf<ParentItem>, never>;
  parentItemId?: ValueGraphQLFilter<ParentItemId>;
}

export interface ChildItemOrder {
  id?: OrderBy;
  name?: OrderBy;
  createdAt?: OrderBy;
  updatedAt?: OrderBy;
  childGroup?: ChildGroupOrder;
  parentItem?: ParentItemOrder;
}

export interface ChildItemFactoryExtras {
}

export interface ChildItemScopes {
}

export type ChildItemScope = Scope<ChildItem, ChildItemScopes>;

export const childItemConfig = new ConfigApi<ChildItem, Context>();

export const childItemScope = newScopeFn<ChildItem, ChildItemScope>("ChildItem");

childItemConfig.addRule(newRequiredRule("createdAt"));
childItemConfig.addRule(newRequiredRule("updatedAt"));
childItemConfig.addRule(newRequiredRule("childGroup"));
childItemConfig.addRule(newRequiredRule("parentItem"));

declare module "joist-core" {
  interface TypeMap {
    ChildItem: {
      entityType: ChildItem;
      filterType: ChildItemFilter;
      gqlFilterType: ChildItemGraphQLFilter;
      orderType: ChildItemOrder;
      optsType: ChildItemOpts;
      fieldsType: ChildItemFields;
      columnsType: ChildItemColumns;
      inheritanceType: never;
      supportsEmExecute: true;
      optIdsType: ChildItemIdsOpts;
      factoryExtrasType: ChildItemFactoryExtras;
      factoryOptsType: Parameters<typeof newChildItem>[1];
    };
  }
}

export abstract class ChildItemCodegen extends BaseEntity<EntityManager, string, number> implements Entity {
  static readonly tagName = "ci";
  static readonly metadata: EntityMetadata<ChildItem>;

  declare readonly __type: { 0: "ChildItem" };

  readonly childGroup: ManyToOneReference<ChildItem, ChildGroup, never> = hasOne();
  readonly parentItem: ManyToOneReference<ChildItem, ParentItem, never> = hasOne();

  get id(): ChildItemId {
    return this.idMaybe ?? failNoIdYet("ChildItem");
  }

  get idMaybe(): ChildItemId | undefined {
    return this.idTaggedMaybe;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("ChildItem");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    if ((this.__readFields & 4) !== 0 && this.__taggedId !== undefined) {
      return this.__taggedId;
    }
    const id = this.idDbMaybe;
    return id === undefined ? undefined : (this.__taggedId ??= keyToTaggedId(childItemMeta, id)!);
  }

  get idDbMaybe(): number | undefined {
    return (this.__readFields & 4) !== 0 ? this.__values.id : getColdField(this, "id", 2);
  }

  get name(): string | undefined {
    return (this.__readFields & 8) !== 0 ? this.__values.name : getColdField(this, "name", 3);
  }

  set name(name: string | undefined) {
    setField(this, 3, name);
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
  set(opts: Partial<ChildItemOpts>): void {
    setOpts(this as any as ChildItem, opts);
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
  setPartial(opts: PartialOrNull<ChildItemOpts>): void {
    setOpts(this as any as ChildItem, opts as OptsOf<ChildItem>, { partial: true });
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
  setDeepPartial(opts: DeepPartialOrNull<ChildItem>): Promise<void> {
    return updatePartial(this as any as ChildItem, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<ChildItem> {
    return newChangesProxy(this) as any;
  }

  /**
   * Traverse from this entity using a lens, and load the result.
   *
   * @see {@link https://joist-orm.io/advanced/lenses | Lens Traversal} on the Joist docs
   */
  load<U, V>(fn: (lens: Lens<ChildItem>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as ChildItem, fn, opts);
  }

  populate<const H extends LoadHint<ChildItem>>(
    opts: { hint: H & ValidLoadHint<ChildItem, H>; forceReload?: boolean },
  ): Promise<Loaded<ChildItem, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<ChildItem>>(hint: H & ValidLoadHint<ChildItem, H>): Promise<Loaded<ChildItem, H>>;
  populate<const H extends LoadHint<ChildItem>, V>(
    opts: { hint: H & ValidLoadHint<ChildItem, H>; forceReload?: boolean },
    fn: (ci: Loaded<ChildItem, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<ChildItem>, V>(
    hint: H & ValidLoadHint<ChildItem, H>,
    fn: (ci: Loaded<ChildItem, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<ChildItem>, V>(
    hintOrOpts: any,
    fn?: (ci: Loaded<ChildItem, H>) => V,
  ): Promise<Loaded<ChildItem, H> | V> {
    return this.em.populate(this as any as ChildItem, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<ChildItem>>(hint: H): this is Loaded<ChildItem, H> {
    return isLoaded(this as any as ChildItem, hint);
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
  toJSON<const H extends ToJsonHint<ChildItem>>(
    hint: H & ValidJsonHint<ChildItem, H>,
  ): Promise<JsonPayload<ChildItem, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
