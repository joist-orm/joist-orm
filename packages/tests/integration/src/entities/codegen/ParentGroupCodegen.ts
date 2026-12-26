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
  hasLazyField,
  hasMany,
  type IdOf,
  isLoaded,
  type JsonPayload,
  keyToTaggedId,
  type LazyField,
  type Lens,
  type Loaded,
  type LoadHint,
  loadLens,
  newChangesProxy,
  newRequiredLazyFieldRule,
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
  type Comment,
  type CommentId,
  type Entity,
  EntityManager,
  newParentGroup,
  type ParentGroup,
  parentGroupMeta,
  type ParentItem,
  type ParentItemId,
} from "../entities";

export type ParentGroupId = Flavor<string, "ParentGroup">;

export interface ParentGroupFields {
  id: { kind: "primitive"; type: string; unique: true; nullable: never };
  name: { kind: "primitive"; type: string; unique: false; nullable: undefined; derived: false };
  bulkData: { kind: "primitive"; type: Object; unique: false; nullable: undefined; derived: false };
  requiredData: { kind: "primitive"; type: Object; unique: false; nullable: never; derived: false };
  createdAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  updatedAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  lazyEmbedding: { kind: "primitive"; type: number[]; unique: false; nullable: undefined; derived: false };
  eagerEmbedding: { kind: "primitive"; type: number[]; unique: false; nullable: undefined; derived: false };
  childGroups: { kind: "o2m"; type: ChildGroup };
  comments: { kind: "o2m"; type: Comment };
  parentItems: { kind: "o2m"; type: ParentItem };
}

export interface ParentGroupColumns {
  id: {
    fieldName: "id";
    type: IdOf<ParentGroup>;
    entity: ParentGroup;
    nullable: false;
    insert: "optional";
    update: false;
  };
  name: { type: string; fieldName: "name"; nullable: true; insert: "optional"; update: true };
  bulkData: { type: Object; fieldName: "bulkData"; nullable: true; insert: "optional"; update: true };
  requiredData: { type: Object; fieldName: "requiredData"; nullable: false; insert: "required"; update: true };
  createdAt: { type: Date; fieldName: "createdAt"; nullable: false; insert: "optional"; update: true };
  updatedAt: { type: Date; fieldName: "updatedAt"; nullable: false; insert: "optional"; update: true };
  lazyEmbedding: { type: number[]; fieldName: "lazyEmbedding"; nullable: true; insert: "optional"; update: true };
  eagerEmbedding: { type: number[]; fieldName: "eagerEmbedding"; nullable: true; insert: "optional"; update: true };
}

export interface ParentGroupOpts {
  name?: string | null;
  bulkData?: Object | null;
  requiredData: Object;
  lazyEmbedding?: number[] | null;
  eagerEmbedding?: number[] | null;
  childGroups?: ChildGroup[];
  comments?: Comment[];
  parentItems?: ParentItem[];
}

export interface ParentGroupIdsOpts {
  childGroupIds?: ChildGroupId[] | null;
  commentIds?: CommentId[] | null;
  parentItemIds?: ParentItemId[] | null;
}

export interface ParentGroupFilter {
  id?: ValueFilter<ParentGroupId, never> | null;
  name?: ValueFilter<string, null>;
  bulkData?: ValueFilter<Object, null>;
  requiredData?: ValueFilter<Object, never>;
  createdAt?: ValueFilter<Date, never>;
  updatedAt?: ValueFilter<Date, never>;
  lazyEmbedding?: ValueFilter<number[], null>;
  eagerEmbedding?: ValueFilter<number[], null>;
  childGroups?: EntityFilter<ChildGroup, ChildGroupId, FilterOf<ChildGroup>, null | undefined>;
  comments?: EntityFilter<Comment, CommentId, FilterOf<Comment>, null | undefined>;
  parentItems?: EntityFilter<ParentItem, ParentItemId, FilterOf<ParentItem>, null | undefined>;
}

export interface ParentGroupGraphQLFilter {
  id?: ValueGraphQLFilter<ParentGroupId>;
  name?: ValueGraphQLFilter<string>;
  bulkData?: ValueGraphQLFilter<Object>;
  requiredData?: ValueGraphQLFilter<Object>;
  createdAt?: ValueGraphQLFilter<Date>;
  updatedAt?: ValueGraphQLFilter<Date>;
  lazyEmbedding?: ValueGraphQLFilter<number[]>;
  eagerEmbedding?: ValueGraphQLFilter<number[]>;
  childGroups?: EntityGraphQLFilter<ChildGroup, ChildGroupId, GraphQLFilterOf<ChildGroup>, null | undefined>;
  comments?: EntityGraphQLFilter<Comment, CommentId, GraphQLFilterOf<Comment>, null | undefined>;
  parentItems?: EntityGraphQLFilter<ParentItem, ParentItemId, GraphQLFilterOf<ParentItem>, null | undefined>;
}

export interface ParentGroupOrder {
  id?: OrderBy;
  name?: OrderBy;
  bulkData?: OrderBy;
  requiredData?: OrderBy;
  createdAt?: OrderBy;
  updatedAt?: OrderBy;
  lazyEmbedding?: OrderBy;
  eagerEmbedding?: OrderBy;
}

export interface ParentGroupFactoryExtras {
}

export interface ParentGroupScopes {
}

export type ParentGroupScope = Scope<ParentGroup, ParentGroupScopes>;

export const parentGroupConfig = new ConfigApi<ParentGroup, Context>();

