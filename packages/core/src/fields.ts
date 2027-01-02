import { getInstanceData } from "src/BaseEntity.ts";
import { type Entity, isEntity } from "src/Entity.ts";
import { getEmInternalApi } from "src/EntityManager.ts";
import { type EntityMetadata, type Field, getBaseMeta, getMetadata } from "src/EntityMetadata.ts";
import {
  JsonSerde,
  SuperstructSerde,
  ZodSerde,
  cleanStringValue,
  ensureNotDeleted,
  hasLegacyIds,
  maybeResolveReferenceToId,
  normalizeTaggedId,
  sameEntityOrDbId,
} from "src/index.ts";
import { type InstanceData, readWordName, stateOf } from "src/InstanceData.ts";
import { type PluginManager, hasBeforeGetField, hasCanViewEntity } from "src/PluginManager.ts";
import { maybeRequireTemporal } from "src/serde/temporal.ts";
import { isInTrustedContext } from "src/trusted.ts";
import { fail } from "src/utils.ts";

/**
 * Returns the current value of `fieldName`, marking the entity for read locking if the field is configured.
 *
 * Each entity tracks three sets of field bits, all laid out by field read index:
 *
 * - Warm reads, in the entity's `__readFields` words. Generated getters test these inline, so a
 *   warm field is readable by any caller without running read hooks.
 * - Trusted reads, in `InstanceData.trustedReadFields`. Visibility-aware EMs record a trusted
 *   caller's reads here instead, so they never warm a field for an untrusted caller.
 * - Active reads, in `InstanceData.activeReadFields`, while a field's read hooks are running.
 *
 * Every EM skips hooks once a field is warm. A plugin whose answer can change calls
 * `Plugin.invalidatePermissions` to make every entity's fields cold again.
 *
 * Install plugins before reading entities; adding one later does not replay cached reads.
 * Generated getters and direct application calls are protected by default. Only ORM
 * housekeeping should pass `isInternal`, not domain logic in hooks, rules, or reactions.
 * The field name is a string because ORM internals already know the field's type.
 */
export function getField(entity: Entity, fieldName: string, isInternal = false): any {
  return getFieldByIndex(entity, getInstanceData(entity), fieldName, undefined, isInternal);
}

/** Returns the current value with the same read hooks as `getField`, reusing the relation's field index. */
export function getFieldByMetadata(entity: Entity, field: Field): any {
  return getFieldByIndex(entity, getInstanceData(entity), field.fieldName, field.readIndex, false);
}

/** Returns the current value and runs read hooks only if the field is cold. */
function getFieldByIndex(
  entity: Entity,
  instanceData: InstanceData,
  fieldName: string,
  readIndex: number | undefined,
  isInternal: boolean,
): any {
  // Reads by name and manually constructed references using `meta.fields` lack the cached index from `allFields`.
  const index = readIndex ?? instanceData.metadata.fieldReadIndexes[fieldName];
  // Bit operations treat undefined as zero. If field zero were warm, we'd skip this field's hooks.
  if (typeof index !== "number") fail(`Unknown field ${instanceData.metadata.type}.${fieldName}`);
  // Return warm values here so reads by name don't run the hooks again.
  if ((getFieldReadWord(entity, index >>> 5) & (1 << (index & 31))) !== 0) {
    return instanceData.data[fieldName];
  }
  return readField(entity, instanceData, fieldName, isInternal, index);
}

/**
 * Returns a cold field's value for a generated getter. Codegen knows the index and the getter
 * already checked the warm bit, so we skip both steps here.
 *
 * Other callers should use `getField` or `getFieldByMetadata`. A mismatched index could
 * cache another column's value under `fieldName` and let that other field's getter skip its read hooks.
 */
export function getColdField(entity: Entity, fieldName: string, index: number): any {
  return readField(entity, getInstanceData(entity), fieldName, false, index);
}

/** Makes the next read of each of `entity`'s fields run its read hooks again; see `invalidatePermissions`. */
export function resetReadFields(entity: Entity): void {
  const { fieldReadWordCount } = getInstanceData(entity).metadata;
  // Note we only reset the untrusted read bits, as we assume the trustedReadFields never need rechecked
  for (let word = 0; word < fieldReadWordCount; word++) setFieldReadWord(entity, word, 0);
}

