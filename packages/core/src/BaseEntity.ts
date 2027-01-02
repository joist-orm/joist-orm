import { type Entity, type IdType, isEntity } from "src/Entity.ts";
import { type EntityManager, type TaggedId } from "src/EntityManager.ts";
import { type EntityMetadata, getBaseMeta, getMetadata } from "src/EntityMetadata.ts";
import { InstanceData, instanceDataKey, isDeleted, readWordName, stateOf } from "src/InstanceData.ts";
import { type DbId, isTaggedId, toDbId } from "src/keys.ts";
import { type RowData } from "src/RowData.ts";
import { fail } from "src/utils.ts";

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
 * Throws if `entity` is deleted.
 *
 * When `ignore` is `"pending"`, throws only after `em.flush()` deletes `entity`.
 */
export function ensureNotDeleted(entity: Entity, ignore?: "pending"): void {
  if (isDeleted(entity) && (ignore === undefined || getInstanceData(entity).isDeletedAndFlushed)) {
    fail(`${entity} is marked as deleted`);
  }
}

/**
 * Returns the internal `InstanceData` for `entity`.
 *
 * This should be treated as an internal API and may change without notice.
 */
export function getInstanceData(entity: Entity): InstanceData {
  return BaseEntity.getInstanceData(entity);
}

/**
 * Returns the entity's `DbId`, or `undefined` if it has no ID yet, without running read hooks.
 *
 * This is an internal API for Joist's own infrastructure; application code should read `entity.id`
 * (or `entity.idDbMaybe`) so field read hooks and visibility checks still run.
 *
 * @internal
 */
export function getDbId(entity: Entity): DbId | undefined {
  const instanceData = BaseEntity.getInstanceData(entity);
  const { data } = instanceData;
  if ("id" in data) return data["id"] as DbId | undefined;
  if (instanceData.isNewEntity) return undefined;
  // Read straight from `rowData` so we neither allocate a tagged string nor add an `id` key to `__values`.
  return instanceData.getColumn("id");
}

/**
 * Returns the `DbId` stored in `entity[fieldName]` (backed by `columnName` pointing to `targetMeta`),
 * without running read hooks or populating `__values`.
 *
 * For polymorphic fields, returns `undefined` if the current target belongs to another root type.
 *
 * @internal
 */
export function getForeignKeyDbId(
  entity: Entity,
  targetMeta: EntityMetadata,
  fieldName: string,
  columnName: string,
  isPoly: boolean = false,
): DbId | undefined {
  const instanceData = BaseEntity.getInstanceData(entity);
  const { data } = instanceData;
  if (fieldName in data) {
    const stored = data[fieldName];
    if (stored === undefined) return undefined;
    if (isEntity(stored)) {
      // A polymorphic reference can move from `a:1` to `b:1`, sharing the `DbId` 1 on a different root type, so ignore it.
      if (isPoly && getBaseMeta(getMetadata(stored)) !== getBaseMeta(targetMeta)) return undefined;
      return getDbId(stored);
    }
    if (isPoly) {
      // Polymorphic fields keep tagged IDs in `data`, so verify the tag matches `targetMeta`'s root type before parsing.
      if (typeof stored !== "string" || !isTaggedId(targetMeta, stored)) return undefined;
      return toDbId(targetMeta, stored);
    }
    return stored as DbId;
  }
  if (instanceData.isNewEntity) return undefined;
  return instanceData.getColumn(columnName) ?? undefined;
}

/**
 * The base class for all entities.
 *
 * Currently, this just adds the `.load(lensFn)` method for declarative reference traversal.
 */
export abstract class BaseEntity<
  EM extends EntityManager,
  I extends IdType = IdType,
  DbId extends IdType = IdType,