export const parentGroupScope = newScopeFn<ParentGroup, ParentGroupScope>("ParentGroup");

parentGroupConfig.addRule(newRequiredLazyFieldRule("requiredData"));
parentGroupConfig.addRule(newRequiredRule("createdAt"));
parentGroupConfig.addRule(newRequiredRule("updatedAt"));

declare module "joist-core" {
  interface TypeMap {
    ParentGroup: {
      entityType: ParentGroup;
      filterType: ParentGroupFilter;
      gqlFilterType: ParentGroupGraphQLFilter;
      orderType: ParentGroupOrder;
      optsType: ParentGroupOpts;
      fieldsType: ParentGroupFields;
      columnsType: ParentGroupColumns;
      inheritanceType: never;
      supportsEmExecute: true;
      optIdsType: ParentGroupIdsOpts;
      factoryExtrasType: ParentGroupFactoryExtras;
      factoryOptsType: Parameters<typeof newParentGroup>[1];
    };
  }
}

export abstract class ParentGroupCodegen extends BaseEntity<EntityManager, string, number> implements Entity {
  static readonly tagName = "parentGroup";
  static readonly metadata: EntityMetadata<ParentGroup>;

  declare readonly __type: { 0: "ParentGroup" };

  readonly childGroups: Collection<ParentGroup, ChildGroup> = hasMany();
  readonly comments: Collection<ParentGroup, Comment> = hasMany();
  readonly parentItems: Collection<ParentGroup, ParentItem> = hasMany();
  readonly bulkData: LazyField<ParentGroup, Object | undefined> = hasLazyField();
  readonly requiredData: LazyField<ParentGroup, Object> = hasLazyField();
  readonly lazyEmbedding: LazyField<ParentGroup, number[] | undefined> = hasLazyField();

  get id(): ParentGroupId {
    return this.idMaybe ?? failNoIdYet("ParentGroup");
  }

  get idMaybe(): ParentGroupId | undefined {
    return this.idTaggedMaybe;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("ParentGroup");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    if ((this.__readFields & 8) !== 0 && this.__taggedId !== undefined) {
      return this.__taggedId;
    }
    const id = this.idDbMaybe;
    return id === undefined ? undefined : (this.__taggedId ??= keyToTaggedId(parentGroupMeta, id)!);
  }

  get idDbMaybe(): number | undefined {
    return (this.__readFields & 8) !== 0 ? this.__values.id : getColdField(this, "id", 3);
  }

  get name(): string | undefined {
    return (this.__readFields & 32) !== 0 ? this.__values.name : getColdField(this, "name", 5);
  }

  set name(name: string | undefined) {
    setField(this, 5, name);
  }

  get createdAt(): Date {
    return (this.__readFields & 2) !== 0 ? this.__values.createdAt : getColdField(this, "createdAt", 1);
  }

  get updatedAt(): Date {
    return (this.__readFields & 128) !== 0 ? this.__values.updatedAt : getColdField(this, "updatedAt", 7);
  }

  get eagerEmbedding(): number[] | undefined {
    return (this.__readFields & 4) !== 0 ? this.__values.eagerEmbedding : getColdField(this, "eagerEmbedding", 2);
  }

  set eagerEmbedding(eagerEmbedding: number[] | undefined) {
    setField(this, 2, eagerEmbedding);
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
  set(opts: Partial<ParentGroupOpts>): void {
    setOpts(this as any as ParentGroup, opts);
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
  setPartial(opts: PartialOrNull<ParentGroupOpts>): void {
    setOpts(this as any as ParentGroup, opts as OptsOf<ParentGroup>, { partial: true });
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
  setDeepPartial(opts: DeepPartialOrNull<ParentGroup>): Promise<void> {
    return updatePartial(this as any as ParentGroup, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<ParentGroup> {
    return newChangesProxy(this) as any;
  }

  /**
   * Traverse from this entity using a lens, and load the result.
   *
   * @see {@link https://joist-orm.io/advanced/lenses | Lens Traversal} on the Joist docs
   */
  load<U, V>(fn: (lens: Lens<ParentGroup>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as ParentGroup, fn, opts);
  }

  populate<const H extends LoadHint<ParentGroup>>(
    opts: { hint: H & ValidLoadHint<ParentGroup, H>; forceReload?: boolean },
  ): Promise<Loaded<ParentGroup, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<ParentGroup>>(
    hint: H & ValidLoadHint<ParentGroup, H>,
  ): Promise<Loaded<ParentGroup, H>>;
  populate<const H extends LoadHint<ParentGroup>, V>(
    opts: { hint: H & ValidLoadHint<ParentGroup, H>; forceReload?: boolean },
    fn: (parentGroup: Loaded<ParentGroup, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<ParentGroup>, V>(
    hint: H & ValidLoadHint<ParentGroup, H>,
    fn: (parentGroup: Loaded<ParentGroup, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<ParentGroup>, V>(
    hintOrOpts: any,
    fn?: (parentGroup: Loaded<ParentGroup, H>) => V,
  ): Promise<Loaded<ParentGroup, H> | V> {
    return this.em.populate(this as any as ParentGroup, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<ParentGroup>>(hint: H): this is Loaded<ParentGroup, H> {
    return isLoaded(this as any as ParentGroup, hint);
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
  toJSON<const H extends ToJsonHint<ParentGroup>>(
    hint: H & ValidJsonHint<ParentGroup, H>,
  ): Promise<JsonPayload<ParentGroup, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
