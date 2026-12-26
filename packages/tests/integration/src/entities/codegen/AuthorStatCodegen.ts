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
  nowUTC,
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
import { type AuthorStat, authorStatMeta, type Entity, EntityManager, newAuthorStat } from "../entities";

export type AuthorStatId = Flavor<string, "AuthorStat">;

export interface AuthorStatFields {
  id: { kind: "primitive"; type: string; unique: true; nullable: never };
  smallint: { kind: "primitive"; type: number; unique: false; nullable: never; derived: false };
  integer: { kind: "primitive"; type: number; unique: false; nullable: never; derived: false };
  nullableInteger: { kind: "primitive"; type: number; unique: false; nullable: undefined; derived: false };
  bigint: { kind: "primitive"; type: bigint; unique: false; nullable: never; derived: false };
  decimal: { kind: "primitive"; type: number; unique: false; nullable: never; derived: false };
  real: { kind: "primitive"; type: number; unique: false; nullable: never; derived: false };
  smallserial: { kind: "primitive"; type: number; unique: false; nullable: never; derived: false };
  serial: { kind: "primitive"; type: number; unique: false; nullable: never; derived: false };
  bigserial: { kind: "primitive"; type: bigint; unique: false; nullable: never; derived: false };
  doublePrecision: { kind: "primitive"; type: number; unique: false; nullable: never; derived: false };
  nullableText: { kind: "primitive"; type: string; unique: false; nullable: undefined; derived: false };
  json: { kind: "primitive"; type: Object; unique: false; nullable: undefined; derived: false };
  createdAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  updatedAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  decimalSamples: { kind: "primitive"; type: number[]; unique: false; nullable: undefined; derived: false };
  bigintSamples: { kind: "primitive"; type: bigint[]; unique: false; nullable: undefined; derived: false };
  name: { kind: "primitive"; type: string; unique: false; nullable: undefined; derived: false };
  days: { kind: "primitive"; type: number[]; unique: false; nullable: undefined; derived: false };
  deletedAt: { kind: "primitive"; type: Date; unique: false; nullable: undefined; derived: false };
}

export interface AuthorStatColumns {
  id: {
    fieldName: "id";
    type: IdOf<AuthorStat>;
    entity: AuthorStat;
    nullable: false;
    insert: "optional";
    update: false;
  };
  smallint: { type: number; fieldName: "smallint"; nullable: false; insert: "required"; update: true };
  integer: { type: number; fieldName: "integer"; nullable: false; insert: "required"; update: true };
  nullableInteger: { type: number; fieldName: "nullableInteger"; nullable: true; insert: "optional"; update: true };
  bigint: { type: bigint; fieldName: "bigint"; nullable: false; insert: "required"; update: true };
  decimal: { type: number; fieldName: "decimal"; nullable: false; insert: "required"; update: true };
  real: { type: number; fieldName: "real"; nullable: false; insert: "required"; update: true };
  smallserial: { type: number; fieldName: "smallserial"; nullable: false; insert: "optional"; update: true };
  serial: { type: number; fieldName: "serial"; nullable: false; insert: "optional"; update: true };
  bigserial: { type: bigint; fieldName: "bigserial"; nullable: false; insert: "optional"; update: true };
  doublePrecision: { type: number; fieldName: "doublePrecision"; nullable: false; insert: "required"; update: true };
  nullableText: { type: string; fieldName: "nullableText"; nullable: true; insert: "optional"; update: true };
  json: { type: Object; fieldName: "json"; nullable: true; insert: "optional"; update: true };
  createdAt: { type: Date; fieldName: "createdAt"; nullable: false; insert: "optional"; update: true };
  updatedAt: { type: Date; fieldName: "updatedAt"; nullable: false; insert: "optional"; update: true };
  decimalSamples: { type: number[]; fieldName: "decimalSamples"; nullable: true; insert: "optional"; update: true };
  bigintSamples: { type: bigint[]; fieldName: "bigintSamples"; nullable: true; insert: "optional"; update: true };
  name: { type: string; fieldName: "name"; nullable: true; insert: "optional"; update: true };
  days: { type: number[]; fieldName: "days"; nullable: true; insert: "optional"; update: true };
  deletedAt: { type: Date; fieldName: "deletedAt"; nullable: true; insert: "optional"; update: true };
}

