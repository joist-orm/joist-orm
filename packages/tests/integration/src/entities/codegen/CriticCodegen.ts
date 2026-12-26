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
  hasOneToOne,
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
  type OneToOneReference,
  type OptsOf,
  type OrderBy,
  type PartialOrNull,
  type ReactiveReference,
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
  type BookReview,
  type BookReviewId,
  type Critic,
  type CriticColumn,
  type CriticColumnId,
  criticMeta,
  type Entity,
  EntityManager,
  type LargePublisher,
  type LargePublisherId,
  type LargePublisherOrder,
  newCritic,
  type PublisherGroup,
  type PublisherGroupId,
  type PublisherGroupOrder,
  type SmallPublisherGroup,
  type SmallPublisherGroupId,
  type Tag,
  type TagId,
  type TagOrder,
} from "../entities";

export type CriticId = Flavor<string, "Critic">;

export interface CriticFields {
  id: { kind: "primitive"; type: string; unique: true; nullable: never };
  name: { kind: "primitive"; type: string; unique: false; nullable: never; derived: false };
  createdAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  updatedAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  favoriteLargePublisher: { kind: "m2o"; type: LargePublisher; nullable: undefined; derived: false };
  group: { kind: "m2o"; type: PublisherGroup; nullable: undefined; derived: false };
  nameTag: { kind: "m2o"; type: Tag; nullable: undefined; derived: true };
  bookReviews: { kind: "o2m"; type: BookReview };
  criticColumn: { kind: "o2o"; type: CriticColumn };
}

export interface CriticColumns {
  id: { fieldName: "id"; type: IdOf<Critic>; entity: Critic; nullable: false; insert: "optional"; update: false };
  name: { type: string; fieldName: "name"; nullable: false; insert: "required"; update: true };
  createdAt: { type: Date; fieldName: "createdAt"; nullable: false; insert: "optional"; update: true };
  updatedAt: { type: Date; fieldName: "updatedAt"; nullable: false; insert: "optional"; update: true };
  favoriteLargePublisherId: {
    type: IdOf<LargePublisher>;
    entity: LargePublisher;
    fieldName: "favoriteLargePublisher";
    nullable: true;
    insert: "optional";
    update: true;
  };
  groupId: {
    type: IdOf<PublisherGroup>;
    entity: PublisherGroup;
    fieldName: "group";
    nullable: true;
    insert: "optional";
    update: true;
  };
  nameTagId: { type: IdOf<Tag>; entity: Tag; fieldName: "nameTag"; nullable: true; insert: "optional"; update: true };
  ignoreFavouriteBookId: { type: number; fieldName: never; nullable: true; insert: "optional"; update: true };
  ignoreWorstBookId: { type: number; fieldName: never; nullable: true; insert: "optional"; update: true };
}

export interface CriticOpts {
  name: string;
  favoriteLargePublisher?: LargePublisher | LargePublisherId | null;
  group?: PublisherGroup | PublisherGroupId | null;
  criticColumn?: CriticColumn | null;
  bookReviews?: BookReview[];
}

export interface CriticIdsOpts {
  favoriteLargePublisherId?: LargePublisherId | null;
  groupId?: PublisherGroupId | null;
  criticColumnId?: CriticColumnId | null;
  bookReviewIds?: BookReviewId[] | null;
}

export interface CriticFilter {
  id?: ValueFilter<CriticId, never> | null;
  name?: ValueFilter<string, never>;
  createdAt?: ValueFilter<Date, never>;
  updatedAt?: ValueFilter<Date, never>;
  favoriteLargePublisher?: EntityFilter<LargePublisher, LargePublisherId, FilterOf<LargePublisher>, null>;
  group?: EntityFilter<PublisherGroup, PublisherGroupId, FilterOf<PublisherGroup>, null>;
  groupSmallPublisherGroup?: EntityFilter<
    SmallPublisherGroup,
    SmallPublisherGroupId,
    FilterOf<SmallPublisherGroup>,
    null
  >;
  nameTag?: EntityFilter<Tag, TagId, FilterOf<Tag>, null>;
  criticColumn?: EntityFilter<CriticColumn, CriticColumnId, FilterOf<CriticColumn>, null | undefined>;
  bookReviews?: EntityFilter<BookReview, BookReviewId, FilterOf<BookReview>, null | undefined>;
}

export interface CriticGraphQLFilter {
  id?: ValueGraphQLFilter<CriticId>;
  name?: ValueGraphQLFilter<string>;
  createdAt?: ValueGraphQLFilter<Date>;
  updatedAt?: ValueGraphQLFilter<Date>;
  favoriteLargePublisher?: EntityGraphQLFilter<LargePublisher, LargePublisherId, GraphQLFilterOf<LargePublisher>, null>;
  favoriteLargePublisherId?: ValueGraphQLFilter<LargePublisherId>;
  group?: EntityGraphQLFilter<PublisherGroup, PublisherGroupId, GraphQLFilterOf<PublisherGroup>, null>;
  groupId?: ValueGraphQLFilter<PublisherGroupId>;
  groupSmallPublisherGroup?: EntityGraphQLFilter<
    SmallPublisherGroup,
    SmallPublisherGroupId,
    GraphQLFilterOf<SmallPublisherGroup>,
    null
  >;
  nameTag?: EntityGraphQLFilter<Tag, TagId, GraphQLFilterOf<Tag>, null>;
  nameTagId?: ValueGraphQLFilter<TagId>;
  criticColumn?: EntityGraphQLFilter<CriticColumn, CriticColumnId, GraphQLFilterOf<CriticColumn>, null | undefined>;
  bookReviews?: EntityGraphQLFilter<BookReview, BookReviewId, GraphQLFilterOf<BookReview>, null | undefined>;
}

