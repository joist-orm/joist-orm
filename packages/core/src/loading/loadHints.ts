import { getInstanceData } from "src/BaseEntity.ts";
import { type Entity, isEntity } from "src/Entity.ts";
import { type EntityManagerInternalApi, getEmInternalApi } from "src/EntityManager.ts";
import { type EntityMetadata, type Field, getMetadata } from "src/EntityMetadata.ts";
import { isSoftDeleted } from "src/fields.ts";
import { type InstanceData, isDeleted, stateOf } from "src/InstanceData.ts";
import type { DbId } from "src/keys.ts";
import {
  type CompiledHintPlan,
  type CompiledM2oStep,
  compileHintPlan,
  fieldExcludesSoftDeleted,
} from "src/loading/CompiledHintPlan.ts";
import type { NormalizeHint } from "src/normalizeHints.ts";
import { hasBeforeGetField } from "src/PluginManager.ts";
import { getRelationFromMaybePolyKey, splitPolyHintToKeyAndType } from "src/reactivity/reactiveHints.ts";
import type {
  AsyncMethod,
  Collection,
  EnumCollection,
  LoadedCollection,
  LoadedEnumCollection,
  LoadedMethod,
  LoadedProperty,
  LoadedReadOnlyCollection,
  LoadedReference,
  OneToOneReference,
  Property,
  ReadOnlyCollection,
  Reference,
  Relation,
} from "src/relations/index.ts";
import type { LoadedOneToOneReference } from "src/relations/OneToOneReference.ts";
import { unloaded } from "src/relations/ReferenceSymbols.ts";
import type { OptsOf } from "src/typeMap.ts";
import { type MaybePromise, type NullOrDefinedOr, fail } from "src/utils.ts";

const deepLoad = Symbol();
type DeepLoadHint<T extends Entity> = NestedLoadHint<T> & { [deepLoad]: true };

// Use any to correctly handle subtype/base type load hints.
//
// If a load hint is typed as `LoadHint<SmallPublisher, "authors">`, but the property
// is actually `Publisher.authors`, if we do `P extends LoadedCollection<SmallPublisher, ...>`
// the `SmallPublisher !== Publisher`, so the `authors` property doesn't match, and then
// we drop the rest of the nested load hint.
//
// But if we check `P extends LoadedCollection<any, ...>` it works.
type MaybeBaseType = any;

/** Marks a given `T[K]` field as the loaded/synchronous version of the collection. */
export type MarkLoaded<T extends Entity, P, UH = {}> =
  P extends EnumCollection<MaybeBaseType, infer E>
    ? LoadedEnumCollection<T, E>
    : P extends OneToOneReference<MaybeBaseType, infer U>
      ? LoadedOneToOneReference<T, Loaded<U, UH>>
      : P extends Reference<MaybeBaseType, infer U, infer N>
        ? LoadedReference<T, Loaded<U, UH>, N>
        : P extends Collection<MaybeBaseType, infer U>
          ? LoadedCollection<T, Loaded<U, UH>>
          : P extends ReadOnlyCollection<MaybeBaseType, infer U>
            ? LoadedReadOnlyCollection<T, Loaded<U, UH>>
            : P extends Property<MaybeBaseType, infer V>
              ? // prettier-ignore
                [V] extends [(infer U extends Entity) | undefined]
    ? LoadedProperty<T, Loaded<U, UH> | Exclude<V, U>>
    : V extends readonly (infer U extends Entity)[]
    ? LoadedProperty<T, Loaded<U, UH>[]>
    : LoadedProperty<T, V>
              : P extends AsyncMethod<T, infer A, infer V>
                ? LoadedMethod<T, A, V>
                : unknown;

