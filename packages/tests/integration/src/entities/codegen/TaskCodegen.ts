import {
  BaseEntity,
  cannotBeUpdated,
  type Changes,
  type Collection,
  ConfigApi,
  type DeepPartialOrNull,
  type EntityFilter,
  type EntityGraphQLFilter,
  type EntityMetadata,
  failNoIdYet,
  type FieldsOf,
  type FilterOf,
  type Flavor,
  getColdField,
  type GraphQLFilterOf,
  hasMany,
  hasManyToMany,
  hasOne,
  hasRecursiveChildren,
  hasRecursiveParents,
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
  nowUTC,
  type OptsOf,
  type OrderBy,
  type PartialOrNull,
  type ReactiveField,
  type ReadOnlyCollection,
  type RelationsOf,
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
  type Author,
  type Entity,
  EntityManager,
  newTask,
  type Tag,
  type TagId,
  type Task,
  type TaskItem,
  type TaskItemId,
  taskMeta,
  type TaskNew,
  type TaskNewId,
  type TaskOld,
  type TaskOldId,
  type TaskThird,
  type TaskThirdId,
  TaskType,
  TaskTypeDetails,
  TaskTypes,
} from "../entities";

export type TaskId = Flavor<string, "Task">;

export interface TaskFields {
  id: { kind: "primitive"; type: string; unique: true; nullable: never };
  durationInDays: { kind: "primitive"; type: number; unique: false; nullable: never; derived: false };
  deletedAt: { kind: "primitive"; type: Date; unique: false; nullable: undefined; derived: false };
  syncDefault: { kind: "primitive"; type: string; unique: false; nullable: undefined; derived: false };
  asyncDefault_1: { kind: "primitive"; type: string; unique: false; nullable: undefined; derived: false };
  asyncDefault_2: { kind: "primitive"; type: string; unique: false; nullable: undefined; derived: false };
  syncDerived: { kind: "primitive"; type: string; unique: false; nullable: undefined; derived: true };
  asyncDerived: { kind: "primitive"; type: string; unique: false; nullable: undefined; derived: true };
  createdAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  updatedAt: { kind: "primitive"; type: Date; unique: false; nullable: never; derived: true };
  type: { kind: "enum"; type: TaskType; nullable: undefined };
  copiedFrom: { kind: "m2o"; type: Task; nullable: undefined; derived: false };
  tags: { kind: "m2m"; type: Tag };
  copiedTo: { kind: "o2m"; type: Task };
  taskTaskItems: { kind: "o2m"; type: TaskItem };
}

export interface TaskColumns {
  id: { fieldName: "id"; type: IdOf<Task>; entity: Task; nullable: false; insert: "optional"; update: false };
  durationInDays: { type: number; fieldName: "durationInDays"; nullable: false; insert: "required"; update: true };
  specialNewField: { type: number; fieldName: "specialNewField"; nullable: true; insert: "optional"; update: true };
  specialOldField: { type: number; fieldName: "specialOldField"; nullable: true; insert: "optional"; update: true };
  specialOldFieldWithDefault: {
    type: number;
    fieldName: "specialOldFieldWithDefault";
    nullable: false;
    insert: "optional";
    update: true;
  };
  sharedSubtypeField: {
    type: number;
    fieldName: "sharedSubtypeField";
    nullable: true;
    insert: "optional";
    update: true;
  };
  deletedAt: { type: Date; fieldName: "deletedAt"; nullable: true; insert: "optional"; update: true };
  syncDefault: { type: string; fieldName: "syncDefault"; nullable: true; insert: "optional"; update: true };
  asyncDefault_1: { type: string; fieldName: "asyncDefault_1"; nullable: true; insert: "optional"; update: true };
  asyncDefault_2: { type: string; fieldName: "asyncDefault_2"; nullable: true; insert: "optional"; update: true };
  syncDerived: { type: string; fieldName: "syncDerived"; nullable: true; insert: "optional"; update: true };
  asyncDerived: { type: string; fieldName: "asyncDerived"; nullable: true; insert: "optional"; update: true };
  createdAt: { type: Date; fieldName: "createdAt"; nullable: false; insert: "optional"; update: true };
  updatedAt: { type: Date; fieldName: "updatedAt"; nullable: false; insert: "optional"; update: true };
  typeId: { type: TaskType; fieldName: "type"; nullable: true; insert: "optional"; update: true };
  authorId: {
    type: IdOf<Author>;
    entity: Author;
    fieldName: "author";
    nullable: true;
    insert: "optional";
    update: true;
  };
  copiedFromId: {
    type: IdOf<Task>;
    entity: Task;
    fieldName: "copiedFrom";
    nullable: true;
    insert: "optional";
    update: true;
  };
  parentOldTaskId: {
    type: IdOf<Task>;
    entity: Task;
    fieldName: "parentOldTask";
    nullable: true;
    insert: "optional";
    update: true;
  };
  selfReferentialId: {
    type: IdOf<Task>;
    entity: Task;
    fieldName: "selfReferential";
    nullable: true;
    insert: "optional";
    update: true;
  };
  specialNewAuthorId: {
    type: IdOf<Author>;
    entity: Author;
    fieldName: "specialNewAuthor";
    nullable: true;
    insert: "optional";
    update: true;
  };
}