export interface CriticOrder {
  id?: OrderBy;
  name?: OrderBy;
  createdAt?: OrderBy;
  updatedAt?: OrderBy;
  favoriteLargePublisher?: LargePublisherOrder;
  group?: PublisherGroupOrder;
  nameTag?: TagOrder;
}

export interface CriticFactoryExtras {
}

export interface CriticScopes {
}

export type CriticScope = Scope<Critic, CriticScopes>;

export const criticConfig = new ConfigApi<Critic, Context>();

export const criticScope = newScopeFn<Critic, CriticScope>("Critic");

criticConfig.addRule(newRequiredRule("name"));
criticConfig.addRule(newRequiredRule("createdAt"));
criticConfig.addRule(newRequiredRule("updatedAt"));

declare module "joist-core" {
  interface TypeMap {
    Critic: {
      entityType: Critic;
      filterType: CriticFilter;
      gqlFilterType: CriticGraphQLFilter;
      orderType: CriticOrder;
      optsType: CriticOpts;
      fieldsType: CriticFields;
      columnsType: CriticColumns;
      inheritanceType: never;
      supportsEmExecute: true;
      optIdsType: CriticIdsOpts;
      factoryExtrasType: CriticFactoryExtras;
      factoryOptsType: Parameters<typeof newCritic>[1];
    };
  }
}

export abstract class CriticCodegen extends BaseEntity<EntityManager, string, number> implements Entity {
  static readonly tagName = "c";
  static readonly metadata: EntityMetadata<Critic>;

  declare readonly __type: { 0: "Critic" };

  abstract readonly nameTag: ReactiveReference<Critic, Tag, undefined>;
  readonly bookReviews: Collection<Critic, BookReview> = hasMany();
  readonly favoriteLargePublisher: ManyToOneReference<Critic, LargePublisher, undefined> = hasOne();
  readonly group: ManyToOneReference<Critic, PublisherGroup, undefined> = hasOne();
  readonly criticColumn: OneToOneReference<Critic, CriticColumn> = hasOneToOne();

  get id(): CriticId {
    return this.idMaybe ?? failNoIdYet("Critic");
  }

  get idMaybe(): CriticId | undefined {
    return this.idTaggedMaybe;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("Critic");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    if ((this.__readFields & 8) !== 0 && this.__taggedId !== undefined) {
      return this.__taggedId;
    }
    const id = this.idDbMaybe;
    return id === undefined ? undefined : (this.__taggedId ??= keyToTaggedId(criticMeta, id)!);
  }

  get idDbMaybe(): number | undefined {
    return (this.__readFields & 8) !== 0 ? this.__values.id : getColdField(this, "id", 3);
  }

  get name(): string {
    return (this.__readFields & 16) !== 0 ? this.__values.name : getColdField(this, "name", 4);
  }

  set name(name: string) {
    setField(this, 4, name);
  }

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
  set(opts: Partial<CriticOpts>): void {
    setOpts(this as any as Critic, opts);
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
  setPartial(opts: PartialOrNull<CriticOpts>): void {
    setOpts(this as any as Critic, opts as OptsOf<Critic>, { partial: true });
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
  setDeepPartial(opts: DeepPartialOrNull<Critic>): Promise<void> {
    return updatePartial(this as any as Critic, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<Critic> {
    return newChangesProxy(this) as any;
  }

  /**
   * Traverse from this entity using a lens, and load the result.
   *
   * @see {@link https://joist-orm.io/advanced/lenses | Lens Traversal} on the Joist docs
   */
  load<U, V>(fn: (lens: Lens<Critic>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as Critic, fn, opts);
  }

  populate<const H extends LoadHint<Critic>>(
    opts: { hint: H & ValidLoadHint<Critic, H>; forceReload?: boolean },
  ): Promise<Loaded<Critic, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<Critic>>(hint: H & ValidLoadHint<Critic, H>): Promise<Loaded<Critic, H>>;
  populate<const H extends LoadHint<Critic>, V>(
    opts: { hint: H & ValidLoadHint<Critic, H>; forceReload?: boolean },
    fn: (c: Loaded<Critic, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<Critic>, V>(
    hint: H & ValidLoadHint<Critic, H>,
    fn: (c: Loaded<Critic, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<Critic>, V>(
    hintOrOpts: any,
    fn?: (c: Loaded<Critic, H>) => V,
  ): Promise<Loaded<Critic, H> | V> {
    return this.em.populate(this as any as Critic, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<Critic>>(hint: H): this is Loaded<Critic, H> {
    return isLoaded(this as any as Critic, hint);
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
  toJSON<const H extends ToJsonHint<Critic>>(hint: H & ValidJsonHint<Critic, H>): Promise<JsonPayload<Critic, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
