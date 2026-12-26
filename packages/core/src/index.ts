import { getInstanceData } from "src/BaseEntity.ts";
import { isClientId, maybeResolveClientReference } from "src/clientIds.ts";
import { getDefaultDependencies } from "src/defaults.ts";
import { type Entity } from "src/Entity.ts";
import { type EntityConstructor, type MaybeAbstractEntityConstructor, getEmInternalApi } from "src/EntityManager.ts";
import { type EntityMetadata, getBaseMeta, getMetadata } from "src/EntityMetadata.ts";
import { getField, setField } from "src/fields.ts";
import { getProperties } from "src/getProperties.ts";
import { isDeleted } from "src/InstanceData.ts";
import { toDbId } from "src/keys.ts";
import type { New } from "src/loading/loadHints.ts";
import { isAllSqlPaths } from "src/loading/loadLens.ts";
import { FactoryInitialValue } from "src/newTestInstance.ts";
import { partitionHint } from "src/preloading/partitionHint.ts";
import { buildWhereClause } from "src/queries/renderConditions.ts";
import { AbstractRelationImpl } from "src/relations/AbstractRelationImpl.ts";
import { AsyncReactiveFieldImpl } from "src/relations/AsyncReactiveField.ts";
import {
  isAsyncProperty,
  isAsyncReactiveField,
  isLazyField,
  isProperty,
  isReactiveField,
  isReactiveGetter,
} from "src/relations/index.ts";
import { ReactiveFieldImpl } from "src/relations/ReactiveField.ts";
import { type OptsOf } from "src/typeMap.ts";
import { fail } from "src/utils.ts";