export interface TaskOpts {
  durationInDays?: number;
  deletedAt?: Date | null;
  syncDefault?: string | null;
  asyncDefault_1?: string | null;
  asyncDefault_2?: string | null;
  copiedFrom?: Task | TaskId | null;
  copiedTo?: Task[];
  taskTaskItems?: TaskItem[];
  tags?: Tag[];
}

export interface TaskIdsOpts {
  copiedFromId?: TaskId | null;
  copiedToIds?: TaskId[] | null;
  taskTaskItemIds?: TaskItemId[] | null;
  tagIds?: TagId[] | null;
}

export interface TaskFilter {
  id?: ValueFilter<TaskId, never> | null;
  durationInDays?: ValueFilter<number, never>;
  deletedAt?: ValueFilter<Date, null>;
  syncDefault?: ValueFilter<string, null>;
  asyncDefault_1?: ValueFilter<string, null>;
  asyncDefault_2?: ValueFilter<string, null>;
  syncDerived?: ValueFilter<string, null>;
  asyncDerived?: ValueFilter<string, null>;
  createdAt?: ValueFilter<Date, never>;
  updatedAt?: ValueFilter<Date, never>;
  type?: ValueFilter<TaskType, null>;
  copiedFrom?: EntityFilter<Task, TaskId, FilterOf<Task>, null>;
  copiedFromTaskNew?: EntityFilter<TaskNew, TaskNewId, FilterOf<TaskNew>, null>;
  copiedFromTaskOld?: EntityFilter<TaskOld, TaskOldId, FilterOf<TaskOld>, null>;
  copiedFromTaskThird?: EntityFilter<TaskThird, TaskThirdId, FilterOf<TaskThird>, null>;
  copiedTo?: EntityFilter<Task, TaskId, FilterOf<Task>, null | undefined>;
  copiedToTaskNew?: EntityFilter<TaskNew, TaskNewId, FilterOf<TaskNew>, null>;
  copiedToTaskOld?: EntityFilter<TaskOld, TaskOldId, FilterOf<TaskOld>, null>;
  copiedToTaskThird?: EntityFilter<TaskThird, TaskThirdId, FilterOf<TaskThird>, null>;
  taskTaskItems?: EntityFilter<TaskItem, TaskItemId, FilterOf<TaskItem>, null | undefined>;
  tags?: EntityFilter<Tag, TagId, FilterOf<Tag>, null | undefined>;
}

