import {
  type Changes,
  type Collection,
  ConfigApi,
  type DeepPartialOrNull,
  type EntityFilter,
  type EntityGraphQLFilter,
  type EntityMetadata,
  type EnumCollection,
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
  mustBeSubType,
  newChangesProxy,
  newRequiredRule,
  newScopeFn,
  type OptsOf,
  type OrderBy,
  type PartialOrNull,
  type ReactiveField,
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
  type AdminUser,
  type AdminUserId,
  type Author,
  type BookAdvance,
  Color,
  type Comment,
  type Entity,
  type Image,
  newSmallPublisher,
  Publisher,
  type PublisherFactoryExtras,
  type PublisherFields,
  type PublisherFilter,
  type PublisherGraphQLFilter,
  type PublisherIdsOpts,
  type PublisherOpts,
  type PublisherOrder,
  type SmallPublisher,
  type SmallPublisherGroup,
  type SmallPublisherGroupId,
  type SmallPublisherGroupOrder,
  smallPublisherMeta,
  type Tag,
  type TaskOld,
  type User,
  type UserId,
} from "../entities";

export type SmallPublisherId = Flavor<string, "Publisher">;

export interface SmallPublisherFields extends Omit<PublisherFields, "id" | "group"> {
  id: { kind: "primitive"; type: string; unique: true; nullable: never };
  city: { kind: "primitive"; type: string; unique: false; nullable: never; derived: false };
  sharedColumn: { kind: "primitive"; type: string; unique: false; nullable: undefined; derived: false };
  allAuthorNames: { kind: "primitive"; type: string; unique: false; nullable: undefined; derived: true };
  selfReferential: { kind: "m2o"; type: SmallPublisher; nullable: undefined; derived: false };
  group: { kind: "m2o"; type: SmallPublisherGroup; nullable: undefined; derived: false };
  smallPublishers: { kind: "o2m"; type: SmallPublisher };
  users: { kind: "o2m"; type: User };
}

export interface SmallPublisherColumns {
  id: {
    fieldName: "id";
    type: IdOf<SmallPublisher>;
    entity: SmallPublisher;
    nullable: false;
    insert: "optional";
    update: false;
  };
  city: { type: string; fieldName: "city"; nullable: false; insert: "required"; update: true };
  sharedColumn: { type: string; fieldName: "sharedColumn"; nullable: true; insert: "optional"; update: true };
  allAuthorNames: { type: string; fieldName: "allAuthorNames"; nullable: true; insert: "optional"; update: true };
  selfReferentialId: {
    type: IdOf<SmallPublisher>;
    entity: SmallPublisher;
    fieldName: "selfReferential";
    nullable: true;
    insert: "optional";
    update: true;
  };
}

export interface SmallPublisherOpts extends PublisherOpts {
  city?: string;
  sharedColumn?: string | null;
  selfReferential?: SmallPublisher | SmallPublisherId | null;
  smallPublishers?: SmallPublisher[];
  users?: User[];
}

export interface SmallPublisherIdsOpts extends PublisherIdsOpts {
  selfReferentialId?: SmallPublisherId | null;
  groupId?: SmallPublisherGroupId | null;
  smallPublisherIds?: SmallPublisherId[] | null;
  userIds?: UserId[] | null;
}

export interface SmallPublisherFilter extends PublisherFilter {
  city?: ValueFilter<string, never>;
  sharedColumn?: ValueFilter<string, null>;
  allAuthorNames?: ValueFilter<string, null>;
  selfReferential?: EntityFilter<SmallPublisher, SmallPublisherId, FilterOf<SmallPublisher>, null>;
  group?: EntityFilter<SmallPublisherGroup, SmallPublisherGroupId, FilterOf<SmallPublisherGroup>, null>;
  smallPublishers?: EntityFilter<SmallPublisher, SmallPublisherId, FilterOf<SmallPublisher>, null | undefined>;
  users?: EntityFilter<User, UserId, FilterOf<User>, null | undefined>;
  usersAdminUser?: EntityFilter<AdminUser, AdminUserId, FilterOf<AdminUser>, null>;
}