/**
 * Checks the caller's access to a derived field before recalculating it in trusted context,
 * without reading or caching its value.
 */
export function checkBeforeGetField(entity: Entity, field: string): void {
  const instanceData = getInstanceData(entity);
  const index = instanceData.metadata.fieldReadIndexes[field];
  if (typeof index !== "number") fail(`Unknown field ${instanceData.metadata.type}.${field}`);
  const plugins = getEmInternalApi(instanceData.em).pluginManager;
  runFieldReadHooks(entity, instanceData, field, index, plugins);
}

/** Reads stored state for ORM bookkeeping without authorizing, warming a public read, or mutating `__values`. */
export function getStoredField<T = unknown>(entity: Entity, fieldName: string): T {
  const instanceData = getInstanceData(entity);
  const { data, metadata, rowData, rowIndex } = instanceData;
  if (fieldName in data) return data[fieldName] as T;
  if (instanceData.isNewEntity) return undefined as T;
  // Read straight from `rowData` instead of caching in `data` (`__values`). Callers like
  // `isSoftDeleted` and O2M `orderBy` only run when building a cached collection snapshot, and
  // `deleted_at` is usually null (zero allocation), so re-decoding on cache misses is cheaper than
  // adding a key to every scanned entity's `__values` object.
  const serde = metadata.allFields[fieldName]?.serde ?? fail(`Missing serde for ${fieldName}`);
  return serde.fromRow(rowData, rowIndex) as T;
}

/** Checks stored deletion state without authorizing or warming a public timestamp read. */
export function isSoftDeleted(entity: Entity): boolean {
  const fieldName = getBaseMeta(getMetadata(entity)).timestampFields?.deletedAt;
  return fieldName !== undefined && getStoredField(entity, fieldName) !== undefined;
}

/** Returns whether `fieldName` is a field/column on `entity` that can be changed. */
export function isChangeableField(entity: Entity, fieldName: string): boolean {
  return !!getMetadata(entity).allFields[fieldName]?.serde;
}

/** Returns whether `fieldName` has been set, even if it's undefined, on `entity`. */
export function isFieldSet(entity: Entity, fieldName: string): boolean {
  const { data } = getInstanceData(entity);
  if (fieldName in data) return true;
  // Avoid calling `getField` on new entities because it populates the field as a side effect.
  if (entity.isNewEntity) return false;
  // We may not have converted the database column value into domain values yet.
  getField(entity, fieldName, true);
  return fieldName in data;
}

/**
 * Sets a field and returns whether its value changed. Generated setters supply the family-wide
 * index. Dynamic callers and older generated setters can still pass the field name.
 */