export interface TaskGraphQLFilter {
  id?: ValueGraphQLFilter<TaskId>;
  durationInDays?: ValueGraphQLFilter<number>;
  deletedAt?: ValueGraphQLFilter<Date>;
  syncDefault?: ValueGraphQLFilter<string>;
  asyncDefault_1?: ValueGraphQLFilter<string>;
  asyncDefault_2?: ValueGraphQLFilter<string>;
  syncDerived?: ValueGraphQLFilter<string>;
  asyncDerived?: ValueGraphQLFilter<string>;
  createdAt?: ValueGraphQLFilter<Date>;
  updatedAt?: ValueGraphQLFilter<Date>;
  type?: ValueGraphQLFilter<TaskType>;
  copiedFrom?: EntityGraphQLFilter<Task, TaskId, GraphQLFilterOf<Task>, null>;
  copiedFromId?: ValueGraphQLFilter<TaskId>;
  copiedFromTaskNew?: EntityGraphQLFilter<TaskNew, TaskNewId, GraphQLFilterOf<TaskNew>, null>;
  copiedFromTaskOld?: EntityGraphQLFilter<TaskOld, TaskOldId, GraphQLFilterOf<TaskOld>, null>;
  copiedFromTaskThird?: EntityGraphQLFilter<TaskThird, TaskThirdId, GraphQLFilterOf<TaskThird>, null>;
  copiedTo?: EntityGraphQLFilter<Task, TaskId, GraphQLFilterOf<Task>, null | undefined>;
  copiedToTaskNew?: EntityGraphQLFilter<TaskNew, TaskNewId, GraphQLFilterOf<TaskNew>, null>;
  copiedToTaskOld?: EntityGraphQLFilter<TaskOld, TaskOldId, GraphQLFilterOf<TaskOld>, null>;
  copiedToTaskThird?: EntityGraphQLFilter<TaskThird, TaskThirdId, GraphQLFilterOf<TaskThird>, null>;
  taskTaskItems?: EntityGraphQLFilter<TaskItem, TaskItemId, GraphQLFilterOf<TaskItem>, null | undefined>;
  tags?: EntityGraphQLFilter<Tag, TagId, GraphQLFilterOf<Tag>, null | undefined>;
}

export interface TaskOrder {
  id?: OrderBy;
  durationInDays?: OrderBy;
  deletedAt?: OrderBy;
  syncDefault?: OrderBy;
  asyncDefault_1?: OrderBy;
  asyncDefault_2?: OrderBy;
  syncDerived?: OrderBy;
  asyncDerived?: OrderBy;
  createdAt?: OrderBy;
  updatedAt?: OrderBy;
  type?: OrderBy;
  copiedFrom?: TaskOrder;
}

export interface TaskFactoryExtras {
  withAsyncDerived?: string | null;
}

export interface TaskScopes {
}

export type TaskScope = Scope<Task, TaskScopes>;

export const taskConfig = new ConfigApi<Task, Context>();

export const taskScope = newScopeFn<Task, TaskScope>("Task");

taskConfig.addRule(newRequiredRule("durationInDays"));
taskConfig.addRule(newRequiredRule("createdAt"));
taskConfig.addRule(newRequiredRule("updatedAt"));
taskConfig.addRule(cannotBeUpdated("type"));

declare module "joist-core" {
  interface TypeMap {
    Task: {
      entityType: Task;
      filterType: TaskFilter;
      gqlFilterType: TaskGraphQLFilter;
      orderType: TaskOrder;
      optsType: TaskOpts;
      fieldsType: TaskFields;
      columnsType: TaskColumns;
      inheritanceType: "sti";
      supportsEmExecute: false;
      optIdsType: TaskIdsOpts;
      factoryExtrasType: TaskFactoryExtras;
      factoryOptsType: Parameters<typeof newTask>[1];
    };
  }
}

export abstract class TaskCodegen extends BaseEntity<EntityManager, string, number> implements Entity {
  static readonly tagName = "task";
  static readonly metadata: EntityMetadata<Task>;

  declare readonly __type: { 0: "Task" };

  readonly copiedTo: Collection<Task, Task> = hasMany();
  readonly taskTaskItems: Collection<Task, TaskItem> = hasMany();
  readonly copiedFrom: ManyToOneReference<Task, Task, undefined> = hasOne();
  readonly copiedFromsRecursive: ReadOnlyCollection<Task, Task> = hasRecursiveParents(
    "copiedFrom",
    "copiedToRecursive",
  );
  readonly copiedToRecursive: ReadOnlyCollection<Task, Task> = hasRecursiveChildren("copiedTo", "copiedFromsRecursive");
  readonly tags: Collection<Task, Tag> = hasManyToMany(); // task_to_tags task_id tag_id

  get id(): TaskId {
    return this.idMaybe ?? failNoIdYet("Task");
  }

  get idMaybe(): TaskId | undefined {
    return this.idTaggedMaybe;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("Task");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    if ((this.__readFields & 256) !== 0 && this.__taggedId !== undefined) {
      return this.__taggedId;
    }
    const id = this.idDbMaybe;
    return id === undefined ? undefined : (this.__taggedId ??= keyToTaggedId(taskMeta, id)!);
  }

  get idDbMaybe(): number | undefined {
    return (this.__readFields & 256) !== 0 ? this.__values.id : getColdField(this, "id", 8);
  }

