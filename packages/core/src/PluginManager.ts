import { type Entity, isEntity } from "src/Entity.ts";
import { type EntityManager, type FindOperation, getEmInternalApi, isDefined } from "src/EntityManager.ts";
import { type EntityMetadata, getMetadata } from "src/EntityMetadata.ts";
import { resetReadFields } from "src/fields.ts";
import type { JoinRowTodo, Todo } from "src/flush/Todo.ts";
import { type DbId, dbIdToIdOf } from "src/keys.ts";
import type { FindSettings } from "src/queries/find/EntityFilter.ts";
import type { ParsedFindQuery } from "src/queries/find/QueryParser.ts";
import type { ParsedExecuteQuery, ParsedReadQuery } from "src/queries/sql/ParsedQuery.ts";
import { type RowData } from "src/RowData.ts";

interface PluginMethods {
  /** Called for em.query and SELECT em.execute queries, before join pruning. */
  beforeQuery?(query: ParsedReadQuery): void;

  /** Observes the top-level SELECT's rows after they are returned, before decoding or hydration. */
  afterQuery?(query: ParsedReadQuery, rows: RowData): void;

  /** Called before immediate mutations, which bypass entity setters and flush validation. Throw to deny. */
  beforeExecute?(query: ParsedExecuteQuery): void;

  /**
   * Runs synchronously after a new entity is registered and before its fields or defaults are set.
   * Use `isInTrustedContext()` to distinguish direct creates from creates inside callbacks such as defaults.
   */
  beforeCreate?(entity: Entity): void;

  /**
   * Runs synchronously when an entity is first marked deleted, before any cascade or unhooking. Throw to deny.
   * Use `isInTrustedContext()` to distinguish direct deletes from deletes inside callbacks such as cascades.
   */
  beforeDelete?(entity: Entity): void;

  /**
   * Checks read access to this field on this entity. Throw to deny access.
   * Joist reuses an approval: once an untrusted read of a field succeeds, later reads of that field
   * on that entity skip this hook. A plugin whose answer can change must tell us, by calling
   * {@link Plugin.invalidatePermissions}, i.e. when an authorization plugin learns the entity
   * moved to a different scope.
   *
   * Approvals given before this plugin was added are kept, by design: Joist does not ask a late
   * plugin about fields that are already warm. Install plugins before reading entities.
   *
   * Trusted reads can reuse an earlier successful check for the same field on the same entity, but an
   * untrusted read never reuses a trusted approval.
   * Use `isInTrustedContext()` if the field policy distinguishes ORM reads from caller reads.
   *
   * Unset fields and internal reads awaiting application read protection remain cold. On EMs with a
   * `canViewEntity` hook, reads of a new entity also remain cold, so a plugin may treat unsaved
   * entities differently without invalidating them when they are saved. A throwing callback can be
   * retried.
   *
   * @param entity The entity instance being accessed
   * @param field The field name being retrieved
   */
  beforeGetField?(entity: Entity, field: string): void;

  /**
   * Decides whether hinted `toJSON` may select this field, before reading or loading it.
   *
   * Receives the canonical field name, or the output key for a custom hint function.
   * Normal reads still use `beforeGetField` to enforce access.
   */
  canReadField?(entity: Entity, field: string): boolean;

  /**
   * Called before a field value is set on an entity via setField.
   *
   * @param entity The entity instance being modified
   * @param field The field name being set
   * @param newValue The new value being assigned to the field
   */
  beforeSetField?(entity: Entity, field: string, newValue: any): void;

  /**
   * Joist calls `beforeFind` on each logical query before looking up a cached prepared find or grouping finds into a batch.
   * Adding a predicate can separate batches. Changing only its bound value can still let the finds share SQL.
   *
   * @param meta Metadata for the entity type being queried
   * @param operation The type of find operation being performed
   * @param query The parsed query conditions
   * @param settings Query settings including limit and offset
   */
  beforeFind?(meta: EntityMetadata, operation: FindOperation, query: ParsedFindQuery, settings: FindSettings): void;

  /**
   * Called after a find operation has been executed to observe the raw database rows.
   *
   * The result is an observation-only {@link RowData} view — i.e. `rows.rowCount` for metrics,
   * `rows.get(i, columnName)` for specific cells, or `rows.toRows()` to materialize POJO rows.
   * For lazy results, cells decode on access, so a hook that only counts rows costs nothing;
   * materializing via `toRows()` decodes every cell of every row. Mutating materialized rows is
   * unsupported and is not guaranteed to affect entity hydration.
   *
   * @param meta Metadata for the entity type that was queried
   * @param operation The type of find operation that was performed
   * @param rows A read-only view of the raw database rows returned from the query
   */
  afterFind?(meta: EntityMetadata, operation: FindOperation, rows: RowData): void;

  beforeValidate?(entities: readonly Entity[]): Promise<void> | void;