/** A version of MarkLoaded the uses `DeepLoadHint` for tests. */
type MarkDeepLoaded<T extends Entity, P> =
  P extends EnumCollection<MaybeBaseType, infer E>
    ? LoadedEnumCollection<T, E>
    : P extends OneToOneReference<MaybeBaseType, infer U>
      ? LoadedOneToOneReference<T, Loaded<U, DeepLoadHint<U>>>
      : P extends Reference<MaybeBaseType, infer U, infer N>
        ? LoadedReference<T, Loaded<U, DeepLoadHint<U>>, N>
        : P extends Collection<MaybeBaseType, infer U>
          ? LoadedCollection<T, Loaded<U, DeepLoadHint<U>>>
          : P extends ReadOnlyCollection<MaybeBaseType, infer U>
            ? LoadedReadOnlyCollection<T, Loaded<U, DeepLoadHint<U>>>
            : P extends Property<MaybeBaseType, infer V>
              ? // prettier-ignore
                [V] extends [(infer U extends Entity) | undefined]
    ? LoadedProperty<T, Loaded<U, DeepLoadHint<U>> | Exclude<V, U>>
    : V extends readonly (infer U extends Entity)[]
    ? LoadedProperty<T, Loaded<U, DeepLoadHint<U>>[]>
    : LoadedProperty<T, V>
              : P extends AsyncMethod<T, infer A, infer V>
                ? LoadedMethod<T, A, V>
                : unknown;

/**
 * A helper type for `New` that marks every `Reference` and `LoadedCollection` in `T` as loaded.
 *
 * We also look in opts `O` for the "`U`" type, i.e. the next level up/down in the graph,
 * because the call site's opts may be using an also-marked loaded parent/child as an opt,
 * so this will infer the type of that parent/child and use that for the `U` type.
 *
 * This means things like `entity.parent.get.grandParent.get` will work on the resulting
 * type.
 *
 * Note that this is also purposefully broken out of `New` because of some weirdness
 * around type narrowing that wasn't working when inlined into `New`.
 */
type MaybeUseOptsType<T extends Entity, O, K extends keyof T & keyof O> =
  O[K] extends NullOrDefinedOr<infer OK>
    ? OK extends Entity
      ? T[K] extends OneToOneReference<T, infer U>
        ? LoadedOneToOneReference<T, U>
        : T[K] extends Reference<T, infer U, infer N>
          ? LoadedReference<T, OK, N>
          : never
      : OK extends Array<infer OU>
        ? OU extends Entity
          ? T[K] extends Collection<T, infer U>
            ? LoadedCollection<T, OU>
            : never
          : T[K]
        : T[K]
    : never;

/**
 * Marks all references/collections of `T` as loaded, i.e. for newly instantiated entities where
 * we know there are no already-existing rows with fk's to this new entity in the database.
 *
 * `O` is the generic from the call site so that if the caller passes `{ author: SomeLoadedAuthor }`,
 * we'll prefer that type, as it might have more nested load hints that we can't otherwise assume.
 */
export type New<T extends Entity, O extends OptsOf<T> = OptsOf<T>> = T & {
  // K will be `keyof T` and `keyof O` for codegen'd relations, but custom relations
  // line `hasOneThrough` and `hasOneDerived` will not pass `keyof O` and so use the
  // `: MarkLoaded`.
  //
  // Note that the safest thing is to probably make this `: unknown` instead so that
  // custom relations are not marked loaded, b/c they will very likely require a `.load`
  // to work. However, we have some tests that currently expect `author.image.get` to work
  // on a new author, so keeping the `MarkLoaded` behavior for now.
  [K in keyof T]: K extends keyof O ? MaybeUseOptsType<T, O, K> : MarkLoaded<T, T[K]>;
};

/**
 * Marks all references/collections of `T` as deeply loaded, which is only useful for
 * tests where we can have "the whole object graph" in-memory.
 */
export type DeepNew<T extends Entity> = Loaded<T, DeepLoadHint<T>>;

/** Detects whether an entity is newly created, and so we can treat all the relations as loaded. */
export function isNew<T extends Entity>(e: T): e is New<T> {
  return e.isNewEntity;
}

/**
 * All the loadable fields, i.e. relations or lazy-loaded/async properties, in an entity.
 *
 * We use a mapped type (instead of a code-generated type) so that we can pick up custom
 * fields that have be added to the entity classes, i.e. `Author.numberOfBooks2` async
 * properties.
 */