  get durationInDays(): number {
    return (this.__readFields & 128) !== 0 ? this.__values.durationInDays : getColdField(this, "durationInDays", 7);
  }

  set durationInDays(durationInDays: number) {
    setField(this, 7, durationInDays);
  }

  get deletedAt(): Date | undefined {
    return (this.__readFields & 64) !== 0 ? this.__values.deletedAt : getColdField(this, "deletedAt", 6);
  }

  set deletedAt(deletedAt: Date | undefined) {
    setField(this, 6, deletedAt);
  }

  get syncDefault(): string | undefined {
    return (this.__readFields & 65536) !== 0 ? this.__values.syncDefault : getColdField(this, "syncDefault", 16);
  }

  set syncDefault(syncDefault: string | undefined) {
    setField(this, 16, syncDefault);
  }

  get asyncDefault_1(): string | undefined {
    return (this.__readFields & 1) !== 0 ? this.__values.asyncDefault_1 : getColdField(this, "asyncDefault_1", 0);
  }

  set asyncDefault_1(asyncDefault_1: string | undefined) {
    setField(this, 0, asyncDefault_1);
  }

  get asyncDefault_2(): string | undefined {
    return (this.__readFields & 2) !== 0 ? this.__values.asyncDefault_2 : getColdField(this, "asyncDefault_2", 1);
  }

  set asyncDefault_2(asyncDefault_2: string | undefined) {
    setField(this, 1, asyncDefault_2);
  }

  abstract get syncDerived(): string | undefined;

  abstract readonly asyncDerived: ReactiveField<Task, string | undefined>;

  get createdAt(): Date {
    return (this.__readFields & 32) !== 0 ? this.__values.createdAt : getColdField(this, "createdAt", 5);
  }

  get updatedAt(): Date {
    return (this.__readFields & 524288) !== 0 ? this.__values.updatedAt : getColdField(this, "updatedAt", 19);
  }

  get type(): TaskType | undefined {
    return (this.__readFields & 262144) !== 0 ? this.__values.type : getColdField(this, "type", 18);
  }

  get typeDetails(): TaskTypeDetails | undefined {
    return this.type ? TaskTypes.getByCode(this.type) : undefined;
  }

  set type(type: TaskType | undefined) {
    setField(this, 18, type);
  }

  get isOld(): boolean {
    return this.type === TaskType.Old;
  }

  get isNew(): boolean {
    return this.type === TaskType.New;
  }

  get isThird(): boolean {
    return this.type === TaskType.Third;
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
  set(opts: Partial<TaskOpts>): void {
    setOpts(this as any as Task, opts);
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
  setPartial(opts: PartialOrNull<TaskOpts>): void {
    setOpts(this as any as Task, opts as OptsOf<Task>, { partial: true });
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
  setDeepPartial(opts: DeepPartialOrNull<Task>): Promise<void> {
    return updatePartial(this as any as Task, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<
    Task,
    | keyof (FieldsOf<Task> & RelationsOf<Task>)
    | keyof (FieldsOf<TaskNew> & RelationsOf<TaskNew>)
    | keyof (FieldsOf<TaskOld> & RelationsOf<TaskOld>)
    | keyof (FieldsOf<TaskThird> & RelationsOf<TaskThird>)
  > {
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
  load<U, V>(fn: (lens: Lens<Task>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as Task, fn, opts);
  }

  populate<const H extends LoadHint<Task>>(
    opts: { hint: H & ValidLoadHint<Task, H>; forceReload?: boolean },
  ): Promise<Loaded<Task, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<Task>>(hint: H & ValidLoadHint<Task, H>): Promise<Loaded<Task, H>>;
  populate<const H extends LoadHint<Task>, V>(
    opts: { hint: H & ValidLoadHint<Task, H>; forceReload?: boolean },
    fn: (task: Loaded<Task, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<Task>, V>(
    hint: H & ValidLoadHint<Task, H>,
    fn: (task: Loaded<Task, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<Task>, V>(
    hintOrOpts: any,
    fn?: (task: Loaded<Task, H>) => V,
  ): Promise<Loaded<Task, H> | V> {
    return this.em.populate(this as any as Task, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<Task>>(hint: H): this is Loaded<Task, H> {
    return isLoaded(this as any as Task, hint);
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
  toJSON<const H extends ToJsonHint<Task>>(hint: H & ValidJsonHint<Task, H>): Promise<JsonPayload<Task, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
