import {
  type Changes,
  type Collection,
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
  type AdminUser,
  adminUserMeta,
  type Author,
  type Comment,
  type Entity,
  newAdminUser,
  User,
  type UserFactoryExtras,
  type UserFields,
  type UserFilter,
  type UserGraphQLFilter,
  type UserIdsOpts,
  type UserOpts,
  type UserOrder,
} from "../entities";

export type AdminUserId = Flavor<string, "User">;

export interface AdminUserFields extends Omit<UserFields, "id"> {
  id: { kind: "primitive"; type: string; unique: true; nullable: never };
  role: { kind: "primitive"; type: string; unique: false; nullable: never; derived: false };
}

export interface AdminUserColumns {
  id: { fieldName: "id"; type: IdOf<AdminUser>; entity: AdminUser; nullable: false; insert: "optional"; update: false };
  role: { type: string; fieldName: "role"; nullable: false; insert: "required"; update: true };
}

export interface AdminUserOpts extends UserOpts {
  role: string;
}

export interface AdminUserIdsOpts extends UserIdsOpts {
}

export interface AdminUserFilter extends UserFilter {
  role?: ValueFilter<string, never>;
}

export interface AdminUserGraphQLFilter extends UserGraphQLFilter {
  role?: ValueGraphQLFilter<string>;
}

export interface AdminUserOrder extends UserOrder {
  role?: OrderBy;
}

export interface AdminUserFactoryExtras extends UserFactoryExtras {
}

export interface AdminUserScopes {
}

export type AdminUserScope = Scope<AdminUser, AdminUserScopes>;

export const adminUserConfig = new ConfigApi<AdminUser, Context>();

export const adminUserScope = newScopeFn<AdminUser, AdminUserScope>("AdminUser");

adminUserConfig.addRule(newRequiredRule("role"));

declare module "joist-core" {
  interface TypeMap {
    AdminUser: {
      entityType: AdminUser;
      filterType: AdminUserFilter;
      gqlFilterType: AdminUserGraphQLFilter;
      orderType: AdminUserOrder;
      optsType: AdminUserOpts;
      fieldsType: AdminUserFields;
      columnsType: AdminUserColumns;
      inheritanceType: "cti";
      supportsEmExecute: false;
      optIdsType: AdminUserIdsOpts;
      factoryExtrasType: AdminUserFactoryExtras;
      factoryOptsType: Parameters<typeof newAdminUser>[1];
    };
  }
}

export abstract class AdminUserCodegen extends User implements Entity {
  static readonly tagName = "u";
  static readonly metadata: EntityMetadata<AdminUser>;

  declare readonly __type: { 0: "User"; 1: "AdminUser" };

  declare readonly createdComments: Collection<AdminUser, Comment>;
  declare readonly directs: Collection<AdminUser, User>;
  declare readonly authorManyToOne: ManyToOneReference<AdminUser, Author, undefined>;
  declare readonly manager: ManyToOneReference<AdminUser, User, undefined>;
  declare readonly likedComments: Collection<AdminUser, Comment>;
  declare readonly relatedFromUsers: Collection<AdminUser, User>;
  declare readonly relatedToUsers: Collection<AdminUser, User>;
  declare readonly parents: Collection<AdminUser, User>;
  declare readonly children: Collection<AdminUser, User>;
  declare readonly koreanFromUsers: Collection<AdminUser, User>;
  declare readonly koreanToUsers: Collection<AdminUser, User>;

  get id(): AdminUserId {
    return this.idMaybe ?? failNoIdYet("AdminUser");
  }

  get idMaybe(): AdminUserId | undefined {
    return this.idTaggedMaybe;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("AdminUser");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    if ((this.__readFields & 32) !== 0 && this.__taggedId !== undefined) {
      return this.__taggedId;
    }
    const id = this.idDbMaybe;
    return id === undefined ? undefined : (this.__taggedId ??= keyToTaggedId(adminUserMeta, id)!);
  }

  get idDbMaybe(): number | undefined {
    return (this.__readFields & 32) !== 0 ? this.__values.id : getColdField(this, "id", 5);
  }

  get role(): string {
    return (this.__readFields & 4096) !== 0 ? this.__values.role : getColdField(this, "role", 12);
  }

  set role(role: string) {
    setField(this, 12, role);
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
  set(opts: Partial<AdminUserOpts>): void {
    setOpts(this as any as AdminUser, opts);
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
  setPartial(opts: PartialOrNull<AdminUserOpts>): void {
    setOpts(this as any as AdminUser, opts as OptsOf<AdminUser>, { partial: true });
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
  setDeepPartial(opts: DeepPartialOrNull<AdminUser>): Promise<void> {
    return updatePartial(this as any as AdminUser, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<AdminUser> {
    return newChangesProxy(this) as any;
  }

  /**
   * Traverse from this entity using a lens, and load the result.
   *
   * @see {@link https://joist-orm.io/advanced/lenses | Lens Traversal} on the Joist docs
   */
  load<U, V>(fn: (lens: Lens<AdminUser>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as AdminUser, fn, opts);
  }

  populate<const H extends LoadHint<AdminUser>>(
    opts: { hint: H & ValidLoadHint<AdminUser, H>; forceReload?: boolean },
  ): Promise<Loaded<AdminUser, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<AdminUser>>(hint: H & ValidLoadHint<AdminUser, H>): Promise<Loaded<AdminUser, H>>;
  populate<const H extends LoadHint<AdminUser>, V>(
    opts: { hint: H & ValidLoadHint<AdminUser, H>; forceReload?: boolean },
    fn: (u: Loaded<AdminUser, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<AdminUser>, V>(
    hint: H & ValidLoadHint<AdminUser, H>,
    fn: (u: Loaded<AdminUser, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<AdminUser>, V>(
    hintOrOpts: any,
    fn?: (u: Loaded<AdminUser, H>) => V,
  ): Promise<Loaded<AdminUser, H> | V> {
    return this.em.populate(this as any as AdminUser, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<AdminUser>>(hint: H): this is Loaded<AdminUser | User, H> {
    return isLoaded(this as any as AdminUser, hint);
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
  toJSON<const H extends ToJsonHint<AdminUser>>(
    hint: H & ValidJsonHint<AdminUser, H>,
  ): Promise<JsonPayload<AdminUser, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
