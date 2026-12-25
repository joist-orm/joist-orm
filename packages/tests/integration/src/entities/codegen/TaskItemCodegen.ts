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
  mustBeSubType,
  newChangesProxy,
  newRequiredRule,
  newScopeFn,
  type OptsOf,
  type OrderBy,
  type PartialOrNull,
  type Scope,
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
  type Entity,
  EntityManager,
  newTaskItem,
  type Task,
  type TaskId,
  type TaskItem,
  taskItemMeta,
  type TaskNew,
  type TaskNewId,
  type TaskNewOrder,
  type TaskOld,
  type TaskOldId,
  type TaskOldOrder,
  type TaskOrder,
  type TaskThird,
  type TaskThirdId,
} from "../entities";

export type TaskItemId = Flavor<string, "TaskItem">;

export interface TaskItemFields {
  id: { kind: "primitive"; type: string; unique: true; nullable: never };
  createdAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  updatedAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  newTask: { kind: "m2o"; type: TaskNew; nullable: undefined; derived: false };
  oldTask: { kind: "m2o"; type: TaskOld; nullable: undefined; derived: false };
  task: { kind: "m2o"; type: Task; nullable: undefined; derived: false };
}

export interface TaskItemColumns {
  id: { fieldName: "id"; type: IdOf<TaskItem>; entity: TaskItem; nullable: false; insert: "optional"; update: false };
  createdAt: { type: Date; fieldName: "createdAt"; nullable: false; insert: "optional"; update: true };
  updatedAt: { type: Date; fieldName: "updatedAt"; nullable: false; insert: "optional"; update: true };
  newTaskId: { type: IdOf<Task>; entity: Task; fieldName: "newTask"; nullable: true; insert: "optional"; update: true };
  oldTaskId: { type: IdOf<Task>; entity: Task; fieldName: "oldTask"; nullable: true; insert: "optional"; update: true };
  taskId: { type: IdOf<Task>; entity: Task; fieldName: "task"; nullable: true; insert: "optional"; update: true };
}

export interface TaskItemOpts {
  newTask?: TaskNew | TaskNewId | null;
  oldTask?: TaskOld | TaskOldId | null;
  task?: Task | TaskId | null;
}

export interface TaskItemIdsOpts {
  newTaskId?: TaskNewId | null;
  oldTaskId?: TaskOldId | null;
  taskId?: TaskId | null;
}

export interface TaskItemFilter {
  id?: ValueFilter<TaskItemId, never> | null;
  createdAt?: ValueFilter<Date, never>;
  updatedAt?: ValueFilter<Date, never>;
  newTask?: EntityFilter<TaskNew, TaskNewId, FilterOf<TaskNew>, null>;
  oldTask?: EntityFilter<TaskOld, TaskOldId, FilterOf<TaskOld>, null>;
  task?: EntityFilter<Task, TaskId, FilterOf<Task>, null>;
  taskTaskNew?: EntityFilter<TaskNew, TaskNewId, FilterOf<TaskNew>, null>;
  taskTaskOld?: EntityFilter<TaskOld, TaskOldId, FilterOf<TaskOld>, null>;
  taskTaskThird?: EntityFilter<TaskThird, TaskThirdId, FilterOf<TaskThird>, null>;
}

export interface TaskItemGraphQLFilter {
  id?: ValueGraphQLFilter<TaskItemId>;
  createdAt?: ValueGraphQLFilter<Date>;
  updatedAt?: ValueGraphQLFilter<Date>;
  newTask?: EntityGraphQLFilter<TaskNew, TaskNewId, GraphQLFilterOf<TaskNew>, null>;
  newTaskId?: ValueGraphQLFilter<TaskNewId>;
  oldTask?: EntityGraphQLFilter<TaskOld, TaskOldId, GraphQLFilterOf<TaskOld>, null>;
  oldTaskId?: ValueGraphQLFilter<TaskOldId>;
  task?: EntityGraphQLFilter<Task, TaskId, GraphQLFilterOf<Task>, null>;
  taskId?: ValueGraphQLFilter<TaskId>;
  taskTaskNew?: EntityGraphQLFilter<TaskNew, TaskNewId, GraphQLFilterOf<TaskNew>, null>;
  taskTaskOld?: EntityGraphQLFilter<TaskOld, TaskOldId, GraphQLFilterOf<TaskOld>, null>;
  taskTaskThird?: EntityGraphQLFilter<TaskThird, TaskThirdId, GraphQLFilterOf<TaskThird>, null>;
}

export interface TaskItemOrder {
  id?: OrderBy;
  createdAt?: OrderBy;
  updatedAt?: OrderBy;
  newTask?: TaskNewOrder;
  oldTask?: TaskOldOrder;
  task?: TaskOrder;
}

export interface TaskItemFactoryExtras {
}

