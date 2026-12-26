import {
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
  hasOne,
  hasRecursiveChildren,
  hasRecursiveParents,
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
  type ReadOnlyCollection,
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
  type AuthorId,
  type AuthorOrder,
  type Entity,
  newTaskNew,
  type Tag,
  Task,
  type TaskColumns,
  type TaskFactoryExtras,
  type TaskFields,
  type TaskFilter,
  type TaskGraphQLFilter,
  type TaskIdsOpts,
  type TaskItem,
  type TaskItemId,
  type TaskNew,
  taskNewMeta,
  type TaskOpts,
  type TaskOrder,
} from "../entities";

export type TaskNewId = Flavor<string, "Task">;

export interface TaskNewFields extends Omit<TaskFields, "id" | "copiedFrom"> {
  id: { kind: "primitive"; type: string; unique: true; nullable: never };
  specialNewField: { kind: "primitive"; type: number; unique: false; nullable: undefined; derived: false };
  sharedSubtypeField: { kind: "primitive"; type: number; unique: false; nullable: undefined; derived: false };
  author: { kind: "m2o"; type: Author; nullable: never; derived: false };
  selfReferential: { kind: "m2o"; type: TaskNew; nullable: undefined; derived: false };
  specialNewAuthor: { kind: "m2o"; type: Author; nullable: undefined; derived: false };
  copiedFrom: { kind: "m2o"; type: TaskNew; nullable: undefined; derived: false };
  newTaskTaskItems: { kind: "o2m"; type: TaskItem };
  selfReferentialTasks: { kind: "o2m"; type: TaskNew };
  copiedTo: { kind: "o2m"; type: TaskNew };
}

export interface TaskNewColumns extends TaskColumns {
}

export interface TaskNewOpts extends TaskOpts {
  specialNewField?: number | null;
  sharedSubtypeField?: number | null;
  author: Author | AuthorId;
  selfReferential?: TaskNew | TaskNewId | null;
  specialNewAuthor?: Author | AuthorId | null;
  newTaskTaskItems?: TaskItem[];
  selfReferentialTasks?: TaskNew[];
  copiedTo?: TaskNew[];
}

export interface TaskNewIdsOpts extends TaskIdsOpts {
  authorId?: AuthorId | null;
  selfReferentialId?: TaskNewId | null;
  specialNewAuthorId?: AuthorId | null;
  copiedFromId?: TaskNewId | null;
  newTaskTaskItemIds?: TaskItemId[] | null;
  selfReferentialTaskIds?: TaskNewId[] | null;
  copiedToIds?: TaskNewId[] | null;
}

export interface TaskNewFilter extends TaskFilter {
  specialNewField?: ValueFilter<number, null>;
  sharedSubtypeField?: ValueFilter<number, null>;
  author?: EntityFilter<Author, AuthorId, FilterOf<Author>, never>;
  selfReferential?: EntityFilter<TaskNew, TaskNewId, FilterOf<TaskNew>, null>;
  specialNewAuthor?: EntityFilter<Author, AuthorId, FilterOf<Author>, null>;
  copiedFrom?: EntityFilter<TaskNew, TaskNewId, FilterOf<TaskNew>, null>;
  newTaskTaskItems?: EntityFilter<TaskItem, TaskItemId, FilterOf<TaskItem>, null | undefined>;
  selfReferentialTasks?: EntityFilter<TaskNew, TaskNewId, FilterOf<TaskNew>, null | undefined>;
  copiedTo?: EntityFilter<TaskNew, TaskNewId, FilterOf<TaskNew>, null | undefined>;
}