export interface AuthorStatOpts {
  smallint: number;
  integer: number;
  nullableInteger?: number | null;
  bigint: bigint;
  decimal: number;
  real: number;
  smallserial: number;
  serial: number;
  bigserial: bigint;
  doublePrecision: number;
  nullableText?: string | null;
  json?: Object | null;
  decimalSamples?: number[] | null;
  bigintSamples?: bigint[] | null;
  name?: string | null;
  days?: number[] | null;
  deletedAt?: Date | null;
}

export interface AuthorStatIdsOpts {
}

export interface AuthorStatFilter {
  id?: ValueFilter<AuthorStatId, never> | null;
  smallint?: ValueFilter<number, never>;
  integer?: ValueFilter<number, never>;
  nullableInteger?: ValueFilter<number, null>;
  bigint?: ValueFilter<bigint, never>;
  decimal?: ValueFilter<number, never>;
  real?: ValueFilter<number, never>;
  smallserial?: ValueFilter<number, never>;
  serial?: ValueFilter<number, never>;
  bigserial?: ValueFilter<bigint, never>;
  doublePrecision?: ValueFilter<number, never>;
  nullableText?: ValueFilter<string, null>;
  json?: ValueFilter<Object, null>;
  createdAt?: ValueFilter<Date, never>;
  updatedAt?: ValueFilter<Date, never>;
  decimalSamples?: ValueFilter<number[], null>;
  bigintSamples?: ValueFilter<bigint[], null>;
  name?: ValueFilter<string, null>;
  days?: ValueFilter<number[], null>;
  deletedAt?: ValueFilter<Date, null>;
}

export interface AuthorStatGraphQLFilter {
  id?: ValueGraphQLFilter<AuthorStatId>;
  smallint?: ValueGraphQLFilter<number>;
  integer?: ValueGraphQLFilter<number>;
  nullableInteger?: ValueGraphQLFilter<number>;
  bigint?: ValueGraphQLFilter<bigint>;
  decimal?: ValueGraphQLFilter<number>;
  real?: ValueGraphQLFilter<number>;
  smallserial?: ValueGraphQLFilter<number>;
  serial?: ValueGraphQLFilter<number>;
  bigserial?: ValueGraphQLFilter<bigint>;
  doublePrecision?: ValueGraphQLFilter<number>;
  nullableText?: ValueGraphQLFilter<string>;
  json?: ValueGraphQLFilter<Object>;
  createdAt?: ValueGraphQLFilter<Date>;
  updatedAt?: ValueGraphQLFilter<Date>;
  decimalSamples?: ValueGraphQLFilter<number[]>;
  bigintSamples?: ValueGraphQLFilter<bigint[]>;
  name?: ValueGraphQLFilter<string>;
  days?: ValueGraphQLFilter<number[]>;
  deletedAt?: ValueGraphQLFilter<Date>;
}

export interface AuthorStatOrder {
  id?: OrderBy;
  smallint?: OrderBy;
  integer?: OrderBy;
  nullableInteger?: OrderBy;
  bigint?: OrderBy;
  decimal?: OrderBy;
  real?: OrderBy;
  smallserial?: OrderBy;
  serial?: OrderBy;
  bigserial?: OrderBy;
  doublePrecision?: OrderBy;
  nullableText?: OrderBy;
  json?: OrderBy;
  createdAt?: OrderBy;
  updatedAt?: OrderBy;
  decimalSamples?: OrderBy;
  bigintSamples?: OrderBy;
  name?: OrderBy;
  days?: OrderBy;
  deletedAt?: OrderBy;
}

export interface AuthorStatFactoryExtras {
}

export interface AuthorStatScopes {
}

export type AuthorStatScope = Scope<AuthorStat, AuthorStatScopes>;

export const authorStatConfig = new ConfigApi<AuthorStat, Context>();

export const authorStatScope = newScopeFn<AuthorStat, AuthorStatScope>("AuthorStat");

authorStatConfig.addRule(newRequiredRule("smallint"));
authorStatConfig.addRule(newRequiredRule("integer"));
authorStatConfig.addRule(newRequiredRule("bigint"));
authorStatConfig.addRule(newRequiredRule("decimal"));
authorStatConfig.addRule(newRequiredRule("real"));
authorStatConfig.addRule(newRequiredRule("smallserial"));
authorStatConfig.addRule(newRequiredRule("serial"));
authorStatConfig.addRule(newRequiredRule("bigserial"));
authorStatConfig.addRule(newRequiredRule("doublePrecision"));
authorStatConfig.addRule(newRequiredRule("createdAt"));
authorStatConfig.addRule(newRequiredRule("updatedAt"));

