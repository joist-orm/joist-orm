import DataLoader, { type BatchLoadFn, type Options } from "dataloader";
import { getDbId, getInstanceData } from "src/BaseEntity.ts";
import { BatchLoader } from "src/batchloaders/BatchLoader.ts";
import { type enumCollectionLoadOperation } from "src/batchloaders/enumCollectionBatchLoader.ts";
import { loadBatchLoader, type loadOperation } from "src/batchloaders/loadBatchLoader.ts";
import { type manyToManyLoadOperation } from "src/batchloaders/manyToManyBatchLoader.ts";
import { type oneToManyLoadOperation } from "src/batchloaders/oneToManyBatchLoader.ts";
import { type oneToOneLoadOperation } from "src/batchloaders/oneToOneBatchLoader.ts";
import { populateBatchLoader, type populateOperation } from "src/batchloaders/populateBatchLoader.ts";
import { type recursiveChildrenOperation } from "src/batchloaders/recursiveChildrenBatchLoader.ts";
import { type recursiveM2mOperation } from "src/batchloaders/recursiveM2mBatchLoader.ts";
import { type recursiveParentsOperation } from "src/batchloaders/recursiveParentsBatchLoader.ts";
import { CacheManager } from "src/CacheManager.ts";
import { assertClientId, clientIdTag, isClientId } from "src/clientIds.ts";
import { type ReactiveRule, constraintNameToValidationError } from "src/config.ts";
import { getMetadataForType } from "src/configure.ts";
import { findByUniqueDataLoader, type findByUniqueOperation } from "src/dataloaders/findByUniqueDataLoader.ts";
import {
  findCountDataLoader,
  type findCountOperation,
  mergeCountOptions,
} from "src/dataloaders/findCountDataLoader.ts";
import { findDataLoader, type findOperation } from "src/dataloaders/findDataLoader.ts";
import { findIdsDataLoader, type findIdsOperation } from "src/dataloaders/findIdsDataLoader.ts";
import { entityMatches, findOrCreateDataLoader } from "src/dataloaders/findOrCreateDataLoader.ts";
import { findPaginatedDataLoader } from "src/dataloaders/findPaginatedDataLoader.ts";
import { type lensOperation } from "src/dataloaders/lensDataLoader.ts";
import type { manyToManyFindOperation } from "src/dataloaders/manyToManyFindDataLoader.ts";
import type { oneToManyFindOperation } from "src/dataloaders/oneToManyFindDataLoader.ts";
import type { PreparedFind } from "src/dataloaders/prepareFind.ts";
import { setAsyncDefaults, setSyncDefaults } from "src/defaults.ts";
import { type Driver } from "src/drivers/index.ts";
// We alias `Entity => EntityW` to denote "Entity wide" i.e. the non-narrowed Entity
import { type Entity, type Entity as EntityW, type IdType, isEntity } from "src/Entity.ts";
import { getField, resetReadFields, setField } from "src/fields.ts";
import { FlushLock } from "src/flush/FlushLock.ts";
import { JoinRows, type ManyToManyLike } from "src/flush/JoinRows.ts";
import type { PendingChange } from "src/flush/PendingChanges.ts";
import { checkReadDrift, versionKey } from "src/flush/ReadDrift.ts";
import { type JoinRowTodo, Todo, combineJoinRows, createTodos, getTodo } from "src/flush/Todo.ts";
import { IdentityMap } from "src/IdentityMap.ts";
import {
  CustomCollection,
  CustomReference,
  type DbId,
  type DeepPartialOrNull,
  type EntityHook,
  type EntityMetadata,
  type EnumField,
  type ExpressionFilter,
  type Field,
  type FieldColumn,
  FieldLogger,
  type FieldLoggerWatch,
  type FindFilter,
  type FindJoinOptions,
  type FindPaginationOptions,
  type FindParseOptions,
  type FindSettings,
  type GraphQLFilterOf,
  type GraphQLFilterWithAlias,
  type InstanceData,
  type Lens,
  type ManyToOneField,
  NoIdError,
  OneToManyCollection,
  type ParsedFindQuery,
  type PartialOrNull,
  type Plugin,
  type PolymorphicField,
  PolymorphicReferenceImpl,
  ReactionLogger,
  type ReactiveHint,
  type Reference,
  type TimestampSerde,
  type UniqueFilter,
  type ValidationError,
  ValidationErrors,
  type ValidationRule,
  type ValidationRuleResult,
  asConcreteCstr,
  assertLoaded,
  deepNormalizeHint,
  getBaseAndSelfMetas,
  getBaseMeta,
  getBaseSelfAndSubMetas,
  getConstructorFromTaggedId,
  getMetadata,
  getRelationEntries,
  getRelations,
  hasLegacyIds,
  isLoadedReference,
  isTaggedId,
  loadLens,
  mergeFindOptions,
  normalizeTaggedId,
  optimizeCollectionJoins,
  sameEntityOrDbId,
  setOpts,
  splitFindOptions,
  tagId,
  toDbId,
} from "src/index.ts";
import { IndexManager } from "src/IndexManager.ts";
import { isDeleted, stateOf } from "src/InstanceData.ts";
import {
  type LoadHint,
  type Loaded,
  type NestedLoadHint,
  type New,
  type RelationsIn,
  type ValidLoadHint,
  isLoadedForPopulate,
} from "src/loading/loadHints.ts";
import { type WriteFn } from "src/logging/FactoryLogger.ts";
import { noopFieldLogger } from "src/logging/FieldLogger.ts";
import { type ReactionWalk } from "src/logging/ReactionLogger.ts";
import type { EntityMetrics } from "src/metrics/EntityMetrics.ts";
import { newEntity } from "src/newEntity.ts";
import { resetFactoryCreated } from "src/newTestInstance.ts";
import { PluginManager } from "src/PluginManager.ts";
import { type PreloadPlugin } from "src/plugins/PreloadPlugin.ts";
import { isSelectAllFilter } from "src/queries/find/scopes.ts";
import { AliasAssigner } from "src/queries/sql/AliasAssigner.ts";
import {
  type CheckMutation,
  type ExecuteResult,
  type MutationInput,
  type MutationRow,
  decodeStatementResult,
  isMutation,
  parseStatement,
} from "src/queries/sql/execute.ts";
import { type ExprLike, asNode } from "src/queries/sql/Expr.ts";
import {
  type CheckSetQuery,
  Ctx,
  type EntityQuery,
  type QueryArg,
  type QueryJoinInput,
  type QueryRow,
  type QuerySelect,
  type QuerySource,
  type QueryTable,
  type ResolvedJoins,
  type SetOperand,
  type SetQuery,
  type SetQueryRow,
  parseRootQuery,
} from "src/queries/sql/query.ts";
import { type SqlFragment, renderQuery, renderSql, renderStatement } from "src/queries/sql/renderSql.ts";
import { ReactionsManager } from "src/reactivity/ReactionsManager.ts";
import { followReverseHint } from "src/reactivity/reactiveHints.ts";
import { type AbstractRelationImpl } from "src/relations/AbstractRelationImpl.ts";
import { AsyncPropertyImpl } from "src/relations/AsyncProperty.ts";
import { type Collection } from "src/relations/Collection.ts";
import { AsyncMethodPopulateSecret } from "src/relations/hasAsyncMethod.ts";
import { ManyToOneReferenceImpl, OneToOneReferenceImpl, ReactiveReferenceImpl } from "src/relations/index.ts";
import { type LazyFieldImpl, type lazyColumnLoadOperation } from "src/relations/LazyField.ts";
import { isReadOnlyCollection } from "src/relations/ReadOnlyCollection.ts";
import { RecursiveCycleError } from "src/relations/RecursiveCollection.ts";
import { isDbIdReference } from "src/relations/Reference.ts";
import { PojoRowData, type RowData } from "src/RowData.ts";
import { type SimpleRule, TransitionGuardErrors } from "src/rules.ts";
import { isInTrustedContext, runInTrustedContext } from "src/trusted.ts";
import { type OptsOf, type OrderOf, type TypeMap } from "src/typeMap.ts";
import { upsert } from "src/upsert.ts";
import {
  type MaybePromise,
  assertNever,
  fail,
  failIfAnyRejected,
  getOrSet,
  groupBy,
  hasAnyKey,
  maybeAdd,
  maybeRemove,
  partition,
  toArray,
} from "src/utils.ts";

// polyfill
(Symbol as any).asyncDispose ??= Symbol("Symbol.asyncDispose");

/**
 * The constructor for concrete entity types.
 *
 * Abstract entity types, like a base `Publisher` class that is marked `abstract`, cannot
 * implement this and instead only have the `AbsEntityConstructor` type.
 */
export interface EntityConstructor<T> {
  /** The pseudo-public constructor for entities; only the `EntityManager` should actually instantiate entities. */
  new (em: EntityManager<any, any, any>): T;

  // Use any for now to pass the `.includes` test in `EntityConstructor.test.ts`. We could
  // probably do some sort of `tagOf(T)` look up, similar to filter types, which would return
  // either the string literal for a real `T`, or `any` if using `EntityConstructor<any>`.
  tagName: any;
  metadata: EntityMetadata;
  /** Returns the private `InstanceData` for the given entity. */
  // This isn't really necessary but prevents type errors with unions like `Author | Book`
  getInstanceData(entity: Entity): InstanceData;
}

/** Options for the auto-batchable `em.find` queries. */
export interface FindFilterOptions<T extends Entity>
  extends FindParseOptions<T>, FindJoinOptions, FindPaginationOptions {}

export interface FindGqlFilterOptions<T extends Entity> extends Omit<FindFilterOptions<T>, "limit" | "offset"> {
  limit?: number | null | undefined;
  offset?: number | null | undefined;
}

/** Options for the `findCount`. */
export interface FindCountFilterOptions<T extends Entity>
  extends Omit<FindParseOptions<T>, "orderBy">, FindJoinOptions {}

/**
 * Constructors for either concrete or abstract entity types.
 *
 * I.e. this is more like "MaybeAbstractEntityConstructor".
 */
export type MaybeAbstractEntityConstructor<T> = abstract new (em: EntityManager<any, any, any>, opts: any) => T;

/** Pulls the entity's id type out of a given entity type T. */
export type IdOf<T> = T extends { id: infer I } ? I : never;

export type TaggedId = string;

/** Creation options for any registered entity type, since deep clones can include more than the root type. */
export type CloneOverrides = Partial<TypeMap[keyof TypeMap]["optsType"]>;

/** Skips entities using either a shared predicate or predicates for specific entity types. */
export type CloneSkipIf<E extends EntityW = EntityW> =
  | ((original: E) => boolean)
  | { [K in keyof TypeMap]?: (original: TypeMap[K]["entityType"]) => boolean };

/** Supplies creation options using either a shared callback or callbacks with type-specific options. */
export type CloneOverridesCallback<E extends EntityW = EntityW> =
  | ((original: E) => CloneOverrides)
  | { [K in keyof TypeMap]?: (original: TypeMap[K]["entityType"]) => Partial<TypeMap[K]["optsType"]> };

/** Customizes clones using either a shared callback or callbacks for specific entity types. */
export type ClonePostClone<E extends EntityW = EntityW> =
  | ((original: E, clone: E) => void)
  | { [K in keyof TypeMap]?: (original: TypeMap[K]["entityType"], clone: TypeMap[K]["entityType"]) => void };

export function isId(value: any): value is IdOf<unknown> {
  return value && typeof value === "string";
}

/**
 * The transaction hooks whose functions we call with the driver's connection, and then await.
 *
 * `afterBeginSql` isn't in this list, because its functions don't get a connection. They return SQL, and the driver sends
 * it together with `BEGIN`.
 */
export type EntityManagerHook = "beforeBegin" | "afterBeginAsync" | "beforeCommit" | "afterCommit";

/** Options for EntityManager transaction hooks. */
export interface EntityManagerHookOptions {
  /**
   * Runs the transaction lifecycle even on write-less flushes. Defaults to false.
   *
   * The transaction still starts after pre-transaction reactivity and validation, or reuses an
   * existing transaction. Like the hooks, this option persists across flushes and forks.
   */
  forceTransaction?: boolean;
}

type HookFn<TX> = (em: EntityManager, txn: TX) => MaybePromise<any>;

/** Returns the SQL statements to run when a transaction begins, i.e. ``[sql`select set_config(...)`]``. */
type AfterBeginSqlFn = (em: EntityManager) => ExprLike<unknown>[];

/** The functions that are registered for each hook, including `afterBeginSql` (see `EntityManagerHook`). */
type Hooks = Record<EntityManagerHook, HookFn<any>[]> & { afterBeginSql: AfterBeginSqlFn[] };

export type LoaderCache = Record<string, DataLoader<any, any>>;

export interface TimestampFields {
  updatedAt: string | undefined;
  createdAt: string | undefined;
  deletedAt: string | undefined;
}

export type EntityManagerOpts<TX = unknown> = (
  | { driver: Driver<TX>; em?: undefined }
  | { driver?: undefined; em: EntityManager<any, any, any> }
) & { preloadPlugin?: PreloadPlugin };

export interface FlushOptions {
  /** Skip all validations, including reactive validations, when flushing */
  skipValidation?: boolean;
  /**
   * Experimental preparation without committing changes.
   *
   * - "validate": Run defaults, hooks, ordinary reactions, and pre-write validation, then stop before
   *   writing SQL. Keep changes pending so callers can correct validation errors and retry on the same EM.
   *   RQF loops, commit rules, and database constraints are not checked by this pass.
   * - true: Also executes SQL, RQF loops, commit rules, and then rolls back. Currently entities & join rows
   *   are still marked as written, so the EM cannot be used again for a real/non-dry-run flush, so you should
   *   only use this with a disposable EM.
   *
   * Only "validate" leaves existing timestamps unchanged. Full preview advances them inside its transaction.
   * Both skip entity/transaction beforeCommit and afterCommit callbacks. Neither supports an enclosing
   * transaction. Hooks may still perform reads or external I/O.
   * Omit or pass false for an ordinary flush.
   */
  dryRun?: boolean | "validate";
  /**
   * Pass false to skip the `BEGIN` and `COMMIT`. Omit or pass true to use a transaction.
   *
   * This is mainly for benchmarks. With `transaction: false`:
   *
   * - With `pg`, if a statement fails, the others can stay saved, because Postgres commits each statement separately.
   *   PostgreJS sends the writes as one unit, so Postgres saves all of them or none.
   * - With `pg`, Postgres checks foreign keys after each statement, instead of at the `COMMIT`. Create parents before
   *   their children, because we insert entity types in the order they were created. New entities that reference each
   *   other always fail.
   * - Transaction hooks, i.e. `em.beforeCommit`, don't run, even with `forceTransaction: true`.
   *
   * Inside an existing transaction, i.e. `EntityManager.transaction`, this has no effect.
   */
  transaction?: boolean;
}

/**
 * Describes the EntityManager read/write mode.
 *
 * - `read-only` -- any entity mutations or `em.flush` calls will fail fast
 * - `in-memory-writes` -- allows entity mutations and `em.flush` w/o a `COMMIT`
 * - `writes` -- allows entity mutations and `em.flush` will `COMMIT` writes
 */
export type EntityManagerMode = "read-only" | "in-memory-writes" | "writes";

export type FindOperation =
  | typeof findOperation
  | typeof findByUniqueOperation
  | typeof findCountOperation
  | typeof findIdsOperation
  | typeof lensOperation
  | typeof loadOperation
  | typeof manyToManyLoadOperation
  | typeof manyToManyFindOperation
  | typeof enumCollectionLoadOperation
  | typeof oneToManyLoadOperation
  | typeof oneToManyFindOperation
  | typeof oneToOneLoadOperation
  | typeof populateOperation
  | typeof recursiveChildrenOperation
  | typeof recursiveM2mOperation
  | typeof recursiveParentsOperation
  | typeof lazyColumnLoadOperation;

/**
 * The EntityManager is the primary way nearly all code, i.e. anything that finds/creates/updates/deletes entities,
 * will interact with the database.
 *
 * It acts both an Identity Cache (preventing loading the same row twice into memory as separate entities, and then
 * having drift between the two instances) and as a Unit of Work (tracking all changes to entities and then batch
 * flushing only the entities that have changed).
 *
 * Note that the type parameters (C, I, and Entity) will be filled in by codegen with the values specific to your
 * application, so you can import your app-specific EntityManager like:
 *
 * ```ts
 * import { EntityManager } from "src/entities";
 * ```
 *
 * @param C The type of your application-specific app-wide/request-wide Context object that will be passed to hooks
 * @typeParam C - the application-specific context (typically the request-level context)
 * @typeParam Entity - the application's based entity type (i.e. with number ids or string ids)
 * @typeParamTX - the application's Transaction type, i.e. `Knex`
 */
