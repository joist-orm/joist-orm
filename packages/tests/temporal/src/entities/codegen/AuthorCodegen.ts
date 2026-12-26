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
  Temporal,
  toJSON,
  type ToJsonHint,
  updatePartial,
  type ValidJsonHint,
  type ValidLoadHint,
  type ValueFilter,
  type ValueGraphQLFilter,
} from "joist-orm";
import type { Context } from "src/context";
import { type Author, authorMeta, type Book, type BookId, type Entity, EntityManager, newAuthor } from "../entities";

export type AuthorId = Flavor<string, "Author">;

export interface AuthorFields {
  id: { kind: "primitive"; type: string; unique: true; nullable: never };
  firstName: { kind: "primitive"; type: string; unique: false; nullable: never; derived: false };
  lastName: { kind: "primitive"; type: string; unique: false; nullable: undefined; derived: false };
  birthday: { kind: "primitive"; type: Temporal.PlainDate; unique: false; nullable: never; derived: false };
  childrenBirthdays: { kind: "primitive"; type: Temporal.PlainDate[]; unique: false; nullable: never; derived: false };
  maybeBirthdays: { kind: "primitive"; type: Temporal.PlainDate[]; unique: false; nullable: undefined; derived: false };
  timestamp: { kind: "primitive"; type: Temporal.PlainDateTime; unique: false; nullable: never; derived: false };
  timestamps: { kind: "primitive"; type: Temporal.PlainDateTime[]; unique: false; nullable: never; derived: false };
  maybeTimestamps: {
    kind: "primitive";
    type: Temporal.PlainDateTime[];
    unique: false;
    nullable: undefined;
    derived: false;
  };
  time: { kind: "primitive"; type: Temporal.PlainTime; unique: false; nullable: undefined; derived: false };
  times: { kind: "primitive"; type: Temporal.PlainTime[]; unique: false; nullable: never; derived: false };
  maybeTimes: { kind: "primitive"; type: Temporal.PlainTime[]; unique: false; nullable: undefined; derived: false };
  timeToMicros: { kind: "primitive"; type: Temporal.PlainTime; unique: false; nullable: undefined; derived: false };
  createdAt: { kind: "primitive"; type: Temporal.ZonedDateTime; unique: false; nullable: never; derived: true };
  updatedAt: { kind: "primitive"; type: Temporal.ZonedDateTime; unique: false; nullable: never; derived: true };
  books: { kind: "o2m"; type: Book };
}

export interface AuthorColumns {
  id: { fieldName: "id"; type: IdOf<Author>; entity: Author; nullable: false; insert: "optional"; update: false };
  firstName: { type: string; fieldName: "firstName"; nullable: false; insert: "required"; update: true };
  lastName: { type: string; fieldName: "lastName"; nullable: true; insert: "optional"; update: true };
  birthday: { type: Temporal.PlainDate; fieldName: "birthday"; nullable: false; insert: "required"; update: true };
  childrenBirthdays: {
    type: Temporal.PlainDate[];
    fieldName: "childrenBirthdays";
    nullable: false;
    insert: "optional";
    update: true;
  };
  maybeBirthdays: {
    type: Temporal.PlainDate[];
    fieldName: "maybeBirthdays";
    nullable: true;
    insert: "optional";
    update: true;
  };
  timestamp: {
    type: Temporal.PlainDateTime;
    fieldName: "timestamp";
    nullable: false;
    insert: "optional";
    update: true;
  };
  timestamps: {
    type: Temporal.PlainDateTime[];
    fieldName: "timestamps";
    nullable: false;
    insert: "optional";
    update: true;
  };
  maybeTimestamps: {
    type: Temporal.PlainDateTime[];
    fieldName: "maybeTimestamps";
    nullable: true;
    insert: "optional";
    update: true;
  };
  time: { type: Temporal.PlainTime; fieldName: "time"; nullable: true; insert: "optional"; update: true };
  times: { type: Temporal.PlainTime[]; fieldName: "times"; nullable: false; insert: "optional"; update: true };
  maybeTimes: { type: Temporal.PlainTime[]; fieldName: "maybeTimes"; nullable: true; insert: "optional"; update: true };
  timeToMicros: {
    type: Temporal.PlainTime;
    fieldName: "timeToMicros";
    nullable: true;
    insert: "optional";
    update: true;
  };
  createdAt: {
    type: Temporal.ZonedDateTime;
    fieldName: "createdAt";
    nullable: false;
    insert: "optional";
    update: true;
  };
  updatedAt: {
    type: Temporal.ZonedDateTime;
    fieldName: "updatedAt";
    nullable: false;
    insert: "optional";
    update: true;
  };
}