export const testing = { isAllSqlPaths, getDefaultDependencies, partitionHint };
export const internals = { buildWhereClause };
export { newPgConnectionConfig } from "joist-utils";
export { AliasAssigner } from "src/queries/sql/AliasAssigner.ts";
export type { JoinTree } from "src/queries/sql/JoinTree.ts";
export {
  type AndCondition,
  type ConditionGroup,
  type DomainPredicate,
  type OrCondition,
  type PredicateBrand,
  type SqlCondition,
  type SqlPredicate,
} from "src/queries/conditions.ts";
// Domain aliases belong to em.find; physical table expressions belong to em.query/em.execute.
export {
  alias,
  aliases,
  getAliasMetadata,
  getAliasMgmt,
  getMaybeCtiAlias,
  isAlias,
  newAliasProxy,
  type Alias,
  type AliasBrand,
  type AliasMgmt,
  type AliasColumn,
  type EntityAlias,
  type PolyAlias,
  type PrimitiveAlias,
} from "src/queries/find/Aliases.ts";
export {
  table,
  tables,
  tableMgmt,
  getTableMetadata,
  getTableMgmt,
  isTable,
  newTableProxy,
  type Table,
  type TableFilter,
  type TableBrand,
  type TableSourceBrand,
  type TableFor,
  type TableMgmt,
  type TableSourceMgmt,
  type ReferenceJoin,
  type PrimitiveColumn,
  type EntityColumn,
  type ReferenceColumn,
  type CollectionJoin,
  type PolyReference,
} from "src/queries/sql/Tables.ts";
export {
  declareTable,
  type CustomColumnConfig,
  type CustomColumnInput,
  type CustomColumnInputs,
  type CustomColumnType,
  type CustomTable,
  type CustomTableDefinition,
  type CustomTableFor,
} from "src/queries/sql/custom.ts";
export { BaseEntity, getInstanceData } from "src/BaseEntity.ts";
export { ConditionBuilder } from "src/queries/ConditionBuilder.ts";
export { type Entity, type IdType, isEntity } from "src/Entity.ts";
export type * from "src/EntityFields.ts";
export * from "src/queries/find/EntityFilter.ts";
export * from "src/queries/find/EntityGraphQLFilter.ts";
export * from "src/EntityManager.ts";
export { ReadDriftError, type ReadDrift } from "src/flush/ReadDrift.ts";
export { EntityMetrics, type EntityMetricsSnapshot, type EvaluationStats } from "src/metrics/EntityMetrics.ts";
export * from "src/EntityMetadata.ts";
export type {
  DeleteStatement,
  ExecuteResult,
  InsertStatement,
  InsertValues,
  MutationReturning,
  MutationStatement,
  UpdateStatement,
  UpdateValues,
} from "src/queries/sql/execute.ts";
export type { EnumMetadata } from "src/EnumMetadata.ts";
// `em.query`'s expression surface. Only the user-facing types are re-exported: the runtime half
// (BaseExpr, asNode, deferredCondition, the FnExpr/TemplateExpr node classes) stays internal to
// joist-core, so `parseSql`/`decode`/`encode` never show up as something a user could call.
export {
  type ArrayAggOptions,
  type Expr,
  type ExprBrand,
  exprBrand,
  type ExprLike,
  type InnerJoin,
  type LeftJoin,
} from "src/queries/sql/Expr.ts";
export {
  expr,
  type CaseElse,
  type CaseWhen,
  type ExprFromInput,
  type ExprInput,
} from "src/queries/sql/expressions/expression.ts";
export { skipCondition } from "src/queries/skipCondition.ts";
export type { EntityOrId, HintNode } from "src/loading/HintTree.ts";
export { InstanceData } from "src/InstanceData.ts";
export { type JoinColumnValue, type JoinRow, JoinRowOperation, type ManyToManyLike } from "src/flush/JoinRows.ts";
export type * from "src/flush/PendingChanges.ts";
export { Plugin } from "src/PluginManager.ts";
export {
  type ParsedSql,
  type ColumnSql,
  type StarSql,
  type BoundValue,
  type SqlPart,
  type ParsedSqlCondition,
  type RawSql,
  type JoinedSql,
  type QuerySql,
  type ConditionSql,
  type ExpressionCondition as SqlExpressionCondition,
  joinSql,
  columnSql,
  visitSql,
} from "src/queries/sql/ParsedSqlExpression.ts";
export {
  visitQuery,
  visitQueryExpressions,
  type QueryExpressionContext,
  type QueryExpressionClause,
  type ParsedReadQuery,
  type ParsedSelectQuery,
  type ParsedSetQuery,
  type ParsedExecuteQuery,
} from "src/queries/sql/ParsedQuery.ts";
export type { ParsedSource, ParsedTableSource, ParsedCteSource, ParsedQuerySource } from "src/queries/sql/query.ts";
export * from "src/queries/find/QueryParser.ts";
export * from "src/queries/find/buildFindQuery.ts";
export * from "src/queries/renderConditions.ts";
export type {
  ColumnCondition,
  ExistsCondition,
  ParsedExpressionCondition,
  ParsedExpressionFilter,
  ParsedValueFilter,
  RawCondition,
} from "src/queries/parsedConditions.ts";
export {
  type ParsedEntityFilter,
  makeLike,
  mapToDb,
  parseEntityFilter,
  parseValueFilter,
} from "src/queries/valueFilters.ts";
export {
  filterSoftDeletes,
  lazyExcludedSelects,
  maybeAddNotSoftDeleted,
  stiSubtypeFilter,
} from "src/queries/entityQueryUtils.ts";
export * from "src/queries/find/QueryParser.collectionJoins.ts";
export { visitConditions } from "src/queries/find/QueryVisitor.ts";
export * from "src/RowData.ts";
export { type JoinRowTodo, Todo } from "src/flush/Todo.ts";
export * from "src/changes.ts";
export { ConfigApi, type EntityHook, resetBootFlag } from "src/config.ts";
export { type GuardTransitionMatch, type OnTransitionMatch, type TransitionTable } from "src/transitions.ts";
export {
  configureMetadata,
  getConstructorFromTaggedId,
  getMetadataForTable,
  getMetadataForType,
  maybeGetConstructorFromReference,
} from "src/configure.ts";
export { driverApi } from "src/drivers/driverApi.ts";
export * from "src/drivers/index.ts";
export { getColdField, getField, isChangeableField, isFieldSet, setField } from "src/fields.ts";
export * from "src/getProperties.ts";
export * from "src/json.ts";
export * from "src/keys.ts";
export { kq, kqDot, kqStar } from "src/queries/sql/keywords.ts";
export {
  assertLoaded,
  type DeepNew,
  ensureLoaded,
  isLoaded,
  isNew,
  type Loadable,
  type Loaded,
  type LoadHint,
  type MarkLoaded,
  maybePopulateThen,
  type NestedLoadHint,
  type New,
  type RelationsIn,
  unsafeLoaded,
  type ValidLoadHint,
} from "src/loading/loadHints.ts";
export * from "src/loading/loadLens.ts";
export { setFactoryWriter } from "src/logging/FactoryLogger.ts";
export * from "src/logging/FieldLogger.ts";
export { ReactionLogger, setReactionLogging } from "src/logging/ReactionLogger.ts";
export { lazyField } from "src/newEntity.ts";
export {
  defaultValue,
  factories,
  type FactoryEntityOpt,
  type FactoryOpts,
  getTestIndex,
  isFactoryCreation,
  maybeBranchValue,
  maybeNew,
  maybeNewPoly,
  newTestInstance,
  noValue,
  setFactoryLogging,
  testIndex,
} from "src/newTestInstance.ts";
export { deepNormalizeHint, normalizeHint } from "src/normalizeHints.ts";
export { ImmutableEntitiesPlugin } from "src/plugins/ImmutableEntitiesPlugin.ts";
export type { JoinResult, PreloadHydrator, PreloadPlugin } from "src/plugins/PreloadPlugin.ts";
export { JsonAggregatePreloader } from "src/preloading/JsonAggregatePreloader.ts";
// `em.query`'s query surface; the parse pipeline (SubqueryHandle, parseRootQuery, Plan) stays internal
export {
  type CheckScope,
  type Clauses,
  type EntityQuery,
  type ExpressionOrderBy,
  type ExistsQuery,
  entityQueryBrand,
  type MaybeNull,
  type NameOf,
  type NotWidened,
  type OrderByDirection,
  type OrderByKeys,
  type Query,
  type QueryArg,
  type QueryCondition,
  type QueryJoin,
  type QueryJoinInput,
  type QueryJoinList,
  type QueryRow,
  type QuerySelect,
  type QuerySource,
  type QueryValue,
  recursiveQuery,
  type RecursiveOptions,
  type ResolvedJoins,
  type ScalarQuery,
  type SetQuery,
  query,
  queryMaybe,
  sql,
  type QueryTable,
  type QueryTableBrand,
  type Subquery,
  type SubqueryBrand,
  subqueryBrand,
  type WithInput,
  type WithSource,
} from "src/queries/sql/query.ts";
export {
  convertToLoadHint,
  isTypeOrSubType,
  type Reactable,
  type Reacted,
  type ReactiveHint,
  type ReactiveTarget,
  reverseReactiveHint,
} from "src/reactivity/reactiveHints.ts";
export * from "src/relations/index.ts";
export {
  cannotBeChanged,
  cannotBeUpdated,
  type GenericError,
  maxValueRule,
  minValueRule,
  mustBeSubType,
  newRequiredLazyFieldRule,
  newRequiredRule,
  rangeValueRule,
  ValidationCode,
  type ValidationError,
  ValidationErrors,
  type ValidationRule,
  type ValidationRuleInternal,
  type ValidationRuleResult,
} from "src/rules.ts";
export { getRuntimeConfig, setRuntimeConfig, type RuntimeConfig } from "src/runtimeConfig.ts";
export { nowUTC } from "src/nowUTC.ts";
export * from "src/serde/serde.ts";
export * from "src/serde/columns.ts";
export * from "src/serde/fieldSerde.ts";
export * from "src/queries/find/scopes.ts";
export { maybeRequireTemporal, requireTemporal, Temporal } from "src/serde/temporal.ts";
export * from "src/serde/temporalMappers.ts";
export { isInTrustedContext, runInTrustedContext, runInUntrustedContext } from "src/trusted.ts";
export type * from "src/typeMap.ts";
export { buildUnnestCte, ensureRectangularArraySizes } from "src/queries/unnest.ts";
export { type DeepPartialOrNull, updatePartial, upsert } from "src/upsert.ts";
export {
  abbreviation,
  asNew,
  assertNever,
  cleanSql,
  cleanStringValue,
  fail,
  failIfAnyRejected,
  indexBy,
  partition,
  zeroTo,
} from "src/utils.ts";
export { ensureWithLoaded, StubbedRelation, type WithLoaded, withLoaded } from "src/loading/withLoaded.ts";