declare module "joist-core" {
  interface TypeMap {
    AuthorStat: {
      entityType: AuthorStat;
      filterType: AuthorStatFilter;
      gqlFilterType: AuthorStatGraphQLFilter;
      orderType: AuthorStatOrder;
      optsType: AuthorStatOpts;
      fieldsType: AuthorStatFields;
      columnsType: AuthorStatColumns;
      inheritanceType: never;
      supportsEmExecute: true;
      optIdsType: AuthorStatIdsOpts;
      factoryExtrasType: AuthorStatFactoryExtras;
      factoryOptsType: Parameters<typeof newAuthorStat>[1];
    };
  }
}

export abstract class AuthorStatCodegen extends BaseEntity<EntityManager, string, number> implements Entity {
  static readonly tagName = "as";
  static readonly metadata: EntityMetadata<AuthorStat>;

  declare readonly __type: { 0: "AuthorStat" };

  get id(): AuthorStatId {
    return this.idMaybe ?? failNoIdYet("AuthorStat");
  }

  get idMaybe(): AuthorStatId | undefined {
    return this.idTaggedMaybe;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("AuthorStat");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    if ((this.__readFields & 512) !== 0 && this.__taggedId !== undefined) {
      return this.__taggedId;
    }
    const id = this.idDbMaybe;
    return id === undefined ? undefined : (this.__taggedId ??= keyToTaggedId(authorStatMeta, id)!);
  }

  get idDbMaybe(): number | undefined {
    return (this.__readFields & 512) !== 0 ? this.__values.id : getColdField(this, "id", 9);
  }

  get smallint(): number {
    return (this.__readFields & 131072) !== 0 ? this.__values.smallint : getColdField(this, "smallint", 17);
  }

  set smallint(smallint: number) {
    setField(this, 17, smallint);
  }

  get integer(): number {
    return (this.__readFields & 1024) !== 0 ? this.__values.integer : getColdField(this, "integer", 10);
  }

  set integer(integer: number) {
    setField(this, 10, integer);
  }

  get nullableInteger(): number | undefined {
    return (this.__readFields & 8192) !== 0 ? this.__values.nullableInteger : getColdField(this, "nullableInteger", 13);
  }

  set nullableInteger(nullableInteger: number | undefined) {
    setField(this, 13, nullableInteger);
  }

  get bigint(): bigint {
    return (this.__readFields & 1) !== 0 ? this.__values.bigint : getColdField(this, "bigint", 0);
  }

  set bigint(bigint: bigint) {
    setField(this, 0, bigint);
  }

  get decimal(): number {
    return (this.__readFields & 32) !== 0 ? this.__values.decimal : getColdField(this, "decimal", 5);
  }

  set decimal(decimal: number) {
    setField(this, 5, decimal);
  }

  get real(): number {
    return (this.__readFields & 32768) !== 0 ? this.__values.real : getColdField(this, "real", 15);
  }

  set real(real: number) {
    setField(this, 15, real);
  }

  get smallserial(): number {
    return (this.__readFields & 262144) !== 0 ? this.__values.smallserial : getColdField(this, "smallserial", 18);
  }

  set smallserial(smallserial: number) {
    setField(this, 18, smallserial);
  }

  get serial(): number {
    return (this.__readFields & 65536) !== 0 ? this.__values.serial : getColdField(this, "serial", 16);
  }

  set serial(serial: number) {
    setField(this, 16, serial);
  }

  get bigserial(): bigint {
    return (this.__readFields & 4) !== 0 ? this.__values.bigserial : getColdField(this, "bigserial", 2);
  }

  set bigserial(bigserial: bigint) {
    setField(this, 2, bigserial);
  }

  get doublePrecision(): number {
    return (this.__readFields & 256) !== 0 ? this.__values.doublePrecision : getColdField(this, "doublePrecision", 8);
  }

  set doublePrecision(doublePrecision: number) {
    setField(this, 8, doublePrecision);
  }

  get nullableText(): string | undefined {
    return (this.__readFields & 16384) !== 0 ? this.__values.nullableText : getColdField(this, "nullableText", 14);
  }