export type Loadable<T extends Entity> = {
  -readonly [K in keyof T as LoadableValue<T[K]> extends never ? never : K]: LoadableValue<T[K]>;
};

/**
 * Given an entity field/value, return the loadable entity.
 *
 * I.e. `Author.books` as a Reference or Collection, return `Book`.
 *
 * Note that we usually return entities, but for AsyncProperties it could be
 * a calculated primitive value like number or string.
 */
export type LoadableValue<V> =
  V extends EnumCollection<any, infer E>
    ? E
    : V extends Reference<any, infer U, any>
      ? U
      : V extends Collection<any, infer U>
        ? U
        : V extends ReadOnlyCollection<any, infer U>
          ? U
          : V extends AsyncMethod<any, any, infer V>
            ? V
            : V extends Property<any, infer P>
              ? // If the Property returns `Comment | undefined`, then we want to return `Comment`, so that TypeScript
                // checks a nested hint like `{ latestComment2: { parent: {} } }` against `Comment`
                Exclude<P, undefined>
              : never;

/**
 *  A load hint of a single key, multiple keys, or nested keys and sub-hints.
 *
 * Load hints are different from reactive hints in that load hints include only references,
 * collections, and async properties to preload (like `Book.author` or `Author.books`), and
 * do not include any primitive fields (like `Author.firstName`).
 */
export type LoadHint<T extends Entity> =
  | (keyof Loadable<T> & string)
  | ReadonlyArray<keyof Loadable<T> & string>
  | NestedLoadHint<T>;

export type NestedLoadHint<T extends Entity> = {
  // Keep the keys that load a plain value instead of an entity, so that callers can load a calculated value.
  // I.e. after `{ numberOfBooks2: {} }`, they can read the number from `author.numberOfBooks2.get`.
  [K in keyof Loadable<T>]?: SubHintEntity<Loadable<T>[K]> extends infer U extends Entity
    ? LoadHint<U>
    : // Use `LoadHint<any>` because it accepts strings, arrays, and objects, but not functions. `{}` would accept
      // functions too, and then any string would match an entity that has a field named after a string method.
      // I.e. `"boks"` has a `search` method, so it would match `{ search?: {} }` for the `Author.search` field.
      LoadHint<any>;
};

/**
 * Rejects any key in the hint `H` that isn't loadable, so that a misspelled key is a compile error.
 *
 * `H extends LoadHint<T>` can't do this by itself. When TypeScript infers `H` from an object literal, it only rejects a
 * misspelled key if the hint has no valid keys. I.e. it rejects `{ boks: {} }`, but accepts `{ books: {}, boks: {} }`.
 *
 * A function that takes a hint should declare it as `hint: H & ValidLoadHint<T, H>`, so TypeScript still infers `H`. To
 * pass the hint on, give the type arguments explicitly, i.e. `em.populate<T, H>(entity, hint)`. Without them,
 * TypeScript infers a second `H` that already includes `ValidLoadHint<T, H>`, and then rejects the hint.
 */