export interface TaskItemScopes {
}

export type TaskItemScope = Scope<TaskItem, TaskItemScopes>;

export const taskItemConfig = new ConfigApi<TaskItem, Context>();

export const taskItemScope = newScopeFn<TaskItem, TaskItemScope>("TaskItem");

taskItemConfig.addRule(newRequiredRule("createdAt"));
taskItemConfig.addRule(newRequiredRule("updatedAt"));
taskItemConfig.addRule("newTask", mustBeSubType("newTask"));
taskItemConfig.addRule("oldTask", mustBeSubType("oldTask"));

declare module "joist-core" {
  interface TypeMap {
    TaskItem: {
      entityType: TaskItem;
      filterType: TaskItemFilter;
      gqlFilterType: TaskItemGraphQLFilter;
      orderType: TaskItemOrder;
      optsType: TaskItemOpts;
      fieldsType: TaskItemFields;
      columnsType: TaskItemColumns;
      inheritanceType: never;
      supportsEmExecute: true;
      optIdsType: TaskItemIdsOpts;
      factoryExtrasType: TaskItemFactoryExtras;
      factoryOptsType: Parameters<typeof newTaskItem>[1];
    };
  }
}

export abstract class TaskItemCodegen extends BaseEntity<EntityManager, string, number> implements Entity {
  static readonly tagName = "ti";
  static readonly metadata: EntityMetadata<TaskItem>;

  declare readonly __type: { 0: "TaskItem" };

  readonly newTask: ManyToOneReference<TaskItem, TaskNew, undefined> = hasOne();
  readonly oldTask: ManyToOneReference<TaskItem, TaskOld, undefined> = hasOne();
  readonly task: ManyToOneReference<TaskItem, Task, undefined> = hasOne();

  get id(): TaskItemId {
    return this.idMaybe ?? failNoIdYet("TaskItem");
  }

  get idMaybe(): TaskItemId | undefined {
    return this.idTaggedMaybe;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("TaskItem");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    if ((this.__readFields & 2) !== 0 && this.__taggedId !== undefined) {
      return this.__taggedId;
    }
    const id = this.idDbMaybe;
    return id === undefined ? undefined : (this.__taggedId ??= keyToTaggedId(taskItemMeta, id)!);
  }

  get idDbMaybe(): number | undefined {
    return (this.__readFields & 2) !== 0 ? this.__values.id : getColdField(this, "id", 1);
  }

  get createdAt(): Date {
    return (this.__readFields & 1) !== 0 ? this.__values.createdAt : getColdField(this, "createdAt", 0);
  }

  get updatedAt(): Date {
    return (this.__readFields & 32) !== 0 ? this.__values.updatedAt : getColdField(this, "updatedAt", 5);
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
  set(opts: Partial<TaskItemOpts>): void {
    setOpts(this as any as TaskItem, opts);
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
  setPartial(opts: PartialOrNull<TaskItemOpts>): void {
    setOpts(this as any as TaskItem, opts as OptsOf<TaskItem>, { partial: true });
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
  setDeepPartial(opts: DeepPartialOrNull<TaskItem>): Promise<void> {
    return updatePartial(this as any as TaskItem, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<TaskItem> {
    return newChangesProxy(this) as any;
  }

  /**
   * Traverse from this entity using a lens, and load the result.
   *
   * @see {@link https://joist-orm.io/advanced/lenses | Lens Traversal} on the Joist docs
   */
  load<U, V>(fn: (lens: Lens<TaskItem>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as TaskItem, fn, opts);
  }

  populate<const H extends LoadHint<TaskItem>>(
    opts: { hint: H & ValidLoadHint<TaskItem, H>; forceReload?: boolean },
  ): Promise<Loaded<TaskItem, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<TaskItem>>(hint: H & ValidLoadHint<TaskItem, H>): Promise<Loaded<TaskItem, H>>;
  populate<const H extends LoadHint<TaskItem>, V>(
    opts: { hint: H & ValidLoadHint<TaskItem, H>; forceReload?: boolean },
    fn: (ti: Loaded<TaskItem, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<TaskItem>, V>(
    hint: H & ValidLoadHint<TaskItem, H>,
    fn: (ti: Loaded<TaskItem, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<TaskItem>, V>(
    hintOrOpts: any,
    fn?: (ti: Loaded<TaskItem, H>) => V,
  ): Promise<Loaded<TaskItem, H> | V> {
    return this.em.populate(this as any as TaskItem, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<TaskItem>>(hint: H): this is Loaded<TaskItem, H> {
    return isLoaded(this as any as TaskItem, hint);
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
  toJSON<const H extends ToJsonHint<TaskItem>>(hint: H & ValidJsonHint<TaskItem, H>): Promise<JsonPayload<TaskItem, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
