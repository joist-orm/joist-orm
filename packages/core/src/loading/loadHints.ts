import { getInstanceData } from "src/BaseEntity.ts";
import { type Entity, isEntity } from "src/Entity.ts";
import { getEmInternalApi } from "src/EntityManager.ts";
import { getBaseMeta, getMetadata } from "src/EntityMetadata.ts";
import { isSoftDeleted } from "src/fields.ts";
import { isDeleted, stateOf } from "src/InstanceData.ts";
import type { DbId } from "src/keys.ts";
import type { NormalizeHint } from "src/normalizeHints.ts";
import { hasBeforeGetField } from "src/PluginManager.ts";
import { getRelationFromMaybePolyKey, isPolyHint, splitPolyHintToKeyAndType } from "src/reactivity/reactiveHints.ts";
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
import type { OptsOf } from "src/typeMap.ts";
import { type MaybePromise, type NullOrDefinedOr, fail, hasAnyKey } from "src/utils.ts";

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
  return checkLoaded(entity, hint, false);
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
  return checkLoaded(entity, hint, true);
}

function checkLoaded<T extends Entity, H extends LoadHint<T>>(entity: T, hint: H, forRecalc: boolean): boolean {
  if (typeof hint === "string") {
    return isRelationLoaded((entity as any)[hint], forRecalc);
  } else if (Array.isArray(hint)) {
    for (const key of hint as string[]) {
      if (!isRelationLoaded((entity as any)[key], forRecalc)) return false;
    }
    return true;
  } else if (typeof hint === "object") {
    for (const entry of Object.entries(hint as object)) {
      const [key, nestedHint] = entry;
      const relation = getRelationFromMaybePolyKey(entity, key);
      if (!relation || typeof relation.load !== "function") continue;
      if (isRelationLoaded(relation, forRecalc)) {
        // Skip `.get` when `nestedHint` is empty, just as string and array hints do.
        // Otherwise, calling `.get` on a property or derived field would run application code or cache a stale value.
        if (isEmptyHint(nestedHint)) continue;
        // Read `loadedMembers` directly so `isLoaded` skips building, sorting, and freezing a `.get` view.
        // Exclude hard-deleted children, and exclude soft-deleted ones unless the field includes them.
        const members = (relation as { loadedMembers?: readonly Entity[] | ReadonlySet<Entity> }).loadedMembers;
        if (members !== undefined) {
          if (!areMembersLoaded(members, nestedHint, false, forRecalc, shouldExcludeSoftDeleted(entity, key))) {
            return false;
          }
          continue;
        }
        const result = relation.get;
        if (Array.isArray(result)) {
          for (const entity of result) {
            if (!checkLoaded(entity, nestedHint, forRecalc)) return false;
          }
        } else if (result && !checkLoaded(result, nestedHint, forRecalc)) {
          return false;
        }
      } else {
        return false;
      }
    }
    return true;
  } else {
    throw new Error(`Unexpected hint ${hint}`);
  }
}

/** `peekUncreatedM2o` returns this sentinel when the caller must materialize `entity[key]` instead. */
export const m2oNotPeekable: unique symbol = Symbol("m2oNotPeekable");

export type PeekedM2o = Entity | undefined | DbId | typeof m2oNotPeekable;

/** Checks whether `peekUncreatedM2o` returned an unloaded target's database id. */
export function isUnloadedM2o(peeked: PeekedM2o): peeked is DbId {
  return typeof peeked === "number" || typeof peeked === "string";
}

/**
 * Resolves an uncreated m2o from the entity's foreign key and the identity map.
 *
 * Skipping `entity[key]` avoids allocating `ManyToOneReference` wrappers that are never read, such
 * as in broad/conditional load hints, filtered subsets, `isLoadedForPopulate` checks, and reverse
 * reactive walks. If a caller later reads `entity[key].get`, allocation simply defers to that read.
 *
 * Returns the target entity, or `undefined` when the foreign key is unset.
 * Returns the target's `DbId` when it is not in memory, or `m2oNotPeekable` when the caller must read `entity[key]`.
 */
export function peekUncreatedM2o(entity: Entity, key: string): PeekedM2o {
  // Materialized m2os may hold a preloaded `undefined` value.
  if (stateOf(entity).__relations?.[key] !== undefined) return m2oNotPeekable;
  const instanceData = getInstanceData(entity);
  // New entities have no DB row and rely on `ManyToOneReference` for initialization.
  if (instanceData.isOrWasNew) return m2oNotPeekable;
  const field = instanceData.metadata.allFields[key];
  // Fall back for `field.derived` (`ReactiveReference` uses reactive loading) and `field.assertUnchanged`
  // (must run read-drift checks in `getField`).
  if (!field || field.kind !== "m2o" || field.derived || field.assertUnchanged) {
    return m2oNotPeekable;
  }
  const api = getEmInternalApi(instanceData.em);
  // Fall back when a plugin registers `beforeGetField` so `entity[key]` runs the plugin's read hooks.
  if ((api.pluginManager.fieldReadHooks & hasBeforeGetField) !== 0) return m2oNotPeekable;
  let dbId: DbId | undefined;
  const { data } = instanceData;
  if (key in data) {
    const stored = data[key];
    if (stored === undefined || isEntity(stored)) return stored;
    dbId = stored as DbId;
  } else {
    dbId = instanceData.getColumn(field.serde.columns[0].columnName) ?? undefined;
    if (dbId === undefined) return undefined;
  }
  return api.getEntityByDbId(field.otherMetadata(), dbId) ?? dbId;
}