export type ValidLoadHint<T extends Entity, H> =
  // Skip strings and arrays, because `H extends LoadHint<T>` already rejects `"boks"` and `["books", "boks"]`.
  // The mapped type below would reject even valid arrays, because it would treat each array index as a key.
  H extends string | ReadonlyArray<any>
    ? unknown
    : {
        [K in keyof H]: K extends keyof Loadable<T>
          ? // Check nested hints, i.e. the `{ reviews: {} }` in `{ books: { reviews: {} } }`
            SubHintEntity<Loadable<T>[K]> extends infer U extends Entity
            ? ValidLoadHint<U, H[K]>
            : // This key loads a plain value, i.e. `numberOfBooks2` loads a number, so we have no nested hint to check.
              // Accept any hint, because requiring an empty object would reject a variable with the type
              // `NestedLoadHint<T>`, which allows any `LoadHint<any>` for this key.
              unknown
          : // When `T` is only `Entity`, we can't tell which keys are loadable, so accept any key.
            // I.e. for `em.loadLens([a], (a) => a.books, { reviews: {} })`, TypeScript checks the hint twice. It first
            // ignores the lens, and uses `Entity` as our `T`. After it reads the lens, it uses `Book` as our `T`.
            Entity extends T
            ? unknown
            : // Use the message as the type, because TypeScript prints the type in its error. Wrap it in a tuple,
              // because a plain string would turn a hint like `{ books: {}, publsher: "authors" }` into `never`,
              // and then TypeScript would report the valid `books` key too.
              //
              // For a computed key, i.e. `{ [key]: {} }` where `key` is `"books" | "comments"`, TypeScript only tells us
              // that `K` is a `string`. The key may be misspelled, so reject it, and suggest a cast that names the keys.
              string extends K
              ? ["cast hints with a computed key, i.e. { [key]: {} } as Record<typeof key, {}>"]
              : [`${K & string} is not a valid load hint`];
      };

/**
 * Unwraps an optional entity or a list of entities to the entity, so that we can check a nested hint against it.
 *
 * `V` is the type of a key's value. I.e. `Comment | undefined` and `Comment[]` both become `Comment`.
 */
export type SubHintEntity<V> = NonNullable<V> extends ReadonlyArray<infer U extends Entity> ? U : NonNullable<V>;

/** Given an entity `T` that is being populated with hints `H`, marks the `H` attributes as populated. */
export type Loaded<T extends Entity, H> = T & {
  [K in keyof T & keyof NormalizeHint<H>]: H extends DeepLoadHint<T>
    ? MarkDeepLoaded<T, T[K]>
    : MarkLoaded<T, T[K], NormalizeHint<H>[K]>;
};

/**
 * Checks whether the relations in `hint` are loaded on `entity` so callers can read `.get` without throwing.
 *
 * For `ReactiveField`, `(Async)ReactiveReference`, and `ReactiveManyToMany`, `isLoaded` returns `true` whenever
 * `.get` can return a stored or calculated value. It still returns `true` when a pending mutation may have made
 * the stored value stale.
 */
export function isLoaded<T extends Entity, H extends LoadHint<T>>(entity: T, hint: H): entity is Loaded<T, H> {
  return isEntityLoaded(entity, hint, false);
}

/**
 * Checks whether a derived field's `loadHint` has fresh values so the field can recalculate without reading
 * a stale stored value.
 *
 * Properties check their own hints with `isLoaded`, so a `ReactiveField` can still read a stale value through
 * a property. I.e. a field that reads `commentParentInfo` recalculates from the stored `numberOfBooks`, and
 * `em.flush` then recalculates both fields.
 */
export function isLoadedForRecalc<T extends Entity, H extends LoadHint<T>>(entity: T, hint: H): boolean {
  return isEntityLoaded(entity, hint, true);
}

/** `peekUncreatedM2o` and `peekCompiledM2o` return this sentinel when the caller must materialize `entity[key]`. */
export const m2oNotPeekable: unique symbol = Symbol("m2oNotPeekable");

export type PeekedM2o = Entity | undefined | DbId | typeof m2oNotPeekable;

/** Checks whether `peeked` is an unloaded target's database id. */
export function isUnloadedM2o(peeked: PeekedM2o): peeked is DbId {
  return typeof peeked === "number" || typeof peeked === "string";
}

/**
 * Resolves an uncreated m2o from the entity's foreign key and the identity map.
 *
 * Skipping `entity[key]` avoids allocating unused `ManyToOneReference` wrappers. Callers hit this path
 * in broad or conditional load hints, filtered subsets, `isLoaded` and `areAllLoadedForPopulate` checks,
 * and reverse reactive walks. If a caller later reads `entity[key].get`, allocation simply defers to that read.
 *
 * Returns the target entity, or `undefined` when the foreign key is unset.
 * Returns the target's `DbId` when it is not in memory, or `m2oNotPeekable` when the caller must read `entity[key]`.
 */