// https://spin.atomicobject.com/2018/01/15/typescript-flexible-nominal-typing/
interface Flavoring<FlavorT> {
  _type?: FlavorT;
}

export type Flavor<T, FlavorT> = T & Flavoring<FlavorT>;

/**
 * Sets each value in `values` on the current entity.
 *
 * The default behavior is that passing a value as either `null` or `undefined` will set
 * the field as `undefined`, i.e. automatic `null` to `undefined` conversion.
 *
 * However, if you pass `ignoreUndefined: true`, then any opt that is `undefined` will be treated
 * as "do not set", and `null` will still mean "set to `undefined`". This is useful for implementing
 * APIs were an input of `undefined` means "do not set / noop" and `null` means "unset".
 *
 * Note that constructors _always_ call this method, but if the call is coming from `em.hydrate`, we
 * use `values` being a primary key to short-circuit and let hydration callers assign the values
 * returned by the serde `fromRow` methods.
 */
export function setOpts<T extends Entity>(
  entity: T,
  values: Partial<OptsOf<T>> | undefined,
  opts?: { partial?: boolean; calledFromConstructor?: boolean },
): void {
  const { calledFromConstructor = false, partial } = opts || {};
  // If `values` is undefined, we're being called by `createPartial` that will do its
  // own opt handling, but we still want the sync defaults applied after this opts handling.
  if (values !== undefined) {
    const meta = getMetadata(entity);
    // Use keys instead of entries, to avoid creating a `[key, value]` array for each opt of every new entity
    for (const key of Object.keys(values) as (keyof typeof values & string)[]) {
      setOpt(meta, entity, key, values[key], partial, calledFromConstructor);
    }
  }
}