/**
 * Recursively checks if a relation-only populate hint is loaded on an entity.
 *
 * Unlike `isLoaded`, this returns `false` for non-loadable/primitive leaves instead of ignoring them, because
 * `ReactiveField.load` calls `em.populate` with load hints converted from reactive hints, i.e. `{ firstName: {} }`.
 * Treating those primitive leaves as loaded would let `EntityManager.populate` skip the batchloader path and change
 * reactive recalculation ordering, so the populate fast-path only applies to true relation populate hints.
 */
export function isLoadedForPopulate<T extends Entity, H extends LoadHint<T>>(
  entity: T,
  hint: H,
): entity is Loaded<T, H> {
  if (typeof hint === "string") {
    const peeked = peekUncreatedM2o(entity, hint);
    if (peeked !== m2oNotPeekable) return !isUnloadedM2o(peeked);
    const relation = getRelationFromMaybePolyKey(entity, hint);
    return !!relation && typeof relation.load === "function" && relation.isLoaded;
  } else if (Array.isArray(hint)) {
    for (const key of hint as string[]) {
      if (!isLoadedForPopulate(entity, key as H)) return false;
    }
    return true;
  } else if (typeof hint === "object") {
    for (const entry of Object.entries(hint as object)) {
      const [key, nestedHint] = entry;
      const peeked = peekUncreatedM2o(entity, key);
      if (peeked !== m2oNotPeekable) {
        if (isUnloadedM2o(peeked)) return false;
        // Skip the recursive check when `nestedHint` is empty (e.g. `{ author: {} }`).
        if (isEmptyHint(nestedHint)) continue;
        // Match `ManyToOneReference.get`, which hides targets pending a hard delete.
        if (peeked && !isDeleted(peeked) && !isLoadedForPopulate(peeked, nestedHint as LoadHint<typeof peeked>)) {
          return false;
        }
        continue;
      }
      const relation = getRelationFromMaybePolyKey(entity, key);
      if (!relation || typeof relation.load !== "function" || !relation.isLoaded) return false;
      // Skip `.get` when `nestedHint` is empty, just as string and array hints do (see `checkLoaded`).
      if (isEmptyHint(nestedHint)) continue;
      // Read `loadedMembers` directly so `isLoadedForPopulate` skips building, sorting, and freezing a `.get` view
      // (see `getRawChildValue`). Skip hard-deleted children here; keep soft-deleted ones because populate traverses them.
      const members = (relation as { loadedMembers?: readonly Entity[] | ReadonlySet<Entity> }).loadedMembers;
      if (members !== undefined) {
        if (!areMembersLoaded(members, nestedHint, true, false, false)) return false;
        continue;
      }
      const result = relation.get;
      if (Array.isArray(result)) {
        for (const entity of result) {
          if (!isLoadedForPopulate(entity, nestedHint as LoadHint<typeof entity>)) return false;
        }
      } else if (result && !isLoadedForPopulate(result, nestedHint as LoadHint<typeof result>)) {
        return false;
      }
    }
    return true;
  } else {
    throw new Error(`Unexpected hint ${hint}`);
  }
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
 * Returns true when `hint` requests no nested relations.
 *
 * I.e. for `{ author: { books: {} } }`, `{}` asks for nothing past `books`, so `isLoaded` skips `books.get`
 * and avoids iterating the books.
 */
function isEmptyHint(hint: unknown): boolean {
  if (Array.isArray(hint)) return hint.length === 0;
  return typeof hint === "object" && hint !== null && !hasAnyKey(hint);
}

/** Returns whether `relation` is loaded. When `forRecalc` is true, derived fields must have fresh values. */
function isRelationLoaded(relation: any, forRecalc: boolean): boolean {
  if (!relation) return false;
  return forRecalc && typeof relation.isLoadedForRecalc === "boolean" ? relation.isLoadedForRecalc : relation.isLoaded;
}

/** Returns whether `entity[key].get` filters out soft-deleted children. */
function shouldExcludeSoftDeleted(entity: Entity, key: string): boolean {
  const fieldName = isPolyHint(key) ? splitPolyHintToKeyAndType(key)[0] : key;
  const field = getMetadata(entity).allFields[fieldName];
  return (
    (field?.kind === "o2m" || field?.kind === "m2m") &&
    field.softDeletes !== "include" &&
    getBaseMeta(field.otherMetadata()).timestampFields?.deletedAt !== undefined
  );
}

/** Returns whether every eligible member in `loadedMembers` has `nestedHint` loaded. */
function areMembersLoaded(
  members: readonly Entity[] | ReadonlySet<Entity>,
  nestedHint: LoadHint<any>,
  forPopulate: boolean,
  forRecalc: boolean,
  excludeSoftDeleted: boolean,
): boolean {
  if (Array.isArray(members)) {
    for (let i = 0; i < members.length; i++) {
      const child = members[i];
      if (isDeleted(child) || (excludeSoftDeleted && isSoftDeleted(child))) continue;
      if (forPopulate ? !isLoadedForPopulate(child, nestedHint) : !checkLoaded(child, nestedHint, forRecalc)) {
        return false;
      }
    }
    return true;
  }
  for (const child of members) {
    if (isDeleted(child) || (excludeSoftDeleted && isSoftDeleted(child))) continue;
    if (forPopulate ? !isLoadedForPopulate(child, nestedHint) : !checkLoaded(child, nestedHint, forRecalc)) {
      return false;
    }
  }
  return true;
}