  set nullableText(nullableText: string | undefined) {
    setField(this, 14, nullableText);
  }

  get json(): Object | undefined {
    return (this.__readFields & 2048) !== 0 ? this.__values.json : getColdField(this, "json", 11);
  }

  set json(json: Object | undefined) {
    setField(this, 11, json);
  }

  get createdAt(): Date {
    return (this.__readFields & 8) !== 0 ? this.__values.createdAt : getColdField(this, "createdAt", 3);
  }

  get updatedAt(): Date {
    return (this.__readFields & 524288) !== 0 ? this.__values.updatedAt : getColdField(this, "updatedAt", 19);
  }

  get decimalSamples(): number[] | undefined {
    return (this.__readFields & 64) !== 0 ? this.__values.decimalSamples : getColdField(this, "decimalSamples", 6);
  }

  set decimalSamples(decimalSamples: number[] | undefined) {
    setField(this, 6, decimalSamples);
  }

  get bigintSamples(): bigint[] | undefined {
    return (this.__readFields & 2) !== 0 ? this.__values.bigintSamples : getColdField(this, "bigintSamples", 1);
  }

  set bigintSamples(bigintSamples: bigint[] | undefined) {
    setField(this, 1, bigintSamples);
  }

  get name(): string | undefined {
    return (this.__readFields & 4096) !== 0 ? this.__values.name : getColdField(this, "name", 12);
  }

  set name(name: string | undefined) {
    setField(this, 12, name);
  }

  get days(): number[] | undefined {
    return (this.__readFields & 16) !== 0 ? this.__values.days : getColdField(this, "days", 4);
  }

  set days(days: number[] | undefined) {
    setField(this, 4, days);
  }

  get deletedAt(): Date | undefined {
    return (this.__readFields & 128) !== 0 ? this.__values.deletedAt : getColdField(this, "deletedAt", 7);
  }

  set deletedAt(deletedAt: Date | undefined) {
    setField(this, 7, deletedAt);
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
  set(opts: Partial<AuthorStatOpts>): void {
    setOpts(this as any as AuthorStat, opts);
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
  setPartial(opts: PartialOrNull<AuthorStatOpts>): void {
    setOpts(this as any as AuthorStat, opts as OptsOf<AuthorStat>, { partial: true });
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
  setDeepPartial(opts: DeepPartialOrNull<AuthorStat>): Promise<void> {
    return updatePartial(this as any as AuthorStat, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<AuthorStat> {
    return newChangesProxy(this) as any;
  }

  get isSoftDeletedEntity(): boolean {
    return this.deletedAt !== undefined;
  }

  softDelete(): void {
    if (this.isSoftDeletedEntity) {
      return;
    }
    this.deletedAt = nowUTC();
  }

  /**
   * Traverse from this entity using a lens, and load the result.
   *
   * @see {@link https://joist-orm.io/advanced/lenses | Lens Traversal} on the Joist docs
   */
  load<U, V>(fn: (lens: Lens<AuthorStat>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as AuthorStat, fn, opts);
  }

  populate<const H extends LoadHint<AuthorStat>>(
    opts: { hint: H & ValidLoadHint<AuthorStat, H>; forceReload?: boolean },
  ): Promise<Loaded<AuthorStat, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<AuthorStat>>(
    hint: H & ValidLoadHint<AuthorStat, H>,
  ): Promise<Loaded<AuthorStat, H>>;
  populate<const H extends LoadHint<AuthorStat>, V>(
    opts: { hint: H & ValidLoadHint<AuthorStat, H>; forceReload?: boolean },
    fn: (as: Loaded<AuthorStat, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<AuthorStat>, V>(
    hint: H & ValidLoadHint<AuthorStat, H>,
    fn: (as: Loaded<AuthorStat, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<AuthorStat>, V>(
    hintOrOpts: any,
    fn?: (as: Loaded<AuthorStat, H>) => V,
  ): Promise<Loaded<AuthorStat, H> | V> {
    return this.em.populate(this as any as AuthorStat, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<AuthorStat>>(hint: H): this is Loaded<AuthorStat, H> {
    return isLoaded(this as any as AuthorStat, hint);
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
  toJSON<const H extends ToJsonHint<AuthorStat>>(
    hint: H & ValidJsonHint<AuthorStat, H>,
  ): Promise<JsonPayload<AuthorStat, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