export interface AuthorOpts {
  firstName: string;
  lastName?: string | null;
  birthday: Temporal.PlainDate;
  childrenBirthdays: Temporal.PlainDate[];
  maybeBirthdays?: Temporal.PlainDate[] | null;
  timestamp: Temporal.PlainDateTime;
  timestamps: Temporal.PlainDateTime[];
  maybeTimestamps?: Temporal.PlainDateTime[] | null;
  time?: Temporal.PlainTime | null;
  times: Temporal.PlainTime[];
  maybeTimes?: Temporal.PlainTime[] | null;
  timeToMicros?: Temporal.PlainTime | null;
  books?: Book[];
}

export interface AuthorIdsOpts {
  bookIds?: BookId[] | null;
}

export interface AuthorFilter {
  id?: ValueFilter<AuthorId, never> | null;
  firstName?: ValueFilter<string, never>;
  lastName?: ValueFilter<string, null>;
  birthday?: ValueFilter<Temporal.PlainDate, never>;
  childrenBirthdays?: ValueFilter<Temporal.PlainDate[], never>;
  maybeBirthdays?: ValueFilter<Temporal.PlainDate[], null>;
  timestamp?: ValueFilter<Temporal.PlainDateTime, never>;
  timestamps?: ValueFilter<Temporal.PlainDateTime[], never>;
  maybeTimestamps?: ValueFilter<Temporal.PlainDateTime[], null>;
  time?: ValueFilter<Temporal.PlainTime, null>;
  times?: ValueFilter<Temporal.PlainTime[], never>;
  maybeTimes?: ValueFilter<Temporal.PlainTime[], null>;
  timeToMicros?: ValueFilter<Temporal.PlainTime, null>;
  createdAt?: ValueFilter<Temporal.ZonedDateTime, never>;
  updatedAt?: ValueFilter<Temporal.ZonedDateTime, never>;
  books?: EntityFilter<Book, BookId, FilterOf<Book>, null | undefined>;
}

export interface AuthorGraphQLFilter {
  id?: ValueGraphQLFilter<AuthorId>;
  firstName?: ValueGraphQLFilter<string>;
  lastName?: ValueGraphQLFilter<string>;
  birthday?: ValueGraphQLFilter<Temporal.PlainDate>;
  childrenBirthdays?: ValueGraphQLFilter<Temporal.PlainDate[]>;
  maybeBirthdays?: ValueGraphQLFilter<Temporal.PlainDate[]>;
  timestamp?: ValueGraphQLFilter<Temporal.PlainDateTime>;
  timestamps?: ValueGraphQLFilter<Temporal.PlainDateTime[]>;
  maybeTimestamps?: ValueGraphQLFilter<Temporal.PlainDateTime[]>;
  time?: ValueGraphQLFilter<Temporal.PlainTime>;
  times?: ValueGraphQLFilter<Temporal.PlainTime[]>;
  maybeTimes?: ValueGraphQLFilter<Temporal.PlainTime[]>;
  timeToMicros?: ValueGraphQLFilter<Temporal.PlainTime>;
  createdAt?: ValueGraphQLFilter<Temporal.ZonedDateTime>;
  updatedAt?: ValueGraphQLFilter<Temporal.ZonedDateTime>;
  books?: EntityGraphQLFilter<Book, BookId, GraphQLFilterOf<Book>, null | undefined>;
}

export interface AuthorOrder {
  id?: OrderBy;
  firstName?: OrderBy;
  lastName?: OrderBy;
  birthday?: OrderBy;
  childrenBirthdays?: OrderBy;
  maybeBirthdays?: OrderBy;
  timestamp?: OrderBy;
  timestamps?: OrderBy;
  maybeTimestamps?: OrderBy;
  time?: OrderBy;
  times?: OrderBy;
  maybeTimes?: OrderBy;
  timeToMicros?: OrderBy;
  createdAt?: OrderBy;
  updatedAt?: OrderBy;
}

