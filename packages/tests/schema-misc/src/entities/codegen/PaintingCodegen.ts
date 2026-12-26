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
  type Artist,
  type ArtistId,
  type ArtistOrder,
  type Entity,
  EntityManager,
  newPainting,
  type Painting,
  paintingMeta,
} from "../entities";

export type PaintingId = Flavor<string, "Painting">;

export interface PaintingFields {
  id: { kind: "primitive"; type: string; unique: true; nullable: never };
  title: { kind: "primitive"; type: string; unique: false; nullable: never; derived: false };
  createdAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  updatedAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  artist: { kind: "m2o"; type: Artist; nullable: never; derived: false };
}

export interface PaintingColumns {
  id: { fieldName: "id"; type: IdOf<Painting>; entity: Painting; nullable: false; insert: "required"; update: false };
  title: { type: string; fieldName: "title"; nullable: false; insert: "required"; update: true };
  createdAt: { type: Date; fieldName: "createdAt"; nullable: false; insert: "optional"; update: true };
  updatedAt: { type: Date; fieldName: "updatedAt"; nullable: false; insert: "optional"; update: true };
  artistId: {
    type: IdOf<Artist>;
    entity: Artist;
    fieldName: "artist";
    nullable: false;
    insert: "required";
    update: true;
  };
}

export interface PaintingOpts {
  title: string;
  artist: Artist | ArtistId;
}

export interface PaintingIdsOpts {
  artistId?: ArtistId | null;
}

export interface PaintingFilter {
  id?: ValueFilter<PaintingId, never> | null;
  title?: ValueFilter<string, never>;
  createdAt?: ValueFilter<Date, never>;
  updatedAt?: ValueFilter<Date, never>;
  artist?: EntityFilter<Artist, ArtistId, FilterOf<Artist>, never>;
}

export interface PaintingGraphQLFilter {
  id?: ValueGraphQLFilter<PaintingId>;
  title?: ValueGraphQLFilter<string>;
  createdAt?: ValueGraphQLFilter<Date>;
  updatedAt?: ValueGraphQLFilter<Date>;
  artist?: EntityGraphQLFilter<Artist, ArtistId, GraphQLFilterOf<Artist>, never>;
  artistId?: ValueGraphQLFilter<ArtistId>;
}

export interface PaintingOrder {
  id?: OrderBy;
  title?: OrderBy;
  createdAt?: OrderBy;
  updatedAt?: OrderBy;
  artist?: ArtistOrder;
}

export interface PaintingFactoryExtras {
}

export interface PaintingScopes {
}

export type PaintingScope = Scope<Painting, PaintingScopes>;

export const paintingConfig = new ConfigApi<Painting, Context>();

export const paintingScope = newScopeFn<Painting, PaintingScope>("Painting");

paintingConfig.addRule(newRequiredRule("title"));
paintingConfig.addRule(newRequiredRule("createdAt"));
paintingConfig.addRule(newRequiredRule("updatedAt"));
paintingConfig.addRule(newRequiredRule("artist"));

declare module "joist-core" {
  interface TypeMap {
    Painting: {
      entityType: Painting;
      filterType: PaintingFilter;
      gqlFilterType: PaintingGraphQLFilter;
      orderType: PaintingOrder;
      optsType: PaintingOpts;
      fieldsType: PaintingFields;
      columnsType: PaintingColumns;
      inheritanceType: never;
      supportsEmExecute: true;
      optIdsType: PaintingIdsOpts;
      factoryExtrasType: PaintingFactoryExtras;
      factoryOptsType: Parameters<typeof newPainting>[1];
    };
  }
}

export abstract class PaintingCodegen extends BaseEntity<EntityManager, string, string> implements Entity {
  static readonly tagName = "p";
  static readonly metadata: EntityMetadata<Painting>;

  declare readonly __type: { 0: "Painting" };

  readonly artist: ManyToOneReference<Painting, Artist, never> = hasOne();

  get id(): PaintingId {
    return this.idMaybe ?? failNoIdYet("Painting");
  }

  get idMaybe(): PaintingId | undefined {
    return this.idTaggedMaybe;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("Painting");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    if ((this.__readFields & 4) !== 0 && this.__taggedId !== undefined) {
      return this.__taggedId;
    }
    const id = this.idDbMaybe;
    return id === undefined ? undefined : (this.__taggedId ??= keyToTaggedId(paintingMeta, id)!);
  }

  get idDbMaybe(): string | undefined {
    return (this.__readFields & 4) !== 0 ? this.__values.id : getColdField(this, "id", 2);
  }

  get title(): string {
    return (this.__readFields & 8) !== 0 ? this.__values.title : getColdField(this, "title", 3);
  }

  set title(title: string) {
    setField(this, 3, title);
  }

  get createdAt(): Date {
    return (this.__readFields & 2) !== 0 ? this.__values.createdAt : getColdField(this, "createdAt", 1);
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
  set(opts: Partial<PaintingOpts>): void {
    setOpts(this as any as Painting, opts);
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
  setPartial(opts: PartialOrNull<PaintingOpts>): void {
    setOpts(this as any as Painting, opts as OptsOf<Painting>, { partial: true });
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
  setDeepPartial(opts: DeepPartialOrNull<Painting>): Promise<void> {
    return updatePartial(this as any as Painting, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<Painting> {
    return newChangesProxy(this) as any;
  }

  /**
   * Traverse from this entity using a lens, and load the result.
   *
   * @see {@link https://joist-orm.io/advanced/lenses | Lens Traversal} on the Joist docs
   */
  load<U, V>(fn: (lens: Lens<Painting>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as Painting, fn, opts);
  }

  populate<const H extends LoadHint<Painting>>(
    opts: { hint: H & ValidLoadHint<Painting, H>; forceReload?: boolean },
  ): Promise<Loaded<Painting, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<Painting>>(hint: H & ValidLoadHint<Painting, H>): Promise<Loaded<Painting, H>>;
  populate<const H extends LoadHint<Painting>, V>(
    opts: { hint: H & ValidLoadHint<Painting, H>; forceReload?: boolean },
    fn: (p: Loaded<Painting, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<Painting>, V>(
    hint: H & ValidLoadHint<Painting, H>,
    fn: (p: Loaded<Painting, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<Painting>, V>(
    hintOrOpts: any,
    fn?: (p: Loaded<Painting, H>) => V,
  ): Promise<Loaded<Painting, H> | V> {
    return this.em.populate(this as any as Painting, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<Painting>>(hint: H): this is Loaded<Painting, H> {
    return isLoaded(this as any as Painting, hint);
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
  toJSON<const H extends ToJsonHint<Painting>>(hint: H & ValidJsonHint<Painting, H>): Promise<JsonPayload<Painting, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