/**
 * Applies some standard behavior & protections to `entity[key] = value`. I.e.
 *
 * - We don't set over AsyncProperties/relations/etc., and instead call current.set(value)
 * - We catch missing/invalid field names
 * - We handle FactoryInitialValues
 */
export function setOpt<T extends Entity>(
  meta: EntityMetadata<T>,
  entity: T,
  key: string,
  _value: any,
  partial = false,
  calledFromConstructor = false,
): void {
  if (key === "$clientId") {
    throw new Error("$clientId can only be assigned by em.create or em.createPartial");
  }
  if (key === "id" && isClientId(_value)) {
    throw new Error("id must be a database id; use $clientId for client identity");
  }
  const field = meta.allFields[key];
  if (!field) {
    // Allow setting non-field properties like fullName setters
    const prop = getProperties(meta)[key];
    if (!prop) {
      throw new Error(`Unknown field ${key}`);
    }
  }

  // If partial is set, we treat undefined as a noop
  if (partial && _value === undefined) return;
  // Ignore the STI discriminator, em.register will set this accordingly
  if (meta.inheritanceType === "sti" && getBaseMeta(meta).stiDiscriminatorField === key) return;

  // We let optional opts fields be `| null` for convenience, and convert to undefined.
  let value = _value === null ? undefined : _value;
  if (field) value = maybeResolveClientReference(entity, field, value);

  // Use `getField` to side-step `id` blowing up on new entities that are setting an
  // explicit id. Read configured fields as internal so applying opts does not mark the entity for read locking.
  // Otherwise use `entity[key]` to get back the relation.
  const current = key === "id" || field?.assertUnchanged ? getField(entity, key, true) : (entity as any)[key];

  if (current instanceof AbstractRelationImpl) {
    if (calledFromConstructor) {
      current.setFromOpts(value);
    } else {
      current.set(value);
    }
  } else if (isLazyField(current)) {
    current.set(value);
  } else if (isProperty(current) || isAsyncProperty(current) || isReactiveGetter(current)) {
    throw new Error(`Invalid argument, cannot set over ${key} ${current.constructor.name}`);
  } else if (isReactiveField(current) || isAsyncReactiveField(current)) {
    if (value instanceof FactoryInitialValue) {
      if (current instanceof ReactiveFieldImpl) {
        current.setFactoryValue(value.value);
      } else if (current instanceof AsyncReactiveFieldImpl) {
        current.setFactoryValue(value.value);
      } else {
        throw new Error(`Unhandled case ${current.constructor.name}`);
      }
    } else {
      throw new Error(`Invalid argument, cannot set over ${key} ${current.constructor.name}`);
    }
  } else if (value instanceof FactoryInitialValue) {
    // A factory's `withStatus`-style opt: trust the created value, so its `addTransitionReaction`s don't fire
    (entity as any)[key] = value.value;
    getEmInternalApi(entity.em).rm.forgetCreationTransition(entity, key);
  } else {
    // If setting an explicit id, go through setField, otherwise use
    // `entity[key]` to set the value directly to that we go through setters.
    if (key === "id" && entity.isNewEntity) {
      const dbId = toDbId(meta, value);
      // Reject ID changes even before insertion: they would invalidate identity-map entries and cached ID conversions.
      if (current !== undefined && current !== dbId) fail(`Cannot change assigned id of ${meta.type}`);
      setField(entity, key, dbId);
    } else {
      (entity as any)[key] = value;
    }
  }
}

