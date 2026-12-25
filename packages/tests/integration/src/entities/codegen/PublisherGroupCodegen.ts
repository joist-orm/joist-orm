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
  type FieldsOf,
  type FilterOf,
  type Flavor,
  getColdField,
  type GraphQLFilterOf,
  hasLargeMany,
  hasMany,
  type IdOf,
  isLoaded,
  type JsonPayload,
  keyToTaggedId,
  type LargeCollection,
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
  type ReactiveField,
  type RelationsOf,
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
  type Critic,
  type Entity,
  EntityManager,
  type LargePublisher,
  type LargePublisherId,
  newPublisherGroup,
  type Publisher,
  type PublisherGroup,
  publisherGroupMeta,
  type PublisherId,
  type SmallPublisher,
  type SmallPublisherGroup,
  type SmallPublisherId,
} from "../entities";

export type PublisherGroupId = Flavor<string, "PublisherGroup">;

export interface PublisherGroupFields {
  id: { kind: "primitive"; type: string; unique: true; nullable: never };
  name: { kind: "primitive"; type: string; unique: false; nullable: undefined; derived: false };
  numberOfBookReviews: { kind: "primitive"; type: number; unique: false; nullable: never; derived: true };
  numberOfBookReviewsFormatted: { kind: "primitive"; type: string; unique: false; nullable: never; derived: true };
  createdAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  updatedAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  publishers: { kind: "o2m"; type: Publisher };
  critics: { kind: "o2m"; type: Critic };
}

export interface PublisherGroupColumns {
  id: {
    fieldName: "id";
    type: IdOf<PublisherGroup>;
    entity: PublisherGroup;
    nullable: false;
    insert: "optional";
    update: false;
  };
  name: { type: string; fieldName: "name"; nullable: true; insert: "optional"; update: true };
  numberOfBookReviews: {
    type: number;
    fieldName: "numberOfBookReviews";
    nullable: false;
    insert: "required";
    update: true;
  };
  numberOfBookReviewsFormatted: {
    type: string;
    fieldName: "numberOfBookReviewsFormatted";
    nullable: false;
    insert: "required";
    update: true;
  };
  createdAt: { type: Date; fieldName: "createdAt"; nullable: false; insert: "optional"; update: true };
  updatedAt: { type: Date; fieldName: "updatedAt"; nullable: false; insert: "optional"; update: true };
}

export interface PublisherGroupOpts {
  name?: string | null;
  publishers?: Publisher[];
}

export interface PublisherGroupIdsOpts {
  publisherIds?: PublisherId[] | null;
}

export interface PublisherGroupFilter {
  id?: ValueFilter<PublisherGroupId, never> | null;
  name?: ValueFilter<string, null>;
  numberOfBookReviews?: ValueFilter<number, never>;
  numberOfBookReviewsFormatted?: ValueFilter<string, never>;
  createdAt?: ValueFilter<Date, never>;
  updatedAt?: ValueFilter<Date, never>;
  publishers?: EntityFilter<Publisher, PublisherId, FilterOf<Publisher>, null | undefined>;
  publishersLargePublisher?: EntityFilter<LargePublisher, LargePublisherId, FilterOf<LargePublisher>, null>;
  publishersSmallPublisher?: EntityFilter<SmallPublisher, SmallPublisherId, FilterOf<SmallPublisher>, null>;
}

export interface PublisherGroupGraphQLFilter {
  id?: ValueGraphQLFilter<PublisherGroupId>;
  name?: ValueGraphQLFilter<string>;
  numberOfBookReviews?: ValueGraphQLFilter<number>;
  numberOfBookReviewsFormatted?: ValueGraphQLFilter<string>;
  createdAt?: ValueGraphQLFilter<Date>;
  updatedAt?: ValueGraphQLFilter<Date>;
  publishers?: EntityGraphQLFilter<Publisher, PublisherId, GraphQLFilterOf<Publisher>, null | undefined>;
  publishersLargePublisher?: EntityGraphQLFilter<
    LargePublisher,
    LargePublisherId,
    GraphQLFilterOf<LargePublisher>,
    null
  >;
  publishersSmallPublisher?: EntityGraphQLFilter<
    SmallPublisher,
    SmallPublisherId,
    GraphQLFilterOf<SmallPublisher>,
    null
  >;
}

export interface PublisherGroupOrder {
  id?: OrderBy;
  name?: OrderBy;
  numberOfBookReviews?: OrderBy;
  numberOfBookReviewsFormatted?: OrderBy;
  createdAt?: OrderBy;
  updatedAt?: OrderBy;
}

export interface PublisherGroupFactoryExtras {
  withNumberOfBookReviews?: number;
  withNumberOfBookReviewsFormatted?: string;
}

export interface PublisherGroupScopes {
}

export type PublisherGroupScope = Scope<PublisherGroup, PublisherGroupScopes>;

export const publisherGroupConfig = new ConfigApi<PublisherGroup, Context>();

export const publisherGroupScope = newScopeFn<PublisherGroup, PublisherGroupScope>("PublisherGroup");