export function peekUncreatedM2o(entity: Entity, key: string): PeekedM2o {
  const instanceData = getInstanceData(entity);
  return peekUncreatedM2oField(
    entity,
    instanceData,
    key,
    instanceData.metadata.allFields[key],
    undefined,
    undefined,
    getEmInternalApi(instanceData.em),
  );
}

/**
 * Like `peekUncreatedM2o`, resolves an uncreated `m2o` when the caller already has `instanceData`,
 * `field`, `columnName`, `otherMeta`, and `api` (i.e. across consecutive entities in `followReverseHint`).
 */
export function peekUncreatedM2oField(
  entity: Entity,
  instanceData: InstanceData,
  key: string,
  field: Field | undefined,
  columnName: string | undefined,
  otherMeta: EntityMetadata | undefined,
  api: EntityManagerInternalApi,
): PeekedM2o {
  // Materialized m2os may hold a preloaded `undefined` value.
  if (stateOf(entity).__relations?.[key] !== undefined) return m2oNotPeekable;
  // New entities have no DB row and rely on `ManyToOneReference` for initialization.
  if (instanceData.isOrWasNew) return m2oNotPeekable;
  // Fall back for `field.derived` (`ReactiveReference` uses reactive loading) and `field.assertUnchanged`
  // (must run read-drift checks in `getField`).
  if (!field || field.kind !== "m2o" || field.derived || field.assertUnchanged) {
    return m2oNotPeekable;
  }
  // Fall back when a plugin registers `beforeGetField` so `entity[key]` runs the plugin's read hooks.
  if ((api.pluginManager.fieldReadHooks & hasBeforeGetField) !== 0) return m2oNotPeekable;
  return peekM2oFromStorage(
    instanceData,
    key,
    columnName ?? field.serde.columns[0].columnName,
    otherMeta ?? field.otherMetadata(),
    api,
  );
}

/**
 * Like `peekUncreatedM2o`, resolves an uncreated `m2o` using precompiled metadata from `step` so callers skip
 * `allFields` and `otherMetadata()` lookups on every entity. Callers must already ensure no `beforeGetField` hook applies.
 */
export function peekCompiledM2o(entity: Entity, step: CompiledM2oStep, api: EntityManagerInternalApi): PeekedM2o {
  if (!step.canPeek) return m2oNotPeekable;
  if (stateOf(entity).__relations?.[step.key] !== undefined) return m2oNotPeekable;
  const instanceData = getInstanceData(entity);
  if (instanceData.isOrWasNew) return m2oNotPeekable;
  return peekM2oFromStorage(instanceData, step.key, step.columnName, step.otherMeta, api);
}

/**
 * Returns whether `entity` is persisted and already has `hint` loaded for `em.populate`.
 *
 * Unlike `isLoaded`, this returns `false` for new entities and for non-loadable keys such as
 * `{ firstName: {} }` (see `areAllLoadedForPopulate`).
 */
export function isEntityLoadedForPopulate<T extends Entity, H extends LoadHint<T>>(entity: T, hint: H): boolean {
  const data = getInstanceData(entity);
  // New entities must go through `populateBatchLoader` so derived fields and relations run `load()`.
  if (data.isNewEntity) return false;
  const api = getEmInternalApi(data.em);
  const noBeforeGetField = (api.pluginManager.fieldReadHooks & hasBeforeGetField) === 0;
  const flags = INCLUDE_SOFT_DELETED | REQUIRE_LOADABLE_KEYS | (noBeforeGetField ? PEEK_M2O : 0);
  return isPlanLoaded(entity, compileHintPlan(data.metadata, hint), api, flags);
}

/**
 * Returns whether every entity in `entities` is persisted and already has `hint` loaded.
 *
 * Unlike `isLoaded`, this returns `false` for non-loadable keys instead of skipping them. `ReactiveField.load`
 * converts reactive hints into populate hints such as `{ firstName: {} }`. If `EntityManager.populate` treated those
 * keys as loaded, it would skip the batchloader and change when reactive fields recalculate.
 */