export interface SmallPublisherGraphQLFilter extends PublisherGraphQLFilter {
  city?: ValueGraphQLFilter<string>;
  sharedColumn?: ValueGraphQLFilter<string>;
  allAuthorNames?: ValueGraphQLFilter<string>;
  selfReferential?: EntityGraphQLFilter<SmallPublisher, SmallPublisherId, GraphQLFilterOf<SmallPublisher>, null>;
  selfReferentialId?: ValueGraphQLFilter<SmallPublisherId>;
  group?: EntityGraphQLFilter<SmallPublisherGroup, SmallPublisherGroupId, GraphQLFilterOf<SmallPublisherGroup>, null>;
  groupId?: ValueGraphQLFilter<SmallPublisherGroupId>;
  smallPublishers?: EntityGraphQLFilter<
    SmallPublisher,
    SmallPublisherId,
    GraphQLFilterOf<SmallPublisher>,
    null | undefined
  >;
  users?: EntityGraphQLFilter<User, UserId, GraphQLFilterOf<User>, null | undefined>;
  usersAdminUser?: EntityGraphQLFilter<AdminUser, AdminUserId, GraphQLFilterOf<AdminUser>, null>;
}

export interface SmallPublisherOrder extends PublisherOrder {
  city?: OrderBy;
  sharedColumn?: OrderBy;
  allAuthorNames?: OrderBy;
  selfReferential?: SmallPublisherOrder;
  group?: SmallPublisherGroupOrder;
}

export interface SmallPublisherFactoryExtras extends PublisherFactoryExtras {
  withAllAuthorNames?: string | null;
}

export interface SmallPublisherScopes {
}

export type SmallPublisherScope = Scope<SmallPublisher, SmallPublisherScopes>;

export const smallPublisherConfig = new ConfigApi<SmallPublisher, Context>();

export const smallPublisherScope = newScopeFn<SmallPublisher, SmallPublisherScope>("SmallPublisher");

smallPublisherConfig.addRule(newRequiredRule("city"));
smallPublisherConfig.addRule("group", mustBeSubType("group"));

declare module "joist-core" {
  interface TypeMap {
    SmallPublisher: {
      entityType: SmallPublisher;
      filterType: SmallPublisherFilter;
      gqlFilterType: SmallPublisherGraphQLFilter;
      orderType: SmallPublisherOrder;
      optsType: SmallPublisherOpts;
      fieldsType: SmallPublisherFields;
      columnsType: SmallPublisherColumns;
      inheritanceType: "cti";
      supportsEmExecute: false;
      optIdsType: SmallPublisherIdsOpts;
      factoryExtrasType: SmallPublisherFactoryExtras;
      factoryOptsType: Parameters<typeof newSmallPublisher>[1];
    };
  }
}

export abstract class SmallPublisherCodegen extends Publisher implements Entity {
  static readonly tagName = "p";
  static readonly metadata: EntityMetadata<SmallPublisher>;

  declare readonly __type: { 0: "Publisher"; 1: "SmallPublisher" };

  readonly smallPublishers: Collection<SmallPublisher, SmallPublisher> = hasMany();
  readonly users: Collection<SmallPublisher, User> = hasMany();
  readonly selfReferential: ManyToOneReference<SmallPublisher, SmallPublisher, undefined> = hasOne();
  readonly group: ManyToOneReference<SmallPublisher, SmallPublisherGroup, undefined> = hasOne();
  declare readonly authors: Collection<SmallPublisher, Author>;
  declare readonly bookAdvances: Collection<SmallPublisher, BookAdvance>;
  declare readonly comments: Collection<SmallPublisher, Comment>;
  declare readonly images: Collection<SmallPublisher, Image>;
  declare readonly spotlightAuthor: ManyToOneReference<SmallPublisher, Author, undefined>;
  declare readonly tags: Collection<SmallPublisher, Tag>;
  declare readonly tasks: Collection<SmallPublisher, TaskOld>;
  declare readonly logoColors: EnumCollection<SmallPublisher, Color>;

