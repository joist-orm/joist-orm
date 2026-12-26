import {
  BaseEntity,
  type Changes,
  ConfigApi,
  type DeepPartialOrNull,
  type EntityMetadata,
  failNoIdYet,
  type Flavor,
  getColdField,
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
import { type Entity, EntityManager, newPublisher, type Publisher, publisherMeta } from "../entities";

export type PublisherId = Flavor<string, "Publisher">;

export interface PublisherFields {
  id: { kind: "primitive"; type: string; unique: true; nullable: never };
  name: { kind: "primitive"; type: string; unique: false; nullable: never; derived: false };
  createdAt: { kind: "primitive"; type: number; unique: false; nullable: undefined; derived: false };
}

export interface PublisherColumns {
  id: { fieldName: "id"; type: IdOf<Publisher>; entity: Publisher; nullable: false; insert: "optional"; update: false };
  name: { type: string; fieldName: "name"; nullable: false; insert: "required"; update: true };
  createdAt: { type: number; fieldName: "createdAt"; nullable: true; insert: "optional"; update: true };
}

export interface PublisherOpts {
  name: string;
  createdAt?: number | null;
}

export interface PublisherIdsOpts {
}

export interface PublisherFilter {
  id?: ValueFilter<PublisherId, never> | null;
  name?: ValueFilter<string, never>;
  createdAt?: ValueFilter<number, null>;
}

export interface PublisherGraphQLFilter {
  id?: ValueGraphQLFilter<PublisherId>;
  name?: ValueGraphQLFilter<string>;
  createdAt?: ValueGraphQLFilter<number>;
}

export interface PublisherOrder {
  id?: OrderBy;
  name?: OrderBy;
  createdAt?: OrderBy;
}

export interface PublisherFactoryExtras {
}

export interface PublisherScopes {
}

export type PublisherScope = Scope<Publisher, PublisherScopes>;

export const publisherConfig = new ConfigApi<Publisher, Context>();

export const publisherScope = newScopeFn<Publisher, PublisherScope>("Publisher");

publisherConfig.addRule(newRequiredRule("name"));

declare module "joist-core" {
  interface TypeMap {
    Publisher: {
      entityType: Publisher;
      filterType: PublisherFilter;
      gqlFilterType: PublisherGraphQLFilter;
      orderType: PublisherOrder;
      optsType: PublisherOpts;
      fieldsType: PublisherFields;
      columnsType: PublisherColumns;
      inheritanceType: never;
      supportsEmExecute: true;
      optIdsType: PublisherIdsOpts;
      factoryExtrasType: PublisherFactoryExtras;
      factoryOptsType: Parameters<typeof newPublisher>[1];
    };
  }
}

export abstract class PublisherCodegen extends BaseEntity<EntityManager, string, number> implements Entity {
  static readonly tagName = "publisher";
  static readonly metadata: EntityMetadata<Publisher>;

  declare readonly __type: { 0: "Publisher" };

  get id(): PublisherId {
    return this.idMaybe ?? failNoIdYet("Publisher");
  }

  get idMaybe(): PublisherId | undefined {
    return this.idTaggedMaybe;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("Publisher");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    if ((this.__readFields & 2) !== 0 && this.__taggedId !== undefined) {
      return this.__taggedId;
    }
    const id = this.idDbMaybe;
    return id === undefined ? undefined : (this.__taggedId ??= keyToTaggedId(publisherMeta, id)!);
  }

  get idDbMaybe(): number | undefined {
    return (this.__readFields & 2) !== 0 ? this.__values.id : getColdField(this, "id", 1);
  }

  get name(): string {
    return (this.__readFields & 4) !== 0 ? this.__values.name : getColdField(this, "name", 2);
  }

  set name(name: string) {
    setField(this, 2, name);
  }

  get createdAt(): number | undefined {
    return (this.__readFields & 1) !== 0 ? this.__values.createdAt : getColdField(this, "createdAt", 0);
  }

  set createdAt(createdAt: number | undefined) {
    setField(this, 0, createdAt);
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
  set(opts: Partial<PublisherOpts>): void {
    setOpts(this as any as Publisher, opts);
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
  setPartial(opts: PartialOrNull<PublisherOpts>): void {
    setOpts(this as any as Publisher, opts as OptsOf<Publisher>, { partial: true });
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
  setDeepPartial(opts: DeepPartialOrNull<Publisher>): Promise<void> {
    return updatePartial(this as any as Publisher, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<Publisher> {
    return newChangesProxy(this) as any;
  }

  /**
   * Traverse from this entity using a lens, and load the result.
   *
   * @see {@link https://joist-orm.io/advanced/lenses | Lens Traversal} on the Joist docs
   */
  load<U, V>(fn: (lens: Lens<Publisher>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as Publisher, fn, opts);
  }

  populate<const H extends LoadHint<Publisher>>(
    opts: { hint: H & ValidLoadHint<Publisher, H>; forceReload?: boolean },
  ): Promise<Loaded<Publisher, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<Publisher>>(hint: H & ValidLoadHint<Publisher, H>): Promise<Loaded<Publisher, H>>;
  populate<const H extends LoadHint<Publisher>, V>(
    opts: { hint: H & ValidLoadHint<Publisher, H>; forceReload?: boolean },
    fn: (publisher: Loaded<Publisher, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<Publisher>, V>(
    hint: H & ValidLoadHint<Publisher, H>,
    fn: (publisher: Loaded<Publisher, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<Publisher>, V>(
    hintOrOpts: any,
    fn?: (publisher: Loaded<Publisher, H>) => V,
  ): Promise<Loaded<Publisher, H> | V> {
    return this.em.populate(this as any as Publisher, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<Publisher>>(hint: H): this is Loaded<Publisher, H> {
    return isLoaded(this as any as Publisher, hint);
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
  toJSON<const H extends ToJsonHint<Publisher>>(
    hint: H & ValidJsonHint<Publisher, H>,
  ): Promise<JsonPayload<Publisher, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