export class EntityManager<C = unknown, Entity extends EntityW = EntityW, TX extends unknown = unknown> {
  public readonly ctx: C;
  public driver: Driver<TX>;
  /** When we're flushing, the connection/transaction. */
  public txn: TX | undefined;
  public entityLimit: number = defaultEntityLimit;
  // Incrementally track dirty entities so we don't have to scan `#identityMap.entities` during flush
  readonly #maybePendingFlushEntities: Set<Entity> = new Set();
  // Owns all registered entities: registration-order list, per-root-type ID maps and lists, plus client IDs (`a#1`).
  readonly #identityMap = new IdentityMap<Entity>();
  // Provides field-based indexing for entity types with >1000 entities to optimize findWithNewOrChanged
  readonly #indexManager = new IndexManager();
  #isValidating: boolean = false;
  /** The error that failed a previous `em.flush`, after which this EntityManager can't flush again. */
  #flushError: unknown = undefined;
  // A later ordinary flush on this EM must honor hooks completed during validate-only flushes.
  #hasRunPreWriteValidation = false;
  // Set while regular (pre-flush) validation rules run, so `em.find*` can fail fast (see #assertFindAllowed)
  #findRestricted: boolean = false;
  readonly #pendingPercolate = new PendingPercolateMap();
  // The outer key is a field name and the inner key is the owning entity, i.e. `books` -> `a1` -> `[b1, b2]`.
  // An EntityManager may load thousands of authors but only a few relations, so this order creates fewer inner maps.
  #preloadedRelations: Map<string, Map<EntityW, readonly unknown[]>> = new Map();
  /**
   * Tracks cascade deletes.
   *
   * We originally used a beforeDelete lifecycle hook to implement this, but tracking this
   * individually allows us to a) recursively cascade deletes even during the 1st iteration
   * of our `flush` loop, and b) cascade deletions before we recalc fields & run user hooks,
   * so that both see the most accurate state.
   */
  #pendingDeletes: Entity[] = [];
  #hasAnyDeletes = false;
  #hasVisibilityHook = false;
  #dataloaders: Record<string, LoaderCache> = {};
  #batchLoaders: Record<string, Record<string, BatchLoader<any>>> = {};
  /** Reuses optimized queries across finds and flushes (`null` means known to return no rows, i.e. `{ id: [] }`). */
  #preparedFindCache = new Map<string, PreparedFind | null>();
  readonly #joinRows: Record<string, JoinRows> = {};
  /** Stores any `source -> downstream` reactions to recalc during `em.flush`. */
  readonly #rm = new ReactionsManager(this);
  /** Ensures our `em.flush` method is not interrupted. */
  readonly #fl = new FlushLock();
  readonly #hooks: Hooks = {
    beforeBegin: [],
    afterBeginSql: [],
    afterBeginAsync: [],
    beforeCommit: [],
    afterCommit: [],
  };
  // Hooks persist across flushes, so a forced hook keeps requiring a transaction on each flush.
  #forceTransaction = false;
  #readSet = new Set<EntityW>();
  readonly #preloader: PreloadPlugin | undefined;
  #fieldLogger: FieldLogger = noopFieldLogger;
  #metrics: EntityMetrics | undefined;
  #cacheManager = new CacheManager();
  #merging: Set<EntityW> | undefined;
  /** Track `a#1`, `a#2`, etc indexes for `em.create`-d entities. */
  #createCounter: Map<string, number> | undefined = undefined;
  private __api: EntityManagerInternalApi;
  #isRefreshing = false;
  mode: EntityManagerMode = "writes";

  constructor(ctx: C, opts: EntityManagerOpts<TX>);
  constructor(ctx: C, driver: Driver<TX>);
  constructor(ctx: C, driverOrOpts: EntityManagerOpts<TX> | Driver<TX>) {
    const opts = (
      driverOrOpts.constructor === Object ? driverOrOpts : { driver: driverOrOpts }
    ) as EntityManagerOpts<TX>;
    this.ctx = ctx;
    this.driver = opts.driver ?? opts.em!.driver;
    this.#preloader = opts.preloadPlugin ?? (opts.em ? opts.em.#preloader : this.driver.defaultPlugins.preloadPlugin);

    const pluginManager = new PluginManager(this, () => {
      this.#hasVisibilityHook = true;
      // Reads warmed before the hook was installed were never checked by it.
      for (const entity of this.#identityMap.entities) resetReadFields(entity);
    });

    if (opts.em) {
      this.#hooks = {
        beforeBegin: [...opts.em.#hooks.beforeBegin],
        afterBeginSql: [...opts.em.#hooks.afterBeginSql],
        afterBeginAsync: [...opts.em.#hooks.afterBeginAsync],
        beforeCommit: [...opts.em.#hooks.beforeCommit],
        afterCommit: [...opts.em.#hooks.afterCommit],
      };
      this.#forceTransaction = opts.em.#forceTransaction;
      opts.em.__api.pluginManager.cloneTo(pluginManager);
    }

    // Create this after replacing `#hooks` above, because it copies the reference
    this.__api = new EntityManager.#InternalApi(this, pluginManager);
  }

  /** Returns a read-only shallow copy of the currently-loaded entities. */
  get entities(): ReadonlyArray<Entity> {
    return this.#filterVisible([...this.#identityMap.entities]);
  }

  /** Returns a list of all pending creates, updates, deletes, and m2m changes that would be flushed. */
  get pendingChanges(): PendingChange[] {
    const changes: PendingChange[] = [];
    for (const entity of this.#identityMap.entities) {
      const op = getInstanceData(entity).pendingOperation;
      if (!this.#canViewEntity(entity)) continue;
      switch (op) {
        case "insert":
          changes.push({ kind: "create", entity });
          break;
        case "update":
          changes.push({ kind: "update", entity });
          break;
        case "delete":
          changes.push({ kind: "delete", entity });
          break;
      }
    }
    for (const joinRows of Object.values(this.#joinRows)) {
      const todo = joinRows.toTodo();
      // Enum m2ms (EnumCollections) aren't entity-to-entity, so skip them here.
      if (todo && !todo.m2m.otherEnum) {
        for (const row of todo.newRows) {
          const entities = Object.values(row.columns) as [Entity, Entity];
          if (!entities.every((entity) => this.#canViewEntity(entity))) continue;
          changes.push({ kind: "m2m", op: "add", joinTableName: todo.m2m.joinTableName, entities });
        }
        for (const row of todo.deletedRows) {
          const entities = Object.values(row.columns) as [Entity, Entity];
          if (!entities.every((entity) => this.#canViewEntity(entity))) continue;
          changes.push({ kind: "m2m", op: "remove", joinTableName: todo.m2m.joinTableName, entities });
        }
      }
    }
    return changes;
  }

  /** Returns a read-only list of the currently-loaded entities of `type`. */
  getEntities<T extends Entity>(type: MaybeAbstractEntityConstructor<T>): ReadonlyArray<T> {
    const meta = getMetadata(type);
    const entities = this.#identityMap.entitiesOf(meta);
    // If we're a subtype, `entities` might have base/other subtypes
    return this.#filterVisible(
      meta.baseType ? entities.filter((e) => e instanceof type) : (entities as Entity[]),
    ) as T[];
  }

  /** Looks up `id` in the list of already-loaded entities. */
  getEntity<T extends Entity & { id: string }>(id: IdOf<T>): T | undefined;
  getEntity(id: TaggedId): Entity | undefined;
  getEntity(id: TaggedId): Entity | undefined {
    const entity = this.#identityMap.get(normalizeTaggedId(id));
    return entity && this.#canViewEntity(entity) ? entity : undefined;
  }

  /**
   * Finds entities of `type` with the `where` filter, with auto-batching, so this method
   * will not cause N+1s if called in a loop.
   *
   * The `where` filter is one of Joist's "join literals", which can combine both joining into
   * related entities and simple column conditions in a single literal. All conditions are ANDed.
   * For more complex conditions, use the `find` overload that has a `conditions` option.
   *
   * This method is batch-friendly, i.e. if called in a loop, it will be automatically batched
   * to avoid N+1s, including queries that use `LIMIT` or `OFFSET`.
   */
  public async find<T extends EntityW>(type: MaybeAbstractEntityConstructor<T>, where: FindFilter<T>): Promise<T[]>;
  public async find<T extends EntityW, const H extends LoadHint<T>>(
    type: MaybeAbstractEntityConstructor<T>,
    where: FindFilter<T>,
    options?: FindFilterOptions<T> & { populate?: H & ValidLoadHint<T, H> },
  ): Promise<Loaded<T, H>[]>;
  async find<T extends EntityW>(
    type: MaybeAbstractEntityConstructor<T>,
    where: FindFilter<T>,
    options?: FindFilterOptions<T> & { populate?: any },
  ): Promise<T[]> {
    this.#assertFindAllowed("find");
    const { populate, ...rest } = options || {};
    const normalized = mergeFindOptions(where, rest);
    const { parseOpts, findOpts } = splitFindOptions(normalized.options);
    const result = await (
      hasPaginationSettings(findOpts)
        ? findPaginatedDataLoader(this, type, normalized.where, parseOpts, findOpts, populate)
        : findDataLoader(this, type, normalized.where, parseOpts, findOpts, populate)
    ).catch(function find(err) {
      throw appendStack(err, new Error());
    });
    if (populate) {
      await this.populate(result, populate);
    }
    return this.#filterVisible(result);
  }

  /**
   * Runs a SQL-shaped query written as an object literal, and returns typed rows.
   *
   * ```ts
   * const [a, b] = tables(Author, Book);
   * const rows = await em.query({
   *   from: a,
   *   join: [{ left: b, on: b.author_id.eq(a.id) }],
   *   where: { and: [a.age.gte(minAge)] },
   *   groupBy: [a.first_name],
   *   select: { name: a.first_name, bookCount: b.id.count() },
   *   orderBy: { bookCount: "DESC" },
   * });
   * // → { name: string; bookCount: number }[]
   * ```
   *
   * `select` decides the row type: a bare table (`select: a`) returns entities through the identity
   * map, an array of columns or a `{ key: expr }` object returns typed POJOs, and a `query(...)` value
   * returns its rows. Joins are pruned like `em.find`: an `undefined` condition drops out, and a join
   * nothing references anymore drops with it. See `query.ts` for the full DSL, and `query()` for
   * composing subqueries.
   *
   * Entity selections accept a second argument, `{ populate: hint }`, and return `Loaded` entities.
   * Population runs after the query, using the same relation loaders as `em.populate`.
   * This method is not batched: these are custom queries, too unique to batch.
   */
  public query<R>(q: QueryTable<R, any>): Promise<R[]>;
  public query<T extends Entity>(q: EntityQuery<T>): Promise<T[]>;
  public query<T extends Entity, const H extends LoadHint<T>>(
    q: EntityQuery<T>,
    options: { populate: H & ValidLoadHint<T, H> },
  ): Promise<Loaded<T, H>[]>;
  public query<const Q extends SetQuery<readonly SetOperand[]>>(q: Q & CheckSetQuery<Q>): Promise<SetQueryRow<Q>[]>;
  public query<F extends QuerySource, const S extends QuerySelect = never, J extends QueryJoinInput = []>(
    q: QueryArg<F, S, J, never>,
  ): Promise<QueryRow<S, ResolvedJoins<F, J>>[]>;
  public query<
    F extends QuerySource,
    const S extends QuerySelect,
    const H extends LoadHint<Extract<QueryRow<S, ResolvedJoins<F, J>>, EntityW>>,
    J extends QueryJoinInput = [],
  >(
    q: QueryArg<F, S, J, never>,
    options: QueryRow<S, ResolvedJoins<F, J>> extends EntityW
      ? { populate: H & ValidLoadHint<Extract<QueryRow<S, ResolvedJoins<F, J>>, EntityW>, H> }
      : never,
  ): Promise<Loaded<Extract<QueryRow<S, ResolvedJoins<F, J>>, EntityW>, H>[]>;
  public query(q: unknown, options?: { populate: LoadHint<EntityW> }): Promise<any[]> {
    this.#assertFindAllowed("query");
    const em = this;
    return (async function query() {
      const plugins = em.__api.pluginManager;
      const plan = parseRootQuery(q);
      if (options?.populate && plan.output.kind !== "entity") {
        fail("em.query populate requires an entity selection");
      }

      plugins.beforeQuery(plan.query);
      const sql = renderQuery(plan.query);
      const { rows } = await em.driver.executeQuery(em, sql.sql, sql.bindings);

      if (plugins.hasHook("afterQuery")) {
        plugins.afterQuery(plan.query, new PojoRowData(rows));
      }

      const result = plan.decodeRows(em.__api, rows);
      if (options?.populate) {
        await em.populate(result, options.populate);
      }
      return plan.output.kind === "entity" ? em.#filterVisible(result) : result;
    })().catch(function query(err) {
      throw appendStack(err, new Error());
    });
  }

  /**
   * Executes immediate SQL with a native command count. Mutations bypass the entity unit of work;
   * reads retain query's decoding and permissions. Neither path flushes or repairs cached entities.
   */
  public execute<const M extends MutationInput>(
    statement: M & CheckMutation<M>,
  ): Promise<ExecuteResult<MutationRow<M>>>;
  public execute<R>(statement: QueryTable<R, any>): Promise<ExecuteResult<R>>;
  public execute<T extends Entity>(statement: EntityQuery<T>): Promise<ExecuteResult<T>>;
  public execute<const Q extends SetQuery<readonly SetOperand[]>>(
    statement: Q & CheckSetQuery<Q>,
  ): Promise<ExecuteResult<SetQueryRow<Q>>>;
  public execute<F extends QuerySource, const S extends QuerySelect = never, J extends QueryJoinInput = []>(
    statement: QueryArg<F, S, J, never>,
  ): Promise<ExecuteResult<QueryRow<S, ResolvedJoins<F, J>>>>;
  public execute(statement: unknown): Promise<ExecuteResult<unknown>> {
    const em = this;
    return (async function execute() {
      if (isMutation(statement)) {
        if (em.mode === "read-only") throw new ReadOnlyError();
        if (em.mode === "in-memory-writes") fail("SQL mutations do not support in-memory-writes mode");
      } else {
        em.#assertFindAllowed("execute");
      }

      const plugins = em.__api.pluginManager;
      const plan = parseStatement(statement);
      const query = plan.query;
      const read = query.kind === "select" || query.kind === "set" ? query : undefined;

      if (query.kind === "select" || query.kind === "set") {
        plugins.beforeQuery(query);
      } else {
        plugins.beforeExecute(query);
      }

      // Empty inserts still run plugin hooks, but have no rows to send to the database.
      if (query.kind === "insert" && query.values?.length === 0) {
        return { rowCount: 0, rows: [] };
      }

      const sql = renderStatement(query);
      const result = await em.driver.executeQuery(em, sql.sql, sql.bindings);

      if (read && plugins.hasHook("afterQuery")) {
        plugins.afterQuery(read, new PojoRowData(result.rows));
      }

      const decoded = decodeStatementResult(em.__api, plan, result);
      if (plan.output.kind === "entity") {
        decoded.rows = em.#filterVisible(decoded.rows as Entity[]);
      }
      return decoded;
    })().catch(function execute(err) {
      throw appendStack(err, new Error());
    });
  }

  /** Fails fast if `em.${method}` is called from a regular validation rule, i.e. steers to `config.addCommitRule`. */
  #assertFindAllowed(method: string): void {
    if (this.#findRestricted) {
      throw new Error(
        `em.${method} cannot be called from a validation rule (added via config.addRule), because rules run ` +
          `before the flush and would query stale, pre-flush data. Use config.addCommitRule instead, which runs ` +
          `after the INSERT/UPDATE/DELETEs are flushed (within the same transaction) and so sees the changed state.`,
      );
    }
  }

  /**
   * Works exactly like `find` but accepts "less than greatly typed" GraphQL filters.
   *
   * I.e. filtering by `null` on fields that are non-`nullable`.
   */
  public async findGql<T extends EntityW>(
    type: MaybeAbstractEntityConstructor<T>,
    where: GraphQLFilterWithAlias<T>,
  ): Promise<T[]>;
  public async findGql<T extends EntityW, const H extends LoadHint<T>>(
    type: MaybeAbstractEntityConstructor<T>,
    where: GraphQLFilterWithAlias<T>,
    options?: FindGqlFilterOptions<T> & { populate?: H & ValidLoadHint<T, H> },
  ): Promise<Loaded<T, H>[]>;
  async findGql<T extends EntityW>(
    type: MaybeAbstractEntityConstructor<T>,
    where: GraphQLFilterOf<T>,
    options?: FindGqlFilterOptions<T> & { populate?: any },
  ): Promise<T[]> {
    if (!options) {
      return this.find(type, where as any);
    }
    const normalized = { ...options };
    if ("limit" in normalized) normalized.limit = normalized.limit ?? undefined;
    if ("offset" in normalized) normalized.offset = normalized.offset ?? undefined;
    return this.find(type, where as any, normalized as any);
  }

  public async findOne<T extends EntityW>(
    type: MaybeAbstractEntityConstructor<T>,
    where: FindFilter<T>,
  ): Promise<T | undefined>;
  public async findOne<T extends EntityW, const H extends LoadHint<T>>(
    type: MaybeAbstractEntityConstructor<T>,
    where: FindFilter<T>,
    options?: FindFilterOptions<T> & { populate?: H & ValidLoadHint<T, H> },
  ): Promise<Loaded<T, H> | undefined>;
  async findOne<T extends EntityW>(
    type: MaybeAbstractEntityConstructor<T>,
    where: FindFilter<T>,
    options?: FindFilterOptions<T> & { populate?: any },
  ): Promise<T | undefined> {
    const list = await this.find(type, where, options);
    if (list.length === 0) {
      return undefined;
    } else if (list.length === 1) {
      return list[0];
    } else {
      throw new TooManyError(`Found more than one: ${list.map((e) => e.toString()).join(", ")}`);
    }
  }

  /** Executes a given query filter and returns exactly one result, otherwise throws `NotFoundError` or `TooManyError`. */
  public async findOneOrFail<T extends EntityW>(
    type: MaybeAbstractEntityConstructor<T>,
    where: FindFilter<T>,
  ): Promise<T>;
  public async findOneOrFail<T extends EntityW, const H extends LoadHint<T>>(
    type: MaybeAbstractEntityConstructor<T>,
    where: FindFilter<T>,
    options: FindFilterOptions<T> & { populate?: H & ValidLoadHint<T, H> },
  ): Promise<Loaded<T, H>>;
  async findOneOrFail<T extends EntityW>(
    type: MaybeAbstractEntityConstructor<T>,
    where: FindFilter<T>,
    options?: FindFilterOptions<T> & { populate?: any },
  ): Promise<T> {
    const list = await this.find(type, where, options);
    if (list.length === 0) {
      throw new NotFoundError(`Did not find ${type.name} for given query`);
    } else if (list.length > 1) {
      throw new TooManyError(`Found more than one: ${list.map((e) => e.toString()).join(", ")}`);
    }
    return list[0];
  }

  public async findByUnique<T extends EntityW>(
    type: MaybeAbstractEntityConstructor<T>,
    where: UniqueFilter<T>,
  ): Promise<T | undefined>;
  public async findByUnique<T extends EntityW, const H extends LoadHint<T>>(
    type: MaybeAbstractEntityConstructor<T>,
    where: UniqueFilter<T>,
    options?: { populate?: H & ValidLoadHint<T, H>; softDeletes?: "include" | "exclude" },
  ): Promise<Loaded<T, H> | undefined>;
  async findByUnique<T extends EntityW>(
    type: MaybeAbstractEntityConstructor<T>,
    where: UniqueFilter<T>,
    options: { populate?: any; softDeletes?: "include" | "exclude" } = {},
  ): Promise<T | undefined> {
    this.#assertFindAllowed("findByUnique");
    const { populate, softDeletes = "exclude" } = options;
    const entries = Object.entries(where);
    if (entries.length !== 1) {
      throw new Error("findByUnique only accepts a single field");
    }
    const [fieldName, value] = entries[0];
    const field = getMetadata(type).allFields[fieldName];
    const row = await findByUniqueDataLoader(this, type, field, softDeletes)
      .load(value)
      .catch(function findByUnique(err) {
        throw appendStack(err, new Error());
      });
    if (!row) {
      return undefined;
    } else {
      const [entity] = this.#hydrateCanonical(type, [row]);
      if ((this.#hasAnyDeletes && entity.isDeletedEntity) || !this.#canViewEntity(entity)) {
        return undefined;
      }
      if (populate) {
        await this.populate(entity, populate);
      }
      return entity;
    }
  }

  /**
   * Returns the count of entities that match the `where` clause.
   *
   * The `where` clause, and any options.conditions, matches the same syntax
   * as `em.find`.
   *
   * Note: this method is not currently auto-batched, so it will cause N+1s if called in a loop.
   */
  async findCount<T extends EntityW>(
    type: MaybeAbstractEntityConstructor<T>,
    where: FindFilter<T> | GraphQLFilterWithAlias<T>,
    options: FindCountFilterOptions<T> = {},
  ): Promise<number> {
    this.#assertFindAllowed("findCount");
    const normalized = mergeCountOptions(where, options);
    const { parseOpts, findOpts } = splitFindOptions<T>(normalized.options);
    let count = await findCountDataLoader(this, type, normalized.where, parseOpts, findOpts).catch(
      function findCount(err) {
        throw appendStack(err, new Error());
      },
    );
    // If the user is do "count all", we can adjust the number up/down based on
    // WIP creates/deletes. We can't do this if the WHERE clause is populated b/c
    // then we'd also have to eval each created/deleted entity against the WHERE
    // clause before knowing if it should adjust teh amount.
    const isSelectAll = isSelectAllFilter(where, options.conditions);
    if (isSelectAll) {
      const tagged = this.#identityMap.entitiesOf(getMetadata(type));
      for (const entity of tagged) {
        // Still do an `instanceof` to handle subtypes
        if (entity instanceof type && this.#canViewEntity(entity)) {
          if (entity.isNewEntity) {
            count++;
          } else if (entity.isDeletedEntity) {
            count--;
          }
        }
      }
    }

    return count;
  }

  /**
   * Returns the IDs of entities that match the `where` clause.
   *
   * The `where` clause, and any options.conditions, matches the same syntax
   * as `em.find`.
   */
  async findIds<T extends EntityW>(
    type: MaybeAbstractEntityConstructor<T>,
    where: FindFilter<T>,
    options: FindCountFilterOptions<T> = {},
  ): Promise<string[]> {
    this.#assertFindAllowed("findIds");
    const normalized = mergeCountOptions(where, options);
    const { parseOpts, findOpts } = splitFindOptions<T>(normalized.options);
    return findIdsDataLoader(this, type, normalized.where, parseOpts, findOpts).catch(function findIds(err) {
      throw appendStack(err, new Error());
    });
  }

  /**
   * Looks for entities that match `where`, both in the database and any just-created or just-changed entities.
   *
   * Because we evaluate this `where` clause in memory (against any WIP changes made to entities
   * that have not yet been `em.flush`ed to the database), the `where` clause is limited to fields
   * immediately available on the entity, i.e. primitives, enums, and many-to-ones, without any
   * nested, cross-table joins/conditions.
   *
   * For `m2o` fields, `undefined` will be pruned, just like `em.find`s. I.e. `{ publisher: undefined }` will
   * be pruned and not filter on `publisher` at all, where as `{ publisher: null }` will filter for `publisher`
   * is unset.
   *
   * @param type the entity type to find
   * @param where the fields to look up the existing entity by
   */
  async findWithNewOrChanged<T extends Entity, F extends Partial<OptsOf<T>>>(
    type: EntityConstructor<T>,
    where: F,
  ): Promise<T[]>;
  async findWithNewOrChanged<T extends Entity, F extends Partial<OptsOf<T>>, const H extends LoadHint<T>>(
    type: EntityConstructor<T>,
    where: F,
    options?: { populate?: H & ValidLoadHint<T, H>; softDeletes?: "include" | "exclude" },
  ): Promise<Loaded<T, H>[]>;
  async findWithNewOrChanged<T extends Entity, F extends Partial<OptsOf<T>>, const H extends LoadHint<T>>(
    type: EntityConstructor<T>,
    where: F,
    options?: { populate?: H; softDeletes?: "include" | "exclude" },
  ): Promise<T[]> {
    const { softDeletes = "exclude", populate } = options ?? {};
    // Make a copy of `where` because `em.find` will re-write new entities to `-1`, that our `entityMatches` could still match
    // ...and also prune `undefined` here, since `em.find` will do it anyway, but `entityMatches` does not.
    const copy: any = Object.fromEntries(Object.entries(where).filter(([, v]) => v !== undefined));
    const persisted = await this.find(type, copy, { softDeletes });
    const unchanged = persisted.filter((e) => !e.isNewEntity && !e.isDirtyEntity && !e.isDeletedEntity);
    const maybeNew = this.filterEntities<T>(type, where).filter(
      (e) => (e.isNewEntity || e.isDirtyEntity) && !e.isDeletedEntity,
    );
    const found = [...unchanged, ...maybeNew];
    if (populate) {
      await this.populate(found, populate as any);
    }
    return found as unknown as T[];
  }

  /**
   * Conditionally finds or creates (or upserts) an Entity.
   *
   * The `where` param is used to find the existing/if any entity; if not found,
   * then one will be created.
   *
   * The `ifNew` param will be used, if no entity is found, for the `em.create` call;
   * it is typed such that it will require all opts necessary for the `em.create` to
   * be valid, _unless_ those opts are already included in either the `where` or
   * `upsert` params.
   *
   * If the `where` (and `upsert`) params already include all of the opts necessary for
   * the `em.create` call, then the `ifNew` param can be omitted (or passed as `undefined`).
   *
   * The optional `upsert` param are fields to always set/update, regardless of whether
   * the entity is created or not.
   *
   * @param type the entity type to find/create
   * @param where the fields to look up the existing entity by
   * @param ifNew the fields to set if the entity is new, optional if `where`/`upsert` cover all required fields
   * @param upsert the fields to update if the entity is either existing or new
   */
  async findOrCreate<
    T extends EntityW,
    F extends Partial<OptsOf<T>>,
    U extends Partial<OptsOf<T>> | {},
    N extends Omit<OptsOf<T>, keyof F | keyof U>,
  >(type: EntityConstructor<T>, where: F, ifNew: N, upsert?: U): Promise<T>;
  async findOrCreate<
    T extends EntityW,
    F extends Partial<OptsOf<T>>,
    U extends Partial<OptsOf<T>> | {},
    const H extends LoadHint<T>,
  >(
    type: EntityConstructor<T>,
    // Only allow omitting `ifNew` when `where` + `upsert` cover every required opt
    where: F & ({} extends Omit<OptsOf<T>, keyof F | keyof U> ? unknown : never),
    ifNew?: undefined,
    upsert?: U,
    options?: { populate?: H & ValidLoadHint<T, H>; softDeletes?: "include" | "exclude" },
  ): Promise<Loaded<T, H>>;
  async findOrCreate<
    T extends EntityW,
    F extends Partial<OptsOf<T>>,
    U extends Partial<OptsOf<T>> | {},
    N extends Omit<OptsOf<T>, keyof F | keyof U>,
    const H extends LoadHint<T>,
  >(
    type: EntityConstructor<T>,
    where: F,
    ifNew: N,
    upsert?: U,
    options?: { populate?: H & ValidLoadHint<T, H>; softDeletes?: "include" | "exclude" },
  ): Promise<Loaded<T, H>>;
  async findOrCreate<
    T extends EntityW,
    F extends Partial<OptsOf<T>>,
    U extends Partial<OptsOf<T>> | {},
    N extends Omit<OptsOf<T>, keyof F | keyof U>,
    const H extends LoadHint<T>,
  >(
    type: EntityConstructor<T>,
    where: F,
    ifNew: N | undefined,
    upsert?: U,
    options?: { populate?: H; softDeletes?: "include" | "exclude" },
  ): Promise<T> {
    const { softDeletes = "exclude", populate } = options ?? {};
    const entity = await findOrCreateDataLoader(this, type, where, softDeletes)
      .load({ ifNew: (ifNew ?? {}) as OptsOf<T>, upsert })
      .catch(function findOrCreate(err) {
        throw appendStack(err, new Error());
      });
    if (populate) {
      await this.populate(entity, populate);
    }
    if (!this.#canViewEntity(entity)) throw new NotFoundError(`${entity.idTagged} was not found`);
    return entity;
  }

  /** Creates a new `type` and marks it as loaded, i.e. we know its collections are all safe to access in memory. */
  public create<T extends EntityW, O extends OptsOf<T>>(type: EntityConstructor<T>, opts: O): New<T, O> {
    return this.#doCreate(type, opts, false) as New<T, O>;
  }

  /**
   * Creates a new `type` but with `opts` that are nullable, to accept partial-update-style input.
   *
   * Note that `createPartial` doesn't support the full upsert behavior, i.e. this method:
   *
   * - always creates,
   * - does not support relation markers like `op`, `delete`, and `remove`,
   * - does not accept deep input, but
   * - fields set to `undefined` will be skipped instead of unset
   *
   * See `upsert` for the upsert/deep upsert behavior.
   */
  public createPartial<T extends EntityW>(
    type: EntityConstructor<T>,
    opts: PartialOrNull<OptsOf<T>> & { $clientId?: TaggedId },
  ): T {
    return this.#doCreate(type, opts, true);
  }

  /**
   * Create or updates `type` based on partial-update-style `input`.
   *
   * This supports upsert behavior, i.e.:
   *
   * - findOrCreate the primary entity being updated (based on the `id` key being provided),
   * - `id` accepts a database ID or an already-registered client ID,
   * - upsert relation markers like `op`, `delete`, and `remove` are supported,
   * - deep input is supported, i.e. `{ firstName: "Bob", books: [{ title: "b1" } ] }`, and
   * - fields set to `undefined` will be skipped instead of unset
   */
  public upsert<T extends EntityW>(type: EntityConstructor<T>, input: DeepPartialOrNull<T>): Promise<T> {
    return upsert(this, type, input);
  }

  /**
   * Utility to clone an entity and its nested relations, as determined by a populate hint
   *
   * @param entity - Any entity
   * @param opts - Options to control the clone behaviour
   *   @param deep - Populate hint of the nested tree of objects to clone
   *   @param skip - Keys that will be skipped in the clone
   *   @param skipIf - Shared or per-type predicates that skip entities and their children
   *   @param overrides - Shared or per-type callbacks that supply creation options before defaults run
   *   @param postClone - Shared or per-type callbacks for any original/clone post-processing needed
   * @returns The `Loaded` cloned entity or fails if the clone could not be made
   *
   * @example
   * // This will duplicate the author
   * const duplicatedAuthor = await em.clone(author)
   *
   * @example
   * // This will duplicate the author and all their related book entities
   * const duplicatedAuthorAndBooks = await em.clone(author, { deep: "books" })
   *
   * @example
   * // This will duplicate the author, all their books, and the images for those books
   * const duplicatedAuthorAndBooksAndImages = await em.clone(author, { deep: { books: "image" } })
   *
   * @example
   * // This will duplicate the author, and rename
   * const duplicatedAuthor = await em.clone(author, { postClone: (_original, clone) => clone.firstName = clone.firstName + " COPY" })
   *
   * @example
   * // This will duplicate the author, but skip any book where the title includes `sea`
   * const duplicatedAuthor = await em.clone(author, { skipIf: (original) => original.title?.includes("sea") })
   */
  public async clone<T extends Entity, H extends LoadHint<T>, const K = ReactiveHint<T>>(
    entity: T,
    opts?: {
      deep?: H & ValidLoadHint<T, H>;
      skip?: K;
      skipIf?: CloneSkipIf<Entity>;
      overrides?: CloneOverridesCallback<Entity>;
      postClone?: ClonePostClone<Entity>;
    },
  ): Promise<Loaded<T, H>>;

  /**
   * Utility to clone an entity and its nested relations, as determined by a populate hint.
   *
   * @param entities - Any homogeneous list of entities
   * @param opts - Options to control the clone behaviour
   *   @param deep - Populate hint of the nested tree of objects to clone
   *   @param skip - Keys that will be skipped in the clone
   *   @param skipIf - Shared or per-type predicates that skip entities and their children
   *   @param overrides - Shared or per-type callbacks that supply creation options before defaults run
   *   @param postClone - Shared or per-type callbacks for any original/clone post-processing needed
   * @returns Array of `Loaded` cloned entities from the provided list or empty array if all are skipped
   *
   * @example
   * // This will duplicate the author's books
   * const duplicatedBooks = await em.clone(author.books.get)
   *
   * @example
   * // This will duplicate the author's books, all their books, and the images for those books
   * const duplicatedBooksAndImages = await em.clone(author.books.get, { deep: { books: "image" } })
   *
   * @example
   * // This will duplicate the author's books, and assign them to a different author
   * const duplicatedBooks = await em.clone(author.books.get, { overrides: () => ({ author: author2 }) })
   *
   * @example
   * // This will duplicate the author's books, but skip any book where the title includes `sea`
   * const duplicatedBooks = await em.clone(author.books.get, { skipIf: (original) => original.title.includes("sea") })
   */
  public async clone<T extends Entity, H extends LoadHint<T>, const K = ReactiveHint<T>>(
    entities: readonly T[],
    opts?: {
      deep?: H & ValidLoadHint<T, H>;
      skip?: K;
      skipIf?: CloneSkipIf<Entity>;
      overrides?: CloneOverridesCallback<Entity>;
      postClone?: ClonePostClone<Entity>;
    },
  ): Promise<Loaded<T, H>[]>;

  public async clone<T extends Entity, H extends LoadHint<T>>(
    entityOrArray: T | readonly T[],
    opts?: {
      deep?: H;
      skip?: object;
      skipIf?: CloneSkipIf<Entity>;
      overrides?: CloneOverridesCallback<Entity>;
      postClone?: ClonePostClone<Entity>;
    },
  ): Promise<Loaded<T, H> | Loaded<T, H>[]> {
    const { deep = {}, skipIf, skip = {}, overrides, postClone } = opts ?? {};
    // Keep a list that we can work against synchronously after doing the async find/crawl
    const todo = new Set<Entity>();
    const skipMap = new WeakMap<Entity, string[]>();

    // 1. Find all entities w/o mutating them yet
    await crawl(todo, skipMap, Array.isArray(entityOrArray) ? entityOrArray : [entityOrArray], deep, {
      skipIf: (entity) => invokeCloneCallback(skipIf, entity as Entity) ?? false,
      skip,
    });

    // 2. Clone each found entity
    const deferredRelations: [Entity, string, Entity][] = [];
    const deferredUnloadedM2os: [Entity, string, DbId][] = [];
    const overrideMap = new WeakMap<Entity, object>();
    const clones = [...todo].map((entity) => {
      const skip = skipMap.get(entity) ?? [];
      const override: Record<string, unknown> = invokeCloneCallback(overrides, entity) ?? {};
      overrideMap.set(entity, override);

      // Use meta.fields to see which fields are derived (i.e. createdAt, updatedAt, initials)
      // that only have getters, and so we shouldn't set (createdAt/updatedAt will be initialized
      // by `em.register`).
      const meta = getMetadata(entity);
      const copy = Object.fromEntries(
        Object.values(meta.allFields)
          .map((f) => {
            // Overrides are passed to create below instead of copying the source value.
            // I.e. { currentDraftBook: undefined } must not add the original draft to deferredRelations,
            // which would later replace undefined with the cloned draft.
            if (Object.hasOwn(override, f.fieldName)) return [f.fieldName, override[f.fieldName]];
            if (skip.includes(f.fieldName)) return undefined;
            switch (f.kind) {
              case "primitive":
                if (!f.derived && !f.protected) {
                  return [f.fieldName, getField(entity, f.fieldName)];
                } else {
                  return undefined;
                }
              case "enum":
                if (f.derived) {
                  return undefined;
                } else {
                  return [f.fieldName, getField(entity, f.fieldName)];
                }
              case "m2o":
              case "poly": {
                if (f.kind === "m2o" && f.derived) return undefined;
                const existingIdOrEntity = getField(entity, f.fieldName);
                const target = this.#resolveStoredEntity(f, existingIdOrEntity);
                // Defer relations within the cloned subgraph because setting a clone field before remapping can update
                // its other side, and that update is not fixed up later. Even for o2m collections that are fixed up,
                // briefly attaching a cloned child to its source parent would queue reactions on the source parent.
                if (target && todo.has(target)) {
                  deferredRelations.push([entity, f.fieldName, target]);
                  return [f.fieldName, undefined];
                } else if (target !== undefined) {
                  return [f.fieldName, target];
                } else if (f.kind === "poly" || existingIdOrEntity === undefined) {
                  return [f.fieldName, existingIdOrEntity];
                } else {
                  // Copy unloaded m2o `DbId`s with `setFromDbId` after `create`. Passing raw strings into `create`
                  // would parse them as public IDs and reject an untagged `text` PK that contains `:`.
                  deferredUnloadedM2os.push([entity, f.fieldName, existingIdOrEntity]);
                  return [f.fieldName, undefined];
                }
              }
              case "primaryKey":
              case "o2m":
              case "m2m":
              case "m2mEnum":
              case "o2o":
              case "lo2m":
                return undefined;
              default:
                assertNever(f);
            }
          })
          .filter(isDefined),
      );

      // Call `new` just like the user would do
      // The `asConcreteCstr` is safe b/c we got meta from a concrete/already-instantiated entity
      const clone = this.create(asConcreteCstr(meta.cstr), { ...copy, ...override });

      return [entity, clone] as const;
    });
    const entityToClone: Map<EntityW, EntityW> = new Map(clones);

    // 3. Now mutate the m2o relations. We focus on only m2o's because they "own" the field/column,
    // and will drive percolation to keep the other-side o2m & o2o updated.
    clones.forEach(([original, clone]) => {
      const meta = getMetadata(clone);
      getRelationEntries(clone).forEach(([fieldName, value]) => {
        // Overridden references already have their final values and do not need fixup.
        if (Object.hasOwn(overrideMap.get(original)!, fieldName)) return;
        if (
          value instanceof ManyToOneReferenceImpl ||
          value instanceof PolymorphicReferenceImpl ||
          value instanceof ReactiveReferenceImpl
        ) {
          // What's the existing entity? Have we cloned it?
          const existingIdOrEntity = getField(clone, fieldName);
          const existing = this.#resolveStoredEntity(
            meta.allFields[fieldName] as ManyToOneField | PolymorphicField,
            existingIdOrEntity,
          );
          // If we didn't find a loaded entity for this value, assume that it a) itself is not being cloned,
          // and b) we don't need to bother telling it about the newly cloned entity
          if (existing) {
            ((clone as any)[fieldName] as any).set(entityToClone.get(existing) ?? existing);
          }
        }
      });
    });

    deferredRelations.forEach(([source, fieldName, target]) => {
      const clone = entityToClone.get(source)!;
      ((clone as any)[fieldName] as any).set(entityToClone.get(target)!);
    });

    deferredUnloadedM2os.forEach(([source, fieldName, dbId]) => {
      const clone = entityToClone.get(source)!;
      ((clone as any)[fieldName] as ManyToOneReferenceImpl<any, any, any>).setFromDbId(dbId);
    });

    if (postClone) {
      await Promise.all(clones.map((pair) => invokeCloneCallback(postClone, ...pair)));
    }

    return Array.isArray(entityOrArray)
      ? entityOrArray
          .filter((original) => entityToClone.has(original))
          .map((original) => entityToClone.get(original) as unknown as Loaded<T, H>)
      : clones[0]
        ? (clones[0][1] as unknown as Loaded<T, H>)
        : fail("no entities were cloned given the provided options");
  }

  /**
   * Merges multiple source entities into a target entity by updating all references that point
   * to the source entities to instead point to the target entity.
   *
   * This method loads all relations from the source entities, updates any entity that
   * references a source entity to reference the target entity instead, and then automatically
   * deletes the source entities.
   *
   * @param target - The entity that will become the target of all merged references
   * @param sources - Array of entities whose references will be redirected to the target
   * @param opts - Options to control merge behavior
   *   @param autoDelete - Whether to automatically delete source entities (default: true)
   * @returns Promise that resolves when all references have been updated and sources deleted
   *
   * @example
   * // Merge duplicate authors - all books pointing to author2 will now point to author1
   * // author2 will be automatically deleted
   * await em.merge(author1, [author2]);
   *
   * @example
   * // Merge multiple duplicate publishers into one
   * // publisher2 and publisher3 will be automatically deleted
   * await em.merge(publisher1, [publisher2, publisher3]);
   *
   * @example
   * // Merge without auto-deleting sources (for custom cleanup logic)
   * await em.merge(author1, [author2], { autoDelete: false });
   * // Custom logic here...
   * em.delete(author2);
   */
  public async merge<T extends Entity>(target: T, sources: T[], opts?: { autoDelete?: boolean }): Promise<Entity[]> {
    const autoDelete = opts?.autoDelete ?? true;
    if (sources.length === 0) return [];

    this.#merging ??= new Set();
    // Allow cannotBeUpdated to see that anyone pointed to the new target is allowed to change
    this.#merging.add(target);

    // Make sure source and target are the same type (Before we call `populate` below which will fail on invalid load hints)
    const targetMeta = getMetadata(target);
    for (const source of sources) {
      const sourceMeta = getMetadata(source);
      if (sourceMeta.type !== targetMeta.type) {
        throw new Error(`Cannot merge entities of different types: ${targetMeta.type} and ${sourceMeta.type}`);
      }
    }

    const fields = Object.values(targetMeta.allFields)
      .filter((field) => ["o2m", "m2o", "m2m", "o2o"].includes(field.kind))
      .map((field) => field.fieldName);
    await this.populate(sources, fields as any as LoadHint<T>);

    const changedEntities: Entity[] = [];
    for (const source of sources) {
      // Find all reverse relations (things that point to this entity)
      for (const field of Object.values(targetMeta.allFields)) {
        const { kind } = field;
        if (kind === "o2m") {
          for (const other of (source as any)[field.fieldName].get) {
            this.#merging.add(other); // Tell ReactionsManager to react to normally-read-only fields
            (other as any)[field.otherFieldName].set(target);
            changedEntities.push(other);
          }
        } else if (kind === "o2o") {
          const otherField = field.otherMetadata().allFields[field.otherFieldName];
          if (otherField.kind === "m2o" && otherField.derived) continue;
          const other = (source as any)[field.fieldName].get;
          if (other) {
            this.#merging.add(other); // Tell ReactionsManager to react to normally-read-only fields
            (other as any)[field.otherFieldName].set(target);
            changedEntities.push(other);
          }
        } else if (kind === "m2m") {
          for (const other of (source as any)[field.fieldName].get) {
            this.#merging.add(other); // Tell ReactionsManager to react to normally-read-only fields
            const collection = (other as any)[field.otherFieldName];
            collection.remove(source);
            collection.add(target);
            changedEntities.push(other);
          }
        } else if (
          kind === "primitive" ||
          kind === "primaryKey" ||
          kind === "enum" ||
          kind === "m2mEnum" ||
          kind === "poly" ||
          kind === "m2o" ||
          kind === "lo2m"
        ) {
          // These field types don't need merge handling - they're either:
          // - primitive values that don't create references (primitive, enum)
          // - primary keys that shouldn't be merged
          // - forward references that we handle from the reverse side (m2o)
          // - large collections that are handled separately (lo2m)
        } else {
          assertNever(kind);
        }
      }
    }

    // Auto-delete source entities if requested
    if (autoDelete) {
      for (const source of sources) this.delete(source);
    }

    return changedEntities;
  }

  /** Returns an instance of `type` for the given `id`, resolving to an existing instance if in our Unit of Work. */
  public async load<T extends EntityW & { id: string }>(id: IdOf<T>): Promise<T>;
  public async load(id: TaggedId): Promise<Entity>;
  public async load<T extends EntityW>(type: MaybeAbstractEntityConstructor<T>, id: IdOf<T> | TaggedId): Promise<T>;
  public async load<T extends EntityW, const H extends LoadHint<T>>(
    type: MaybeAbstractEntityConstructor<T>,
    id: IdOf<T> | TaggedId,
    populate: H & ValidLoadHint<T, H>,
  ): Promise<Loaded<T, H>>;
  async load<T extends EntityW>(
    typeOrId: MaybeAbstractEntityConstructor<T> | string,
    id?: IdType,
    hint?: any,
  ): Promise<T> {
    const entity = await this.#load(typeOrId, id, hint);
    if (!this.#canViewEntity(entity)) throw new NotFoundError(`${id ?? typeOrId} was not found`);
    return entity;
  }

  /** Resolves identity and hydration without filtering internal relation targets. */
  async #load<T extends EntityW>(
    typeOrId: MaybeAbstractEntityConstructor<T> | string,
    id?: IdType,
    hint?: any,
  ): Promise<T> {
    // Handle the `typeOrId` overload
    let type: MaybeAbstractEntityConstructor<T>;
    if (typeof typeOrId === "string") {
      // This must be a tagged id for the 1st overload to work
      type = getConstructorFromTaggedId(typeOrId);
      id = typeOrId;
    } else {
      type = typeOrId;
      id = id || fail(`Invalid ${typeOrId.name} id: ${id}`);
    }
    const meta = getMetadata(type);

    // Client IDs refer only to entities already registered in this EM; never query them as database IDs.
    if (isClientId(id)) {
      const entity = this.#identityMap.getClientId(id) as T | undefined;
      if (!entity) throw new NotFoundError(`${id} was not found`);
      if (!(entity instanceof type)) {
        throw new Error(`${id} is ${entity.constructor.name} but should be ${type.name}`);
      }
      if (hint) await this.populate(entity, hint);
      return entity;
    }

    const dbId = toDbId(meta, id);
    if (dbId === undefined) throw new NotFoundError(`${id} was not found`);
    return this.#loadByDbId(type, dbId, hint);
  }

  /** Loads an entity by its type and `DbId` without parsing a public ID or checking visibility. */
  async #loadByDbId<T extends EntityW>(type: MaybeAbstractEntityConstructor<T>, dbId: DbId, hint?: any): Promise<T> {
    const meta = getMetadata(type);
    let entity = this.#identityMap.getByDbId(meta, dbId) as T | undefined;
    if (!entity) {
      const loader = loadBatchLoader(this, meta);
      await (hint && this.__api.preloader ? loader.load({ dbIds: [dbId], hint }) : loader.load(dbId)).catch(
        function load(err) {
          throw appendStack(err, new Error());
        },
      );
      entity = this.#identityMap.getByDbId(meta, dbId) as T | undefined;
    }
    if (!entity) {
      throw new NotFoundError(`${tagId(meta, dbId)} was not found`);
    }
    if (hint) {
      await this.populate(entity, hint);
    }
    if (meta.inheritanceType === "sti" && !(entity instanceof type)) {
      throw new Error(`${entity} is ${entity.constructor.name} but should be ${type.name}`);
    }
    return entity as T;
  }

  /** Returns instances of `type` for the given `ids`, resolving to an existing instance if in our Unit of Work. */
  public async loadAll<T extends EntityW>(
    type: MaybeAbstractEntityConstructor<T>,
    ids: readonly string[],
  ): Promise<T[]>;
  public async loadAll<T extends EntityW, const H extends LoadHint<T>>(
    type: MaybeAbstractEntityConstructor<T>,
    ids: readonly string[],
    populate: H & ValidLoadHint<T, H>,
  ): Promise<Loaded<T, H>[]>;
  async loadAll<T extends EntityW>(
    type: MaybeAbstractEntityConstructor<T>,
    _ids: readonly string[],
    hint?: any,
  ): Promise<T[]> {
    const meta = getMetadata(type);
    const loaded = this.#identityMap.ofType(meta);

    // Use pre-allocated arrays and loops instead of `.filter` on this hot path.
    // Record each missed `DbId` and its index so the all-hit path avoids allocating extra arrays.
    const entities = new Array<T | undefined>(_ids.length);
    let idsToLoad: DbId[] | undefined;
    let positionsToLoad: number[] | undefined;

    for (let i = 0; i < _ids.length; i++) {
      const input = _ids[i];
      if (isClientId(input)) {
        const entity = this.#identityMap.getClientId(input) as T | undefined;
        if (!entity) throw new NotFoundError(`${input} was not found`);
        if (!(entity instanceof type)) {
          throw new Error(`${input} is ${entity.constructor.name} but should be ${type.name}`);
        }
        entities[i] = entity;
        continue;
      }
      const dbId = toDbId(meta, input);
      const entity = dbId !== undefined ? (loaded.get(dbId) as T | undefined) : undefined;
      if (entity) {
        entities[i] = entity;
      } else {
        if (dbId === undefined) throw new NotFoundError(`${tagId(meta, input)} were not found`);
        (idsToLoad ??= []).push(dbId);
        (positionsToLoad ??= []).push(i);
      }
    }

    if (idsToLoad) {
      await this.#loadMissing(meta, loaded, entities, idsToLoad, positionsToLoad!, hint);
    }
    const loadedEntities = entities as T[];
    if (hint) {
      await this.populate(loadedEntities, hint);
    }
    assertStiSubtypes(meta, loadedEntities);
    if (this.#hasVisibilityHook) {
      const hidden = _ids.filter((_, i) => !this.#canViewEntity(loadedEntities[i]));
      if (hidden.length > 0) throw new NotFoundError(`${hidden.join(",")} were not found`);
    }
    return loadedEntities;
  }

  /**
   * Loads entities by already-parsed `DbId`s for internal loaders (i.e. `JoinRows`) that hold raw keys
   * from SQL rows, avoiding tag/detag round-trips, client-ID checks, and visibility filtering.
   */
  async #loadAllByDbId<T extends EntityW>(
    type: MaybeAbstractEntityConstructor<T>,
    dbIds: readonly DbId[],
  ): Promise<T[]> {
    const meta = getMetadata(type);
    const loaded = this.#identityMap.ofType(meta);
    const entities = new Array<T | undefined>(dbIds.length);
    let idsToLoad: DbId[] | undefined;
    let positionsToLoad: number[] | undefined;

    for (let i = 0; i < dbIds.length; i++) {
      const dbId = dbIds[i];
      const entity = loaded.get(dbId) as T | undefined;
      if (entity) {
        entities[i] = entity;
      } else {
        (idsToLoad ??= []).push(dbId);
        (positionsToLoad ??= []).push(i);
      }
    }

    if (idsToLoad) {
      await this.#loadMissing(meta, loaded, entities, idsToLoad, positionsToLoad!);
    }
    const loadedEntities = entities as T[];
    assertStiSubtypes(meta, loadedEntities);
    return loadedEntities;
  }

  /** Fetches identity-map misses via `loadBatchLoader`, writes them into `entities`, and fails on missing IDs. */
  async #loadMissing<T extends EntityW>(
    meta: EntityMetadata<T>,
    loaded: Map<DbId, Entity>,
    entities: (T | undefined)[],
    idsToLoad: DbId[],
    positionsToLoad: number[],
    hint?: LoadHint<T>,
  ): Promise<void> {
    const loader = loadBatchLoader(this, meta);
    await (hint && this.__api.preloader ? loader.load({ dbIds: idsToLoad, hint }) : loader.loadAll(idsToLoad)).catch(
      function loadAll(err) {
        throw appendStack(err, new Error());
      },
    );
    let idsNotFound: string[] | undefined;
    for (let j = 0; j < positionsToLoad.length; j++) {
      const entity = loaded.get(idsToLoad[j]) as T | undefined;
      entities[positionsToLoad[j]] = entity;
      if (entity === undefined) (idsNotFound ??= []).push(tagId(meta, idsToLoad[j]));
    }
    if (idsNotFound) {
      throw new NotFoundError(`${idsNotFound.join(",")} were not found`);
    }
  }

  /**
   * Returns instances of `type` for the given `ids`, resolving to an existing instance if in our Unit of Work. Ignores
   * IDs that are not found.
   */
  public async loadAllIfExists<T extends EntityW>(type: EntityConstructor<T>, ids: readonly string[]): Promise<T[]>;
  public async loadAllIfExists<T extends EntityW, const H extends LoadHint<T>>(
    type: EntityConstructor<T>,
    ids: readonly string[],
    populate: H & ValidLoadHint<T, H>,
  ): Promise<Loaded<T, H>[]>;
  async loadAllIfExists<T extends EntityW>(
    type: EntityConstructor<T>,
    _ids: readonly string[],
    hint?: any,
  ): Promise<T[]> {
    const meta = getMetadata(type);
    const loaded = this.#identityMap.ofType(meta);

    // Use pre-allocated arrays/for loops instead of `.filter`s since this can be a hot spot;
    // the all-hit path returns the single pre-sized array without any id copies or rebuilds
    const maybeEntities = new Array<T | undefined>(_ids.length);
    let idsToLoad: DbId[] | undefined;
    let positionsToLoad: number[] | undefined;
    let allFound = true;

    for (let i = 0; i < _ids.length; i++) {
      const input = _ids[i];
      if (isClientId(input)) {
        const entity = this.#identityMap.getClientId(input) as T | undefined;
        if (entity && !(entity instanceof type)) {
          throw new Error(`${input} is ${entity.constructor.name} but should be ${type.name}`);
        }
        if (entity) {
          maybeEntities[i] = entity;
        } else {
          allFound = false;
        }
        continue;
      }
      const dbId = toDbId(meta, input);
      const entity = dbId !== undefined ? (loaded.get(dbId) as T | undefined) : undefined;
      if (entity) {
        maybeEntities[i] = entity;
      } else {
        allFound = false;
        if (dbId === undefined) continue;
        (idsToLoad ??= []).push(dbId);
        (positionsToLoad ??= []).push(i);
      }
    }

    if (idsToLoad) {
      const loader = loadBatchLoader(this, meta);
      await (hint && this.__api.preloader ? loader.load({ dbIds: idsToLoad, hint }) : loader.loadAll(idsToLoad)).catch(
        function loadAllIfExists(err) {
          throw appendStack(err, new Error());
        },
      );
      // Fill in whichever missed ids actually exist, then compact out the not-founds
      for (let j = 0; j < positionsToLoad!.length; j++) {
        maybeEntities[positionsToLoad![j]] = loaded.get(idsToLoad[j]) as T | undefined;
      }
    }
    let entities: T[];
    if (allFound) {
      entities = maybeEntities as T[];
    } else {
      entities = [];
      for (const entity of maybeEntities) {
        if (entity !== undefined) entities.push(entity);
      }
    }
    entities = this.#filterVisible(entities);
    if (hint) {
      await this.populate(entities, hint);
    }
    return entities;
  }

  /**
   * Loads entities found, when starting at `entities`, via the "path" given by the `fn` lens function.
   *
   * Results are unique, i.e. if doing `em.loadLens([b1, b2], b => b.author.publisher)` point to the
   * same `Publisher`, it will only be returned as a single value.
   */
  public async loadLens<T extends EntityW, U, V>(
    entities: readonly T[],
    fn: (lens: Lens<T>) => Lens<U, V>,
  ): Promise<U[]>;
  public async loadLens<T extends EntityW, U extends EntityW, V, const H extends LoadHint<U>>(
    entities: readonly T[],
    fn: (lens: Lens<T>) => Lens<U, V>,
    populate: H & ValidLoadHint<U, H>,
  ): Promise<Loaded<U, H>[]>;
  public async loadLens<T extends EntityW, U, V>(
    entities: readonly T[],
    fn: (lens: Lens<T>) => Lens<U, V>,
    populate?: any,
  ): Promise<V> {
    const result = await loadLens(entities, fn);
    if (populate) {
      await this.populate(result as any as Entity[], populate);
    }
    return result;
  }

  /**
   * Loads entities from database rows that were queried directly using a query builder.
   *
   * This overload is synchronous since there is no population/querying to do.
   */
  public loadFromQuery<T extends EntityW>(type: MaybeAbstractEntityConstructor<T>, rows: readonly unknown[]): T[];
  /**
   * Loads entities from database rows from a Knex-ish query builder that needs an `await`.
   *
   * This overload is async because it triggers the `rows` query.
   */
  public loadFromQuery<T extends EntityW>(
    type: MaybeAbstractEntityConstructor<T>,
    rows: PromiseLike<readonly unknown[]>,
  ): Promise<T[]>;
  /**
   * Loads & populates entities from database rows that were queried directly using a query builder.
   */
  public loadFromQuery<T extends EntityW, const H extends LoadHint<T>>(
    type: MaybeAbstractEntityConstructor<T>,
    rows: readonly unknown[],
    populate: H & ValidLoadHint<T, H>,
  ): Promise<Loaded<T, H>[]>;
  /**
   * Loads & populates entities from database rows from a Knex-ish query builder that needs an `await`.
   */
  public loadFromQuery<T extends EntityW, const H extends LoadHint<T>>(
    type: MaybeAbstractEntityConstructor<T>,
    rows: PromiseLike<readonly unknown[]>,
    populate: H & ValidLoadHint<T, H>,
  ): Promise<Loaded<T, H>[]>;
  public loadFromQuery<T extends EntityW>(
    type: MaybeAbstractEntityConstructor<T>,
    rows: readonly unknown[] | PromiseLike<readonly unknown[]>,
    populate?: any,
  ): PromiseLike<T[]> | T[] {
    if (Array.isArray(rows)) {
      const entities = this.hydrate(type, rows);
      if (populate) return this.populate(entities, populate);
      return entities;
    } else {
      return (rows as Promise<unknown[]>).then((rows) => {
        const entities = this.hydrate(type, rows);
        if (populate) return this.populate(entities, populate);
        return entities;
      });
    }
  }

  /** Loads entities from rows. */
  public async loadFromRows<T extends EntityW>(type: MaybeAbstractEntityConstructor<T>, rows: unknown[]): Promise<T[]>;
  public async loadFromRows<T extends EntityW, const H extends LoadHint<T>>(
    type: MaybeAbstractEntityConstructor<T>,
    rows: unknown[],
    populate: H & ValidLoadHint<T, H>,
  ): Promise<Loaded<T, H>[]>;
  public async loadFromRows<T extends EntityW>(
    type: MaybeAbstractEntityConstructor<T>,
    rows: unknown[],
    populate?: any,
  ): Promise<T[]> {
    const entities = this.hydrate(type, rows);
    if (populate) {
      await this.populate(entities, populate);
    }
    return entities;
  }

  public async populate<T extends EntityW, const H extends LoadHint<T>, V = Loaded<T, H>>(
    entity: T,
    opts: { hint: H & ValidLoadHint<T, H>; forceReload?: boolean },
    fn?: (entity: Loaded<T, H>) => V,
  ): Promise<V>;
  /** Given a hint `H` (a field, array of fields, or nested hash), pre-load that data into `entity` for sync access. */
  public async populate<T extends EntityW, const H extends LoadHint<T>, V = Loaded<T, H>>(
    entity: T,
    hint: H & ValidLoadHint<T, H>,
    fn?: (entity: Loaded<T, H>) => V,
  ): Promise<V>;
  public async populate<T extends EntityW, const H extends LoadHint<T>>(
    entities: ReadonlyArray<T>,
    hint: H & ValidLoadHint<T, H>,
  ): Promise<Loaded<T, H>[]>;
  public async populate<T extends EntityW, const H extends LoadHint<T>>(
    entities: ReadonlyArray<T>,
    opts: { hint: H & ValidLoadHint<T, H>; forceReload?: boolean },
  ): Promise<Loaded<T, H>[]>;
  // This overload accepts a value that may be either an entity or a list, i.e. `Author | Author[]`.
  //
  // Keep it last, because TypeScript only explains why the last overload with the right number of arguments failed.
  // For a misspelled key, it then prints the message from `ValidLoadHint`, for both an entity and a list. For the same
  // reason, keep the `hint` overload with `fn` after the `opts` overload with `fn`.
  public async populate<T extends EntityW, const H extends LoadHint<T>>(
    entityOrList: T | ReadonlyArray<T>,
    hint: H & ValidLoadHint<T, H>,
  ): Promise<Loaded<T, H> | Loaded<T, H>[]>;
  async populate<T extends EntityW, H extends LoadHint<T>, V>(
    entityOrList: T | T[],
    hintOrOpts: { hint: H; forceReload?: boolean } | H,
    fn?: (entity: Loaded<T, H>) => V,
  ): Promise<Loaded<T, H> | Array<Loaded<T, H>> | V> {
    if (this.#hasVisibilityHook) {
      await runInTrustedContext(() => this.#populate(entityOrList, hintOrOpts));
    } else {
      await this.#populate(entityOrList, hintOrOpts);
    }
    return fn ? fn(entityOrList as Loaded<T, H>) : (entityOrList as Loaded<T, H> | Array<Loaded<T, H>>);
  }

  /** Populates dependencies without carrying trusted context into the caller's callback. */
  async #populate<T extends EntityW, H extends LoadHint<T>>(
    entityOrList: T | T[],
    hintOrOpts: { hint: H; forceReload?: boolean } | H,
  ): Promise<void> {
    const { hint: hintOpt, ...opts } =
      typeof hintOrOpts === "object" && "hint" in hintOrOpts ? hintOrOpts : { hint: hintOrOpts };

    // Tell `AsyncMethodImpl.load` to not invoke its function
    (opts as any)[AsyncMethodPopulateSecret] = true;

    // I'm tempted to throw an error here, because at least internal callers should ideally pre-check
    // that `list > 0` and `Object.keys(hint).length > 0` before calling `populate`, just as an optimization.
    // But since it's a public API, we should just early exit.
    const list = toArray(entityOrList).filter((e) => {
      // Check `isDeletedAndFlushed` so that pending-delete entities are still populated,
      // because their hooks might do `getWithDeleted` calls and expect them to be loaded.
      return e !== undefined && !getInstanceData(e).isDeletedAndFlushed;
    });
    if (list.length === 0) {
      return;
    }

    // Avoid building a HintTree/batchloader for persisted entities when everything is already loaded; in the phase 9
    // benchmark this moved already-loaded populates from ~1.10ms to ~0.89ms, and nested already-loaded populates from
    // ~2.39ms to ~1.94ms.
    if (!opts.forceReload && list.every((entity) => !entity.isNewEntity && isLoadedForPopulate(entity, hintOpt as H))) {
      return;
    }

    const meta = getMetadata(list[0]);

    const preloader = this.__api.preloader;
    if (preloader) {
      // If we can preload, prevent promise deadlocking by one large-batch preload populate (which can't have
      // intra dependencies), then a 2nd small-batch non-preload populate.
      const [preload, non] = preloader.partitionHint(meta, hintOpt);
      if (preload) {
        const loader = populateBatchLoader(this, meta, preload, "preload", opts);
        await loader.load({ entities: list, hint: preload }).catch(function populate(err: any) {
          throw appendStack(err, new Error());
        });
      }
      if (non) {
        const loader = populateBatchLoader(this, meta, non, "intermixed", opts);
        await loader.load({ entities: list, hint: non }).catch(function populate(err: any) {
          throw appendStack(err, new Error());
        });
      }
    } else {
      const loader = populateBatchLoader(this, meta, hintOpt, "intermixed", opts);
      await loader.load({ entities: list, hint: hintOpt }).catch(function populate(err: any) {
        throw appendStack(err, new Error());
      });
    }
  }

  // For debugging EntityManager.populate.test.ts's "can be huge"
  // populates: Record<string, number> = {};

  /**
   * Executes `fn` with a transaction, and automatically calls `flush`/`commit` at the end.
   *
   * This ensures both any `.find` and `.flush` operations happen within the same
   * transaction, which is useful for enforcing cross-table/application-level invariants that
   * cannot be enforced with database-level constraints.
   */
  public async transaction<T>(fn: (txn: TX) => Promise<T>): Promise<T> {
    return this.driver.transaction(this, async (txn, begun) => {
      // `fn` is the caller's code, and may do work that we can't roll back, i.e. send an email. If `BEGIN` or an
      // `afterBeginSql` statement failed, throw before we call it.
      await begun;
      const result = await fn(txn);
      // The lambda may have done some interstitial flushes (that would not
      // have committed the transaction), but go ahead and do a final one
      // in case they didn't explicitly call flush.
      await this.flush();
      return result;
    });
  }

  /**
   * Marks an instance to be deleted.
   *
   * Any loaded collections that are currently "pointing to" this entity will be updated to
   * no longer include this entity, i.e. if you `em.delete(b1)`, then `author.books` will have
   * `b1` removed (if needed).
   *
   * This is done for all currently-loaded collections; i.e. technically unloaded collections
   * may still point to this entity. We defer unsetting these not-currently-loaded references
   * until `EntityManager.flush`, when we can make the async calls to load-and-unset them.
   */
  delete(entity: Entity): void;
  /**
   * Marks entities to be deleted.
   *
   * Any loaded collections that are currently "pointing to" this entity will be updated to
   * no longer include this entity, i.e. if you `em.delete(b1)`, then `author.books` will have
   * `b1` removed (if needed).
   *
   * This is done for all currently-loaded collections; i.e. technically unloaded collections
   * may still point to this entity. We defer unsetting these not-currently-loaded references
   * until `EntityManager.flush`, when we can make the async calls to load-and-unset them.
   */
  delete(entities: Entity[]): void;
  delete(entityOrArray: Entity | Entity[]): void {
    const entities = toArray(entityOrArray);
    // Notify plugins in the caller's context, before the trusted re-entry below, and before marking any
    // entity so that a plugin can deny the whole call by throwing.
    const { pluginManager } = getEmInternalApi(this);
    for (const entity of entities) if (!entity.isDeletedEntity) pluginManager.beforeDelete(entity);
    if (this.#hasVisibilityHook && !isInTrustedContext()) {
      return runInTrustedContext(() => this.#doDelete(entities));
    }
    this.#doDelete(entities);
  }

  /** Marks `entities` deleted and queues their cascades, after plugins have approved them. */
  #doDelete(entities: Entity[]): void {
    for (const entity of entities) {
      // Early return if already deleted.
      const alreadyMarked = getInstanceData(entity).markDeleted();
      if (!alreadyMarked) continue;
      // This monotonic flag lets find hot paths skip scanning results until a delete has ever happened in this EM.
      this.#hasAnyDeletes = true;
      // Any derived fields that read this entity will need recalc-d
      this.#rm.queueAllDownstreamFields(entity, "deleted");
      // Synchronously unhook the entity if the relations are loaded. Cascades are Joist's work, not the caller's,
      // so run them trusted, the same as the flush-time cascades, so plugins see them as trusted deletes.
      const cascades = getCascadeDeleteRelations(entity);
      if (cascades.length > 0 && !isInTrustedContext()) {
        runInTrustedContext(() => cascades.forEach((r) => r.maybeCascadeDelete()));
      } else {
        cascades.forEach((r) => r.maybeCascadeDelete());
      }
      // And queue the cascade deletes
      this.#pendingDeletes.push(entity);
    }
  }

  async assignNewIds() {
    let pendingEntities = this.#identityMap.entities.filter(
      (e) => e.isNewEntity && !e.isDeletedEntity && getDbId(e) === undefined,
    );
    await this.getLoader<Entity, Entity>("assign-new-ids", "global", async (entities) => {
      let todos = createTodos(entities);
      try {
        await this.driver.assignNewIds(this, todos);
      } finally {
        // Reset visibility b/c auth plugins often check ids; do this even after a partial failure.
        this.__api.pluginManager.visibilityVersion++;
      }
      // The driver assigns ids without calling `setField`. Register the entities before clearing caches so
      // `onInvalidate` callbacks can call `em.getEntity`, and pass each type's `id` field for hints watching `id`.
      const idFields = new Set<Field>();
      for (const e of entities) {
        this.#identityMap.registerDbId(e);
        idFields.add(getMetadata(e).allFields["id"]);
      }
      this.#cacheManager.invalidateFields(idFields);
      return entities;
    })
      .loadMany(pendingEntities)
      .catch(function assignNewIds(err) {
        throw appendStack(err, new Error());
      });
  }

  /**
   * Immediately assigns async defaults to `entities`.
   *
   * Normally async defaults wait until `em.flush` to run, because their async nature requires
   * an `await` / `Promise` to be evaluated, and `em.create` is synchronous.
   *
   * This `assignDefaults` methods like you move that up, and immediately invoke
   * any default logic against the `entities`.
   */
  async setDefaults(entities: Entity[]): Promise<void> {
    return runInTrustedContext(async () => {
      const suppressedTypeErrors: Error[] = [];
      const entitiesByType = groupBy(
        entities.filter((e) => e.isNewEntity),
        (e) => getMetadata(e),
      );
      await setAsyncDefaults(suppressedTypeErrors, this.ctx, entitiesByType);
    });
  }

  /**
   * Flushes the SQL for any changed entities to the database.
   *
   * If this is run outside of an existing transaction, it will `BEGIN` and `COMMIT`
   * a new transaction on every `.flush()` call so that all of the `INSERT`s/etc.
   * happen atomically. Pass `transaction: false` to skip this (see `FlushOptions.transaction`).
   *
   * If this is run within an existing transaction, i.e. `EntityManager.transaction`,
   * then it will only issue `INSERT`s/etc. and defer to the caller to `COMMIT`
   * the transaction.
   *
   * It returns entities that have changed (an entity is considered changed if it has been deleted, inserted, or updated)
   */
  async flush(flushOptions: FlushOptions = {}): Promise<Entity[]> {
    if (this.txn && flushOptions.dryRun) {
      throw new Error("Dry runs require their own transaction");
    }
    // `dryRun: true` and `in-memory-writes` promise to not change the database, so they need a transaction to roll back
    const alwaysRollback = flushOptions.dryRun === true || this.mode === "in-memory-writes";
    if (flushOptions.transaction === false && !this.txn && alwaysRollback) {
      throw new Error("Dry runs and in-memory-writes cannot use transaction: false");
    }
    const entities = await runInTrustedContext(() => this.#flush(flushOptions));
    return this.#filterVisible(entities);
  }

  async #flush(flushOptions: FlushOptions = {}): Promise<Entity[]> {
    if (this.mode === "read-only") throw new ReadOnlyError();
    if (this.#flushError !== undefined) throw new FailedFlushError(this.#flushError);

    const { skipValidation = false, dryRun = false, transaction = true } = flushOptions;

    this.#fl.startLock();
    const validateOnly = dryRun === "validate";
    if (validateOnly) this.#hasRunPreWriteValidation = true;

    const allFlushedEntities: Set<Entity> = new Set();
    let failedValidationRule = false;

    try {
      await this.#fl.allowWrites(async () => {
        // Cascade deletes now that we're async (i.e. to keep `em.delete` synchronous).
        // Also do this before calling `recalcPendingReactables` to avoid recalculating
        // fields on entities that will be deleted (and probably have unset/invalid FKs
        // that would NPE their logic anyway).
        await this.#flushDeletes();
        // Load collections and lazy fields that were set before they were loaded, so reactions see
        // everything those sets changed, and don't react to sets that didn't change anything.
        await this.#resolveSetsBeforeLoad();
        // Recalc before we run hooks, so the hooks will see the latest calculated values.
        await this.#rm.recalcPendingReactables("reactables", validateOnly);
      });

      const createdThenDeleted: Set<Entity> = new Set();
      // We'll only invoke hooks once/entity (the 1st time that entity goes through runHooksOnPendingEntities)
      const hooksInvoked: Set<Entity> = new Set();
      // Make sure two AsyncReactiveFields don't ping-pong each other forever
      let hookLoops = 0;
      let now = getNow();
      const suppressedDefaultTypeErrors: Error[] = [];

      // Make a lambda that we can invoke multiple times, if we loop for AsyncReactiveFields
      const runHooksOnPendingEntities = async (): Promise<Entity[]> => {
        if (hookLoops++ >= 10) throw new Error("runHooksOnPendingEntities has ran 10 iterations, aborting");

        // Resolve any pending o2m/m2m/lazy field sets (set() called before load — need to load from DB to diff),
        // i.e. from reactions in the RQF loop, before we look for dirty entities
        await this.#resolveSetsBeforeLoad();

        // Any dirty entities we find, even if we skipped firing their hooks on this loop
        const pendingFlush: Set<Entity> = new Set();
        // Subset of pendingFlush entities that we will run hooks on
        const pendingHooks: Set<Entity> = new Set();
        // Subset of pendingFlush entities that had hooks invoked in a prior `runHooksOnPendingEntities`
        const alreadyRanHooks = new Set<Entity>();

        findPendingFlushEntities(
          this.#maybePendingFlushEntities,
          hooksInvoked,
          pendingFlush,
          pendingHooks,
          alreadyRanHooks,
        );

        // Each RQF write needs a fresh row version, including writes in a rollback-only preview.
        if (alreadyRanHooks.size > 0) {
          maybeBumpUpdatedAt(this.#rm, createTodos(alreadyRanHooks), now);
        }

        // Run hooks in a series of loops until things "settle down"
        while (pendingHooks.size > 0) {
          await this.#fl.allowWrites(async () => {
            let todos = createTodos(pendingHooks);

            await setAsyncDefaults(suppressedDefaultTypeErrors, this.ctx, Todo.groupInsertsByTypeAndSubType(todos));
            if (dryRun !== "validate") maybeBumpUpdatedAt(this.#rm, todos, now);

            // Run our hooks
            for (const group of maybeSetupHookOrdering(todos)) {
              if (this.#hasRunPreWriteValidation) {
                await runPreWriteHooks(this.ctx, group, validateOnly);
              } else {
                await runHookOnTodos(this.ctx, "beforeCreate", group, ["inserts"]);
                await runHookOnTodos(this.ctx, "beforeUpdate", group, ["updates"]);
                await runHookOnTodos(this.ctx, "beforeFlush", group, ["inserts", "updates"]);
              }
            }

            // Call `setField` just to get the column marked as dirty if needed.
            // This can come after the hooks, b/c if the hooks read any of these
            // fields, they'd be via the synchronous getter and would not be stale.
            recalcSynchronousDerivedFields(todos);

            // The hooks could have deleted this-loop or prior-loop entities, so re-cascade again.
            // Reactions (the recalc below) can themselves `em.delete` entities, or set unloaded
            // collections/lazy fields, so keep draining until deletes, sets, and recalcs have settled.
            do {
              await this.#flushDeletes();
              // The hooks could have set collections or lazy fields before loading them, so resolve them before reacting
              await this.#resolveSetsBeforeLoad();
              // The hooks could have changed fields, so recalc again.
              await this.#rm.recalcPendingReactables("reactables", validateOnly);
            } while (this.#pendingDeletes.length > 0 || this.#hasSetsBeforeLoad);
            // We may have reactables that failed earlier, but will succeed now that hooks have been run and cascade
            // deletes have been processed
            if (this.#rm.hasPendingTypeErrors) {
              await this.#rm.recalcPendingTypeErrors();
              // We need to re-run reactables again if we dirtied something while retrying type errors
              if (this.#rm.needsRecalc("reactables"))
                await this.#rm.recalcPendingReactables("reactables", validateOnly);
            }

            for (const e of pendingHooks) hooksInvoked.add(e);
            pendingHooks.clear();
            // See if the hooks mutated any new, not-yet-hooksInvoked entities
            findPendingFlushEntities(
              this.#maybePendingFlushEntities,
              hooksInvoked,
              pendingFlush,
              pendingHooks,
              alreadyRanHooks,
            );
            // The final run of recalcPendingReactables could have left us with pending type errors and no entities in
            // pendingHooks.  If so, we need to re-run recalcPendingTypeErrors to get those errors to transition into
            // suppressed errors so that we will fail after simpleValidation.
            if (pendingHooks.size === 0 && this.#rm.hasPendingTypeErrors) await this.#rm.recalcPendingTypeErrors();
          });
        }
        // We might have invoked hooks that immediately deleted a new entity (weird but allowed);
        // if so, filter it out so that we don't flush it, but keep track for later fixing up
        // it's deleted bits in `__flags`.
        return [...pendingFlush].filter((e) => {
          const createThenDelete = e.isDeletedEntity && e.isNewEntity;
          if (createThenDelete) createdThenDeleted.add(e);
          return !createThenDelete;
        });
      };

      const { pluginManager } = getEmInternalApi(this);

      const runValidation = async (
        entityTodos: Record<string, Todo>,
        joinRowTodos: Record<string, JoinRowTodo>,
        validate: boolean,
      ) => {
        const changedEntities = entitiesFromTodos(entityTodos, joinRowTodos);
        try {
          this.#isValidating = true;
          await pluginManager.beforeValidate(changedEntities);
          if (validate) {
            // Regular rules run pre-flush, so `em.find*` would query stale data; block it and steer
            // users to `config.addCommitRule` (which runs post-flush). Only rules are restricted —
            // `afterValidation` hooks & plugins below are left free to query.
            this.#findRestricted = true;
            try {
              // Run simple rules first b/c it includes not-null/required rules, so that then when we run
              // `validateReactiveRules` next, the app's lambdas won't see fundamentally invalid entities & NPE.
              await validateSimpleRules(entityTodos);
              // After we've let any "author is not set" simple rules fail before prematurely throwing
              // the "of course that caused an NPE" `TypeError`s, if all the authors *were* valid/set,
              // and we still have TypeErrors (from derived valeus), they were real, unrelated errors
              // that the user should see.
              if (suppressedDefaultTypeErrors.length > 0) throw suppressedDefaultTypeErrors[0];
              await validateReactiveRules(this, this.#rm.logger, entityTodos, joinRowTodos);
            } catch (error) {
              // A validation rule can safely run again. Remember where the error came from so validate-only flush can retry.
              failedValidationRule = error instanceof ValidationErrors;
              throw error;
            } finally {
              this.#findRestricted = false;
            }
            await afterValidation(this.ctx, entityTodos);
          }
          await pluginManager.afterValidate(changedEntities);
        } finally {
          this.#isValidating = false;
        }
      };

      // Runs `addCommitRule`s, which look exactly like regular validation rules but fire here,
      // after the INSERT/UPDATE/DELETEs have hit the db (but before COMMIT), so that any
      // `em.find`s they make query the just-flushed/changed state within the transaction.
      const runCommitValidation = async (
        entityTodos: Record<string, Todo>,
        joinRowTodos: Record<string, JoinRowTodo>,
      ) => {
        // Drop the pre-flush find/query caches so commit rules' `em.find`s re-query and see the
        // just-flushed rows, instead of stale results cached earlier in this same flush.
        this.#dataloaders = {};
        this.#batchLoaders = {};
        this.#preloadedRelations = new Map();
        try {
          // `isValidating` keeps derived-field reads from creating (now-unflushable) dirty state.
          this.#isValidating = true;
          await validateSimpleRules(entityTodos, (meta) => meta.simpleCommitRules!);
          await validateReactiveRules(
            this,
            this.#rm.logger,
            entityTodos,
            joinRowTodos,
            (meta) => meta.reactiveCommitRules!,
          );
        } finally {
          this.#isValidating = false;
        }
      };

      // Commit rules run once, at the end, over just the flushed entities/join-rows whose type has
      // commit rules (see `meta.hasCommitRules`). We accumulate that subset here as we flush — deduping
      // across the RQF loop below (which resets entity dirty-state) — so we neither keep every todo
      // nor re-scan/merge them afterwards; apps without commit rules leave these empty and pay ~nothing.
      const commitRuleTodos: Record<string, Todo> = {};
      const commitRuleJoinRowTodos: Record<string, JoinRowTodo> = {};
      const commitRuleSeen = new Set<unknown>();
      function collectCommitRuleTodos(
        entityTodos: Record<string, Todo>,
        joinRowTodos: Record<string, JoinRowTodo>,
      ): void {
        if (skipValidation) return;
        for (const todo of Object.values(entityTodos)) {
          if (!todo.metadata.hasCommitRules) continue;
          for (const key of ["inserts", "updates", "deletes"] as const) {
            for (const e of todo[key]) {
              if (!commitRuleSeen.has(e)) {
                commitRuleSeen.add(e);
                getTodo(commitRuleTodos, e)[key].push(e);
              }
            }
          }
        }
        for (const [table, todo] of Object.entries(joinRowTodos)) {
          if (!todo.m2m.meta.hasCommitRules && !todo.m2m.otherMeta?.hasCommitRules) continue;
          const into = (commitRuleJoinRowTodos[table] ??= { ...todo, newRows: [], deletedRows: [] });
          for (const key of ["newRows", "deletedRows"] as const) {
            for (const r of todo[key]) {
              if (!commitRuleSeen.has(r)) {
                commitRuleSeen.add(r);
                into[key].push(r);
              }
            }
          }
        }
      }

      // Run hooks (in iterative loops if hooks mutate new entities) on pending entities
      let entitiesToFlush = await runHooksOnPendingEntities();
      for (const e of entitiesToFlush) allFlushedEntities.add(e);

      // Recreate todos now that we've run hooks and recalculated fields so know
      // the full set of entities that will be INSERT/UPDATE/DELETE-d in the database.
      let entityTodos = createTodos(entitiesToFlush);
      let joinRowTodos = combineJoinRows(this.#joinRows);

      await runValidation(entityTodos, joinRowTodos, !skipValidation);
      this.#rm.throwIfAnySuppressedTypeErrors();
      if (suppressedDefaultTypeErrors.length > 0) throw suppressedDefaultTypeErrors[0];

      // A validate-only dry run stops here, before any RQF loops/etc.
      if (dryRun === "validate") return [...allFlushedEntities];

      // Tracks ORM-managed fields updated during flush without calling `setField` (currently driver-assigned `id`s).
      // Stays `undefined` on a no-op flush; becomes a (possibly empty) `Set` once the write block runs so `onFlush`
      // also resets any-write caches that depend on `isNewEntity` flipping in `resetAfterFlushed()`.
      let ormManagedChangedFields: Set<Field> | undefined;
      if (
        Object.keys(entityTodos).length > 0 ||
        Object.keys(joinRowTodos).length > 0 ||
        this.#rm.hasPendingCommitTransitions() ||
        this.#readSet.size > 0 ||
        this.#forceTransaction ||
        dryRun
      ) {
        const checkedReads = new Set<EntityW>();
        // If we're already in a transaction, the driver reuses it, even if the caller passed `transaction: false`
        const useTransaction = transaction || !!this.txn;
        // Only commit a transaction that this flush opens. If the caller already opened one, i.e. with `em.transaction`,
        // they may do more work before they commit it.
        const flushOwnsTransaction = transaction && !this.txn;
        /** Returns whether we need to run anything between the current writes and `COMMIT`. */
        const hasWorkBeforeCommit = (): boolean =>
          // Dry runs and in-memory writes roll back, so they must never commit. The other checks find code that has to
          // see the writes before `COMMIT`, or that can still fail the flush, i.e. a commit rule.
          !!dryRun ||
          this.mode === "in-memory-writes" ||
          this.#readSet.size > 0 ||
          this.#rm.hasPendingReactiveQueries() ||
          this.#rm.hasPendingCommitTransitions() ||
          this.#hooks.beforeCommit.length > 0 ||
          pluginManager.hasHook("afterWrite") ||
          Object.keys(commitRuleTodos).length > 0 ||
          Object.keys(commitRuleJoinRowTodos).length > 0 ||
          anyHasBeforeCommitHooks(allFlushedEntities);
        const writeTodos = async (_txn?: unknown, begun?: Promise<unknown>) => {
          do {
            if (this.#readSet.size > 0) await checkReadDrift(this, this.#readSet, allFlushedEntities, checkedReads);
            if (Object.keys(entityTodos).length > 0 || Object.keys(joinRowTodos).length > 0) {
              // If `em.txn` is unset, drivers write without a transaction, so make sure the caller asked for that
              if (useTransaction && !this.txn) fail("Expected EntityManager.txn to be set");
              // Collect the entities and join rows with commit rules before we call `flush`, because
              // `hasWorkBeforeCommit` checks whether we collected any. If we collected them later, we'd commit before
              // their rules run. The RQF loop also resets these todos.
              collectCommitRuleTodos(entityTodos, joinRowTodos);
              // If we don't need to run anything else before `COMMIT`, let the driver send it with these writes
              const commit = flushOwnsTransaction && !hasWorkBeforeCommit();
              await this.driver.flush(this, entityTodos, joinRowTodos, commit);
              // The driver may have already committed, so don't run anything else that expects an open transaction.
              // `hasWorkBeforeCommit` just checked that there isn't anything else to run.
              if (commit) return;
            }
            // The code below may do work that we can't roll back, i.e. send an email. If `BEGIN` or an `afterBeginSql`
            // statement failed, throw before we call it. After any writes, this doesn't wait for another reply.
            await begun;
            // Now that we've flushed, we can let plugins know what we've done.
            pluginManager.afterWrite(entityTodos, joinRowTodos);
            // And we can look for ReactiveQueries that need to be recalculated
            if (this.#rm.hasPendingReactiveQueries()) {
              // Reset all flushed entities to we only flush net-new changes
              for (const e of entitiesToFlush) {
                if (e.isNewEntity && !e.isDeletedEntity) this.#identityMap.registerDbId(e);
                getInstanceData(e).resetForRqfLoop();
              }
              // Actually do the recalc
              await this.#fl.allowWrites(async () => {
                await this.#rm.recalcPendingReactables("reactiveQueries");
                // If any ReactiveFields depended on AsyncReactiveFields, go ahead and calc those now
                await this.#rm.recalcPendingReactables("reactables");
              });
              // Give the next persisted write iteration its own row version.
              now = getNow();
              // See if any RQFs actually changed any entities. If they did, run the hooks on them.
              entitiesToFlush = await runHooksOnPendingEntities();
              for (const e of entitiesToFlush) allFlushedEntities.add(e);
              // Recreate `entityTodos` against the only-the-just-changed entities
              entityTodos = createTodos(entitiesToFlush);
              joinRowTodos = combineJoinRows(this.#joinRows);
              await runValidation(entityTodos, joinRowTodos, true);
              this.#rm.throwIfAnySuppressedTypeErrors();
            } else {
              // Exit the loop
              entityTodos = {};
            }
          } while (Object.keys(entityTodos).length > 0);
          // Now that all SQL has hit the db (but before COMMIT), run any `addCommitRule`s so their
          // `em.find`s see the changed state. `commitRuleTodos` is only non-empty if a flushed entity
          // actually has commit rules, so apps without them skip this (and its logging) entirely.
          if (Object.keys(commitRuleTodos).length > 0 || Object.keys(commitRuleJoinRowTodos).length > 0) {
            // Make just-inserted entities findable by id (like the RQF loop does) so commit rules'
            // `em.find`s return these same instances rather than hydrating duplicate ones.
            for (const e of allFlushedEntities) {
              if (e.isNewEntity && !e.isDeletedEntity) this.#identityMap.registerDbId(e);
            }
            await runCommitValidation(commitRuleTodos, commitRuleJoinRowTodos);
          }
          // Run `beforeCommit once right before COMMIT
          if (!dryRun) await beforeCommit(this.ctx, allFlushedEntities);
          await this.#rm.runCommitTransitions();
          // Commit rules and callbacks can assert dependencies after the last write loop.
          if (this.#readSet.size > 0) await checkReadDrift(this, this.#readSet, allFlushedEntities, checkedReads);
          if (this.mode === "in-memory-writes" || dryRun) {
            throw new InMemoryRollbackError();
          }
        };

        if (useTransaction) {
          await this.driver.transaction(this, writeTodos);
        } else {
          await writeTodos();
        }

        // TODO: This is really "after flush" if we're being called from a transaction that
        // is going to make multiple `em.flush()` calls?
        await afterCommit(this.ctx, allFlushedEntities);

        // Update the `InstanceData` to reflect the new state
        // Collect `id` fields for newly saved entities so caches watching `id` reset without `setField`
        ormManagedChangedFields = new Set<Field>();
        for (const e of allFlushedEntities) {
          const instanceData = getInstanceData(e);
          if (e.isNewEntity && !e.isDeletedEntity) {
            this.#identityMap.registerDbId(e);
            // The driver might have just assigned this entity's id
            ormManagedChangedFields.add(instanceData.metadata.allFields["id"]);
          }
          instanceData.resetAfterFlushed();
          // Our own completed deletions have no remaining row version to protect.
          if (e.isDeletedEntity) this.#readSet.delete(e);
          // Reset AsyncQueryProperties since DB state may have changed
          const relations = stateOf(e).__relations;
          if (relations) {
            for (const rel of Object.values(relations)) {
              if (rel instanceof AsyncPropertyImpl) rel.resetAfterFlush();
            }
          }
        }
        // `resetAfterFlushed` marks new entities as saved without calling `setField`. Reset visibility b/c auth plugins
        // often treat new entities differently. We call `invalidateFields` below to reset the other caches.
        this.__api.pluginManager.visibilityVersion++;
        // Update the joinRows refs to reflect the new state
        for (const joinRow of Object.values(joinRowTodos)) {
          joinRow.resetAfterFlushed();
        }
        const { mutatedCollections } = getEmInternalApi(this);
        for (const o2m of mutatedCollections.values()) {
          o2m.resetAddedRemoved();
        }
        mutatedCollections.clear();

        // Reset the find/preload caches b/c data will have changed in the db
        this.#dataloaders = {};
        this.#batchLoaders = {};
        this.#preloadedRelations = new Map();
      }

      // Fixup the `deleted` field on entities that were created then immediately deleted
      for (const e of createdThenDeleted) {
        getInstanceData(e).fixupCreatedThenDeleted();
        this.#readSet.delete(e);
      }
      this.#merging?.clear();

      // Clear reactivity before invalidating caches so `onInvalidate` callbacks see `isMaybePendingRecalc === false`.
      this.#rm.clear();
      // Drop stale-read tracking, increment `loadVersion` (so downstream fields re-check `isLoadedForRecalc` even on a no-op
      // flush), and invalidate any ORM-managed fields updated during flush.
      this.#cacheManager.onFlush(ormManagedChangedFields);
      return [...allFlushedEntities].sort((a, b) => getInstanceData(a).entityIndex - getInstanceData(b).entityIndex);
    } catch (e) {
      // A failed flush may have already run reactions, hooks, or SQL, so we don't try to resume from it
      // Rules will run again, and a rejected guard has requeued its wave. A callback may have partially run.
      const canRetry = dryRun === "validate" && (failedValidationRule || e instanceof TransitionGuardErrors);
      if (!(e instanceof InMemoryRollbackError) && !canRetry) this.#flushError = e;
      if (e instanceof RecursiveCycleError) {
        const entity = e.entities[0];
        // Look up a custom cycle message — check both the exact field name and its opposite
        // direction, since the cycle may be detected from either side (e.g. walking
        // childrenRecursive during reactive hint reversal when parentsRecursive was configured).
        for (const meta of getBaseAndSelfMetas(getMetadata(entity))) {
          const messageFn =
            meta.config.__data.cycleMessages[e.fieldName] ??
            meta.config.__data.cycleMessages[((entity as any)[e.fieldName] as any)?.otherFieldName];
          if (messageFn) {
            throw new ValidationErrors([{ entity, message: messageFn(entity, e.entities) }]);
          }
        }
      }
      // node-pg keeps the DETAIL line (i.e. "Key (identity_id, final_id)=(102591, null) already exists")
      // on a separate `detail` field, so keep it to suffix onto messages to help debugging.
      const detail = e && typeof e === "object" && "detail" in e && typeof e.detail === "string" ? e.detail : undefined;
      // node-pg and PostgreJS put the constraint name on `constraint`; postgres.js uses `constraint_name`.
      const constraint =
        e && typeof e === "object"
          ? "constraint" in e && typeof e.constraint === "string"
            ? e.constraint
            : "constraint_name" in e && typeof e.constraint_name === "string"
              ? e.constraint_name
              : undefined
          : undefined;
      if (constraint) {
        const message = constraintNameToValidationError[constraint];
        if (message) {
          const errors = new ValidationErrors(message);
          // Keep the user-facing `errors[].message` pretty, but suffix the DETAIL onto the top-level
          // `message` so the debugging context survives into logs/stack traces.
          if (detail) errors.message = `${message} — ${detail}`;
          throw errors;
        }
      }
      if (e instanceof InMemoryRollbackError) {
        // Rollback leaves entities/join rows marked as already written.
        // Reject another flush instead of resetting a disposable preview EM.
        if (dryRun === true) this.#flushError = e;
        return [...allFlushedEntities].sort((a, b) => getInstanceData(a).entityIndex - getInstanceData(b).entityIndex);
      }
      // For raw (non-pretty) pg errors, fold the DETAIL into `message` so it survives into logs.
      if (detail && e instanceof Error) {
        e.message = `${e.message} — ${detail}`;
      }
      throw e;
    } finally {
      this.#rm.clearSuppressedTypeErrors();
      this.#fl.releaseLock();
      resetFactoryCreated();
    }
  }

  /**
   * A very simple toJSON.
   *
   * This is not really meant to be useful, it's to prevent huge/circular output if
   * an EntityManager accidentally ends up getting logged to something like pino that
   * over-zealous toJSONs anything it touches.
   */
  public toJSON(): string {
    return `<EntityManager ${this.entities.length}>`;
  }

  /**
   * For all entities in the current `EntityManager`, load their latest data from the database.
   *
   * This is primarily useful in tests, i.e. having 1 `EntityManager` with some test data, running business
   * logic in a dedicated `EntityManager`, and then `refresh`-ing the test data `EntityManager` to assert
   * against the latest values.
   *
   * This works with primitive fields as well as references and collections.
   *
   * TODO Newly-found collection entries will not have prior load hints applied to this, unless using
   * `deepLoad` which should only be used by tests to avoid loading your entire database in memory.
   */
  async refresh(opts?: { deepLoad?: boolean }): Promise<void>;
  async refresh(entity: EntityW): Promise<void>;
  async refresh(entities: ReadonlyArray<EntityW>): Promise<void>;
  async refresh(param?: EntityW | ReadonlyArray<EntityW> | { deepLoad?: boolean }): Promise<void> {
    this.#isRefreshing = true;
    this.#dataloaders = {};
    this.#batchLoaders = {};
    this.#preloadedRelations = new Map();
    try {
      const deepLoad = param && "deepLoad" in param && param.deepLoad;
      let todo: EntityW[] =
        param === undefined
          ? [...this.#identityMap.entities]
          : Array.isArray(param)
            ? [...param]
            : isEntity(param)
              ? [param]
              : [...this.#identityMap.entities];
      const done = new Set<EntityW>();
      while (todo.length > 0) {
        const copy = todo;
        copy.forEach((e) => done.add(e));
        todo = [];

        // `em.populate` can load an m2o target without instantiating the m2o reference object.
        // Call `getRelationEntries` *before* refreshing each entity's row from the database so it
        // forcefully instantiates uncreated m2os and checks `isLoaded` against the pre-refresh FKs.
        // Otherwise, if `em.populate(b1, "author")` loaded `a1` without creating `b1.author` and
        // another process updated `author_id` to an unloaded `a2`, refreshing `b1`'s row first would
        // make `b1.author.isLoaded` return false and skip loading `a2`.
        const entitiesToRefresh = copy
          .filter((e) => getDbId(e) !== undefined && !e.isDeletedEntity)
          .map((entity) => ({
            entity,
            relations: getRelationEntries(entity).filter((entry) => deepLoad || entry[1].isLoaded),
          }));
        const hasPreloader = this.__api.preloader !== undefined;
        await Promise.all(
          entitiesToRefresh.map((entry) => {
            const { entity, relations } = entry;
            const dbId = getDbId(entity)!;
            const loader = loadBatchLoader(this, getMetadata(entity), true);
            // Pass loaded/all relation names as a hint only when the preloader can inject JOINs
            const load = hasPreloader
              ? loader.load({ dbIds: [dbId], hint: relations.map((rel) => rel[0]) })
              : loader.load(dbId);
            return load.catch(function refresh(err) {
              throw appendStack(err, new Error());
            });
          }),
        );

        // Then refresh any loaded relations (the loadBatchLoader only hydrates the entity
        // data, it doesn't get each relation into a loaded state.)
        const [custom, builtin] = partition(
          entitiesToRefresh
            .filter((entry) => !isDeleted(entry.entity))
            .flatMap((entry) => entry.relations.map((rel) => rel[1])),
          isCustomRelation,
        );
        // Call `.load` on builtin relations first, because if we hit an already-loaded custom relation
        // first, it will call `.get` internally, and might access built-in relations that we've not had a
        // chance to `.load()` yet.
        await Promise.all(
          builtin.map((r) => {
            // If the relation is already loaded, we need to go through .load({ forceReload }), otherwise
            // use preload to avoid the promise.
            if (r.isPreloaded && !r.isLoaded) {
              r.preload();
              return undefined;
            } else {
              return r.load({ forceReload: true });
            }
          }),
        );
        await Promise.all(custom.map((r) => r.load({ forceReload: true })));

        // If deep loading, get all entity/entities in the relation and push them on the list
        if (deepLoad) {
          todo.push(
            // We skip recursing into CustomCollections and CustomReferences and PersistedAsyncReferencesImpl for two reasons:
            // 1. It can be tricky to ensure `{ forceReload: true }` is passed all the way through their custom load
            // implementations, and so it's easy to have `.get` accidentally come across a not-yet-loaded collection, and
            // 2. Any custom load functions should use the underlying o2m/m2o/etc relations anyway, so if we crawl/refresh
            // those, then when the user calls `.get` on custom collections/references, they should be talking to always-loaded
            // relations, w/o us having to tackle the tricky bookkeeping problem passing `forceReload` all through their
            // custom load function + any other collections they call.
            ...builtin
              .filter((r) => "get" in r)
              .map((r) => (r as any).get)
              .flatMap((value) => (Array.isArray(value) ? value : [value]))
              .filter((value) => isEntity(value) && !done.has(value as Entity)),
          );
        }
      }
    } finally {
      this.#isRefreshing = false;
      // `takePreloadedRelation` leaves entries cached during `em.refresh`. Clear the map here so they cannot
      // leak or serve stale rows to later loads.
      this.#preloadedRelations = new Map();
    }
  }

  public get numberOfEntities(): number {
    return this.entities.length;
  }

  /** Canonical identity lookup for Unit of Work deduplication, independent of public visibility. */
  #getEntity<T extends EntityW>(id: string): T | undefined {
    return this.#identityMap.get(id) as T | undefined;
  }

  /** Resolves a stored m2o (`DbId`) or poly (`TaggedId`) field value to its loaded entity, or `undefined`. */
  #resolveStoredEntity(field: ManyToOneField | PolymorphicField, value: unknown): Entity | undefined {
    if (value === undefined || isEntity(value)) return value as Entity | undefined;
    return field.kind === "poly"
      ? this.#identityMap.get(value as string)
      : this.#identityMap.getByDbId(field.otherMetadata(), value as DbId);
  }

  /**
   * Takes a result `row` from a custom query and maps the db values into a new-or-existing domain object for that row.
   *
   * The `overwriteExisting` controls whether `row`'s values should overwrite the existing fields on
   * an entity. By default this is true, as we assume the user calling this means they know the DB has
   * updated values that should be put into the entities. A few internal callers set this to false,
   * i.e. when we're loading collections and have db results that are potentially stale compared to
   * the WIP entity state.
   */
  public hydrate<T extends EntityW>(
    type: MaybeAbstractEntityConstructor<T>,
    rows: readonly any[],
    options?: { overwriteExisting?: boolean },
  ): T[] {
    return this.#filterVisible(this.#hydrateCanonical(type, rows, options));
  }

  /** @internal Hydrates complete state for ORM loaders without applying public visibility. */
  #hydrateCanonical<T extends EntityW>(
    type: MaybeAbstractEntityConstructor<T>,
    rows: readonly any[],
    options?: { overwriteExisting?: boolean },
  ): T[] {
    return this.hydrateFromRowData(type, new PojoRowData(rows), options);
  }

  /**
   * Like {@link hydrate}, but reads rows from a {@link RowData} (a lazy query result from the
   * driver) instead of an array of POJO rows.
   *
   * Joist's find loaders call this internally, usually through
   * `EntityManagerInternalApi.hydrateAndFinalize`. For each newly hydrated or overwritten entity,
   * this method calls `rowData.retain` so the caller can later compact the result with `finalize`.
   */
  public hydrateFromRowData<T extends EntityW>(
    type: MaybeAbstractEntityConstructor<T>,
    rowData: RowData,
    options?: { overwriteExisting?: boolean },
  ): T[] {
    const maybeBaseMeta = getMetadata(type);
    const overwriteExisting = options?.overwriteExisting === true;

    const count = rowData.rowCount;
    const entities = new Array(count);
    // Look up each row's entity in the root type's map by `DbId` (see `IdentityMap.ofType`).
    const loaded = this.#identityMap.ofType(maybeBaseMeta);
    const expectedIdType = maybeBaseMeta.idDbType === "int" ? "number" : "string";
    let hasNewEntity = false;
    let refreshedMetas: Set<EntityMetadata> | undefined;
    for (let i = 0; i < count; i++) {
      const rawId = rowData.get(i, "id");
      if (typeof rawId !== expectedIdType) {
        fail(
          rawId === undefined || rawId === null
            ? "No id column was available"
            : `Expected ${expectedIdType} id for ${maybeBaseMeta.type}, got ${typeof rawId}`,
        );
      }
      const dbId = rawId as DbId;
      // See if this is already in our UoW
      let entity = loaded.get(dbId) as unknown as T;
      if (!entity) {
        // Look for __class from the driver telling us which subtype to instantiate
        const meta = findConcreteMeta(maybeBaseMeta, rowData, i);
        // Pass `isNew: false` because this entity is already in the database
        entity = newEntity(this, asConcreteCstr(meta.cstr), false) as T;
        const instanceData = getInstanceData(entity);
        instanceData.rowData = rowData;
        instanceData.rowIndex = i;
        rowData.retain?.(i);
        // Register the entity by `DbId` and leave `data.id` unset so `__values` stays empty
        // until a caller reads `id`.
        loaded.set(dbId, entity as any);
        this.#doRegister(entity as any, meta);
        hasNewEntity = true;
      } else if (overwriteExisting) {
        // Usually if the entity already exists, we don't write over it, but in this case we assume that
        // `EntityManager.refresh` is telling us to explicitly load the latest data.
        // First swap out the old row with the new row
        const instanceData = getInstanceData(entity);
        instanceData.rowData = rowData;
        instanceData.rowIndex = i;
        rowData.retain?.(i);
        // And then only refresh the data keys that have already been serde-d from rows
        // (this keeps us from deserializing data out of rows that we don't need).
        const { data } = instanceData;
        const dataKeys = Object.keys(data);
        // `id` can never change, so it never needs refreshing
        if (dataKeys.length > ("id" in data ? 1 : 0)) {
          const allFields = getMetadata(entity).allFields;
          // For existing entities this is exactly `changes.fieldsWithoutRelations`, minus the proxy allocation
          const changedFields: string[] = instanceData.isNewEntity
            ? (entity as any).changes.fieldsWithoutRelations
            : Object.keys(instanceData.originalData);
          for (const fieldName of dataKeys) {
            if (fieldName === "id") continue;
            const field = allFields[fieldName];
            const serde = field.serde ?? fail(`Missing serde for ${fieldName}`);
            data[fieldName] = serde.fromRow(rowData, i);
            // Make the field look not-dirty
            if (changedFields.includes(fieldName)) {
              instanceData.markFieldClean(fieldName);
            }
          }
        }
        (refreshedMetas ??= new Set()).add(instanceData.metadata);
      }
      entities[i] = entity;
    }

    // Invalidate caches after swapping every row so `onInvalidate` callbacks see the refreshed data
    // and Joist resets each type only once. Track each row's concrete metadata rather than
    // `maybeBaseMeta` so Joist also clears caches that watch subtype fields or subtype reactables.
    if (refreshedMetas) {
      this.#cacheManager.invalidateEntities(refreshedMetas);
    }
    // Adding an entity makes many-to-one references to it loaded before a caller calls `load()`.
    // I.e. once a1 is in memory, `b1.author.isLoaded` is true, so `b1.search` can recalculate.
    // Refreshed rows already invalidated their cache targets and incremented `loadVersion` via `invalidateEntities` above.
    if (hasNewEntity) {
      this.#cacheManager.onAnyLoad();
    }

    return entities;
  }

  /**
   * Protects read dependencies at every subsequent flush for this EntityManager's lifetime.
   *
   * New entities are enrolled immediately and checked after persistence. Written entities use oplocks instead. Types without updatedAt
   * cannot be protected. A drift requires retrying the whole unit of work in a fresh EM.
   */
  assertUnchanged(entity: EntityW): void;
  assertUnchanged(entities: readonly EntityW[]): void;
  assertUnchanged(entityOrEntities: EntityW | readonly EntityW[]): void {
    const entities = isEntity(entityOrEntities) ? [entityOrEntities] : entityOrEntities;
    for (const entity of entities) {
      if (this.#readSet.has(entity)) continue;
      if (entity.em !== this) throw new Error("assertUnchanged requires entities from this EntityManager");
      if (!getBaseMeta(getMetadata(entity)).timestampFields?.updatedAt) {
        throw new Error(`assertUnchanged requires updatedAt on ${entity}`);
      }
      this.#readSet.add(entity);
    }
  }

  /**
   * Mark an entity as needing to be flushed regardless of its state.
   *
   * This will:
   *
   * - Bump the entity's `updated_at` timestamp (if available),
   * - Run `beforeUpdate` and `beforeFlush` hooks.
   */
  public touch(entity: EntityW): void;
  public touch(entities: EntityW[]): void;
  public touch(entityOrEntities: EntityW | EntityW[]): void {
    for (const entity of toArray(entityOrEntities)) {
      getInstanceData(entity).markTouched();
    }
  }

  /**
   * Recalculates an entity's reactive fields or explicitly runs a named reaction.
   *
   * You shouldn't need to call this unless the derived fields have drifted from the underlying data, which
   * should only happen if:
   *
   * - The underlying data was changed by a raw SQL query, or
   * - You've changed the field's business logic and want to update the database to the latest value.
   *
   * Pass `reactionName` to run only that named reaction on each entity. You can also trigger a recalc for
   * specific fields by calling `.load({ forceReload: true })` on the property, i.e.
   * `author.numberOfBooks.load({ forceReload: true })`. This `recalc` method is just a helper method to
   * recalc all derived fields on the given entity/entities.
   */
  public recalc(entity: EntityW): Promise<void>;
  public recalc(entities: EntityW[]): Promise<void>;
  public recalc(entity: EntityW, reactionName: string): Promise<void>;
  public recalc(entities: EntityW[], reactionName: string): Promise<void>;
  public async recalc(entityOrEntities: EntityW | EntityW[], reactionName?: string): Promise<void> {
    const entities = toArray(entityOrEntities).filter((entity) => !entity.isDeletedEntity);
    if (reactionName !== undefined) {
      // Resolve every reaction before invoking any of them so a mixed list cannot partially run.
      const reactions = entities.map((entity) => {
        const reaction = getBaseAndSelfMetas(getMetadata(entity))
          .flatMap((meta) => meta.config.__data.reactions)
          .find((reaction) => reaction.name === reactionName);
        return reaction ?? fail(`Reaction '${reactionName}' not found on ${getMetadata(entity).type}`);
      });
      await runInTrustedContext(() =>
        Promise.allSettled(reactions.map((reaction, i) => reaction.fn(entities[i], this.ctx))).then(failIfAnyRejected),
      );
      // Finding the downstream fields can cross entities that this caller can't view, as it can in `em.flush`
      await runInTrustedContext(() => this.#rm.recalcPendingReactables("reactables"));
      return;
    }

    // Look for async reactive fields
    const relations = entities.flatMap((entity) =>
      Object.values(getMetadata(entity).allFields)
        .filter((f) => "derived" in f && f.derived === "async")
        .map((field) => (entity as any)[field.fieldName]),
    );
    // Use forceReload: true to recalc against the latest data in the database
    // This intentionally mirrors ReactionsManager.recalcPendingReactables's NoIdError retry. These direct relations
    // are not ReactiveActions, and all failures except NoIdError are returned directly to the caller.
    const results = await Promise.allSettled(relations.map((r: any) => r.recalc({ forceReload: true })));
    const relationsPendingAssignedIds: any[] = [];
    const failures: any[] = [];
    results.forEach((result, i) => {
      if (result.status === "rejected") {
        if (result.reason instanceof NoIdError) {
          relationsPendingAssignedIds.push(relations[i]);
        } else {
          failures.push(result.reason);
        }
      }
    });
    if (relationsPendingAssignedIds.length > 0) {
      await this.assignNewIds();
      const retryResults = await Promise.allSettled(
        relationsPendingAssignedIds.map((r: any) => r.recalc({ forceReload: true })),
      );
      retryResults.forEach((result) => {
        if (result.status === "rejected") {
          failures.push(result.reason);
        }
      });
    }
    if (failures.length > 0) throw failures[0];

    // And also sync reactive fields
    entities.flatMap((entity) =>
      Object.values(getMetadata(entity).allFields)
        .filter((f) => "derived" in f && f.derived === "sync")
        .forEach((field) => {
          // This will be a noop if the value is the same
          setField(entity, field.fieldName, (entity as any)[field.fieldName]);
        }),
    );

    // `.recalc()` recalculated the immediate relations, go ahead and recalc any downstream reactables.
    // We'll still defer AsyncReactiveFields to the em.flush loop.
    // Finding the downstream fields can cross entities that this caller can't view, as it can in `em.flush`.
    await runInTrustedContext(() => this.#rm.recalcPendingReactables("reactables"));
  }

  /** Registers a hook to run before the transaction begins. */
  public beforeBegin(fn: HookFn<TX>, opts: EntityManagerHookOptions = {}) {
    this.#hooks.beforeBegin.push(fn);
    this.#forceTransaction ||= opts.forceTransaction ?? false;
  }

  /**
   * Registers SQL to run after the transaction begins, i.e. to tell an audit trigger who the current user is.
   *
   * ```ts
   * em.afterBeginSql(() => [sql`select set_config('app.user_id', ${String(userId)}, true)`]);
   * ```
   *
   * This is faster than `afterBeginAsync`, because `em.flush` doesn't wait for the SQL to finish before it sends its
   * next statement. (`PostgreJsDriver` does wait if a value isn't a string, number, boolean, or null.) `fn` can't be
   * `async`, so if it needs to `await` something, use `afterBeginAsync` instead.
   */
  public afterBeginSql(fn: AfterBeginSqlFn, opts: EntityManagerHookOptions = {}) {
    this.#hooks.afterBeginSql.push(fn);
    this.#forceTransaction ||= opts.forceTransaction ?? false;
  }

  /**
   * Registers a hook to run after the transaction begins, i.e. to run a query and use its result.
   *
   * This makes each `em.flush` slower, because it waits for `BEGIN`, and then for `fn`, before it sends any writes. If
   * `fn` only sends SQL, use `afterBeginSql` instead.
   */
  public afterBeginAsync(fn: HookFn<TX>, opts: EntityManagerHookOptions = {}) {
    this.#hooks.afterBeginAsync.push(fn);
    this.#forceTransaction ||= opts.forceTransaction ?? false;
  }

  /** Registers a hook to run before the transaction commits. */
  public beforeCommit(fn: HookFn<TX>, opts: EntityManagerHookOptions = {}) {
    this.#hooks.beforeCommit.push(fn);
    this.#forceTransaction ||= opts.forceTransaction ?? false;
  }

  /** Registers a hook to run after the transaction commits. */
  public afterCommit(fn: HookFn<TX>, opts: EntityManagerHookOptions = {}) {
    this.#hooks.afterCommit.push(fn);
    this.#forceTransaction ||= opts.forceTransaction ?? false;
  }
  /**
   * Returns an EntityManager-scoped (i.e. request scoped) data loader.
   *
   * @param operation the operation being batched, i.e. `load` or `o2m-load`, to avoid clashing batch keys
   *   across fundamentally different operations
   * @param batchKey for a given operation, i.e. `load`, a batch key `Author` to batch all Author loads together
   * @param fn the batch load function, i.e. that will accept all `.load(...)`-d Author ids to load as a single db call
   * @param opts optional DataLoader options
   * @returns a DataLoader scoped to the `operation` + `batchKey` combination
   */
  public getLoader<K, V, C = K>(
    operation: string,
    batchKey: string,
    fn: BatchLoadFn<K, V>,
    opts?: Options<K, V, C>,
  ): DataLoader<K, V, C> {
    // If we wanted to, if not in a transaction, we could potentially do lookups against a global cache,
    // to achieve cross-request batching. Granted we'd need all DataLoaders to have caching disabled, see:
    // https://github.com/joist-orm/joist-orm/issues/629
    const loadersForKind = (this.#dataloaders[operation] ??= {});
    return getOrSet(loadersForKind, batchKey, () => new DataLoader(fn, opts));
  }

  /**
   * Like `getLoader`, but returns a `BatchLoader` where all callers in the same tick
   * share a single `Promise<void>` instead of getting per-key promises.
   *
   * The batch function should write results via side channels (e.g. `setPreloadedRelation`).
   */
  public getBatchLoader<K>(operation: string, batchKey: string, fn: (keys: K[]) => Promise<void>): BatchLoader<K> {
    const loadersForKind = (this.#batchLoaders[operation] ??= {});
    return getOrSet(loadersForKind, batchKey, () => new BatchLoader(fn));
  }

  public toString(): string {
    return "EntityManager";
  }

  /**
   * Loads collections and lazy fields that were set before they were loaded.
   *
   * These sets only know what they changed once the db values are loaded, i.e. which children
   * an `o2m.set` removed, or whether a `LazyField.set` changed the column at all. So `em.flush`
   * calls this before each pass of reactions, and before it looks for dirty entities.
   */
  async #resolveSetsBeforeLoad(): Promise<void> {
    const { pendingLoads, pendingLazyFields } = getEmInternalApi(this);
    const collections = [...pendingLoads];
    const lazyFields = [...pendingLazyFields];
    pendingLoads.clear();
    pendingLazyFields.clear();
    await Promise.all([
      ...collections.map((c) => c.load()),
      ...lazyFields.map((lazyField) => lazyField.resolveSetBeforeLoad()),
    ]);
  }

  /** Whether any collections or lazy fields were set before they were loaded, and still need resolving. */
  get #hasSetsBeforeLoad(): boolean {
    const { pendingLoads, pendingLazyFields } = getEmInternalApi(this);
    return pendingLoads.size > 0 || pendingLazyFields.size > 0;
  }

  /** Recursively cascades any pending deletions. */
  async #flushDeletes(): Promise<void> {
    let entities = this.#pendingDeletes;
    if (entities.length === 0) return;
    this.#pendingDeletes = [];
    let relationsToCleanup: AbstractRelationImpl<unknown, unknown>[] = [];
    // Loop if our deletes cascade to other deletes
    while (entities.length > 0) {
      // For cascade delete relations, cascade the delete...
      const p = entities.flatMap(getCascadeDeleteRelations).map((r) => r.load().then(() => r.maybeCascadeDelete()));
      await Promise.all(p);
      // Run the beforeDelete hook before we unhook the entity
      const todos = createTodos(entities);
      await beforeDelete(this.ctx, todos);
      // For all relations, unhook the entity from the other side; this append path is optimized for
      // large deletes with ~100k relations by avoiding `flatMap` intermediates and `concat` copies.
      for (const entity of entities) {
        const relations = getRelations(entity);
        const start = relationsToCleanup.length;
        relationsToCleanup.length += relations.length;
        for (let i = 0; i < relations.length; i++) {
          relationsToCleanup[start + i] = relations[i];
        }
      }
      entities = this.#pendingDeletes;
      this.#pendingDeletes = [];
    }
    // For all relations, unhook the entity from the other side
    await Promise.all(relationsToCleanup.map((r) => r.cleanupOnEntityDeleted()));
  }

  /** Attaches request-owned metrics, or disables collection without resetting the collector. */
  setMetrics(metrics: EntityMetrics | undefined): void {
    this.#metrics = metrics;
  }

  setReactionLogging(logger: ReactionLogger): void;
  setReactionLogging(enabled: boolean): void;
  setReactionLogging(arg: boolean | ReactionLogger): void {
    this.#rm.setLogger(typeof arg === "boolean" ? (arg ? new ReactionLogger() : undefined) : arg);
  }

  /** Accepts `Author` or `Author.firstName,lastName` or `Author.lastName!`. */
  setFieldLogging(spec: string): void;
  /** Accepts `["Author.firstName,lastName", "Book.title"]`. */
  setFieldLogging(spec: string[]): void;
  /** Sets this EntityManager's field logger. */
  setFieldLogging(logger: FieldLogger): void;
  /** Enables/disables field logging for all fields. */
  setFieldLogging(enabled: boolean): void;
  setFieldLogging(arg: FieldLogger | string | string[] | boolean): void {
    if (arg instanceof FieldLogger) {
      this.#fieldLogger = arg;
      return;
    }
    const writeFn = getDefaultWriteFn(this.ctx);
    if (typeof arg === "boolean") {
      this.#fieldLogger = arg ? new FieldLogger([], writeFn) : noopFieldLogger;
    } else if (typeof arg === "string" || Array.isArray(arg)) {
      const specs = Array.isArray(arg) ? arg : [arg];
      const watching: FieldLoggerWatch[] = specs.map((spec) => {
        // Regex to match Author.firstName,lastName! pattern
        const regex = /^([^.!]+)(?:\.([^!]*))?(!)?$/;
        const [_, entity, fields, breakpoint] = spec.match(regex) ?? fail(`Unsupported spec ${spec}`);
        const fieldNames = fields?.split(",");
        // Ensure entity is valid, to avoid failing silently
        const meta = getMetadataForType(entity);
        // Ensure the field names are valid, to avoid failing silently
        fieldNames?.forEach((field) => {
          // We could probably check the `kind`, b/c things like o2o/o2m are not supported atm
          if (!meta.allFields[field]) {
            throw new Error(`Field ${field} not found on ${entity}`);
          }
        });
        return { entity, fieldNames, breakpoint: !!breakpoint };
      });
      this.#fieldLogger = new FieldLogger(watching, writeFn);
    } else {
      throw new Error("Unsupported override for setFieldLogging");
    }
  }

  async [Symbol.asyncDispose](): Promise<void> {
    // Don't hide the original flush error behind a `SuppressedError` of our `FailedFlushError`
    if (this.#flushError !== undefined) return;
    await this.flush();
  }

  /** Keeps public visibility checks out of canonical identity-map bookkeeping. */
  #canViewEntity(entity: EntityW): boolean {
    return !this.#hasVisibilityHook || isInTrustedContext() || this.__api.pluginManager.canViewEntity(entity);
  }

  /** Avoids allocating a filtered array when no visibility policy is installed. */
  #filterVisible<T extends EntityW>(entities: T[]): T[] {
    if (!this.#hasVisibilityHook || isInTrustedContext()) return entities;
    const plugins = this.__api.pluginManager;
    return entities.filter((entity) => plugins.canViewEntity(entity));
  }

  /** Returns entities matching the filter using indexed search when available. */
  filterEntities<T extends Entity>(cstr: EntityConstructor<T>, where: Partial<OptsOf<T>>): T[] {
    const meta = getMetadata(cstr);
    const entities = this.#filterVisible(this.#identityMap.entitiesOf(meta) as T[]);
    // Don't bother filtering if there's no where clause (particularly b/c IndexManager.findMatching
    // really expects there to be at least 1 condition)
    if (!hasAnyKey(where)) {
      return entities.filter((e) => e instanceof cstr && !e.isDeletedEntity);
    }
    // IndexManager tracks canonical membership by array position; a filtered view must not seed or reuse it.
    if (!this.#hasVisibilityHook && this.#indexManager.shouldIndexType(entities.length)) {
      // Build the final array in one pass, still filtering `instanceof cstr` to handle subtyping
      const result: T[] = [];
      for (const e of this.#indexManager.findMatching(meta, entities, where)) {
        if (e instanceof cstr && !e.isDeletedEntity) result.push(e);
      }
      return result;
    } else {
      return (
        entities
          // Still filter by `instanceof cstr` to handle subtyping
          .filter((e) => e instanceof cstr && !e.isDeletedEntity && entityMatches(e, where)) as T[]
      );
    }
  }

  /**
   * Creates a new EntityManager that shares the same entities as the current one but allows independent changes.
   *
   * This is useful for scenarios where you want to:
   *
   * - Preload data for use as a cache
   * - Make speculative changes that may or may not be committed
   * - Escape a transaction scope
   *
   * The fork will:
   *
   * - Copy all currently loaded entities to the new EntityManager
   * - Copy any loaded relation data to keep `.isLoaded` / `.get` state consistent
   * - Copy and update references to the EntityManager and its entities in the context, which is itself shallowly copied
   *
   * The fork will NOT:
   *
   * - Copy any pending changes (must call .flush() first)
   * - Share any changes made in either EntityManager with the other
   *
   * @param opts options to control the fork behavior
   *  - allowPendingChanges - allows the em being forked to have pending changes and forces the resulting em to have
   *  `mode` set to "in-memory-writes".  Changes to entities in the original em will be copied to the resulting em.
   *  Optional. default: false
   *
   * @throws {Error} If called on an EntityManager with pending changes
   * @returns A new EntityManager with copied entity state
   */
  fork(opts: { allowPendingChanges?: boolean } = {}): EntityManager<C, Entity, TX> {
    const { allowPendingChanges = false } = opts;
    const oldEm = this;
    // copy the context so that it's distinct between the two ems, and so we can update any references from the old em
    // to the new one later
    const ctx = { ...oldEm.ctx } as Record<string, any>;
    const newEm = new EntityManager<C, Entity, TX>(ctx as C, { em: oldEm });
    if (allowPendingChanges) newEm.mode = "in-memory-writes";
    // hydrate (ie, create) each entity from the oldEm in the newEm
    for (const entities of oldEm.#identityMap.entityGroups()) {
      // hydrate expects the root/base constructor for the inheritance family
      const baseCstr = getBaseMeta(getMetadata(entities[0])).cstr;
      let rows = new Array<any>(entities.length);
      let i = 0;
      for (const entity of entities) {
        const instanceData = getInstanceData(entity);
        if (!allowPendingChanges && instanceData.pendingOperation !== "none") {
          fail("Cannot fork an EntityManager with pending changes");
        } else if (instanceData.isNewEntity) {
          // Create blank entities in newEm for each unpersisted entity from oldEm.  They will be populated later in the
          // allowPendingChanges step as they should not be present otherwise.
          // Keep the same client ID even when it was supplied explicitly.
          newEm.create(entity.constructor as EntityConstructor<Entity>, { $clientId: entity.$clientId } as any);
        } else {
          // We copy the raw row data for each entity to avoid any potential conflict. Then we ensure the correct concrete
          // __class key is set for hydrate to use, if necessary (ie, cti), to actually instantiate the entity.
          rows[i] = createRowFromEntityData(entity);
          i++;
        }
      }
      if (rows.length !== i) rows = rows.slice(0, i);
      newEm.#hydrateCanonical(baseCstr, rows);
    }

    function mapEntity(oldEntity: Entity): Entity {
      if (oldEntity.isNewEntity) {
        return newEm.#identityMap.getClientId(oldEntity.$clientId!)!;
      } else {
        return newEm.#identityMap.getByDbId(getMetadata(oldEntity), getDbId(oldEntity)!)!;
      }
    }

    // Hydration copies database fields only. Copy persisted entities' client IDs separately,
    // and keep the creation counters so automatic IDs do not reuse deleted entities' numbers.
    for (const entity of oldEm.#identityMap.entities) {
      if (entity.$clientId) {
        const copy = mapEntity(entity);
        getInstanceData(copy).clientId = entity.$clientId;
        newEm.#identityMap.setClientId(entity.$clientId, copy);
      }
    }
    if (oldEm.#createCounter) newEm.#createCounter = new Map(oldEm.#createCounter);

    function mapEntities<U extends Entity>(v: U[] | undefined): U[] | undefined {
      if (v === undefined) return undefined;
      const result = new Array<U>(v.length);
      for (let i = 0; i < v.length; i++) result[i] = mapEntity(v[i]) as U;
      return result;
    }

    // If we are allowing pending changes, then we need to copy any changes across to newEm
    if (allowPendingChanges) {
      for (const oldEntity of oldEm.#identityMap.entities) {
        const oldInstanceData = getInstanceData(oldEntity);
        if (!(oldInstanceData.isNewEntity || oldInstanceData.isDirtyEntity)) continue;
        const { originalData: oldOriginalData, data: oldData } = oldInstanceData;
        const newEntity = mapEntity(oldEntity);
        const newInstanceData = getInstanceData(newEntity);
        const { data: newData } = newInstanceData;
        // for new entities, anything in `data` is changed and should be copied across. for existing entities, we
        // only care about changed fields, which are enumerated by originalData
        const maybeEntity = (value: any) => (isEntity(value) ? mapEntity(value as Entity) : value);
        const fields = Object.keys(oldEntity.isNewEntity ? oldData : oldOriginalData);
        for (const field of fields) {
          // copy over originalData so .changes is consistent across ems
          if (field in oldOriginalData) newInstanceData.markFieldDirty(field, maybeEntity(oldOriginalData[field]));
          newData[field] = maybeEntity(oldData[field]);
        }
      }
    }

    // import every loaded concrete (ie, not custom) relation into the new em
    for (const oldEntity of oldEm.#identityMap.entities) {
      const newEntity = mapEntity(oldEntity);
      if (oldEntity.isDeletedEntity) {
        // If the old entity was deleted, that should be persisted in the new em
        getInstanceData(newEntity).markDeleted();
        // deleted entities will fail if you try to `get` their relations, so skip them since they should be cleared
        // out regardless
        continue;
      }

      const relations = stateOf(oldEntity).__relations;
      if (!relations) continue;
      for (const [field, relation] of Object.entries(relations)) {
        // With lazyRelation, custom relations are inserted into the `relations` map. Custom relations don't
        // store any data, so we can ignore them by checking if the relation implements `import`
        // TODO: add `import` to recursiveCollection
        if (!("import" in relation)) continue;
        if (oldEntity.isNewEntity) {
          // every relation should be loaded on a new entity, so calling get should be safe
          const oldValue = relation.get;
          if (oldValue === undefined) continue;
          if (Array.isArray(oldValue) && oldValue.length === 0) continue;
          const newValue = Array.isArray(oldValue) ? mapEntities(oldValue) : mapEntity(oldValue);
          // we may have already copied over the instance data, in which case `setFromOpts` would detect this as
          // the same entity that's already set in data and early exit, so delete ourselves from data first
          delete getInstanceData(newEntity).data[field];
          (newEntity as any)[field].setFromOpts(newValue);
        } else {
          const isLoaded = "_isLoaded" in relation ? relation._isLoaded : relation.isLoaded;
          if (isLoaded) (newEntity as any)[field].import(relation, mapEntity, mapEntities);
        }
      }
    }
    // Inspect the top level keys in the context and replace any references from oldEm with newEm (ie, ctx.em === newEm)
    // while also replacing any entities from oldEm with their version in newEm (eg, if the user is stored in the
    // context, then `ctx.user.em === newEm`).
    for (const [key, value] of Object.entries(ctx)) {
      if (isEntity(value) && value.em === oldEm) {
        ctx[key] = mapEntity(value as Entity);
      } else if (value === oldEm) {
        ctx[key] = newEm;
      }
    }
    return newEm;
  }

  /**
   * Copies an entity from one EntityManager to another, ensuring all relations specified in the hint are
   * also copied.
   *
   * This method is primarily used when you need to move entities between different EntityManager instances
   * while preserving their loaded state and relationships. This is useful for scenarios like:
   *
   * - Moving entities between transaction boundaries
   * - Creating test fixtures that reference entities from a different EntityManager
   * - Sharing entities between different parts of your application
   *
   * The migration process:
   * 1. If the entity already exists in this EntityManager, returns it
   * 2. Otherwise, creates a new instance with the same data
   * 3. Recursively migrates any loaded relations specified in the hint
   *
   * @param source - The entity to migrate from another EntityManager
   * @param hint - The load hint specifying which relations to migrate
   * @returns The migrated entity with all specified relations loaded
   */
  importEntity<T extends Entity>(original: T): T;
  importEntity<T extends Entity, H extends LoadHint<T>, L extends Loaded<T, H>>(original: L, hint: H): L;
  importEntity<T extends Entity, H extends LoadHint<T>, L extends Loaded<T, H>>(source: L, hint?: H): L {
    if (source.isNewEntity) fail("cannot import new entities");
    if (source.isDeletedEntity) fail("cannot import deleted entities");
    if (source.isDirtyEntity) fail("cannot import dirty entities");
    if (source.em === this) return source as any;

    hint ??= {} as H;
    assertLoaded(source, hint);
    const normalizedHint = deepNormalizeHint(hint);

    const state = { hasNewEntity: false, relations: new Set<Field>() };
    const result = this.#importEntity<T>(source, normalizedHint, state);

    // Invalidate once after the whole graph is installed so `onInvalidate` callbacks observe all
    // imported relations and a throwing callback cannot leave the import half-applied.
    if (state.relations.size > 0) {
      this.#cacheManager.invalidateRelations(state.relations);
    } else if (state.hasNewEntity) {
      // Even without a load hint, adding a new entity changes what custom collections find in `em.entities`.
      this.#cacheManager.invalidateAnyWrite();
    }
    return result as any;
  }

  /** Recursively imports `source` and its `normalizedHint` relations, recording changes in `state`. */
  #importEntity<T extends Entity>(
    source: Entity,
    normalizedHint: Record<string, any>,
    state: { hasNewEntity: boolean; relations: Set<Field> },
  ): T {
    if (source.isNewEntity) fail("cannot import new entities");
    if (source.isDeletedEntity) fail("cannot import deleted entities");
    if (source.isDirtyEntity) fail("cannot import dirty entities");
    if (source.em === this) return source as T;

    const meta = getMetadata(source);
    let existing = this.#identityMap.getByDbId(meta, getDbId(source)!) as T | undefined;
    if (!existing) {
      const row = createRowFromEntityData(source);
      existing = this.#hydrateCanonical(getBaseMeta(meta).cstr, [row])[0]! as T;
      state.hasNewEntity = true;
    }
    const result = existing;

    for (const [fieldName, subHint] of Object.entries(normalizedHint)) {
      const field = meta.allFields[fieldName];
      const relationOrProp = (result as any)[fieldName];
      if (!field) {
        const loadHint =
          (relationOrProp as any).loadHint ?? fail(`${source}.${fieldName} cannot be imported as it has no loadHint`);
        this.#importEntity<T>(source, deepNormalizeHint(loadHint), state);
      } else if ("import" in relationOrProp) {
        // Tell our version of the entity (result) to accept/copy the relation state of the source
        relationOrProp.import(
          (source as any)[fieldName],
          (e: Entity) => this.#importEntity(e, subHint, state),
          (entities: Entity[]) => {
            if (entities === undefined) return undefined;
            const mapped = new Array(entities.length);
            for (let i = 0; i < entities.length; i++) {
              mapped[i] = this.#importEntity(entities[i], subHint, state);
            }
            return mapped;
          },
        );
        state.relations.add(field);
      }
    }

    return result;
  }

  addPlugin(plugin: Plugin): void {
    getEmInternalApi(this).pluginManager.addPlugin(plugin);
  }

  getPlugins(): readonly Plugin[] {
    return getEmInternalApi(this).pluginManager.plugins;
  }

  get isRefreshing() {
    return this.#isRefreshing;
  }

  get isFlushing() {
    return this.#fl.isFlushing;
  }

  /** Creates a new `type` and marks it as loaded, i.e. we know its collections are all safe to access in memory. */
  #doCreate<T extends EntityW>(type: EntityConstructor<T>, opts: any, partial: boolean): T {
    const meta = getMetadata(type);

    // Check the $clientId if the caller is using one
    const $clientId = opts.$clientId;
    let fields = opts;
    if ("$clientId" in opts) {
      // Avoid copying ordinary creation inputs just to strip an option they do not have.
      fields = { ...opts };
      delete fields.$clientId;
    }

    if (isClientId(fields.id)) {
      throw new Error("id must be a database id; use $clientId for client identity");
    } else if ($clientId !== undefined) {
      assertClientId(meta, $clientId);
      if (this.#identityMap.getClientId($clientId)) throw new Error(`Client id ${$clientId} is already registered`);
      // Explicitly check for writes, since technically "only setting $clientId" won't go through
      // setters like the rest of opts do, which would normally do the writes-allowed check.
      this.__api.checkWritesAllowed();
    }

    // Assign the next `a#1`, `a#2`, etc. id; automatic and explicit client IDs share one namespace.
    let clientId: TaggedId = $clientId;
    if (clientId === undefined) {
      const counter = (this.#createCounter ??= new Map<string, number>());
      let i = counter.get(meta.tagName) ?? 0;
      do {
        clientId = `${meta.tagName}${clientIdTag}${++i}`;
      } while (this.#identityMap.getClientId(clientId));
      counter.set(meta.tagName, i);
    }
    const entity = newEntity(this, type, true);
    const data = getInstanceData(entity);
    data.clientId = clientId;

    // Add a created entity to the identity map under its client id and its explicit id, and fail if
    // another instance already has that id. Hydration adds its own entities (see `hydrateFromRowData`).
    this.#identityMap.setClientId(clientId, entity as any);
    // Validate the tag and parse any explicit ID into a `DbId` before `setOpts` runs.
    const dbId = toDbId(meta, fields.id);
    if (dbId !== undefined) {
      if (this.#identityMap.getByDbId(meta, dbId) !== undefined) {
        throw new Error(`Entity ${entity} has a duplicate instance already loaded`);
      }
      this.#identityMap.setByDbId(meta, dbId, entity as any);
    }
    this.#doRegister(entity as any);

    // api will be undefined during getFakeInstance
    const api = getEmInternalApi(this);
    api?.pluginManager.beforeCreate(entity);

    // Set a default createdAt/updatedAt
    const baseMeta = getBaseMeta(getMetadata(entity));
    if (baseMeta.timestampFields) {
      this.#assignTimestamps(entity, baseMeta);
    }

    // Set the discriminator for STI
    if (baseMeta.inheritanceType === "sti") {
      setStiDiscriminatorValue(baseMeta, entity);
    }

    api?.fieldLogger.logCreate(entity);

    setOpts(entity, fields, { partial, calledFromConstructor: true });

    // Apply any synchronous defaults, after the opts have been applied
    if (!(this as any).fakeInstance) {
      setSyncDefaults(entity);
    }

    this.#rm.queueAllDownstreamFields(entity, "created");

    return entity;
  }

  #assignTimestamps(entity: EntityW, baseMeta: EntityMetadata): void {
    const { createdAt, updatedAt } = baseMeta.timestampFields ?? {};
    const { data } = getInstanceData(entity);
    const now = new Date();
    if (createdAt) {
      const serde = baseMeta.fields[createdAt].serde as TimestampSerde<unknown>;
      data[createdAt] = serde.mapFromNow(now);
    }
    if (updatedAt) {
      const serde = baseMeta.fields[updatedAt].serde as TimestampSerde<unknown>;
      data[updatedAt] = serde.mapFromNow(now);
    }
  }

  /**
   * Registers a newly-instantiated entity with our EntityManager; only called by #doCreate and hydrate.
   *
   * This adds the entity to `#identityMap`'s entity lists, but not its ID maps, because each caller adds its own IDs.
   */
  #doRegister(entity: Entity, meta?: EntityMetadata): void {
    meta ??= getMetadata(entity);
    getInstanceData(entity).entityIndex = this.#identityMap.register(meta, entity);
    if (this.#identityMap.entities.length >= this.entityLimit) {
      const topTypes = this.#identityMap
        .entityGroups()
        .map((entities) => ({ tag: getMetadata(entities[0]).tagName, count: entities.length }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 3)
        .map(({ tag, count }) => `${tag}=${count}`)
        .join(", ");
      throw new Error(`More than ${this.entityLimit} entities have been instantiated (top entities: ${topTypes})`);
    }
  }

  /**
   * Gives Joist's own code access to some of our private fields, as the `EntityManagerInternalApi`.
   *
   * This is a class so that all EntityManagers share one copy of these methods. Applications usually create an
   * EntityManager per request, and an object literal in our constructor would allocate about 25 closures for each one.
   */
  static readonly #InternalApi = class implements EntityManagerInternalApi {
    readonly #em: EntityManager;
    readonly pluginManager: PluginManager;
    readonly pendingPercolate: EntityManagerInternalApi["pendingPercolate"];
    readonly mutatedCollections: EntityManagerInternalApi["mutatedCollections"] = new Set();
    readonly pendingLoads: EntityManagerInternalApi["pendingLoads"] = new Set();
    readonly pendingLazyFields: EntityManagerInternalApi["pendingLazyFields"] = new Set();
    readonly hooks: EntityManagerInternalApi["hooks"];
    readonly rm: ReactionsManager;
    readonly indexManager: IndexManager;
    readonly cacheManager: CacheManager;

    constructor(em: EntityManager, pluginManager: PluginManager) {
      this.#em = em;
      this.pluginManager = pluginManager;
      this.pendingPercolate = em.#pendingPercolate;
      this.hooks = em.#hooks;
      this.rm = em.#rm;
      this.indexManager = em.#indexManager;
      this.cacheManager = em.#cacheManager;
    }

    load<T extends EntityW>(type: MaybeAbstractEntityConstructor<T>, id: string): Promise<T> {
      return this.#em.#load(type, id);
    }

    loadByDbId<T extends EntityW>(type: MaybeAbstractEntityConstructor<T>, dbId: DbId): Promise<T> {
      return this.#em.#loadByDbId(type, dbId);
    }

    loadAllByDbId<T extends EntityW>(type: MaybeAbstractEntityConstructor<T>, dbIds: readonly DbId[]): Promise<T[]> {
      return this.#em.#loadAllByDbId(type, dbIds);
    }

    getEntity<T extends EntityW>(id: string): T | undefined {
      return this.#em.#getEntity<T>(id);
    }

    getEntityByDbId<T extends EntityW>(meta: EntityMetadata, dbId: DbId): T | undefined {
      return this.#em.#identityMap.getByDbId(meta, dbId) as T | undefined;
    }

    hydrate<T extends EntityW>(
      type: MaybeAbstractEntityConstructor<T>,
      rows: readonly unknown[],
      options?: { overwriteExisting?: boolean },
    ): T[] {
      return this.#em.#hydrateCanonical(type, rows, options);
    }

    hydrateAndFinalize<T extends EntityW>(
      type: MaybeAbstractEntityConstructor<T>,
      rowData: RowData,
      opts?: { overwriteExisting?: boolean; sidecars?: (entities: T[]) => void },
    ): T[] {
      try {
        const entities = this.#em.hydrateFromRowData(type, rowData, opts);
        opts?.sidecars?.(entities);
        return entities;
      } finally {
        rowData.finalize?.();
      }
    }

    async executeFind(
      meta: EntityMetadata,
      operation: FindOperation,
      parsed: ParsedFindQuery,
      settings: FindSettings & { checkLimit?: boolean },
    ): Promise<any[]> {
      const { checkLimit, findSettings } = this.#prepareFind(meta, operation, parsed, settings);
      return this.executePreparedFind(meta, operation, parsed, findSettings, checkLimit);
    }

    async executeFindRowData(
      meta: EntityMetadata,
      operation: FindOperation,
      parsed: ParsedFindQuery,
      settings: FindSettings & { checkLimit?: boolean },
    ): Promise<RowData> {
      const { checkLimit, findSettings } = this.#prepareFind(meta, operation, parsed, settings);
      return this.executePreparedFindRowData(meta, operation, parsed, findSettings, checkLimit);
    }

    async executePreparedFind(
      meta: EntityMetadata,
      operation: FindOperation,
      parsed: ParsedFindQuery,
      findSettings: FindSettings,
      checkLimit: boolean | undefined,
    ): Promise<any[]> {
      const rows = await this.#em.driver.executeFind(this.#em, parsed, findSettings);
      // Enforce `entityLimit` unless the caller passes `checkLimit: false` or removes the LIMIT with `limit: undefined`.
      const shouldCheck = checkLimit ?? !("limit" in findSettings && findSettings.limit === undefined);
      if (shouldCheck && rows.length >= this.#em.entityLimit) {
        throw new Error(`Query returned more than ${this.#em.entityLimit} entityLimit rows`);
      }
      if (this.pluginManager.hasHook("afterFind")) {
        this.pluginManager.afterFind(meta, operation, new PojoRowData(rows));
      }
      return rows;
    }

    async executePreparedFindRowData(
      meta: EntityMetadata,
      operation: FindOperation,
      parsed: ParsedFindQuery,
      findSettings: FindSettings,
      checkLimit: boolean | undefined,
    ): Promise<RowData> {
      const { executeFindRowData } = this.#em.driver;
      if (executeFindRowData === undefined) {
        return new PojoRowData(await this.executePreparedFind(meta, operation, parsed, findSettings, checkLimit));
      }
      const rowData = await executeFindRowData.call(this.#em.driver, this.#em, parsed, findSettings);
      // Enforce `entityLimit` with the same opt-outs as `executePreparedFind`.
      const shouldCheck = checkLimit ?? !("limit" in findSettings && findSettings.limit === undefined);
      if (shouldCheck && rowData.rowCount >= this.#em.entityLimit) {
        throw new Error(`Query returned more than ${this.#em.entityLimit} entityLimit rows`);
      }
      // Pass the lazy `RowData` directly so observe-only hooks (i.e. metrics reading `rowCount`)
      // never materialize cells. Hooks can call `toRows()` when they need POJOs.
      this.pluginManager.afterFind(meta, operation, rowData);
      return rowData;
    }

    /**
     * Runs `beforeFind` hooks and `optimizeCollectionJoins` on a parsed query before `executeFind`
     * or `executeFindRowData` executes it.
     *
     * Separating preparation from `executePreparedFind` lets plugins see "pre-batched" / "logical"
     * query ASTs instead of our more complicated `_find` batched queries (batched find loaders run
     * the same step via `prepareFindForBatch` so they can cache prepared queries).
     */
    #prepareFind(
      meta: EntityMetadata,
      operation: FindOperation,
      parsed: ParsedFindQuery,
      settings: FindSettings & { checkLimit?: boolean },
    ): { checkLimit: boolean | undefined; findSettings: FindSettings } {
      const { checkLimit, ...findSettings } = settings;
      // Plugins may mutate `findSettings`, so return the updated object instead of letting callers reuse `settings`.
      this.pluginManager.beforeFind(meta, operation, parsed, findSettings);
      optimizeCollectionJoins(parsed, findSettings);
      return { checkLimit, findSettings };
    }

    get entities() {
      return this.#em.#identityMap.entities;
    }

    get hasFailedFlush() {
      return this.#em.#flushError !== undefined;
    }

    get hasPendingWrites() {
      // Unlike pendingChanges, which in auth-enabled EMs can hide edits to entities the caller
      // cannot see, this checks the internal flush queues. It also checks work that can generate
      // writes during flush, such as set() on an unloaded collection and queued reactions.
      if (this.#em.#pendingDeletes.length || this.pendingLoads.size || this.rm.hasPendingWork) return true;
      for (const entity of this.#em.#maybePendingFlushEntities) {
        if (getInstanceData(entity).pendingOperation !== "none") return true;
      }
      return Object.values(this.#em.#joinRows).some((rows) => rows.toTodo() !== undefined);
    }

    getEntities<T extends EntityW>(type: MaybeAbstractEntityConstructor<T>): readonly T[] {
      const meta = getMetadata(type);
      const entities = this.#em.#identityMap.entitiesOf(meta);
      return (meta.baseType ? entities.filter((entity) => entity instanceof type) : entities) as unknown as T[];
    }

    get preloader() {
      // JSON-aggregate hydration cannot supply per-target afterFind metadata. Relation-access
      // plugins that need those rows must use the ordinary batch loaders instead.
      const needsTargetRows = this.#em.#hasVisibilityHook && this.pluginManager.hasHook("afterFind");
      return needsTargetRows ? undefined : this.#em.#preloader;
    }

    markMaybePending(entity: EntityW): void {
      this.#em.#maybePendingFlushEntities.add(entity);
    }

    unmarkMaybePending(entity: EntityW): void {
      this.#em.#maybePendingFlushEntities.delete(entity);
    }

    hasAnyDeletes(): boolean {
      return this.#em.#hasAnyDeletes;
    }

    pendingDeleteIds(type: MaybeAbstractEntityConstructor<EntityW>): readonly DbId[] {
      const ids: DbId[] = [];
      for (const entity of this.#em.#pendingDeletes) {
        if (entity instanceof type) {
          const dbId = getDbId(entity);
          if (dbId !== undefined) ids.push(dbId);
        }
      }
      return ids;
    }

    isMerging(entity: EntityW): boolean {
      return this.#em.#merging?.has(entity) ?? false;
    }

    joinRows(m2m: ManyToManyLike): JoinRows {
      return getOrSet(this.#em.#joinRows, m2m.joinTableName, () => new JoinRows(m2m, this.rm));
    }

    /** Returns the preloaded children for `entity[fieldName]`, or `undefined` if not cached. */
    getPreloadedRelation<U>(entity: EntityW, fieldName: string): readonly U[] | undefined {
      return this.#em.#preloadedRelations.get(fieldName)?.get(entity) as readonly U[] | undefined;
    }

    /**
     * Returns the preloaded children for `entity[fieldName]`, or `undefined` when not preloaded.
     * Removes the cache entry after reading unless `em.refresh` is active.
     */
    takePreloadedRelation<U>(entity: EntityW, fieldName: string): readonly U[] | undefined {
      const map = this.#em.#preloadedRelations.get(fieldName);
      if (!map) return undefined;
      const children = map.get(entity) as readonly U[] | undefined;
      // Keep entries during `em.refresh` so built-in relations can reuse them when custom relations force-reload.
      // Leave empty inner maps in place because recursive loaders set and take one entity per step.
      // Deleting empty maps would make `setPreloadedRelation` allocate a new `Map` per entity.
      if (children !== undefined && !this.#em.#isRefreshing) {
        map.delete(entity);
      }
      return children;
    }

    /** Stores the preloaded children for `entity[fieldName]` in the preload cache. */
    setPreloadedRelation<U>(entity: EntityW, fieldName: string, children: readonly U[]): void {
      let map = this.#em.#preloadedRelations.get(fieldName);
      if (!map) {
        map = new Map();
        this.#em.#preloadedRelations.set(fieldName, map);
      }
      map.set(entity, children);
    }

    get isValidating() {
      return this.#em.#isValidating;
    }

    checkWritesAllowed(): void {
      if (this.#em.mode === "read-only") throw new ReadOnlyError();
      return this.#em.#fl.checkWritesAllowed();
    }

    get fieldLogger() {
      return this.#em.#fieldLogger;
    }

    get metrics() {
      return this.#em.#metrics;
    }

    clearDataloaders() {
      this.#em.#dataloaders = {};
      this.#em.#batchLoaders = {};
    }

    get preparedFindCache() {
      return this.#em.#preparedFindCache;
    }

    clearPreloadedRelations() {
      this.#em.#preloadedRelations = new Map();
    }

    setIsRefreshing(isRefreshing: boolean) {
      this.#em.#isRefreshing = isRefreshing;
    }
  };
}

/** Pending additions and removals for one unloaded owner's collection. */
export type PendingPercolateEntry = { adds: Entity[]; removes: Entity[] };

/**
 * Maps a root type and `DbId` to uncommitted m2o changes for a target not yet in the EntityManager.
 *
 * I.e. when `b1.author.id = "a:2"` runs before `a2` loads, `a2.books` picks up `b1` once `a2` loads.
 */
export class PendingPercolateMap {
  /** Per-root-type maps indexed by `EntityMetadata.rootTypeIndex`. */
  readonly #byType: (Map<DbId, Map<string, PendingPercolateEntry>> | undefined)[] = [];
  // Tracks active entries so `get` and `take` return immediately in the common empty case.
  #size = 0;

  get(entity: Entity, fieldName: string): PendingPercolateEntry | undefined {
    if (this.#size === 0) return undefined;
    const dbId = getDbId(entity);
    if (dbId === undefined) return undefined;
    return this.#byType[getMetadata(entity).rootTypeIndex!]?.get(dbId)?.get(fieldName);
  }

  /** Returns and removes any pending percolation entry for `entity[fieldName]`. */
  take(entity: Entity, fieldName: string): PendingPercolateEntry | undefined {
    if (this.#size === 0) return undefined;
    const dbId = getDbId(entity);
    if (dbId === undefined) return undefined;
    const byField = this.#byType[getMetadata(entity).rootTypeIndex!]?.get(dbId);
    const pending = byField?.get(fieldName);
    if (pending !== undefined) {
      byField!.delete(fieldName);
      this.#size--;
    }
    return pending;
  }

  /** Records a pending addition of `child` to `meta`/`dbId`'s `fieldName` collection. */
  add(meta: EntityMetadata, dbId: DbId, fieldName: string, child: Entity): void {
    const pending = this.#getOrCreate(meta, dbId, fieldName);
    maybeAdd(pending.adds, child);
    maybeRemove(pending.removes, child);
  }

  /** Records a pending removal of `child` from `meta`/`dbId`'s `fieldName` collection. */
  remove(meta: EntityMetadata, dbId: DbId, fieldName: string, child: Entity): void {
    const pending = this.#getOrCreate(meta, dbId, fieldName);
    maybeAdd(pending.removes, child);
    maybeRemove(pending.adds, child);
  }

  #getOrCreate(meta: EntityMetadata, dbId: DbId, fieldName: string): PendingPercolateEntry {
    const idx = meta.rootTypeIndex!;
    let byId = this.#byType[idx];
    if (!byId) {
      byId = new Map();
      this.#byType[idx] = byId;
    }
    let byField = byId.get(dbId);
    if (!byField) {
      byField = new Map();
      byId.set(dbId, byField);
    }
    let pending = byField.get(fieldName);
    if (!pending) {
      pending = { adds: [], removes: [] };
      byField.set(fieldName, pending);
      this.#size++;
    }
    return pending;
  }
}

/** Provides an internal API to the `EntityManager`. */
export interface EntityManagerInternalApi {
  /** Loads a relation target without filtering visibility or changing execution context. */
  load<T extends Entity>(type: MaybeAbstractEntityConstructor<T>, id: string): Promise<T>;

  /** Loads a relation target by type and `DbId` without checking visibility. */
  loadByDbId<T extends Entity>(type: MaybeAbstractEntityConstructor<T>, dbId: DbId): Promise<T>;

  /** Loads relation targets by type and `DbId` without checking visibility. */
  loadAllByDbId<T extends Entity>(type: MaybeAbstractEntityConstructor<T>, dbIds: readonly DbId[]): Promise<T[]>;

  /** Looks up canonical identity-map membership without filtering public visibility. */
  getEntity<T extends Entity = Entity>(id: string): T | undefined;

  /** Looks up an entity in the identity map by type and `DbId` without checking visibility. */
  getEntityByDbId<T extends Entity = Entity>(meta: EntityMetadata, dbId: DbId): T | undefined;

  /** Hydrates complete state for ORM loaders without applying public visibility. */
  hydrate<T extends Entity>(
    type: MaybeAbstractEntityConstructor<T>,
    rows: readonly unknown[],
    options?: { overwriteExisting?: boolean },
  ): T[];

  /**
   * Hydrates a query's `RowData`, runs any sidecar reads, and always calls `finalize`.
   *
   * Loaders read non-entity columns (preload aggregates, `_tags`, found-id checks) inside
   * `sidecars` so those reads run before `finalize` drops unretained rows. It still calls
   * `finalize` to release unretained buffers if hydration or `sidecars` throws.
   */
  hydrateAndFinalize<T extends Entity>(
    type: MaybeAbstractEntityConstructor<T>,
    rowData: RowData,
    opts?: { overwriteExisting?: boolean; sidecars?: (entities: T[]) => void },
  ): T[];

  /** Runs `beforeFind` hooks and optimizes joins on a parsed query, then executes it via `executePreparedFind`. */
  executeFind(
    meta: EntityMetadata,
    operation: FindOperation,
    parsed: ParsedFindQuery,
    settings: FindSettings & { checkLimit?: boolean },
  ): Promise<any[]>;

  /** Like `executeFind`, but returns a {@link RowData}; see `executePreparedFindRowData`. */
  executeFindRowData(
    meta: EntityMetadata,
    operation: FindOperation,
    parsed: ParsedFindQuery,
    settings: FindSettings & { checkLimit?: boolean },
  ): Promise<RowData>;

  /** Executes a prepared find query and returns its POJO rows. Also enforces `entityLimit` and runs `afterFind` hooks. */
  executePreparedFind(
    meta: EntityMetadata,
    operation: FindOperation,
    parsed: ParsedFindQuery,
    findSettings: FindSettings,
    checkLimit: boolean | undefined,
  ): Promise<any[]>;

  /**
   * Like `executePreparedFind`, but always returns a {@link RowData} so loaders hydrate from
   * one shape.
   *
   * Uses the driver's lazy `executeFindRowData` when available, and otherwise wraps the POJO
   * rows from `executePreparedFind` in a `PojoRowData`.
   */
  executePreparedFindRowData(
    meta: EntityMetadata,
    operation: FindOperation,
    parsed: ParsedFindQuery,
    findSettings: FindSettings,
    checkLimit: boolean | undefined,
  ): Promise<RowData>;

  /** Complete identity-map membership for ORM bookkeeping, independent of public visibility. */
  readonly entities: readonly Entity[];

  /** Whether another flush on this EM would throw FailedFlushError. */
  readonly hasFailedFlush: boolean;

  /** Whether a flush could process pending mutations, regardless of caller visibility. */
  readonly hasPendingWrites: boolean;

  /** Type-indexed canonical membership, including entities hidden from public reads. */
  getEntities<T extends Entity>(type: MaybeAbstractEntityConstructor<T>): readonly T[];
  joinRows: (m2m: ManyToManyLike) => JoinRows;

  /** Pending m2o changes for unloaded targets (see `PendingPercolateMap`). */
  pendingPercolate: PendingPercolateMap;

  /** List of mutated o2m collections to reset added/removed post-flush. */
  mutatedCollections: Set<OneToManyCollection<any, any>>;

  /** O2M/M2M collections with pending set() calls that need resolution before flush. */
  pendingLoads: Set<Collection<any, any>>;

  /** Lazy fields set before they were loaded, whose db values flush loads to see if the sets changed them. */
  pendingLazyFields: Set<LazyFieldImpl<any, any>>;

  /** Returns the preloaded children for `entity[fieldName]`, or `undefined` if the relation is not preloaded. */
  getPreloadedRelation<U>(entity: Entity, fieldName: string): readonly U[] | undefined;
  /**
   * Returns the preloaded children for `entity[fieldName]`, or `undefined` when not preloaded.
   * Removes the cache entry after reading unless `em.refresh` is active.
   */
  takePreloadedRelation<U>(entity: Entity, fieldName: string): readonly U[] | undefined;
  /** Preloads `entity[fieldName]`. The collection keeps the `children` array, so don't change it afterwards. */
  setPreloadedRelation<U>(entity: Entity, fieldName: string, children: readonly U[]): void;

  hooks: Hooks;
  rm: ReactionsManager;
  indexManager: IndexManager;
  preloader: PreloadPlugin | undefined;
  isValidating: boolean;
  checkWritesAllowed: () => void;
  isMerging: (entity: Entity) => boolean;
  get fieldLogger(): FieldLogger;
  readonly metrics: EntityMetrics | undefined;
  get cacheManager(): CacheManager;
  pluginManager: PluginManager;
  clearDataloaders(): void;
  readonly preparedFindCache: Map<string, PreparedFind | null>;
  clearPreloadedRelations(): void;
  markMaybePending(entity: EntityW): void;
  unmarkMaybePending(entity: EntityW): void;
  hasAnyDeletes(): boolean;
  pendingDeleteIds(type: MaybeAbstractEntityConstructor<Entity>): readonly IdType[];
  setIsRefreshing(isRefreshing: boolean): void;
}

export function getEmInternalApi(em: EntityManager): EntityManagerInternalApi {
  return (em as any)["__api"];
}

/** Returns whether an entity's EM has a visibility hook when constructing its relations. */
export function hasVisibilityHook(entity: Entity): boolean {
  return !!entity.em && getEmInternalApi(entity.em).pluginManager.hasHook("canViewEntity");
}

let defaultEntityLimit = 50_000;

export function getDefaultEntityLimit() {
  return defaultEntityLimit;
}

export function setDefaultEntityLimit(limit: number) {
  defaultEntityLimit = limit;
}

export function resetDefaultEntityLimit() {
  defaultEntityLimit = 50_000;
}

export function isKey(k: any): k is string {
  return typeof k === "string";
}

/** Compares `a` to `b`, where `b` might be an id. */
export function sameEntity(a: Entity | string | number | undefined, b: Entity | string | number | undefined): boolean {
  if (a === b) {
    return true;
  }
  // Throw in null handling for findWithNewOrChanged ambivalence
  if (a === undefined || b === undefined || a === null || b === null) {
    return (a === undefined || a === null) && (b === undefined || b === null);
  }
  // Distinct instances never match, even if both are new and have no ID.
  const aIsEntity = isEntity(a);
  const bIsEntity = isEntity(b);
  if (aIsEntity && bIsEntity) return false;

  // We already compared two raw IDs above. Only an entity can supply a new value to compare.
  const aId = aIsEntity ? a.idTaggedMaybe : a;
  const bId = bIsEntity ? b.idTaggedMaybe : b;
  if ((aIsEntity || bIsEntity) && aId === bId) return true;
  return (
    hasLegacyIds() &&
    typeof aId === "string" &&
    typeof bId === "string" &&
    normalizeTaggedId(aId) === normalizeTaggedId(bId)
  );
}

/** Returns whether `a` and `b` identify the same entity for `field` (`poly` uses tagged IDs; `m2o` uses `DbId`s). */
export function sameEntityForField(field: Field, a: Entity | DbId | undefined, b: Entity | DbId | undefined): boolean {
  return field.kind === "poly" ? sameEntity(a, b) : sameEntityOrDbId(a, b);
}

/** Compares the value `a` to `b`, with handling of new entities w/o ids assigned yet. */
export function sameReference<T extends Entity>(a: Reference<any, T, any>, b: Reference<any, T, any>): boolean {
  if (isDbIdReference(a) && isDbIdReference(b)) {
    const aVal = isLoadedReference(a) ? a.get : a.idDbMaybe;
    const bVal = isLoadedReference(b) ? b.get : b.idDbMaybe;
    if (aVal === undefined || bVal === undefined) return aVal === bVal;
    return a.otherMeta.rootTypeIndex === b.otherMeta.rootTypeIndex && sameEntityOrDbId(aVal, bVal);
  }
  return sameEntity(isLoadedReference(a) ? a.get : a.idTaggedMaybe, isLoadedReference(b) ? b.get : b.idTaggedMaybe);
}

/** Thrown by `findOneOrFail`, 'load' & 'loadAll' if an entity is not found. */
export class NotFoundError extends Error {}

/** Thrown by `findOne` and `findOneOrFail` if more than one entity is found. */
export class TooManyError extends Error {
  constructor(message: string) {
    super(message);
  }
}

/**
 * For the entities currently in `todos`, find any reactive validation rules that point
 * from the currently-changed entities back to each rule's originally-defined-in entity,
 * and ensure those entities are added to `todos`.
 */
async function validateReactiveRules(
  em: EntityManager,
  logger: ReactionLogger,
  todos: Record<string, Todo>,
  joinRowTodos: Record<string, JoinRowTodo>,
  // Which list of reactive rules to run, i.e. the pre-flush `reactiveRules` or the post-flush `reactiveCommitRules`
  getRules: (meta: EntityMetadata) => ReactiveRule[] = (meta) => meta.reactiveRules!,
): Promise<void> {
  logger.logStartingValidate(em, todos);

  // Use a map of rule -> Set<Entity> so that we only invoke a rule once per entity,
  // even if it was triggered by multiple changed fields.
  const fns: Map<ValidationRule<any>, Set<Entity>> = new Map();
  // Concurrent walks finish in query-timing order, so the logger sorts them before writing deterministic output.
  const walks: ReactionWalk[] = [];

  // From the given triggered entities, follow the entity's ReactiveRule back
  // to the reactive rules that need ran, and queue them in the `fn` map
  async function followAndQueue(triggered: Entity[], rule: ReactiveRule): Promise<void> {
    if (triggered.length === 0) return;
    const found = (await followReverseHint(rule.name, triggered, rule.path))
      .filter((entity) => !entity.isDeletedEntity)
      .filter((e) => e instanceof rule.cstr);
    let entities = fns.get(rule.fn);
    if (!entities) {
      entities = new Set();
      fns.set(rule.fn, entities);
    }
    walks.push({ todo: triggered, r: rule, entities: found });
    found.forEach((entity) => {
      entities.add(entity);
    });
  }

  const p1 = Object.values(todos).flatMap((todo) => {
    // Find each statically-declared reactive rule for the given entity type
    const rules = getRules(todo.metadata);
    // Skip the entities spread for rule-less types
    if (rules.length === 0) return [];
    const entities = [...todo.inserts, ...todo.updates, ...todo.deletes];
    return rules.map((rule) => {
      // Of all changed entities of this type, how many specifically trigger this rule?
      const triggered = entities.filter((e) => {
        // If the rule is for a different subtype, skip it
        if (!(e instanceof rule.source)) return false;
        // Any new-or-deleted entity fires every rule (reactiveRules has already filtered out read-only)
        if (e.isNewEntity || e.isDeletedEntity) return true;
        // Otherwise see if the changed fields overlap with the rule's fields; for existing entities
        // `changes.fieldsWithoutRelations` is exactly `Object.keys(originalData)`, so probe originalData
        // directly instead of allocating a proxy + keys array per entity per rule.
        const { originalData } = getInstanceData(e);
        for (const field of rule.fields) {
          if (field in originalData) return true;
        }
        return false;
      });
      // From these "triggered" entities, queue the "found"/owner entity to rerun this rule
      return followAndQueue(triggered, rule);
    });
  });

  const p2 = Object.values(joinRowTodos).flatMap((todo) => {
    // For enum m2ms the columns include the enum's numeric id, so keep only the entity values.
    const entities = [...todo.newRows, ...todo.deletedRows].flatMap((jr) => Object.values(jr.columns)).filter(isEntity);
    // The owning-entity side (applies to both entity-to-entity and entity-to-enum m2ms).
    const a = getRules(todo.m2m.meta)
      .filter((rule) => rule.fields.includes(todo.m2m.fieldName))
      .map((rule) => {
        const triggered = entities.filter((e) => e instanceof todo.m2m.meta.cstr);
        return followAndQueue(triggered, rule);
      });
    // The "other" side only exists for entity-to-entity m2ms; enums have no reverse field.
    const { otherMeta, otherFieldName } = todo.m2m;
    const b = otherMeta
      ? getRules(otherMeta)
          .filter((rule) => rule.fields.includes(otherFieldName!))
          .map((rule) => {
            const triggered = entities.filter((e) => e instanceof otherMeta.cstr);
            return followAndQueue(triggered, rule);
          })
      : [];
    return [...a, ...b];
  });

  failIfAnyRejected(await Promise.allSettled([...p1, ...p2]));
  logger.logWalks(walks, "validate");

  // Now that we've found the fn+entities to run, run them and collect any errors
  const p3 = [...fns.entries()].flatMap(([fn, entities]) =>
    [...entities].map(async (entity) => coerceError(entity, await fn(entity))),
  );
  const errors = failIfAnyRejected(await Promise.allSettled(p3)).flat();
  if (errors.length > 0) {
    throw new ValidationErrors(errors);
  }
}

// Run *non-reactive* (those with `fields: undefined`) rules of explicitly mutated entities,
// because even for reactive validations on mutated entities, we defer to addReactiveValidations
// to mark only the rules that need to run.
async function validateSimpleRules(
  todos: Record<string, Todo>,
  // Which prepared rules to run, i.e. pre-flush validation or post-flush commit rules.
  getRules: (meta: EntityMetadata) => SimpleRule[] = (meta) => meta.simpleRules!,
): Promise<void> {
  let p: Promise<ValidationError[]>[] | undefined = undefined;
  for (const todoKey in todos) {
    const { inserts, updates } = todos[todoKey];
    for (const entities of [inserts, updates]) {
      for (const entity of entities) {
        if (entity.isDeletedEntity) continue;
        for (const rule of getRules(getMetadata(entity))) {
          const pending = invokeSimpleRule(entity, rule);
          if (pending !== undefined) (p ??= []).push(pending);
        }
      }
    }
  }
  if (!p) return;
  const errors = failIfAnyRejected(await Promise.allSettled(p)).flat();
  if (errors.length > 0) {
    throw new ValidationErrors(errors);
  }
}

/** Invokes a single validation rule, coercing its result/sync throws into a promise. */
export async function invokeRule(
  entity: Entity,
  fn: (entity: any) => MaybePromise<ValidationRuleResult>,
): Promise<ValidationError[]> {
  return coerceError(entity, await fn(entity));
}

/**
 * Runs a non-reactive validation or commit rule, and returns a promise of its errors.
 *
 * Returns `undefined` if the rule itself synchronously returns `undefined`, i.e. a required field is set. Most rules do,
 * and `em.flush` runs every rule for every changed entity, so this avoids creating a promise for each one.
 */
function invokeSimpleRule(entity: Entity, rule: SimpleRule): Promise<ValidationError[]> | undefined {
  try {
    const result = runSimpleRule(entity, rule);
    return result === undefined ? undefined : invokeRule(entity, () => result);
  } catch (error) {
    // Reject instead of throwing, because `validateSimpleRules` must still await the async rules that it already
    // started. Otherwise, if one of them also rejects, Node reports an unhandled rejection and exits.
    return Promise.reject(error);
  }
}

/** Runs a non-reactive rule, and times it under its registration name if the EntityManager has metrics. */
function runSimpleRule(entity: Entity, rule: SimpleRule): MaybePromise<ValidationRuleResult> {
  // Keep the original rule function in metadata: cannotBeUpdated carries immutable-field flags.
  const { fn } = rule;
  const metrics = getEmInternalApi(entity.em).metrics;
  if (!metrics) return fn(entity);

  const totals = metrics.start(rule.evaluation);
  const started = performance.now();
  let value: MaybePromise<ValidationRuleResult>;
  try {
    value = fn(entity);
  } catch (error) {
    metrics.finish(totals, started);
    throw error;
  }
  return metrics.finish(totals, started, value);
}

/** Runs the `beforeBegin` hooks. Drivers call this before they send `BEGIN`. */
export function driverBeforeBegin<TXN>(em: EntityManager<any, any, TXN>, txn: TXN): Promise<unknown> {
  return runTransactionHooks(em, txn, getEmInternalApi(em).hooks.beforeBegin);
}

/** Returns the SQL from the `afterBeginSql` hooks, for drivers to send right behind `BEGIN`. */
export function driverAfterBeginSql(em: EntityManager<any, any, any>): SqlFragment[] {
  const statements = getEmInternalApi(em).hooks.afterBeginSql.flatMap((fn) => fn(em));
  // Each statement stands alone, so give it a new `Ctx` with no aliases from another query
  return statements.map((expr) => renderSql(asNode(expr).parseSql(new Ctx(new AliasAssigner(), undefined))));
}

/** Runs the `afterBeginAsync` hooks, after `BEGIN` and the `afterBeginSql` statements have worked. */
export async function driverAfterBeginAsync<TXN>(
  em: EntityManager<any, any, TXN>,
  txn: TXN,
  begun?: Promise<unknown>,
): Promise<void> {
  const { afterBeginAsync } = getEmInternalApi(em).hooks;
  // Without any hooks, don't wait for `begun`, so that `em.flush` can send its writes right away
  if (afterBeginAsync.length === 0) return;
  await begun;
  await runTransactionHooks(em, txn, afterBeginAsync);
}

/** Runs the `beforeCommit` hooks. Drivers call this before they send `COMMIT`. */
export function driverBeforeCommit<TXN>(em: EntityManager<any, any, TXN>, txn: TXN): Promise<unknown> {
  return runTransactionHooks(em, txn, getEmInternalApi(em).hooks.beforeCommit);
}

/** Runs the `afterCommit` hooks. Drivers call this once the transaction has committed. */
export function driverAfterCommit<TXN>(em: EntityManager<any, any, TXN>, txn: TXN): Promise<unknown> {
  return runTransactionHooks(em, txn, getEmInternalApi(em).hooks.afterCommit);
}

/** Runs the hooks at the same time. If any fail, throws the error that happened first, once they have all finished. */
async function runTransactionHooks<TXN>(
  em: EntityManager<any, any, TXN>,
  txn: TXN,
  hooks: HookFn<TXN>[],
): Promise<void> {
  // Keep this lambda `async`, so that if a hook throws synchronously, we still wait for the hooks that already started
  const running = hooks.map(async (fn) => fn(em, txn));
  try {
    // Throw the error that happened first, because it has the actual cause. After one hook's SQL fails, Postgres rejects
    // the other hooks' SQL too, saying only that the transaction is aborted.
    await Promise.all(running);
  } finally {
    // Wait for the other hooks before we throw. After that, the driver rolls back any open transaction and releases the
    // connection, so a hook that was still running could save its writes outside of the transaction.
    await Promise.allSettled(running);
  }
}

async function runHookOnTodos(
  ctx: unknown,
  hook: EntityHook,
  todos: Record<string, Todo>,
  keys: ("inserts" | "deletes" | "updates")[],
): Promise<void> {
  // Only collect entities for todos whose type hierarchy actually has this hook, so that
  // hook-less bulk flushes skip the per-entity array building entirely.
  let entities: EntityW[] | undefined = undefined;
  for (const todoKey in todos) {
    const todo = todos[todoKey];
    if (!metaHasHook(todo.metadata, hook)) continue;
    for (const k of keys) {
      for (const e of todo[k]) {
        if (k !== "deletes" && e.isDeletedEntity) continue;
        (entities ??= []).push(e);
      }
    }
  }
  if (entities) return runHook(ctx, hook, entities);
}

/** Returns whether any of the `entities` have a `config.beforeCommit` hook. */
function anyHasBeforeCommitHooks(entities: Set<EntityW>): boolean {
  // Use a loop, because `Set` doesn't have `some`, and a large flush shouldn't copy its entities just to check this
  for (const e of entities) if (getMetadata(e).hasBeforeCommitHooks) return true;
  return false;
}

/** Returns whether `meta`'s base/self/sub hierarchy has any `hook` functions registered. */
function metaHasHook(meta: EntityMetadata, hook: EntityHook): boolean {
  for (const m of getBaseSelfAndSubMetas(meta)) {
    if (m.config.__data.hooks[hook].length > 0) return true;
  }
  return false;
}

async function runHook(ctx: unknown, hook: EntityHook, entities: EntityW[]): Promise<void> {
  let p: Promise<unknown>[] | undefined = undefined;
  for (const entity of entities) {
    for (const m of getBaseAndSelfMetas(getMetadata(entity))) {
      for (const fn of m.config.__data.hooks[hook]) {
        // Use an explicit `async` invoke to ensure all hooks are promises, i.e. so that a
        // non-promise hook blowing up doesn't orphan the others.
        (p ??= []).push(invokeHook(fn, entity, ctx));
      }
    }
  }
  if (!p) return;
  // Use `allSettled` so that even if 1 hook blows up, we don't orphan other hooks mid-flush
  // (causes weird errors when/if they try to access the EntityManager that has "moved on")
  const results = await Promise.allSettled(p);
  failIfAnyRejected(results);
}

/** Invokes a single hook fn, coercing sync throws into rejections. */
async function invokeHook(fn: (entity: any, ctx: any) => unknown, entity: EntityW, ctx: unknown): Promise<unknown> {
  return fn(entity, ctx);
}

function beforeDelete(ctx: unknown, todos: Record<string, Todo>): Promise<unknown> {
  return runHookOnTodos(ctx, "beforeDelete", todos, ["deletes"]);
}

/**
 * Run the pending write hooks in create, update, flush order.
 *
 * Capture the entities due for this pass before invoking any callbacks. On validate-only flushes
 * record completion after each hook batch succeeds, before validation rules can reject the changes.
 * The ordinary flush loop still owns discovery of new entities and all SQL work.
 */
async function runPreWriteHooks(
  ctx: unknown,
  todos: Record<string, Todo>,
  trackHookCompletion: boolean,
): Promise<void> {
  const creates: EntityW[] = [],
    updates: EntityW[] = [],
    flushes: EntityW[] = [];
  for (const todo of Object.values(todos)) {
    const hasCreate = metaHasHook(todo.metadata, "beforeCreate");
    const hasUpdate = metaHasHook(todo.metadata, "beforeUpdate");
    const hasFlush = metaHasHook(todo.metadata, "beforeFlush");
    if (hasCreate || hasFlush) {
      for (const entity of todo.inserts) {
        const data = getInstanceData(entity);
        if (hasCreate && !data.beforeCreateRan) creates.push(entity);
        if (hasFlush && !data.flushHooksCurrent) flushes.push(entity);
      }
    }
    if (hasUpdate || hasFlush) {
      for (const entity of todo.updates) {
        if (getInstanceData(entity).flushHooksCurrent) continue;
        if (hasUpdate) updates.push(entity);
        if (hasFlush) flushes.push(entity);
      }
    }
  }

  await dispatch("beforeCreate", creates);
  await dispatch("beforeUpdate", updates);
  await dispatch("beforeFlush", flushes);

  async function dispatch(hook: "beforeCreate" | "beforeUpdate" | "beforeFlush", entities: EntityW[]) {
    if (!entities.length) return;
    const live = entities.filter((e) => !e.isDeletedEntity);
    await runHook(ctx, hook, live);
    if (!trackHookCompletion) return;

    for (const entity of live) {
      const data = getInstanceData(entity);
      if (hook === "beforeCreate") data.markBeforeCreateRan();
      else data.flushHooksCurrent = true;
    }
  }
}

function afterValidation(ctx: unknown, todos: Record<string, Todo>): Promise<unknown> {
  return runHookOnTodos(ctx, "afterValidation", todos, ["inserts", "updates"]);
}

/** Collects changed entities from flush todos, i.e. m2m endpoint entities. */
function entitiesFromTodos(
  entityTodos: Record<string, Todo>,
  joinRowTodos: Record<string, JoinRowTodo>,
): readonly Entity[] {
  const entities = new Set<Entity>();
  for (const todo of Object.values(entityTodos)) {
    for (const list of [todo.inserts, todo.updates, todo.deletes]) {
      for (const entity of list) entities.add(entity);
    }
  }
  for (const todo of Object.values(joinRowTodos)) {
    for (const rows of [todo.newRows, todo.deletedRows]) {
      for (const row of rows) {
        // For enum m2ms, a column value is the enum's numeric id rather than an entity.
        for (const value of Object.values(row.columns)) {
          if (isEntity(value)) entities.add(value);
        }
      }
    }
  }
  return [...entities];
}

function beforeCommit(ctx: unknown, entities: Set<EntityW>): Promise<unknown> {
  return runHook(ctx, "beforeCommit", [...entities]);
}

function afterCommit(ctx: unknown, entities: Set<EntityW>): Promise<unknown> {
  return runHook(ctx, "afterCommit", [...entities]);
}

/** Given a validation rule result `maybeError`, returns a canonical `ValidationError[]`. */
function coerceError(entity: Entity, maybeError: ValidationRuleResult): ValidationError[] {
  if (maybeError === undefined) {
    return [];
  } else if (typeof maybeError === "string") {
    return [{ entity, message: maybeError }];
  } else if (Array.isArray(maybeError)) {
    return maybeError.map((e) => {
      if (typeof e === "string") {
        return { entity, message: e };
      } else {
        return { entity, ...e };
      }
    });
  } else {
    return [{ entity, ...maybeError }];
  }
}

/** Evaluates each (non-async) derived field to see if it's value has changed. */
function recalcSynchronousDerivedFields(todos: Record<string, Todo>) {
  for (const todoKey in todos) {
    const todo = todos[todoKey];
    for (const entities of [todo.inserts, todo.updates]) {
      for (const entity of entities) {
        if (entity.isDeletedEntity) continue;
        // Use the per-meta cached field list instead of rebuilding a map per hook loop
        for (const fieldName of getMetadata(entity).syncDerivedFields!) {
          // setField will intelligently mark/not mark the field as dirty.
          setField(entity, fieldName as any, (entity as any)[fieldName]);
        }
      }
    }
  }
}

/** Invokes only the most specific handler, falling back to a base type when no concrete-type handler exists. */
function invokeCloneCallback<A extends [EntityW, ...EntityW[]], R>(
  callback: ((...args: A) => R) | object | undefined,
  ...args: A
): R | undefined {
  if (typeof callback === "function") return callback(...args);
  if (!callback) return undefined;

  // The public maps correlate each handler's parameters with its metadata type; dispatch restores that pairing.
  const handlers = callback as Record<string, ((...args: A) => R) | undefined>;
  let meta: EntityMetadata | undefined = getMetadata(args[0]);
  while (meta) {
    const handler = Object.hasOwn(handlers, meta.type) ? handlers[meta.type] : undefined;
    if (handler) return handler(...args);
    meta = meta.baseType ? getMetadataForType(meta.baseType) : undefined;
  }
  return undefined;
}

/** Recursively crawls through `entity`, with the given populate `deep` hint, and adds anything found to `found`. */
async function crawl<T extends Entity>(
  found: Set<Entity>,
  // We keep skipMap separated out, instead of tuple-izing `found`, so that `found`
  // can be a set that is cheap to insert & check for duplicates.
  skipMap: WeakMap<Entity, string[]>,
  entities: readonly T[],
  deep: LoadHint<T>,
  opts: { skipIf?: (entity: Entity) => boolean; skip?: object } = {},
): Promise<void> {
  const { skipIf = () => false } = opts ?? {};

  const skip = deepNormalizeHint(opts.skip ?? {});
  // If we're passed `skip = { author: "publisher" }`, which is asking to "don't set `author.publisher`", then
  // `author` will technically be a key in the "skip hint", but it's only there for us to hop down into.
  // So we actually _don't_ skip any fields that have sub-hints, b/c it's the sub-hints themselves we want to skip.
  const skipFields = Object.keys(skip).filter((key) => Object.keys((skip as any)[key]).length === 0);

  // It's tempting to check `!found.has(entity)` here, but that would short-circuit later crawling the
  // entity at a potentially different point in the graph, i.e. a deep hint like:
  //
  // `{ comment: parent, books: { author: "publisher" } }`
  //
  // If the `comment.parent` was the same `Author` as a `books.author`, but we "crawled it first", we'd miss
  // crawling through the author a 2nd time and cloning the publisher.
  const entitiesToClone = entities.filter((e) => !skipIf(e));
  for (const entity of entitiesToClone) {
    found.add(entity);
    skipMap.set(entity, skipFields);
  }
  await Promise.all(
    entitiesToClone.flatMap((entity) =>
      (Object.entries(adaptHint(deep)) as [keyof RelationsIn<T> & string, LoadHint<any>][]).map(
        async ([relationName, nested]) => {
          const relation = entity[relationName];
          // If we're using a deep `skip` hint, drill in to it
          const _opts = { ...opts, skip: (skip as any)[relationName] };
          if (relation instanceof OneToManyCollection) {
            const relatedEntities: readonly Entity[] = await relation.load();
            await crawl(found, skipMap, relatedEntities, nested, _opts);
          } else if (relation instanceof OneToOneReferenceImpl) {
            const related: Entity | undefined = await relation.load();
            if (related) {
              await crawl(found, skipMap, [related], nested, _opts);
            }
          } else if (relation instanceof ManyToOneReferenceImpl) {
            const related: Entity | undefined = await relation.load();
            if (related) {
              await crawl(found, skipMap, [related], nested, _opts);
            }
          } else if (relation instanceof ReactiveReferenceImpl) {
            const relatedEntities: readonly Entity[] = await relation.load();
            await crawl(found, skipMap, relatedEntities, nested, _opts);
          } else {
            fail(`Uncloneable relation: ${relationName}`);
          }
        },
      ),
    ),
  );
}

/** Takes our flexible string or array or hash load hint and makes it always a hash. */
function adaptHint<T extends Entity>(hint: LoadHint<T> | undefined): NestedLoadHint<T> {
  if ((typeof hint as any) === "string") {
    return { [hint as any]: {} } as any;
  } else if (Array.isArray(hint)) {
    return Object.fromEntries(hint.map((relation) => [relation, {}]));
  } else if (hint) {
    return hint as NestedLoadHint<T>;
  } else {
    return {};
  }
}

export function isDefined<T extends any>(param: T | undefined | null): param is T {
  return param !== null && param !== undefined;
}

function getCascadeDeleteRelations(entity: Entity): AbstractRelationImpl<any, any>[] {
  return getBaseAndSelfMetas(getMetadata(entity)).flatMap((meta) => {
    return meta.config.__data.cascadeDeleteFields.map((fieldName) => (entity as any)[fieldName]);
  });
}

function isCustomRelation(r: AbstractRelationImpl<any, any>): boolean {
  return (
    r instanceof CustomCollection ||
    r instanceof CustomReference ||
    r instanceof ReactiveReferenceImpl ||
    // Recursive collections also walk other relations. Refreshing them alongside an in-flight
    // mentor reference can cache the old ancestor path even after the new mentors arrive.
    isReadOnlyCollection(r)
  );
}

/**
 * Gives each updated entity a new `updatedAt`, so that a stale `EntityManager` can't overwrite our changes.
 *
 * I.e. without this, `em2` could overwrite the `em1` changes without an oplock error:
 *
 * - Another process saves `a:1` at `10:00:00.100`, and then `em1` and `em2` both load it.
 * - `em1` flushes within the same millisecond, so it sets `updated_at` to `10:00:00.100` again.
 * - `em2` flushes later, with `WHERE id = 1 AND updated_at = '10:00:00.100'`, which still matches the row.
 *
 * To prevent this, we artificially bump `em1`'s `updatedAt` 1ms into the future, i.e. to `10:00:00.101`.
 */
function maybeBumpUpdatedAt(rm: ReactionsManager, todos: Record<string, Todo>, now: Date): void {
  for (const todo of Object.values(todos)) {
    const { updatedAt } = todo.metadata.timestampFields ?? {};
    if (updatedAt) {
      for (const e of todo.updates) {
        // A todo can group several subtypes. Use each entity's field to include its subtype's reactions.
        const orm = getInstanceData(e);
        const field = orm.metadata.allFields[updatedAt];
        const current = getField(e, updatedAt, true);
        // Save the row's current timestamp for the oplock check. We can't use `setField`, because it only saves the
        // value from before the first change. I.e. when a ReactiveQueryField makes one flush update a row twice, the
        // second UPDATE must check for the timestamp from the first UPDATE.
        orm.markFieldDirty(updatedAt, current);
        const serde = field.serde as TimestampSerde<unknown>;
        let bumped = serde.mapFromNow(now);
        // If `now` is the same as `current`, advance it by 1ms. Otherwise our write would be invisible to other writers'
        // oplock checks.
        if (versionKey(bumped) === versionKey(current)) bumped = serde.mapFromNow(new Date(now.getTime() + 1));
        orm.data[updatedAt] = bumped;
        // We skipped `setField`, so reset caches here. Otherwise a ReactiveField could read an old value from
        // a property and save it. I.e. the property might return the author's latest `book.updatedAt`.
        getEmInternalApi(e.em).cacheManager.invalidateField(field);
        rm.queueDownstreamReactables(e, field);
      }
    }
  }
}

let lastNow = undefined as Date | undefined;

// exposed so tests that do their own time management can override lastNow to get correct updatedAt values
export function setLastNow(now: Date | undefined) {
  lastNow = now;
}

function getNow(): Date {
  let now = new Date();
  // If we detect time has not progressed (or went backwards), we're probably in test that
  // has frozen time, which can throw off our oplocks b/c if Joist issues multiple `UPDATE`s
  // with exactly the same `updated_at`, the `updated_at` SQL trigger fallback will think "the caller
  // didn't self-manage `updated_at`" and so bump it for them. Which is fine, but now
  // Joist doesn't know about the bumped time, and the 2nd `UPDATE` will fail.
  // (We're technically moving away from trigger-driven oplocks, but keeping this for now.)
  if (lastNow && (lastNow.getTime() === now.getTime() || now.getTime() < lastNow.getTime())) {
    now = new Date(lastNow.getTime() + 1);
  }
  lastNow = now;
  return now;
}

/** Given a `row` from the db, resolves the CTI/STI subtype, if applicable. */
function findConcreteMeta(maybeBaseMeta: EntityMetadata, rowData: RowData, rowIndex: number): EntityMetadata {
  // Common case of no CTI or STI inheritance; only probe __class for CTI metas so that
  // lazy/columnar stores don't pay a missing-column lookup per row for regular entities
  if (maybeBaseMeta.inheritanceType === undefined) {
    return maybeBaseMeta;
  }
  const __class = rowData.get(rowIndex, "__class");
  if (!__class && maybeBaseMeta.inheritanceType !== "sti") {
    return maybeBaseMeta;
  }
  if (__class) {
    if (__class === "_" && maybeBaseMeta.ctiAbstract) {
      const id = rowData.get(rowIndex, "id");
      throw new Error(`${maybeBaseMeta.type} ${tagId(maybeBaseMeta, id)} must be instantiated via a subtype`);
    }
    // Look for the CTI __class from the driver telling us which subtype to instantiate
    return maybeBaseMeta.subTypesByType!.get(__class) ?? maybeBaseMeta;
  } else if (maybeBaseMeta.inheritanceType === "sti") {
    // Look for the STI discriminator value
    const baseMeta = getBaseMeta(maybeBaseMeta);
    const value = rowData.get(rowIndex, baseMeta.stiDiscriminatorColumnName!);
    return baseMeta.subTypesByStiValue!.get(value) ?? baseMeta;
  } else {
    throw new Error("Unknown inheritance type");
  }
}

/** Sets the `Animal.type` enum to the right subtype value. */
function setStiDiscriminatorValue(baseMeta: EntityMetadata, entity: Entity): void {
  const typeName = entity.constructor.name;
  const st = baseMeta.subTypesByType!.get(typeName);
  if (st) {
    const field = baseMeta.fields[baseMeta.stiDiscriminatorField!] as EnumField;
    const code = (field.enumDetailType.findById(st.stiDiscriminatorValue!) as any).code;
    (entity as any)[baseMeta.stiDiscriminatorField!] = code;
  } else {
    (entity as any)[baseMeta.stiDiscriminatorField!] = undefined;
  }
}

function findPendingFlushEntities<Entity extends EntityW>(
  maybePendingFlushEntities: Set<Entity>,
  hooksInvoked: Set<Entity>,
  pendingFlush: Set<Entity>,
  pendingHooks: Set<Entity>,
  alreadyRanHooks: Set<Entity>,
): void {
  for (const e of maybePendingFlushEntities) {
    if (getInstanceData(e).pendingOperation === "none") {
      maybePendingFlushEntities.delete(e);
      continue;
    }
    if (!hooksInvoked.has(e)) {
      pendingHooks.add(e);
    } else {
      alreadyRanHooks.add(e);
    }
    pendingFlush.add(e);
  }
}

/** Returns true if the caller explicitly asked `find` to use SQL pagination. */
function hasPaginationSettings(options: object): boolean {
  return "limit" in options || "offset" in options;
}

/** An error we throw to get knex to `ROLLBACK`, but then catch. */
class InMemoryRollbackError extends Error {}

/** An error thrown by `em.flush` after a previous `em.flush` on the same EntityManager failed. */
export class FailedFlushError extends Error {
  constructor(cause: unknown) {
    super("EntityManager cannot flush after a previous flush failed, use a new EntityManager", { cause });
  }
}

/** An error thrown when `em.mode === "read-only"` but entities are mutated/flushed. */
export class ReadOnlyError extends Error {
  constructor() {
    super("EntityManager is read-only");
  }
}

function maybeSetupHookOrdering(todos: Record<string, Todo>): Record<string, Todo>[] {
  // I'm too rushed to use a topo sort
  const group1: Record<string, Todo> = {};
  const group2: Record<string, Todo> = {};
  for (const todo of Object.values(todos)) {
    // If I should run before `cstr`, I go in group1
    const shouldRunBeforeAnotherGroup = todo.metadata.config.__data.runHooksBefore.some(
      (cstr) => getBaseMeta(getMetadata(cstr)).type in todos,
    );
    const group = shouldRunBeforeAnotherGroup ? group1 : group2;
    group[todo.metadata.type] = todo;
  }
  return Object.keys(group1).length ? [group1, group2] : [group2];
}

/** Verifies every loaded entity matches the requested STI subtype. */
function assertStiSubtypes<T extends Entity>(meta: EntityMetadata<T>, entities: readonly T[]): void {
  if (meta.inheritanceType === "sti" && meta.baseType) {
    let wrongType: T[] | undefined;
    for (let i = 0; i < entities.length; i++) {
      const entity = entities[i];
      if (!(entity instanceof meta.cstr)) (wrongType ??= []).push(entity);
    }
    if (wrongType) {
      throw new Error(`${wrongType.join(", ")} were not of type ${meta.cstr.name}`);
    }
  }
}

/**
 * Given an `err` thrown in "a different context", i.e. a database error or dataloader error
 * that doesn't include our stack trace, append our stack for better debugging.
 *
 * See https://github.com/brianc/node-postgres/pull/2983
 */
export function appendStack(err: unknown, dummy: Error): unknown {
  if (err && typeof err === "object" && "stack" in err) {
    err.stack += dummy.stack!.replace(/.*\n/, "\n");
  }
  return err;
}

/** Probe for `ctx.logger.debug` if it exists, otherwise fallback on `console.log`. */
function getDefaultWriteFn(ctx: unknown): WriteFn {
  return ctx &&
    typeof ctx === "object" &&
    "logger" in ctx &&
    ctx.logger &&
    typeof ctx.logger === "object" &&
    "debug" in ctx.logger &&
    ctx.logger.debug instanceof Function
    ? ctx.logger.debug.bind(ctx.logger)
    : console.log;
}

const fieldMap: Record<string, [Field, FieldColumn][]> = {};
// Generates what a row from the db would look like for a given entity
export function createRowFromEntityData(e: Entity, opts: { preferOriginalData?: boolean } = {}) {
  const { preferOriginalData = true } = opts;
  const { rowData, rowIndex, data, originalData, metadata: meta } = getInstanceData(e);
  const __class = e.constructor.name;
  if (!fieldMap[__class]) {
    fieldMap[__class] = [];
    for (const field of Object.values(meta.allFields)) {
      if (!field.serde) continue;
      for (const column of field.serde.columns) {
        fieldMap[__class].push([field, column]);
      }
    }
  }

  const row: Record<string, any> = meta.inheritanceType === "cti" ? { __class } : {};

  for (const [field, column] of fieldMap[__class]) {
    const value: any =
      // Ideally, we could only go through the serde for data that has actually changed since the last time it was
      // fetched from the db and just use the row value for everything else.  Unfortunately, we lose track of which
      // fields are modified on flush. So we have to assume that anything present in `data` is a change and push it
      // through the serde.
      field.fieldName in originalData || field.fieldName in data
        ? // If our field is in originalData, then the field has been changed since flush. Our `row` should
          // reflect what would come from the db if we queried it right now, so use originalData when present
          column.rowValue(preferOriginalData && field.fieldName in originalData ? originalData : data)
        : // `data` is lazy and isn't set until it's accessed, so if the field isn't present there, then we should
          // be safe to pull the raw data out of the as-loaded RowData
          rowData.get(rowIndex, column.columnName);
    row[column.columnName] = value ?? null;
  }
  return row;
}