export function ensureNotDeleted(entity: Entity, ignore?: "pending"): void {
  if (isDeleted(entity) && (ignore === undefined || getInstanceData(entity).isDeletedAndFlushed)) {
    fail(`${entity} is marked as deleted`);
  }
}

/** Adds `null` to every key in `T` to accept partial-update-style input. */
export type PartialOrNull<T> = {
  [P in keyof T]?: T[P] | null;
};

export function getRequiredKeys<T extends Entity>(entity: T): string[];
export function getRequiredKeys<T extends Entity>(type: EntityConstructor<T>): string[];
export function getRequiredKeys<T extends Entity>(entityOrType: T | EntityConstructor<T>): string[] {
  return Object.values(getMetadata(entityOrType as any).fields)
    .filter((f) => f.required)
    .map((f) => f.fieldName);
}

export function getRelations(entity: Entity): AbstractRelationImpl<any, any>[] {
  return Object.entries(getProperties(getMetadata(entity)))
    .filter(([, v]) => v instanceof AbstractRelationImpl)
    .map(([name]) => (entity as any)[name]);
}

export function getRelationEntries(entity: Entity): [string, AbstractRelationImpl<any, any>][] {
  return Object.entries(getProperties(getMetadata(entity)))
    .filter(([, v]) => v instanceof AbstractRelationImpl)
    .map(([name]) => [name, (entity as any)[name]]);
}

/** Casts a "maybe abstract" cstr to a concrete cstr when the calling code knows it's safe. */
export function asConcreteCstr<T extends Entity>(cstr: MaybeAbstractEntityConstructor<T>): EntityConstructor<T> {
  return cstr as any;
}

/**
 * Thrown when `.id` is accessed on an entity that does not have an id yet.
 *
 * For Postgres, entities are actually allowed to have ids pre-INSERT, if you call
 * `em.assignNewIds()`. Other databases typically require INSERTs to trigger the auto
 * id assignment.
 */
export class NoIdError extends Error {}

/** Throws a `NoIdError` for `entity`, i.e. because `id` was called before being saved. */
export function failNoIdYet(entity: string): never {
  throw new NoIdError(`${entity} has no id yet`);
}

/**
 * Add a static function since getters can't have type guards.
 *
 * See https://github.com/microsoft/TypeScript/issues/43368
 */
export function isNewEntity<T extends Entity>(entity: T): entity is New<T> {
  return entity.isNewEntity;
}
export * from "./session/index.ts";