> implements Entity {
  public static getInstanceData(entity: Entity): InstanceData {
    return (entity as BaseEntity<any>)[instanceDataKey];
  }

  // The ORM's state that lives on the entity; see `InstanceData` for why each field is here and not there.
  // They are plain fields, so `Object.keys(entity)` includes them, and `getProperties` filters them out.
  // We tried hiding them with `Object.defineProperty`, but those calls took about a third of the time
  // that hydrating an entity takes.
  /** Generated getters read a field from here once its read bit is set; see `EntityState.__values`. */
  protected readonly __values: Record<string, any>;
  /** See `EntityState.__relations`. */
  protected __relations: Record<any, any> | undefined;
  /** The new/deleted/touched bits; see `EntityState.__flags`. */
  protected __flags: number;
  /** First-read completion bits; extra words are declared by each generated root type as needed. */
  declare protected __readFields: number;
  /** Caches the tagged id; see `EntityState.__taggedId`. */
  declare protected __taggedId: TaggedId | undefined;
  protected readonly [instanceDataKey]: InstanceData;

  /** The single-arg constructor is our psuedo-public API that can only be called by the EntityManager. */
  constructor(em: EntityManager);
  constructor(em: EntityManager, isNew?: boolean, metadata?: EntityMetadata, rowData?: RowData, rowIndex?: number) {
    if (isNew === undefined) {
      throw new Error("Entities must be constructed by calling em.create or em.load");
    }
    // Assign `__values`, `__relations`, `__flags`, and the first-read words before any other field. V8
    // lays out fields in the order we assign them, so these fields sit next to each other in memory.
    // Warm reads use only these fields, so they stay in one cache line; see `InstanceData`.
    // Every entity of a type gets the same fields in the same order, so V8 gives them one shape.
    const values = {};
    this.__values = values;
    this.__relations = undefined;
    this.__flags = 0;
    // `newAllocator` passes `metadata` directly. Callers like `getProperties` still run `new Author(...)`
    // without `metadata`, so we fall back to `this.constructor.metadata`.
    const meta = metadata ?? (this.constructor as unknown as { metadata: EntityMetadata }).metadata;
    // Assign `__readFields` and `__readFields1` as named properties so V8 skips dynamic keyed
    // stores for types with <= 64 fields.
    const wordCount = meta.fieldReadWordCount;
    if (wordCount >= 1) this.__readFields = 0;
    if (wordCount >= 2) stateOf(this).__readFields1 = 0;
    for (let word = 2; word < wordCount; word++) stateOf(this)[readWordName(word)] = 0;

    // Add `__taggedId` only to tagged-string entity types, so other entity types stay smaller
    if (meta.idType === "tagged-string") this.__taggedId = undefined;

    this[instanceDataKey] = new InstanceData(em, this, meta, values, isNew, rowData, rowIndex);
  }

  // This gives rules a way to access the fully typed object instead of their Reacted view.
  // And we make it public so that a function that takes Reacted<...> can accept a Loaded<...>
  // that sufficiently overlaps.
  get fullNonReactiveAccess(): this {
    return this;
  }

  /** @returns the entity's id, tagged/untagged based on your config, or a runtime error if it's new/unassigned. */
  abstract id: I;

  /** @returns the entity's, tagged/untagged based on your config, or undefined if it's new/unassigned. */
  abstract get idMaybe(): I | undefined;

  /** @returns the entity's id, always tagged, or a runtime error if it's new/unassigned. */
  abstract idTagged: TaggedId;

  /** @returns the entity's id, always tagged, or undefined if it's new/unassigned. */
  abstract get idTaggedMaybe(): TaggedId | undefined;

  /** The untagged database key, or `undefined` before the entity gets an ID. */
  abstract get idDbMaybe(): DbId | undefined;

  /** The stable EM-local alias, independent of database identity and debug formatting. */
  get $clientId(): TaggedId | undefined {
    return this[instanceDataKey].clientId;
  }

  /** @returns the entity's id, always untagged, or a runtime error if it's unassigned. */
  get idUntagged(): string {
    return String(this.idDb);
  }

  /** The untagged database key, or a `NoIdError` if it hasn't been assigned. */
  get idDb(): DbId {
    const id = this.idDbMaybe;
    return id !== undefined ? id : failNoIdYet(getMetadata(this).type);
  }

  abstract set(opts: unknown): void;

  /**
   * Similar to `set` but applies "Partial API" semantics, i.e. `null` means unset and `undefined` means don't change.
   */
  abstract setPartial(opts: unknown): void;

  /**
   * Similar to `set` but applies "Partial API" semantics, i.e. `null` means unset and `undefined` means don't change.
   */
  abstract setDeepPartial(opts: unknown): Promise<void>;

  /**
   * Returns whether the entity is new.
   *
   * This is not just `this.id === undefined`, because just assigning an id doesn't mean the entity
   * is no longer new; this only flips to `false` after the `flush` transaction has been committed.
   */
  get isNewEntity(): boolean {
    return this[instanceDataKey].isNewEntity;
  }

  get isDeletedEntity(): boolean {
    return isDeleted(this);
  }

  get isDirtyEntity(): boolean {
    return this[instanceDataKey].isDirtyEntity;
  }

  toString(): string {
    const meta = getMetadata(this);
    return toStringWithPrefix(meta, this, meta.type);
  }

  toTaggedString(): string {
    const meta = getMetadata(this);
    return toStringWithPrefix(meta, this, meta.tagName);
  }

  public get em(): EM {
    return this[instanceDataKey].em as EM;
  }

  /**
   * A very simple toJSON that just returns the id.
   *
   * This is for security reasons, to avoid accidentally logging sensitive data; you
   * can specify more fields, and potentially nested return data, by using passing
   * a {@link JsonHint} to `toJSON`.
   */
  public toJSON(): object {
    return { id: this.idMaybe || null };
  }

  [Symbol.toStringTag](): string {
    return this.toString();
  }

  /**
   * Hooks into node's `console.log` to avoid sprawling output of our relations/internal state.
   *
   * See https://nodejs.org/api/util.html#custom-inspection-functions-on-objects.
   */
  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return this.toString();
  }

  /** A bag of non-persisted state, typically for flags that control business logic behavior. */
  declare readonly transientFields: Record<string, unknown>;
}

function toStringWithPrefix(meta: EntityMetadata, entity: Entity, prefix: string): string {
  // Start with `Author` or `a`, depending on the caller
  let result = prefix;
  // Add `#1` if this is an em.create-d entity
  const data = getInstanceData(entity);
  if (data.isOrWasNew && data.clientId) {
    result += data.clientId.slice(meta.tagName.length);
  }
  // Add the `:1` but only after our flush is complete, otherwise the id is
  // internally assigned but not really flushed/committed to the db yet
  const dbId = getDbId(entity);
  if (data.pendingOperation !== "insert" && dbId !== undefined) {
    result += `:${dbId}`;
  }
  return result;
}