export interface AuthorFactoryExtras {
}

export interface AuthorScopes {
}

export type AuthorScope = Scope<Author, AuthorScopes>;

export const authorConfig = new ConfigApi<Author, Context>();

export const authorScope = newScopeFn<Author, AuthorScope>("Author");

authorConfig.addRule(newRequiredRule("firstName"));
authorConfig.addRule(newRequiredRule("birthday"));
authorConfig.addRule(newRequiredRule("childrenBirthdays"));
authorConfig.addRule(newRequiredRule("timestamp"));
authorConfig.addRule(newRequiredRule("timestamps"));
authorConfig.addRule(newRequiredRule("times"));
authorConfig.addRule(newRequiredRule("createdAt"));
authorConfig.addRule(newRequiredRule("updatedAt"));

declare module "joist-core" {
  interface TypeMap {
    Author: {
      entityType: Author;
      filterType: AuthorFilter;
      gqlFilterType: AuthorGraphQLFilter;
      orderType: AuthorOrder;
      optsType: AuthorOpts;
      fieldsType: AuthorFields;
      columnsType: AuthorColumns;
      inheritanceType: never;
      supportsEmExecute: true;
      optIdsType: AuthorIdsOpts;
      factoryExtrasType: AuthorFactoryExtras;
      factoryOptsType: Parameters<typeof newAuthor>[1];
    };
  }
}

export abstract class AuthorCodegen extends BaseEntity<EntityManager, string, number> implements Entity {
  static readonly tagName = "a";
  static readonly metadata: EntityMetadata<Author>;

  declare readonly __type: { 0: "Author" };

  readonly books: Collection<Author, Book> = hasMany();

  get id(): AuthorId {
    return this.idMaybe ?? failNoIdYet("Author");
  }

  get idMaybe(): AuthorId | undefined {
    return this.idTaggedMaybe;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("Author");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    if ((this.__readFields & 16) !== 0 && this.__taggedId !== undefined) {
      return this.__taggedId;
    }
    const id = this.idDbMaybe;
    return id === undefined ? undefined : (this.__taggedId ??= keyToTaggedId(authorMeta, id)!);
  }

  get idDbMaybe(): number | undefined {
    return (this.__readFields & 16) !== 0 ? this.__values.id : getColdField(this, "id", 4);
  }

  get firstName(): string {
    return (this.__readFields & 8) !== 0 ? this.__values.firstName : getColdField(this, "firstName", 3);
  }

  set firstName(firstName: string) {
    setField(this, 3, firstName);
  }

  get lastName(): string | undefined {
    return (this.__readFields & 32) !== 0 ? this.__values.lastName : getColdField(this, "lastName", 5);
  }

  set lastName(lastName: string | undefined) {
    setField(this, 5, lastName);
  }

  get birthday(): Temporal.PlainDate {
    return (this.__readFields & 1) !== 0 ? this.__values.birthday : getColdField(this, "birthday", 0);
  }

  set birthday(birthday: Temporal.PlainDate) {
    setField(this, 0, birthday);
  }

  get childrenBirthdays(): Temporal.PlainDate[] {
    return (this.__readFields & 2) !== 0 ? this.__values.childrenBirthdays : getColdField(this, "childrenBirthdays", 1);
  }

  set childrenBirthdays(childrenBirthdays: Temporal.PlainDate[]) {
    setField(this, 1, childrenBirthdays);
  }

  get maybeBirthdays(): Temporal.PlainDate[] | undefined {
    return (this.__readFields & 64) !== 0 ? this.__values.maybeBirthdays : getColdField(this, "maybeBirthdays", 6);
  }

  set maybeBirthdays(maybeBirthdays: Temporal.PlainDate[] | undefined) {
    setField(this, 6, maybeBirthdays);
  }

  get timestamp(): Temporal.PlainDateTime {
    return (this.__readFields & 4096) !== 0 ? this.__values.timestamp : getColdField(this, "timestamp", 12);
  }