export interface TaskNewGraphQLFilter extends TaskGraphQLFilter {
  specialNewField?: ValueGraphQLFilter<number>;
  sharedSubtypeField?: ValueGraphQLFilter<number>;
  author?: EntityGraphQLFilter<Author, AuthorId, GraphQLFilterOf<Author>, never>;
  authorId?: ValueGraphQLFilter<AuthorId>;
  selfReferential?: EntityGraphQLFilter<TaskNew, TaskNewId, GraphQLFilterOf<TaskNew>, null>;
  selfReferentialId?: ValueGraphQLFilter<TaskNewId>;
  specialNewAuthor?: EntityGraphQLFilter<Author, AuthorId, GraphQLFilterOf<Author>, null>;
  specialNewAuthorId?: ValueGraphQLFilter<AuthorId>;
  copiedFrom?: EntityGraphQLFilter<TaskNew, TaskNewId, GraphQLFilterOf<TaskNew>, null>;
  copiedFromId?: ValueGraphQLFilter<TaskNewId>;
  newTaskTaskItems?: EntityGraphQLFilter<TaskItem, TaskItemId, GraphQLFilterOf<TaskItem>, null | undefined>;
  selfReferentialTasks?: EntityGraphQLFilter<TaskNew, TaskNewId, GraphQLFilterOf<TaskNew>, null | undefined>;
  copiedTo?: EntityGraphQLFilter<TaskNew, TaskNewId, GraphQLFilterOf<TaskNew>, null | undefined>;
}

export interface TaskNewOrder extends TaskOrder {
  specialNewField?: OrderBy;
  sharedSubtypeField?: OrderBy;
  author?: AuthorOrder;
  selfReferential?: TaskNewOrder;
  specialNewAuthor?: AuthorOrder;
  copiedFrom?: TaskNewOrder;
}

export interface TaskNewFactoryExtras extends TaskFactoryExtras {
}

export interface TaskNewScopes {
}

export type TaskNewScope = Scope<TaskNew, TaskNewScopes>;

export const taskNewConfig = new ConfigApi<TaskNew, Context>();

export const taskNewScope = newScopeFn<TaskNew, TaskNewScope>("TaskNew");

taskNewConfig.addRule(newRequiredRule("author"));
taskNewConfig.addRule("selfReferential", mustBeSubType("selfReferential"));
taskNewConfig.addRule("copiedFrom", mustBeSubType("copiedFrom"));
taskNewConfig.addRule("copiedFrom", mustBeSubType("copiedFrom"));

declare module "joist-core" {
  interface TypeMap {
    TaskNew: {
      entityType: TaskNew;
      filterType: TaskNewFilter;
      gqlFilterType: TaskNewGraphQLFilter;
      orderType: TaskNewOrder;
      optsType: TaskNewOpts;
      fieldsType: TaskNewFields;
      columnsType: TaskNewColumns;
      inheritanceType: "sti";
      supportsEmExecute: false;
      optIdsType: TaskNewIdsOpts;
      factoryExtrasType: TaskNewFactoryExtras;
      factoryOptsType: Parameters<typeof newTaskNew>[1];
    };
  }
}

export abstract class TaskNewCodegen extends Task implements Entity {
  static readonly tagName = "task";
  static readonly metadata: EntityMetadata<TaskNew>;

  declare readonly __type: { 0: "Task"; 1: "TaskNew" };

  readonly newTaskTaskItems: Collection<TaskNew, TaskItem> = hasMany();
  readonly selfReferentialTasks: Collection<TaskNew, TaskNew> = hasMany();
  readonly copiedTo: Collection<TaskNew, TaskNew> = hasMany();
  readonly author: ManyToOneReference<TaskNew, Author, never> = hasOne();
  readonly selfReferential: ManyToOneReference<TaskNew, TaskNew, undefined> = hasOne();
  readonly specialNewAuthor: ManyToOneReference<TaskNew, Author, undefined> = hasOne();
  readonly copiedFrom: ManyToOneReference<TaskNew, TaskNew, undefined> = hasOne();
  readonly copiedFromsRecursive: ReadOnlyCollection<TaskNew, TaskNew> = hasRecursiveParents(
    "copiedFrom",
    "copiedToRecursive",
  );
  readonly copiedToRecursive: ReadOnlyCollection<TaskNew, TaskNew> = hasRecursiveChildren(
    "copiedTo",
    "copiedFromsRecursive",
  );
  declare readonly taskTaskItems: Collection<TaskNew, TaskItem>;
  declare readonly tags: Collection<TaskNew, Tag>;

  get id(): TaskNewId {
    return this.idMaybe ?? failNoIdYet("TaskNew");
  }

  get idMaybe(): TaskNewId | undefined {
    return this.idTaggedMaybe;
  }

  get idTagged(): TaggedId {
    return this.idTaggedMaybe || failNoIdYet("TaskNew");
  }