export function areAllLoadedForPopulate<T extends Entity, H extends LoadHint<T>>(
  entities: readonly T[],
  hint: H,
): boolean {
  if (entities.length === 0) return true;
  if (entities.length === 1) return isEntityLoadedForPopulate(entities[0], hint);
  const firstData = getInstanceData(entities[0]);
  // New entities must go through `populateBatchLoader` so derived fields and relations run `load()`.
  if (firstData.isNewEntity) return false;
  const api = getEmInternalApi(firstData.em);
  const noBeforeGetField = (api.pluginManager.fieldReadHooks & hasBeforeGetField) === 0;
  const flags = INCLUDE_SOFT_DELETED | REQUIRE_LOADABLE_KEYS | (noBeforeGetField ? PEEK_M2O : 0);
  const firstMeta = firstData.metadata;
  const firstPlan = compileHintPlan(firstMeta, hint);
  if (!isPlanLoaded(entities[0], firstPlan, api, flags)) return false;

  for (let i = 1; i < entities.length; i++) {
    const entity = entities[i];
    const data = getInstanceData(entity);
    if (data.isNewEntity) return false;
    // Re-select the cached plan when an entity has different `EntityMetadata` than `entities[0]`. Otherwise a typed
    // `m2o` step could read a missing column as `undefined` and treat the relation as loaded.
    // I.e. `entities` can mix subtypes like `[SmallPublisher, LargePublisher]` or polymorphic parents like
    // `[Author, Book]`.
    const plan = data.metadata !== firstMeta ? compileHintPlan(data.metadata, hint) : firstPlan;
    if (!isPlanLoaded(entity, plan, api, flags)) return false;
  }
  return true;
}

export function maybePopulateThen<T extends Entity, H extends LoadHint<T>, R>(
  entity: T,
  hint: H,
  fn: (loaded: Loaded<T, H>) => R,
): MaybePromise<R> {
  return isLoaded(entity, hint) ? fn(entity) : (entity as any).populate(hint).then(fn);
}

/**
 * Runtime checks that `entity` has `hint` loaded, and type guards it as a `Loaded<T, hint>`.
 *
 * Similar to `ensureLoaded`, although `ensureLoaded` returns its value.
 */
export function assertLoaded<T extends Entity, const H extends LoadHint<T>>(
  entity: T,
  hint: H & ValidLoadHint<T, H>,
): asserts entity is Loaded<T, H> {
  if (!isLoaded(entity, hint)) fail(`${entity.id} is not loaded for ${JSON.stringify(hint)}`);
}

/**
 * Runtime checks that `entity` has `hint` loaded, and returns it as a `Loaded<T, entity>`.
 *
 * Similar to `assertLoaded`, although `assertLoaded` is a boolean type guard.
 */
export function ensureLoaded<T extends Entity, const H extends LoadHint<T>>(
  entity: T,
  hint: H & ValidLoadHint<T, H>,
): Loaded<T, H> {
  assertLoaded<T, H>(entity, hint);
  return entity;
}

/**
 * Unsafe type check for `entity` to `hint`, *without* a runtime type check.
 *
 * You should only use this if you're extremely sure that entity has hint loaded.
 */
export function unsafeLoaded<T extends Entity, const H extends LoadHint<T>>(entity: T, hint: H): Loaded<T, H> {
  return entity as Loaded<T, H>;
}

/** From any `Relations` field in `T`, i.e. for loader hints. */
export type RelationsIn<T extends Entity> = SubType<T, Relation<any, any>>;

// https://medium.com/dailyjs/typescript-create-a-condition-based-subset-types-9d902cea5b8c
type SubType<T, C> = Pick<T, { [K in keyof T]: T[K] extends C ? K : never }[keyof T]>;

/**
 * Reads an uncreated `m2o`'s foreign key from `instanceData` and returns the cached target entity,
 * its `DbId`, or `undefined`.
 */