export function setField(entity: Entity, nameOrIndex: string | number, newValue: any): boolean {
  ensureNotDeleted(entity, "pending");
  const instanceData = getInstanceData(entity);
  const { em } = instanceData;
  const api = getEmInternalApi(em);
  const { rm, pluginManager, indexManager, fieldLogger, cacheManager } = api;

  // If we're flushing, only allow writes from hooks
  api.checkWritesAllowed();

  const { data, originalData, flushedData, metadata } = instanceData;
  const field =
    typeof nameOrIndex === "number" ? metadata.fieldsByIndex![nameOrIndex]! : metadata.allFields[nameOrIndex];
  const { fieldName } = field;

  // Do string sanitization
  if (field.kind === "primitive" && field.type === "string" && field.sanitize !== false) {
    newValue = cleanStringValue(newValue);
  }

  // Read the old value internally so setting a field doesn't mark the entity for read locking.
  const currentValue = getFieldByIndex(entity, instanceData, fieldName, field.readIndex, true);
  const isReference = field.kind === "m2o" || field.kind === "poly";
  // An old link to the current target must not mark the relationship dirty.
  // Primary keys and m2o fields already hold canonical `DbId`s; only poly fields still hold tagged strings.
  if (field.kind === "poly") newValue = normalizeFieldId(field, newValue);
  const currentEqualsNew = fieldValueEquals(field, currentValue, newValue);

  // Check `config.setTransitions` tables while the change is still synchronous, before we change anything,
  // and record the transition for `em.flush` to run its (async) guards and reactions
  if (field.kind === "enum" && !currentEqualsNew) rm.queueTransition(entity, fieldName, currentValue, newValue);
  // Remember every prior reference value so `followReverseHint` can rewalk both original and transient owners.
  if (isReference && !currentEqualsNew) {
    instanceData.rememberReferenceValue(fieldName, currentValue);
  }

  // If a `set` occurs during the AsyncReactiveField-loop, copy the last-flushed value to flushedData.
  // Then our `pendingOperation` logic can tell "do we need another micro-flush?" separately
  // from our public-facing changed fields logic.
  if (flushedData) {
    if (fieldName in flushedData) {
      // We've already copied the last-micro-flush value into flushedData,
      // are we changing back to that? If so, we won't need another micro-flush.
      if (fieldValueEquals(field, flushedData[fieldName], newValue)) {
        delete flushedData[fieldName];
      } else {
        // Otherwise just let data[fieldName] get the even-newer value, and keep
        // flushedData[fieldName] as the last-micro-flushed value.
      }
    } else if (!currentEqualsNew) {
      // This is the 1st rqf-loop change for this field, so let data[fieldName]
      // get the even newer value, but keep the last-micro-flushed value in flushedData.
      flushedData[fieldName] = currentValue;
    }
  }

  // "Un-dirty" our originalData if newValue is reverting to originalData
  if (fieldName in originalData) {
    if (fieldValueEquals(field, originalData[fieldName], newValue)) {
      indexManager?.maybeUpdateFieldIndex(entity, field, currentValue, newValue);

      pluginManager.beforeSetField(entity, fieldName, newValue);
      data[fieldName] = newValue;
      // Wait until after we've assigned the new value to invalidate the cache. We used to
      // invalidate it before calling beforeSetField, but then a hook could read the old value
      // and put it right back in the cache.
      cacheManager.invalidateField(field);
      if (instanceData.flushHooksCurrent && !("derived" in field && field.derived === "sync"))
        instanceData.flushHooksCurrent = false;
      instanceData.markFieldClean(fieldName);

      fieldLogger.logSet(entity, fieldName, newValue);
      if (isReference && instanceData.getReferenceHistory(fieldName).length > 0) {
        rm.queueDownstreamReactables(entity, field);
      } else {
        // For normal reverts, the field is clean again, so any pending downstream work can be removed.
        rm.dequeueDownstreamReactables(entity, field);
      }

      return true;
    }
  }

  // Push this logic into a field serde type abstraction?
  if (currentEqualsNew) {
    // If we're doing `entity.field = undefined`, we'll be equal, but mark ourselves as "set"
    // so that defaults know to respect the intent of keeping this field undefined.
    if (!(fieldName in data)) data[fieldName] = undefined;
    return false;
  }

  // Only save the currentValue on the 1st change of this field
  if (!(fieldName in originalData)) {
    instanceData.markFieldDirty(fieldName, currentValue);
  }
  fieldLogger.logSet(entity, fieldName, newValue);
  rm.queueDownstreamReactables(entity, field);

  indexManager?.maybeUpdateFieldIndex(entity, field, currentValue, newValue);

  pluginManager.beforeSetField(entity, fieldName, newValue);
  data[fieldName] = newValue;
  // A beforeSetField hook can cache the old value, e.g. a tag's books before a soft delete.
  cacheManager.invalidateField(field);
  // Writing back a synchronous getter after hooks does not change what the hooks already saw.
  if (instanceData.flushHooksCurrent && !("derived" in field && field.derived === "sync"))
    instanceData.flushHooksCurrent = false;
  return true;
}

/** Normalize public ID fields only. A book title like "a:1" must still match the literal text. */
export function normalizeFieldId(field: Field, value: unknown): unknown {
  if (!hasLegacyIds()) return value;
  if (typeof value === "string" && (field.kind === "m2o" || field.kind === "poly" || field.kind === "primaryKey")) {
    return normalizeTaggedId(value);
  }
  return value;
}