  set timestamp(timestamp: Temporal.PlainDateTime) {
    setField(this, 12, timestamp);
  }

  get timestamps(): Temporal.PlainDateTime[] {
    return (this.__readFields & 8192) !== 0 ? this.__values.timestamps : getColdField(this, "timestamps", 13);
  }

  set timestamps(timestamps: Temporal.PlainDateTime[]) {
    setField(this, 13, timestamps);
  }

  get maybeTimestamps(): Temporal.PlainDateTime[] | undefined {
    return (this.__readFields & 256) !== 0 ? this.__values.maybeTimestamps : getColdField(this, "maybeTimestamps", 8);
  }

  set maybeTimestamps(maybeTimestamps: Temporal.PlainDateTime[] | undefined) {
    setField(this, 8, maybeTimestamps);
  }

  get time(): Temporal.PlainTime | undefined {
    return (this.__readFields & 512) !== 0 ? this.__values.time : getColdField(this, "time", 9);
  }

  set time(time: Temporal.PlainTime | undefined) {
    setField(this, 9, time);
  }

  get times(): Temporal.PlainTime[] {
    return (this.__readFields & 2048) !== 0 ? this.__values.times : getColdField(this, "times", 11);
  }

  set times(times: Temporal.PlainTime[]) {
    setField(this, 11, times);
  }

  get maybeTimes(): Temporal.PlainTime[] | undefined {
    return (this.__readFields & 128) !== 0 ? this.__values.maybeTimes : getColdField(this, "maybeTimes", 7);
  }

  set maybeTimes(maybeTimes: Temporal.PlainTime[] | undefined) {
    setField(this, 7, maybeTimes);
  }

  get timeToMicros(): Temporal.PlainTime | undefined {
    return (this.__readFields & 1024) !== 0 ? this.__values.timeToMicros : getColdField(this, "timeToMicros", 10);
  }

  set timeToMicros(timeToMicros: Temporal.PlainTime | undefined) {
    setField(this, 10, timeToMicros);
  }

  get createdAt(): Temporal.ZonedDateTime {
    return (this.__readFields & 4) !== 0 ? this.__values.createdAt : getColdField(this, "createdAt", 2);
  }

  get updatedAt(): Temporal.ZonedDateTime {
    return (this.__readFields & 16384) !== 0 ? this.__values.updatedAt : getColdField(this, "updatedAt", 14);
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
  set(opts: Partial<AuthorOpts>): void {
    setOpts(this as any as Author, opts);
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
  setPartial(opts: PartialOrNull<AuthorOpts>): void {
    setOpts(this as any as Author, opts as OptsOf<Author>, { partial: true });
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
  setDeepPartial(opts: DeepPartialOrNull<Author>): Promise<void> {
    return updatePartial(this as any as Author, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<Author> {
    return newChangesProxy(this) as any;
  }

  /**
   * Traverse from this entity using a lens, and load the result.
   *
   * @see {@link https://joist-orm.io/advanced/lenses | Lens Traversal} on the Joist docs
   */
  load<U, V>(fn: (lens: Lens<Author>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as Author, fn, opts);
  }

  populate<const H extends LoadHint<Author>>(
    opts: { hint: H & ValidLoadHint<Author, H>; forceReload?: boolean },
  ): Promise<Loaded<Author, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<Author>>(hint: H & ValidLoadHint<Author, H>): Promise<Loaded<Author, H>>;
  populate<const H extends LoadHint<Author>, V>(
    opts: { hint: H & ValidLoadHint<Author, H>; forceReload?: boolean },
    fn: (a: Loaded<Author, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<Author>, V>(
    hint: H & ValidLoadHint<Author, H>,
    fn: (a: Loaded<Author, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<Author>, V>(
    hintOrOpts: any,
    fn?: (a: Loaded<Author, H>) => V,
  ): Promise<Loaded<Author, H> | V> {
    return this.em.populate(this as any as Author, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<Author>>(hint: H): this is Loaded<Author, H> {
    return isLoaded(this as any as Author, hint);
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
  toJSON<const H extends ToJsonHint<Author>>(hint: H & ValidJsonHint<Author, H>): Promise<JsonPayload<Author, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