function peekM2oFromStorage(
  instanceData: InstanceData,
  key: string,
  columnName: string,
  otherMeta: EntityMetadata,
  api: EntityManagerInternalApi,
): Entity | DbId | undefined {
  let dbId: DbId | undefined;
  const { data } = instanceData;
  if (key in data) {
    const stored = data[key];
    if (stored === undefined || isEntity(stored)) return stored;
    dbId = stored as DbId;
  } else {
    dbId = instanceData.getColumn(columnName) ?? undefined;
    if (dbId === undefined) return undefined;
  }
  return api.getEntityByDbId(otherMeta, dbId) ?? dbId;
}

/** Traverse soft-deleted collection members too instead of matching `.get`, which skips them. */
const INCLUDE_SOFT_DELETED = 1;
/** Return `false` on non-loadable object keys (such as `{ firstName: {} }`) instead of skipping them. */
const REQUIRE_LOADABLE_KEYS = 2;
/** Check `relation.isLoadedForRecalc` so stale derived fields return `false`. */
const REQUIRE_FRESH_DERIVED = 4;
/** Peek uncreated `m2o`s directly from `IdentityMap` when no `beforeGetField` hook runs. */
const PEEK_M2O = 8;

/** Checks whether `hint` is loaded on `entity` via the shared `CompiledHintPlan` walker. */
function isEntityLoaded(entity: Entity, hint: LoadHint<any>, forRecalc: boolean): boolean {
  const data = getInstanceData(entity);
  const api = getEmInternalApi(data.em);
  const noBeforeGetField = (api.pluginManager.fieldReadHooks & hasBeforeGetField) === 0;
  const flags = (forRecalc ? REQUIRE_FRESH_DERIVED : 0) | (noBeforeGetField ? PEEK_M2O : 0);
  return isPlanLoaded(entity, compileHintPlan(data.metadata, hint), api, flags);
}

/** Recursively checks whether every step in `plan` is loaded on `entity`. */
function isPlanLoaded(entity: Entity, plan: CompiledHintPlan, api: EntityManagerInternalApi, flags: number): boolean {
  const { steps } = plan;
  const peekM2o = (flags & PEEK_M2O) !== 0;
  const includeSoftDeleted = (flags & INCLUDE_SOFT_DELETED) !== 0;

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    if (step.kind === "m2o") {
      if (peekM2o) {
        const peeked = peekCompiledM2o(entity, step, api);
        if (peeked !== m2oNotPeekable) {
          if (isUnloadedM2o(peeked)) return false;
          // Match `ManyToOneReference.get`, which hides targets pending a hard delete.
          if (step.nested !== undefined && peeked !== undefined && !isDeleted(peeked)) {
            if (!isPlanLoaded(peeked, step.nested, api, flags)) return false;
          }
          continue;
        }
      }
      const relation = (entity as any)[step.key];
      if (!relation || !relation.isLoaded) return false;
      if (step.nested !== undefined) {
        const target = relation.get;
        if (target && !isPlanLoaded(target, step.nested, api, flags)) return false;
      }
    } else if (step.kind === "o2m" || step.kind === "m2m") {
      // Read existing `loadedMembers` or `#loadedRelations` directly so load checks neither allocate wrappers
      // nor build, sort, and freeze `.get` views (see `getRawChildValue`).
      const members = api.loadedRelations.getMembers(entity, step.field);
      if (members === undefined) return false;
      if (step.nested !== undefined) {
        const excludeSoftDeleted = !includeSoftDeleted && step.excludeSoftDeleted;
        if (!isPlanLoadedMembers(members, step.nested, api, flags, excludeSoftDeleted)) return false;
      }
    } else if (step.kind === "o2o") {
      // Read the existing wrapper or `#loadedRelations` directly so load checks do not allocate `o2o` wrappers.
      const target = api.loadedRelations.getOne(entity, step.field, false);
      if (target === unloaded) return false;
      if (step.nested !== undefined && target !== undefined && !isPlanLoaded(target, step.nested, api, flags)) {
        return false;
      }
    } else {
      // A subtype-only `m2o` compiles as `"other"` when `plan` uses a base or unknown `meta`, so `isPlanLoaded`
      // still peeks it here.
      if (!step.isPoly && peekM2o) {
        const peeked = peekUncreatedM2o(entity, step.key);
        if (peeked !== m2oNotPeekable) {
          if (isUnloadedM2o(peeked)) return false;
          if (step.nested !== undefined && peeked !== undefined && !isDeleted(peeked)) {
            if (!isPlanLoaded(peeked, step.nested, api, flags)) return false;
          }
          continue;
        }
      }
      const relation = step.isPoly ? getRelationFromMaybePolyKey(entity, step.key) : (entity as any)[step.key];
      if (!relation || typeof relation.load !== "function") {
        if ((flags & REQUIRE_LOADABLE_KEYS) === 0 && plan.isObject) continue;
        return false;
      }
      if (!isRelationLoaded(relation, (flags & REQUIRE_FRESH_DERIVED) !== 0)) return false;
      if (step.nested !== undefined) {
        const members = (relation as { loadedMembers?: readonly Entity[] | ReadonlySet<Entity> }).loadedMembers;
        if (members !== undefined) {
          const fieldName = step.isPoly ? splitPolyHintToKeyAndType(step.key)[0] : step.key;
          const excludeSoftDeleted =
            !includeSoftDeleted && fieldExcludesSoftDeleted(getMetadata(entity).allFields[fieldName]);
          if (!isPlanLoadedMembers(members, step.nested, api, flags, excludeSoftDeleted)) return false;
        } else {
          if (!isPlanLoadedValue(relation.get, step.nested, api, flags)) return false;
        }
      }
    }
  }
  return true;
}