  get idTaggedMaybe(): TaggedId | undefined {
    if ((this.__readFields & 256) !== 0 && this.__taggedId !== undefined) {
      return this.__taggedId;
    }
    const id = this.idDbMaybe;
    return id === undefined ? undefined : (this.__taggedId ??= keyToTaggedId(taskNewMeta, id)!);
  }

  get idDbMaybe(): number | undefined {
    return (this.__readFields & 256) !== 0 ? this.__values.id : getColdField(this, "id", 8);
  }

  get specialNewField(): number | undefined {
    return (this.__readFields & 8192) !== 0 ? this.__values.specialNewField : getColdField(this, "specialNewField", 13);
  }

  set specialNewField(specialNewField: number | undefined) {
    setField(this, 13, specialNewField);
  }

  get sharedSubtypeField(): number | undefined {
    return (this.__readFields & 2048) !== 0
      ? this.__values.sharedSubtypeField
      : getColdField(this, "sharedSubtypeField", 11);
  }

  set sharedSubtypeField(sharedSubtypeField: number | undefined) {
    setField(this, 11, sharedSubtypeField);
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
  set(opts: Partial<TaskNewOpts>): void {
    setOpts(this as any as TaskNew, opts);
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
  setPartial(opts: PartialOrNull<TaskNewOpts>): void {
    setOpts(this as any as TaskNew, opts as OptsOf<TaskNew>, { partial: true });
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
  setDeepPartial(opts: DeepPartialOrNull<TaskNew>): Promise<void> {
    return updatePartial(this as any as TaskNew, opts);
  }

  /**
   * Details the field changes of the entity within the current unit of work.
   *
   * @see {@link https://joist-orm.io/features/changed-fields | Changed Fields} on the Joist docs
   */
  get changes(): Changes<TaskNew> {
    return newChangesProxy(this) as any;
  }

  /**
   * Traverse from this entity using a lens, and load the result.
   *
   * @see {@link https://joist-orm.io/advanced/lenses | Lens Traversal} on the Joist docs
   */
  load<U, V>(fn: (lens: Lens<TaskNew>) => Lens<U, V>, opts: { sql?: boolean } = {}): Promise<V> {
    return loadLens(this as any as TaskNew, fn, opts);
  }

  populate<const H extends LoadHint<TaskNew>>(
    opts: { hint: H & ValidLoadHint<TaskNew, H>; forceReload?: boolean },
  ): Promise<Loaded<TaskNew, H>>;
  /**
   * Hydrate this entity using a load hint
   *
   * @see {@link https://joist-orm.io/features/loading-entities#1-object-graph-navigation | Loading entities} on the Joist docs
   */
  populate<const H extends LoadHint<TaskNew>>(hint: H & ValidLoadHint<TaskNew, H>): Promise<Loaded<TaskNew, H>>;
  populate<const H extends LoadHint<TaskNew>, V>(
    opts: { hint: H & ValidLoadHint<TaskNew, H>; forceReload?: boolean },
    fn: (task: Loaded<TaskNew, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<TaskNew>, V>(
    hint: H & ValidLoadHint<TaskNew, H>,
    fn: (task: Loaded<TaskNew, H>) => V,
  ): Promise<V>;
  populate<const H extends LoadHint<TaskNew>, V>(
    hintOrOpts: any,
    fn?: (task: Loaded<TaskNew, H>) => V,
  ): Promise<Loaded<TaskNew, H> | V> {
    return this.em.populate(this as any as TaskNew, hintOrOpts, fn);
  }

  /**
   * Given a load hint, checks if it is loaded within the unit of work.
   *
   * Type Guarded via Loaded<>
   */
  isLoaded<const H extends LoadHint<TaskNew>>(hint: H): this is Loaded<TaskNew | Task, H> {
    return isLoaded(this as any as TaskNew, hint);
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
  toJSON<const H extends ToJsonHint<TaskNew>>(hint: H & ValidJsonHint<TaskNew, H>): Promise<JsonPayload<TaskNew, H>>;
  toJSON(hint?: any): object {
    return !hint || typeof hint === "string" ? super.toJSON() : toJSON(this, hint);
  }
}