publisherGroupConfig.addRule("numberOfBookReviews", newRequiredRule("numberOfBookReviews"));
publisherGroupConfig.addRule("numberOfBookReviewsFormatted", newRequiredRule("numberOfBookReviewsFormatted"));
publisherGroupConfig.addRule(newRequiredRule("createdAt"));
publisherGroupConfig.addRule(newRequiredRule("updatedAt"));

declare module "joist-core" {
  interface TypeMap {
    PublisherGroup: {
      entityType: PublisherGroup;
      filterType: PublisherGroupFilter;
      gqlFilterType: PublisherGroupGraphQLFilter;
      orderType: PublisherGroupOrder;
      optsType: PublisherGroupOpts;
      fieldsType: PublisherGroupFields;
      columnsType: PublisherGroupColumns;
      inheritanceType: "cti";
      supportsEmExecute: false;
      optIdsType: PublisherGroupIdsOpts;
      factoryExtrasType: PublisherGroupFactoryExtras;
      factoryOptsType: Parameters<typeof newPublisherGroup>[1];
    };
  }
}

export abstract class PublisherGroupCodegen extends BaseEntity<EntityManager, string, number> implements Entity {
  static readonly tagName = "pg";
  static readonly metadata: EntityMetadata<PublisherGroup>;

  declare readonly __type: { 0: "PublisherGroup" };

  readonly publishers: Collection<PublisherGroup, Publisher> = hasMany();
  readonly critics: LargeCollection<PublisherGroup, Critic> = hasLargeMany();

  get id(): PublisherGroupId {
    return this.idMaybe ?? failNoIdYet("PublisherGroup");
  }

  get idMaybe(): PublisherGroupId | undefined {
    return this.idTaggedMaybe;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("PublisherGroup");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    if ((this.__readFields & 2) !== 0 && this.__taggedId !== undefined) {
      return this.__taggedId;
    }
    const id = this.idDbMaybe;
    return id === undefined ? undefined : (this.__taggedId ??= keyToTaggedId(publisherGroupMeta, id)!);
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

  abstract readonly numberOfBookReviews: ReactiveField<PublisherGroup, number>;

  abstract readonly numberOfBookReviewsFormatted: ReactiveField<PublisherGroup, string>;

  get createdAt(): Date {
    return (this.__readFields & 1) !== 0 ? this.__values.createdAt : getColdField(this, "createdAt", 0);
  }

  get updatedAt(): Date {
    return (this.__readFields & 64) !== 0 ? this.__values.updatedAt : getColdField(this, "updatedAt", 6);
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
  set(opts: Partial<PublisherGroupOpts>): void {
    setOpts(this as any as PublisherGroup, opts);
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
  setPartial(opts: PartialOrNull<PublisherGroupOpts>): void {
    setOpts(this as any as PublisherGroup, opts as OptsOf<PublisherGroup>, { partial: true });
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
  setDeepPartial(opts: DeepPartialOrNull<PublisherGroup>): Promise<void> {
    return updatePartial(this as any as PublisherGroup, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<
    PublisherGroup,
    | keyof (FieldsOf<PublisherGroup> & RelationsOf<PublisherGroup>)
    | keyof (FieldsOf<SmallPublisherGroup> & RelationsOf<SmallPublisherGroup>)
  > {
    return newChangesProxy(this) as any;
  }

  /**
   * Traverse from this entity using a lens, and load the result.
   *
   * @see {@link https://joist-orm.io/advanced/lenses | Lens Traversal} on the Joist docs
   */
  load<U, V>(fn: (lens: Lens<PublisherGroup>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as PublisherGroup, fn, opts);
  }

  populate<const H extends LoadHint<PublisherGroup>>(
    opts: { hint: H & ValidLoadHint<PublisherGroup, H>; forceReload?: boolean },
  ): Promise<Loaded<PublisherGroup, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<PublisherGroup>>(
    hint: H & ValidLoadHint<PublisherGroup, H>,
  ): Promise<Loaded<PublisherGroup, H>>;
  populate<const H extends LoadHint<PublisherGroup>, V>(
    opts: { hint: H & ValidLoadHint<PublisherGroup, H>; forceReload?: boolean },
    fn: (pg: Loaded<PublisherGroup, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<PublisherGroup>, V>(
    hint: H & ValidLoadHint<PublisherGroup, H>,
    fn: (pg: Loaded<PublisherGroup, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<PublisherGroup>, V>(
    hintOrOpts: any,
    fn?: (pg: Loaded<PublisherGroup, H>) => V,
  ): Promise<Loaded<PublisherGroup, H> | V> {
    return this.em.populate(this as any as PublisherGroup, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<PublisherGroup>>(hint: H): this is Loaded<PublisherGroup, H> {
    return isLoaded(this as any as PublisherGroup, hint);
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
  toJSON<const H extends ToJsonHint<PublisherGroup>>(
    hint: H & ValidJsonHint<PublisherGroup, H>,
  ): Promise<JsonPayload<PublisherGroup, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