/**
 * Returns whether every member in `members` that is not hard-deleted has `plan` loaded.
 *
 * `flags` carries the traversal-wide caller policy for recursive `isPlanLoaded` calls, while
 * `excludeSoftDeleted` is per-step: it combines `!INCLUDE_SOFT_DELETED` with the current relation's
 * metadata (still `false` when the target has no `deletedAt` column or the field sets
 * `softDeletes: "include"`, such as `Publisher.authors`).
 */
function isPlanLoadedMembers(
  members: readonly Entity[] | ReadonlySet<Entity>,
  plan: CompiledHintPlan,
  api: EntityManagerInternalApi,
  flags: number,
  excludeSoftDeleted: boolean,
): boolean {
  if (Array.isArray(members)) {
    for (let i = 0; i < members.length; i++) {
      const child = members[i];
      if (!isDeleted(child) && (!excludeSoftDeleted || !isSoftDeleted(child))) {
        if (!isPlanLoaded(child, plan, api, flags)) return false;
      }
    }
    return true;
  }
  for (const child of members) {
    if (!isDeleted(child) && (!excludeSoftDeleted || !isSoftDeleted(child))) {
      if (!isPlanLoaded(child, plan, api, flags)) return false;
    }
  }
  return true;
}

/**
 * Returns whether a `.get` value (single entity, entity array, or nullish) has `plan` loaded.
 *
 * `isPlanLoaded` only calls this when a relation has no raw `loadedMembers` (i.e. `hasProperty`,
 * `CustomCollection`, `ReadOnlyCollection`, `RecursiveCollection`, or polymorphic/reactive references),
 * so `relation.get` has already filtered to the caller-visible entities and needs no delete checks here.
 */
function isPlanLoadedValue(
  value: Entity | readonly Entity[] | null | undefined,
  plan: CompiledHintPlan,
  api: EntityManagerInternalApi,
  flags: number,
): boolean {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      if (!isPlanLoaded(value[i], plan, api, flags)) return false;
    }
    return true;
  }
  return !value || isPlanLoaded(value as Entity, plan, api, flags);
}

/** Returns whether `relation` is loaded. When `forRecalc` is true, derived fields must have fresh values. */
function isRelationLoaded(relation: any, forRecalc: boolean): boolean {
  if (!relation) return false;
  return forRecalc && typeof relation.isLoadedForRecalc === "boolean" ? relation.isLoadedForRecalc : relation.isLoaded;
}