/**
 * Records the db value of a field that was set before it was loaded, i.e. a blind `LazyField.set`.
 *
 * The set recorded an unknown original value, so it always counted as a change. Now that `em.flush`
 * has loaded the db value, if it equals the current value, the set didn't change anything, so we
 * mark the field clean and dequeue its reactions, like `setField` does when a field reverts.
 * Otherwise the field stays dirty, but `changes.originalValue` reports the real db value.
 *
 * Pass the field from the entity's own `allFields` so we can identify its subtype's reactions.
 */
export function resolveOriginalValue(entity: Entity, field: Field, dbValue: unknown): void {
  const { fieldName } = field;
  const instanceData = getInstanceData(entity);
  const { data, flushedData } = instanceData;
  const isUnchanged = fieldValueEquals(field, dbValue, data[fieldName]);

  // A blind set during an RQF loop also stashed the unknown value as the last-flushed value
  if (flushedData && fieldName in flushedData) {
    if (isUnchanged) delete flushedData[fieldName];
    else flushedData[fieldName] = dbValue;
  }

  if (isUnchanged) {
    instanceData.markFieldClean(fieldName);
    getEmInternalApi(entity.em).rm.dequeueDownstreamReactables(entity, field);
  } else {
    instanceData.markFieldDirty(fieldName, dbValue);
  }
}

/**
 * Returns whether setting `field` from `a` to `b` is a noop.
 *
 * JSON fields compare structurally, because jsonb values loaded from the db are freshly-parsed
 * objects, so `===` would treat every deep-equal `set` as a change, and issue a needless UPDATE.
 *
 * The lazy-field `notLoadedValue` symbol never equals any value, because symbols only `===` themselves.
 */
function fieldValueEquals(field: Field, a: unknown, b: unknown): boolean {
  if (field.kind === "m2o") return sameEntityOrDbId(a as any, b as any);
  // Scalar sets (including unloaded poly tagged IDs) can compare with `===`, skipping Date/Temporal/entity checks.
  if (isNonObjectValue(a) && isNonObjectValue(b)) return a === b;
  if (isJsonField(field)) return jsonValueEquals(a, b);
  return equalOrSameEntity(a, b);
}

/**
 * Returns whether `field` holds a plain JSON value, i.e. a jsonb column without a custom serde.
 *
 * Codegen types every jsonb column as `"Object"`, but a jsonb column with a custom serde can hold
 * class instances, so we only trust the JSON, superstruct, and zod codecs to return plain JSON.
 */
function isJsonField(field: Field): boolean {
  if (field.kind !== "primitive" || field.type !== "Object") return false;
  const codec = field.serde.columns[0]?.codec;
  return codec instanceof JsonSerde || codec instanceof SuperstructSerde || codec instanceof ZodSerde;
}

/**
 * Compares two JSON values structurally.
 *
 * Object keys are compared regardless of order, because Postgres jsonb doesn't keep key order.
 * Keys whose value is `undefined` are ignored, because `JSON.stringify` drops them on write.
 * Other leaves, like a `Date` from a zod transform, or a class instance, fall back to `equal`.
 */
function jsonValueEquals(a: unknown, b: unknown): boolean {
  if (equal(a, b)) return true;

  // Arrays must match element by element, in order
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((value, i) => jsonValueEquals(value, b[i]));
  }

  // Plain objects must have the same defined keys, in any order, with equal values
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const aKeys = Object.keys(a).filter((key) => a[key] !== undefined);
  const bKeyCount = Object.keys(b).filter((key) => b[key] !== undefined).length;
  if (aKeys.length !== bKeyCount) return false;
  return aKeys.every((key) => jsonValueEquals(a[key], b[key]));
}