  afterValidate?(entities: readonly Entity[]): Promise<void> | void;

  afterWrite(entityTodos: Record<string, Todo>, joinRowTodos: Record<string, JoinRowTodo>): void;

  /**
   * Decides whether a hydrated entity may be returned by public EM and relation reads, including cache hits.
   *
   * This hook is synchronous. Plugins should maintain any expensive visibility metadata during hydration or
   * mutation and keep this lookup cheap. Joist skips this hook in trusted context. Relation factories select
   * subclasses at construction, so install this hook before accessing relations.
   *
   * Collections can reuse visibility decisions across field edits. If a decision can change, call
   * {@link Plugin.invalidatePermissions} before the next read. Otherwise a collection can still show
   * an entity after the caller loses access.
   *
   * I.e. if a book's title controls access, invalidate permissions in `beforeSetField` for `Book.title`.
   */
  canViewEntity?(entity: Entity): boolean;
}

const syncPluginMethods = [
  "canViewEntity",
  "canReadField",
  "beforeCreate",
  "beforeDelete",
  "beforeGetField",
  "beforeSetField",
  "beforeFind",
  "beforeQuery",
  "afterQuery",
  "beforeExecute",
  "afterFind",
  "afterWrite",
] as const satisfies readonly (keyof PluginMethods)[];
const asyncPluginMethods = ["beforeValidate", "afterValidate"] as const satisfies readonly (keyof PluginMethods)[];
const emsSymbol = Symbol("ems");

/** Bits of {@link PluginManager.fieldReadHooks}. */
export const hasBeforeGetField = 1;
export const hasCanViewEntity = 2;
/**
 * Base class for plugins that hook into entity lifecycle events.
 *
 * Plugins can implement any of the PluginMethods to intercept entity operations
 * and are automatically registered with the EntityManager when added via PluginManager.
 */
export abstract class Plugin {
  // We need to store the EntityManager references in a WeakRef array so that they can be garbage collected.  If we
  // didn't do this, then multiple EMs with the same plugin instance could keep each other from being garbage collected.
  [emsSymbol]: WeakRef<EntityManager>[] = [];

  maybeCloneForNewEm(): this | undefined {
    return undefined;
  }

  /** Makes this plugin's EMs call `beforeGetField` and `canViewEntity` again, i.e. if permissions data has changed. */
  invalidatePermissions(): void {
    for (const em of this.ems) getEmInternalApi(em).pluginManager.invalidatePermissions();
  }

  get ems(): readonly EntityManager[] {
    return this[emsSymbol]
      .values()
      .map((wr) => wr.deref())
      .filter(isDefined)
      .toArray();
  }
}

export interface Plugin extends PluginMethods {}

/**
 * Manages plugin lifecycle and dispatches plugin callbacks to registered plugins.
 *
 * The PluginManager optimizes callback dispatch by only creating dispatcher methods
 * for callbacks that have at least one registered plugin, making unused plugin hooks
 * zero-cost at runtime.
 */
export class PluginManager implements Required<PluginMethods> {
  #plugins: Set<Plugin> | undefined = undefined;
  #pluginsByCallback: Partial<Record<keyof Plugin, Plugin[]>> | undefined = undefined;
  /**
   * Which hooks a cold field read must consider, as `hasBeforeGetField | hasCanViewEntity` bits.
   *
   * Every first read of a field asks this, on every EM, so it is one number that an EM without
   * these plugins can compare to zero, and not two `hasHook` lookups.
   */
  fieldReadHooks = 0;
  /** Tells collections to recheck visibility even when they reuse the same membership array. */
  visibilityVersion = 0;
  constructor(
    public readonly em: EntityManager,
    private readonly onVisibilityHook: () => void,
  ) {}

  /** Returns whether any registered plugin implements `method`, i.e. so callers can skip building its args. */
  hasHook(method: keyof PluginMethods): boolean {
    return this.#pluginsByCallback?.[method] !== undefined;
  }

  /** Makes every field and collection in this EM call `beforeGetField` and `canViewEntity` again. */
  invalidatePermissions(): void {
    // Reset our field-level read caches
    for (const entity of getEmInternalApi(this.em).entities) resetReadFields(entity);
    // Reset our collection read caches
    this.visibilityVersion++;
  }