  get id(): SmallPublisherId {
    return this.idMaybe ?? failNoIdYet("SmallPublisher");
  }

  get idMaybe(): SmallPublisherId | undefined {
    return this.idTaggedMaybe;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("SmallPublisher");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    if ((this.__readFields & 4096) !== 0 && this.__taggedId !== undefined) {
      return this.__taggedId;
    }
    const id = this.idDbMaybe;
    return id === undefined ? undefined : (this.__taggedId ??= keyToTaggedId(smallPublisherMeta, id)!);
  }

  get idDbMaybe(): number | undefined {
    return (this.__readFields & 4096) !== 0 ? this.__values.id : getColdField(this, "id", 12);
  }

  get city(): string {
    return (this.__readFields & 16) !== 0 ? this.__values.city : getColdField(this, "city", 4);
  }

  set city(city: string) {
    setField(this, 4, city);
  }

  get sharedColumn(): string | undefined {
    return (this.__readFields & 1048576) !== 0 ? this.__values.sharedColumn : getColdField(this, "sharedColumn", 20);
  }

  set sharedColumn(sharedColumn: string | undefined) {
    setField(this, 20, sharedColumn);
  }

  abstract readonly allAuthorNames: ReactiveField<SmallPublisher, string | undefined>;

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
  set(opts: Partial<SmallPublisherOpts>): void {
    setOpts(this as any as SmallPublisher, opts);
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
  setPartial(opts: PartialOrNull<SmallPublisherOpts>): void {
    setOpts(this as any as SmallPublisher, opts as OptsOf<SmallPublisher>, { partial: true });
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
  setDeepPartial(opts: DeepPartialOrNull<SmallPublisher>): Promise<void> {
    return updatePartial(this as any as SmallPublisher, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<SmallPublisher> {
    return newChangesProxy(this) as any;
  }

  /**
   * Traverse from this entity using a lens, and load the result.
   *
   * @see {@link https://joist-orm.io/advanced/lenses | Lens Traversal} on the Joist docs
   */
  load<U, V>(fn: (lens: Lens<SmallPublisher>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as SmallPublisher, fn, opts);
  }

  populate<const H extends LoadHint<SmallPublisher>>(
    opts: { hint: H & ValidLoadHint<SmallPublisher, H>; forceReload?: boolean },
  ): Promise<Loaded<SmallPublisher, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<SmallPublisher>>(
    hint: H & ValidLoadHint<SmallPublisher, H>,
  ): Promise<Loaded<SmallPublisher, H>>;
  populate<const H extends LoadHint<SmallPublisher>, V>(
    opts: { hint: H & ValidLoadHint<SmallPublisher, H>; forceReload?: boolean },
    fn: (p: Loaded<SmallPublisher, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<SmallPublisher>, V>(
    hint: H & ValidLoadHint<SmallPublisher, H>,
    fn: (p: Loaded<SmallPublisher, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<SmallPublisher>, V>(
    hintOrOpts: any,
    fn?: (p: Loaded<SmallPublisher, H>) => V,
  ): Promise<Loaded<SmallPublisher, H> | V> {
    return this.em.populate(this as any as SmallPublisher, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<SmallPublisher>>(hint: H): this is Loaded<SmallPublisher | Publisher, H> {
    return isLoaded(this as any as SmallPublisher, hint);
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
  toJSON<const H extends ToJsonHint<SmallPublisher>>(
    hint: H & ValidJsonHint<SmallPublisher, H>,
  ): Promise<JsonPayload<SmallPublisher, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