/** Returns whether `value` is an object literal, i.e. what `JSON.parse` returns, and not a class instance. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonObjectValue(value: unknown): boolean {
  return value === null || typeof value !== "object";
}

function equalOrSameEntity(a: any, b: any): boolean {
  return (
    equal(a, b) ||
    (Array.isArray(a) && Array.isArray(b) && equalArrays(a, b)) ||
    // This is kind of gross, but make sure not to compare two both-new entities
    (((isEntity(a) && !a.isNewEntity) || (isEntity(b) && !b.isNewEntity)) &&
      maybeResolveReferenceToId(a) === maybeResolveReferenceToId(b))
  );
}

export function equalArrays(a: any[], b: any[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((_: any, i) => equal(a[i], b[i]));
}

const Temporal = maybeRequireTemporal()?.Temporal;
export function equal(a: any, b: any): boolean {
  if (a === b) return true;
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  if (Temporal) {
    if (a instanceof Temporal.ZonedDateTime && b instanceof Temporal.ZonedDateTime) return a.equals(b);
    if (a instanceof Temporal.PlainDateTime && b instanceof Temporal.PlainDateTime) return a.equals(b);
    if (a instanceof Temporal.PlainDate && b instanceof Temporal.PlainDate) return a.equals(b);
  }
  return false;
}

/**
 * Returns a cold field's value after any required read hooks, read locking and column conversion.
 *
 * A hook may read the field again while it decides. Only the outer read can warm the field,
 * after the hooks succeed.
 */
function readField(
  entity: Entity,
  instanceData: InstanceData,
  fieldName: string,
  isInternal: boolean,
  index: number,
): any {
  const { em, metadata } = instanceData;
  // Once the field is warm, generated getters and getFieldByIndex skip this plugin lookup.
  const plugins = getEmInternalApi(em).pluginManager;
  let isOutermostRead = true;
  // Only check trusted reads and run hooks when a plugin hooks field reads or entity visibility.
  if (plugins.fieldReadHooks !== 0) {
    // Only trusted callers can reuse a trusted read. Untrusted callers still need to run the hooks.
    // Check the bit first to avoid a context lookup on most reads. Only visibility-aware EMs set it.
    if (
      hasReadField(instanceData.trustedReadFields, instanceData.trustedReadFieldsExtra, index) &&
      isInTrustedContext()
    ) {
      return instanceData.data[fieldName];
    }
    isOutermostRead = runFieldReadHooks(entity, instanceData, fieldName, index, plugins);
  }

  const field = metadata.fieldsByIndex![index];
  if (!isInternal && field?.assertUnchanged) em.assertUnchanged(entity);
  // Hooks may replace a cached value, so inspect current storage only after they finish.
  const { data } = instanceData;
  let value: any;
  if (fieldName in data) {
    value = data[fieldName];
  } else if (!instanceData.isNewEntity) {
    // We may not have converted the database column value into domain values yet.
    const serde = field?.serde ?? fail(`Missing serde for ${fieldName}`);
    value = serde.fromRow(instanceData.rowData, instanceData.rowIndex);
    data[fieldName] = value;
  } else if (fieldName !== "id") {
    // Unset fields on new entities stay cold: inserts may supply defaults later, without a read
    // turning into an explicit `undefined` for defaults/isFieldSet.
    return undefined;
  }
  // IDs are always assigned into data.id, so even their unassigned reads can stay warm.
  if (isOutermostRead && (!isInternal || !field?.assertUnchanged)) {
    const currentHooks = plugins.fieldReadHooks;
    if (currentHooks === 0) {
      setFieldReadBit(entity, index);
    } else {
      markReadField(entity, instanceData, index, currentHooks);
    }
  }
  return value;
}

/**
 * Invokes cold-read hooks without letting a reentrant read authorize the outer read.
 *
 * Returns false for a reentrant read, i.e. a hook that reads the field it is deciding on.
 */
function runFieldReadHooks(
  entity: Entity,
  instanceData: InstanceData,
  fieldName: string,
  index: number,
  plugins: PluginManager,
): boolean {
  if ((plugins.fieldReadHooks & hasBeforeGetField) === 0) return true;

  // A hook may read the field it is deciding on. Let that inner read through without asking the
  // hooks again, which would recurse forever, and tell the caller so it does not warm the field
  // before the outer hook has decided.
  if (!beginActiveRead(instanceData, index)) return false;

  try {
    plugins.beforeGetField(entity, fieldName);
    return true;
  } catch (error) {
    const state = stateOf(entity);
    // A reentrant ID getter may have cached a conversion before the outer hook failed, so clear it.
    // Non-tagged entity types omit `__taggedId`. Adding the property here would give this entity
    // a different V8 shape from the rest of its type.
    if (fieldName === "id" && state.__taggedId !== undefined) state.__taggedId = undefined;
    throw error;
  } finally {
    endActiveRead(instanceData, index);
  }
}

