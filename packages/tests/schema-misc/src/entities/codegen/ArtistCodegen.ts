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
  type Artist,
  artistMeta,
  type Entity,
  EntityManager,
  newArtist,
  type Painting,
  type PaintingId,
} from "../entities";

export type ArtistId = Flavor<string, "Artist">;

export interface ArtistFields {
  id: { kind: "primitive"; type: string; unique: true; nullable: never };
  firstName: { kind: "primitive"; type: string; unique: false; nullable: never; derived: false };
  lastName: { kind: "primitive"; type: string; unique: false; nullable: never; derived: false };
  createdAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  updatedAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  paintings: { kind: "o2m"; type: Painting };
}

export interface ArtistColumns {
  id: { fieldName: "id"; type: IdOf<Artist>; entity: Artist; nullable: false; insert: "required"; update: false };
  firstName: { type: string; fieldName: "firstName"; nullable: false; insert: "required"; update: true };
  lastName: { type: string; fieldName: "lastName"; nullable: false; insert: "required"; update: true };
  createdAt: { type: Date; fieldName: "createdAt"; nullable: false; insert: "optional"; update: true };
  updatedAt: { type: Date; fieldName: "updatedAt"; nullable: false; insert: "optional"; update: true };
}

export interface ArtistOpts {
  firstName: string;
  lastName: string;
  paintings?: Painting[];
}

export interface ArtistIdsOpts {
  paintingIds?: PaintingId[] | null;
}

export interface ArtistFilter {
  id?: ValueFilter<ArtistId, never> | null;
  firstName?: ValueFilter<string, never>;
  lastName?: ValueFilter<string, never>;
  createdAt?: ValueFilter<Date, never>;
  updatedAt?: ValueFilter<Date, never>;
  paintings?: EntityFilter<Painting, PaintingId, FilterOf<Painting>, null | undefined>;
}

export interface ArtistGraphQLFilter {
  id?: ValueGraphQLFilter<ArtistId>;
  firstName?: ValueGraphQLFilter<string>;
  lastName?: ValueGraphQLFilter<string>;
  createdAt?: ValueGraphQLFilter<Date>;
  updatedAt?: ValueGraphQLFilter<Date>;
  paintings?: EntityGraphQLFilter<Painting, PaintingId, GraphQLFilterOf<Painting>, null | undefined>;
}

export interface ArtistOrder {
  id?: OrderBy;
  firstName?: OrderBy;
  lastName?: OrderBy;
  createdAt?: OrderBy;
  updatedAt?: OrderBy;
}

export interface ArtistFactoryExtras {
}

export interface ArtistScopes {
}

export type ArtistScope = Scope<Artist, ArtistScopes>;

export const artistConfig = new ConfigApi<Artist, Context>();

export const artistScope = newScopeFn<Artist, ArtistScope>("Artist");

artistConfig.addRule(newRequiredRule("firstName"));
artistConfig.addRule(newRequiredRule("lastName"));
artistConfig.addRule(newRequiredRule("createdAt"));
artistConfig.addRule(newRequiredRule("updatedAt"));

declare module "joist-core" {
  interface TypeMap {
    Artist: {
      entityType: Artist;
      filterType: ArtistFilter;
      gqlFilterType: ArtistGraphQLFilter;
      orderType: ArtistOrder;
      optsType: ArtistOpts;
      fieldsType: ArtistFields;
      columnsType: ArtistColumns;
      inheritanceType: never;
      supportsEmExecute: true;
      optIdsType: ArtistIdsOpts;
      factoryExtrasType: ArtistFactoryExtras;
      factoryOptsType: Parameters<typeof newArtist>[1];
    };
  }
}

export abstract class ArtistCodegen extends BaseEntity<EntityManager, string, string> implements Entity {
  static readonly tagName = "artist";
  static readonly metadata: EntityMetadata<Artist>;

  declare readonly __type: { 0: "Artist" };

  readonly paintings: Collection<Artist, Painting> = hasMany();

  get id(): ArtistId {
    return this.idMaybe ?? failNoIdYet("Artist");
  }

  get idMaybe(): ArtistId | undefined {
    return this.idTaggedMaybe;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("Artist");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    if ((this.__readFields & 4) !== 0 && this.__taggedId !== undefined) {
      return this.__taggedId;
    }
    const id = this.idDbMaybe;
    return id === undefined ? undefined : (this.__taggedId ??= keyToTaggedId(artistMeta, id)!);
  }

  get idDbMaybe(): string | undefined {
    return (this.__readFields & 4) !== 0 ? this.__values.id : getColdField(this, "id", 2);
  }

  get firstName(): string {
    return (this.__readFields & 2) !== 0 ? this.__values.firstName : getColdField(this, "firstName", 1);
  }

  set firstName(firstName: string) {
    setField(this, 1, firstName);
  }

  get lastName(): string {
    return (this.__readFields & 8) !== 0 ? this.__values.lastName : getColdField(this, "lastName", 3);
  }

  set lastName(lastName: string) {
    setField(this, 3, lastName);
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
  set(opts: Partial<ArtistOpts>): void {
    setOpts(this as any as Artist, opts);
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
  setPartial(opts: PartialOrNull<ArtistOpts>): void {
    setOpts(this as any as Artist, opts as OptsOf<Artist>, { partial: true });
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
  setDeepPartial(opts: DeepPartialOrNull<Artist>): Promise<void> {
    return updatePartial(this as any as Artist, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<Artist> {
    return newChangesProxy(this) as any;
  }

  /**
   * Traverse from this entity using a lens, and load the result.
   *
   * @see {@link https://joist-orm.io/advanced/lenses | Lens Traversal} on the Joist docs
   */
  load<U, V>(fn: (lens: Lens<Artist>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as Artist, fn, opts);
  }

  populate<const H extends LoadHint<Artist>>(
    opts: { hint: H & ValidLoadHint<Artist, H>; forceReload?: boolean },
  ): Promise<Loaded<Artist, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<Artist>>(hint: H & ValidLoadHint<Artist, H>): Promise<Loaded<Artist, H>>;
  populate<const H extends LoadHint<Artist>, V>(
    opts: { hint: H & ValidLoadHint<Artist, H>; forceReload?: boolean },
    fn: (artist: Loaded<Artist, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<Artist>, V>(
    hint: H & ValidLoadHint<Artist, H>,
    fn: (artist: Loaded<Artist, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<Artist>, V>(
    hintOrOpts: any,
    fn?: (artist: Loaded<Artist, H>) => V,
  ): Promise<Loaded<Artist, H> | V> {
    return this.em.populate(this as any as Artist, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<Artist>>(hint: H): this is Loaded<Artist, H> {
    return isLoaded(this as any as Artist, hint);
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
  toJSON<const H extends ToJsonHint<Artist>>(hint: H & ValidJsonHint<Artist, H>): Promise<JsonPayload<Artist, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