  /**
   * Registers a plugin with this EntityManager.
   *
   * Dynamically creates dispatcher methods for any plugin callbacks implemented by this plugin,
   * enabling lazy initialization of only the hooks that are actually used.
   *
   * @throws Error if the plugin is already registered with another EntityManager
   */
  addPlugin(plugin: Plugin) {
    const plugins = (this.#plugins ??= new Set());
    if (plugins.has(plugin)) return; // if we're already added, then we can just early exit
    plugins.add(plugin);
    plugin[emsSymbol].push(new WeakRef(this.em));
    const pluginsByCallback = (this.#pluginsByCallback ??= {});
    for (const method of syncPluginMethods) {
      if (method in plugin) {
        (pluginsByCallback[method] ??= []).push(plugin);
        // A new plugin can hide members, even when earlier plugins allowed them.
        if (method === "canViewEntity") this.visibilityVersion++;
        // As a performance optimization, we only create the actual implementation for each method on the plugin manager
        // once we have at least one plugin using that method. This is to make it so any unused plugin methods are
        // effectively no-ops when called from within the em.
        if (!Object.hasOwn(this, method)) {
          if (method === "canViewEntity") {
            this.canViewEntity = function (entity) {
              for (const plugin of this.#pluginsByCallback!.canViewEntity!) {
                if (!plugin.canViewEntity!(entity)) return false;
              }
              return true;
            };
            this.onVisibilityHook();
          } else if (method === "beforeSetField") {
            this.beforeSetField = function (entity, field, newValue) {
              const formattedValue = formatBeforeSetValue(entity, field, newValue);
              const version = this.visibilityVersion;
              for (const plugin of this.#pluginsByCallback!.beforeSetField!) {
                plugin.beforeSetField!(entity, field, formattedValue);
              }
              // Joist assigns the new value after these hooks return. If a hook calls `invalidatePermissions()`,
              // a read before assignment (i.e. in a later plugin) would re-cache approvals against the old value.
              if (version !== this.visibilityVersion) this.invalidatePermissions();
            };
          } else if (method === "canReadField") {
            // Like `canViewEntity`, every plugin must grant the read
            this.canReadField = function (entity, field) {
              for (const plugin of this.#pluginsByCallback!.canReadField!) {
                if (!plugin.canReadField!(entity, field)) return false;
              }
              return true;
            };
          } else {
            this[method] = function (this: PluginManager, ...args: any[]) {
              for (const plugin of this.#pluginsByCallback![method]!) {
                (plugin[method] as (...args: any[]) => unknown)(...args);
              }
            };
          }
        }
      }
    }
    for (const method of asyncPluginMethods) {
      if (method in plugin) {
        (pluginsByCallback[method] ??= []).push(plugin);
        // Validate-phase plugin hooks are intentionally awaited without making hot-path hooks async.
        if (!Object.hasOwn(this, method)) {
          this[method] = async function (this: PluginManager, ...args: any[]) {
            for (const plugin of this.#pluginsByCallback![method]!) {
              await (plugin[method] as (...args: any[]) => Promise<void> | void)(...args);
            }
          };
        }
      }
    }
    this.fieldReadHooks =
      (this.hasHook("beforeGetField") ? hasBeforeGetField : 0) | (this.hasHook("canViewEntity") ? hasCanViewEntity : 0);
  }

  get plugins(): readonly Plugin[] {
    return this.#plugins ? [...this.#plugins] : [];
  }

  cloneTo(other: PluginManager) {
    if (!this.#plugins) return;
    this.#plugins
      .values()
      .map((plugin) => plugin.maybeCloneForNewEm())
      .filter(isDefined)
      .forEach((plugin) => other.addPlugin(plugin));
  }

  // Defined as no-op functions initially instead of using optional chaining for performance reasons, see:
  // https://adventures.nodeland.dev/archive/noop-functions-vs-optional-chaining-a-performance/

  beforeCreate(entity: Entity): void {}
  beforeDelete(entity: Entity): void {}
  beforeGetField(entity: Entity, field: string): void {}
  beforeQuery(query: ParsedReadQuery): void {}
  afterQuery(query: ParsedReadQuery, rows: RowData): void {}
  beforeExecute(query: ParsedExecuteQuery): void {}
  beforeSetField(entity: Entity, field: string, newValue: any): void {}
  beforeFind(meta: EntityMetadata, operation: FindOperation, query: ParsedFindQuery, settings: FindSettings): void {}
  afterFind(meta: EntityMetadata, operation: FindOperation, rows: RowData) {}
  beforeValidate(entities: readonly Entity[]): Promise<void> | void {}
  afterValidate(entities: readonly Entity[]): Promise<void> | void {}
  afterWrite(entityTodos: Record<string, Todo>, joinRowTodos: Record<string, JoinRowTodo>): void {}

  canViewEntity(entity: Entity): boolean {
    return true;
  }

  canReadField(entity: Entity, field: string): boolean {
    return true;
  }
}

/** Formats `primaryKey` and `m2o` `DbId`s as public IDs before passing them to `beforeSetField` hooks. */
function formatBeforeSetValue(entity: Entity, fieldName: string, value: unknown): unknown {
  if (value === undefined || isEntity(value)) return value;
  const meta = getMetadata(entity);
  const field = meta.allFields[fieldName];
  if (field?.kind === "primaryKey") return dbIdToIdOf(meta, value as DbId);
  if (field?.kind === "m2o") return dbIdToIdOf(field.otherMetadata(), value as DbId);
  return value;
}