/** Tests a field bit without allocating the extra words for small entity types. */
function hasReadField(first: number, extra: readonly number[] | undefined, index: number): boolean {
  const word = index < 32 ? first : (extra?.[(index >>> 5) - 1] ?? 0);
  return (word & (1 << (index & 31))) !== 0;
}

/**
 * Records a successful read, either trusted or untrusted, so that later reads by other respective
 * trusted/untrusted callers can skip hook calls.
 *
 * - An untrusted caller's read warms the field for everyone, until a plugin invalidates it.
 *   Visibility-aware EMs do not warm reads of a new entity: a policy for unsaved data usually
 *   differs from the one that applies once the row exists, and no plugin hook marks the moment
 *   an entity stops being new.
 * - A trusted caller's read is never warmed for everyone. Plugins usually approve trusted reads
 *   without checking them, so the first untrusted read must still reach the hooks. Visibility-aware
 *   EMs remember it for later trusted callers; ordinary EMs leave it cold, as they always have.
 */
function markReadField(entity: Entity, instanceData: InstanceData, index: number, fieldReadHooks: number): void {
  const isVisibilityAware = (fieldReadHooks & hasCanViewEntity) !== 0;
  if ((fieldReadHooks & hasBeforeGetField) !== 0 && isInTrustedContext()) {
    if (!isVisibilityAware) return;
    const bit = 1 << (index & 31);
    const extraWord = (index >>> 5) - 1;
    if (extraWord < 0) {
      instanceData.trustedReadFields |= bit;
    } else {
      const extra = (instanceData.trustedReadFieldsExtra ??= []);
      extra[extraWord] = (extra[extraWord] ?? 0) | bit;
    }
  } else if (!(isVisibilityAware && instanceData.isNewEntity)) {
    setFieldReadBit(entity, index);
  }
}

/** Sets `index`'s bit in one of `entity`'s warm-read words. */
function setFieldReadBit(entity: Entity, index: number): void {
  const word = index >>> 5;
  const bit = 1 << (index & 31);
  // Access words 0 and 1 by name so V8 skips dynamic keyed lookups for types with <= 64 fields.
  if (word === 0) stateOf(entity).__readFields |= bit;
  else if (word === 1) stateOf(entity).__readFields1 |= bit;
  else stateOf(entity)[readWordName(word)] |= bit;
}

/** Reads the same warm-read words used by generated getters. */
function getFieldReadWord(entity: Entity, word: number): number {
  if (word === 0) return stateOf(entity).__readFields;
  if (word === 1) return stateOf(entity).__readFields1;
  return stateOf(entity)[readWordName(word)];
}

/** Updates a warm-read word without exposing an entity API. */
function setFieldReadWord(entity: Entity, word: number, value: number): void {
  if (word === 0) stateOf(entity).__readFields = value;
  else if (word === 1) stateOf(entity).__readFields1 = value;
  else stateOf(entity)[readWordName(word)] = value;
}

/** Marks that the field's read hooks are running; returns false if they already were. */
function beginActiveRead(instanceData: InstanceData, index: number): boolean {
  // Most entity types have fewer than 32 fields, so their active bits fit in the first word.
  const bit = 1 << (index & 31);
  const extraWord = (index >>> 5) - 1;
  if (extraWord < 0) {
    if ((instanceData.activeReadFields & bit) !== 0) return false;
    instanceData.activeReadFields |= bit;
  } else {
    const extra = (instanceData.activeReadFieldsExtra ??= []);
    if (((extra[extraWord] ?? 0) & bit) !== 0) return false;
    extra[extraWord] = (extra[extraWord] ?? 0) | bit;
  }
  return true;
}

/** Marks that the field's read hooks have finished. */
function endActiveRead(instanceData: InstanceData, index: number): void {
  const bit = 1 << (index & 31);
  const extraWord = (index >>> 5) - 1;
  if (extraWord < 0) instanceData.activeReadFields &= ~bit;
  else instanceData.activeReadFieldsExtra![extraWord] &= ~bit;
}
