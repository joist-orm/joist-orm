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
  type Critic,
  type CriticColumn,
  criticColumnMeta,
  type CriticId,
  type CriticOrder,
  type Entity,
  EntityManager,
  newCriticColumn,
} from "../entities";

export type CriticColumnId = Flavor<string, "CriticColumn">;

export interface CriticColumnFields {
  id: { kind: "primitive"; type: string; unique: true; nullable: never };
  name: { kind: "primitive"; type: string; unique: false; nullable: never; derived: false };
  createdAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  updatedAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  critic: { kind: "m2o"; type: Critic; nullable: never; derived: false };
}

export interface CriticColumnColumns {
  id: {
    fieldName: "id";
    type: IdOf<CriticColumn>;
    entity: CriticColumn;
    nullable: false;
    insert: "optional";
    update: false;
  };
  name: { type: string; fieldName: "name"; nullable: false; insert: "required"; update: true };
  createdAt: { type: Date; fieldName: "createdAt"; nullable: false; insert: "optional"; update: true };
  updatedAt: { type: Date; fieldName: "updatedAt"; nullable: false; insert: "optional"; update: true };
  criticId: {
    type: IdOf<Critic>;
    entity: Critic;
    fieldName: "critic";
    nullable: false;
    insert: "required";
    update: true;
  };
}

export interface CriticColumnOpts {
  name: string;
  critic: Critic | CriticId;
}

export interface CriticColumnIdsOpts {
  criticId?: CriticId | null;
}

export interface CriticColumnFilter {
  id?: ValueFilter<CriticColumnId, never> | null;
  name?: ValueFilter<string, never>;
  createdAt?: ValueFilter<Date, never>;
  updatedAt?: ValueFilter<Date, never>;
  critic?: EntityFilter<Critic, CriticId, FilterOf<Critic>, never>;
}

export interface CriticColumnGraphQLFilter {
  id?: ValueGraphQLFilter<CriticColumnId>;
  name?: ValueGraphQLFilter<string>;
  createdAt?: ValueGraphQLFilter<Date>;
  updatedAt?: ValueGraphQLFilter<Date>;
  critic?: EntityGraphQLFilter<Critic, CriticId, GraphQLFilterOf<Critic>, never>;
  criticId?: ValueGraphQLFilter<CriticId>;
}

export interface CriticColumnOrder {
  id?: OrderBy;
  name?: OrderBy;
  createdAt?: OrderBy;
  updatedAt?: OrderBy;
  critic?: CriticOrder;
}

export interface CriticColumnFactoryExtras {
}

export interface CriticColumnScopes {
}

export type CriticColumnScope = Scope<CriticColumn, CriticColumnScopes>;

export const criticColumnConfig = new ConfigApi<CriticColumn, Context>();

export const criticColumnScope = newScopeFn<CriticColumn, CriticColumnScope>("CriticColumn");

criticColumnConfig.addRule(newRequiredRule("name"));
criticColumnConfig.addRule(newRequiredRule("createdAt"));
criticColumnConfig.addRule(newRequiredRule("updatedAt"));
criticColumnConfig.addRule(newRequiredRule("critic"));

declare module "joist-core" {
  interface TypeMap {
    CriticColumn: {
      entityType: CriticColumn;
      filterType: CriticColumnFilter;
      gqlFilterType: CriticColumnGraphQLFilter;
      orderType: CriticColumnOrder;
      optsType: CriticColumnOpts;
      fieldsType: CriticColumnFields;
      columnsType: CriticColumnColumns;
      inheritanceType: never;
      supportsEmExecute: true;
      optIdsType: CriticColumnIdsOpts;
      factoryExtrasType: CriticColumnFactoryExtras;
      factoryOptsType: Parameters<typeof newCriticColumn>[1];
    };
  }
}

export abstract class CriticColumnCodegen extends BaseEntity<EntityManager, string, number> implements Entity {
  static readonly tagName = "cc";
  static readonly metadata: EntityMetadata<CriticColumn>;

  declare readonly __type: { 0: "CriticColumn" };

  readonly critic: ManyToOneReference<CriticColumn, Critic, never> = hasOne();

  get id(): CriticColumnId {
    return this.idMaybe ?? failNoIdYet("CriticColumn");
  }

  get idMaybe(): CriticColumnId | undefined {
    return this.idTaggedMaybe;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("CriticColumn");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    if ((this.__readFields & 4) !== 0 && this.__taggedId !== undefined) {
      return this.__taggedId;
    }
    const id = this.idDbMaybe;
    return id === undefined ? undefined : (this.__taggedId ??= keyToTaggedId(criticColumnMeta, id)!);
  }

  get idDbMaybe(): number | undefined {
    return (this.__readFields & 4) !== 0 ? this.__values.id : getColdField(this, "id", 2);
  }

  get name(): string {
    return (this.__readFields & 8) !== 0 ? this.__values.name : getColdField(this, "name", 3);
  }

  set name(name: string) {
    setField(this, 3, name);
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
  set(opts: Partial<CriticColumnOpts>): void {
    setOpts(this as any as CriticColumn, opts);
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
  setPartial(opts: PartialOrNull<CriticColumnOpts>): void {
    setOpts(this as any as CriticColumn, opts as OptsOf<CriticColumn>, { partial: true });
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
  setDeepPartial(opts: DeepPartialOrNull<CriticColumn>): Promise<void> {
    return updatePartial(this as any as CriticColumn, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<CriticColumn> {
    return newChangesProxy(this) as any;
  }

  /**
   * Traverse from this entity using a lens, and load the result.
   *
   * @see {@link https://joist-orm.io/advanced/lenses | Lens Traversal} on the Joist docs
   */
  load<U, V>(fn: (lens: Lens<CriticColumn>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as CriticColumn, fn, opts);
  }

  populate<const H extends LoadHint<CriticColumn>>(
    opts: { hint: H & ValidLoadHint<CriticColumn, H>; forceReload?: boolean },
  ): Promise<Loaded<CriticColumn, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<CriticColumn>>(
    hint: H & ValidLoadHint<CriticColumn, H>,
  ): Promise<Loaded<CriticColumn, H>>;
  populate<const H extends LoadHint<CriticColumn>, V>(
    opts: { hint: H & ValidLoadHint<CriticColumn, H>; forceReload?: boolean },
    fn: (cc: Loaded<CriticColumn, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<CriticColumn>, V>(
    hint: H & ValidLoadHint<CriticColumn, H>,
    fn: (cc: Loaded<CriticColumn, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<CriticColumn>, V>(
    hintOrOpts: any,
    fn?: (cc: Loaded<CriticColumn, H>) => V,
  ): Promise<Loaded<CriticColumn, H> | V> {
    return this.em.populate(this as any as CriticColumn, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<CriticColumn>>(hint: H): this is Loaded<CriticColumn, H> {
    return isLoaded(this as any as CriticColumn, hint);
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
  toJSON<const H extends ToJsonHint<CriticColumn>>(
    hint: H & ValidJsonHint<CriticColumn, H>,
  ): Promise<JsonPayload<CriticColumn, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
