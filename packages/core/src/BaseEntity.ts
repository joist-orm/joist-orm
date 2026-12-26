import { type IdType, isEntity } from "src/Entity.ts";
import {
  type DbId,
  type Entity,
  type EntityManager,
  type EntityMetadata,
  type TaggedId,
  deTagId,
  getBaseMeta,
  getMetadata,
  isTaggedId,
  keyToNumber,
  normalizeDbId,
  toDbId,
} from "src/index.ts";
import { InstanceData, instanceDataKey, isDeleted, readWordName, stateOf } from "src/InstanceData.ts";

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
  const { data, metadata } = instanceData;
  // Assigned or previously read IDs live in `data.id` (still a tagged string here; the next PR
  // switches `data.id` to store a raw `DbId`).
  if ("id" in data) {
    const id = data["id"];
    return id === undefined ? undefined : toDbId(metadata, id);
  }
  if (instanceData.isNewEntity) return undefined;
  return normalizeDbId(metadata, instanceData.getColumn("id"));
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
    if (isPoly && (typeof stored !== "string" || !isTaggedId(targetMeta, stored))) return undefined;
    return toDbId(targetMeta, stored as string | number);
  }
  if (instanceData.isNewEntity) return undefined;
  return normalizeDbId(targetMeta, instanceData.getColumn(columnName));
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
  /** Caches the untagged id; see `EntityState.__untaggedId`. */
  declare protected __untaggedId: string | number | undefined;
  protected readonly [instanceDataKey]: InstanceData;

  /** The single-arg constructor is our psuedo-public API that can only be called by the EntityManager. */
  constructor(em: EntityManager);
  constructor(em: EntityManager, isNew?: boolean) {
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
    // An instance from `newEntity`'s allocator inherits `constructor` from `Author.prototype`, so this
    // reads `Author`'s metadata.
    const metadata = (this.constructor as unknown as { metadata: EntityMetadata }).metadata;
    for (let word = 0; word < metadata.fieldReadWordCount; word++) stateOf(this)[readWordName(word)] = 0;

    // Add `__untaggedId` only to the entity types that use it, so entities of other types stay smaller
    if (metadata.idType !== "tagged-string") this.__untaggedId = undefined;

    this[instanceDataKey] = new InstanceData(em, this, metadata, values, isNew);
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

  /** The stable EM-local alias, independent of database identity and debug formatting. */
  get $clientId(): TaggedId | undefined {
    return this[instanceDataKey].clientId;
  }

  /** @returns the entity's id, always untagged, or a runtime error if it's unassigned. */
  get idUntagged(): string {
    return deTagId(getMetadata(this), this.id);
  }

  /** The untagged database key, or a `NoIdError` if it hasn't been assigned. */
  get idDb(): DbId {
    // Inheritance shares the root's identity, even when a subtype has its own table.
    return getBaseMeta(this[instanceDataKey].metadata).columns.id.mapToDbValue(this.idTagged) as DbId;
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
  const dbId = entity.idTaggedMaybe;
  if (data.pendingOperation !== "insert" && dbId) {
    // Strip the tag because we add back the entity prefix
    result += `:${keyToNumber(meta, dbId)}`;
  }
  return result;
}
