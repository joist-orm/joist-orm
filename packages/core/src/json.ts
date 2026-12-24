import { type Entity, isEntity } from "src/Entity.ts";
import { type IdOf, getEmInternalApi } from "src/EntityManager.ts";
import { getMetadata } from "src/EntityMetadata.ts";
import type { SubHintEntity } from "src/loading/loadHints.ts";
import { normalizeHint } from "src/normalizeHints.ts";
import type { PluginManager } from "src/PluginManager.ts";
import { convertToLoadHint } from "src/reactivity/reactiveHints.ts";
import { AbstractRelationImpl } from "src/relations/AbstractRelationImpl.ts";
import { AsyncReactiveFieldImpl } from "src/relations/AsyncReactiveField.ts";
import { BasePropertyImpl } from "src/relations/hasProperty.ts";
import {
  type AsyncMethod,
  type Collection,
  type Property,
  type ReactiveGetter,
  type ReactiveReference,
  type ReadOnlyCollection,
  type Reference,
} from "src/relations/index.ts";
import { LazyFieldImpl } from "src/relations/LazyField.ts";
import { ReactiveFieldImpl } from "src/relations/ReactiveField.ts";
import { ReactiveGetterImpl } from "src/relations/ReactiveGetter.ts";
import { UnauthorizedAccessError, visibleMembers } from "src/relations/relationVisibility.ts";
import { isInTrustedContext } from "src/trusted.ts";
import type { OptIdsOf } from "src/typeMap.ts";

/**
 * A JSON hint of a single key, multiple keys, or nested keys and sub-hints.
 *
 * JSON hints are much like load hints/reactive hints:
 *
 * - Similar to load hints, they specify which relations should be loaded from the database
 * - Similar to reactive hints, they include specific fields to output
 * - Unlike either, they can include completely custom keys that are lambdas to generate custom values
 */
export type JsonHint<T extends Entity> =
  | (keyof Jsonable<T> & string)
  | ReadonlyArray<keyof Jsonable<T> & string>
  | NestedJsonHint<T>;

/** For object literal/nested hints, we allow mapping both entity keys 1:1 & custom keys via a lambdas. */
export type NestedJsonHint<T extends Entity> = EntityKeyJsonHint<T> | CustomJsonKeyHint<T>;

/** Lets a hint set each key to a boolean, or to a sub-hint when the key's value is an entity or a list of entities. */
export type EntityKeyJsonHint<T extends Entity> = {
  // `& string` leaves out symbol keys like `Symbol.toStringTag`, because `toJSON` only outputs string keys
  [K in (keyof Jsonable<T> & string) | JsonIdKey<T>]?:
    | (K extends keyof Jsonable<T>
        ? SubHintEntity<Jsonable<T>[K]> extends infer U extends Entity
          ? JsonHint<U>
          : {}
        : {})
    | boolean;
};

export type CustomJsonKeyHint<T> = {
  [key: string]: (entity: T) => any;
};

/**
 * Describes the JSON payload for `Entity.toJSON` to produce.
 *
 * - `["firstName", "lastName"]` will produce a JSON payload with just those fields
 * - `{ author: { books: "title" } }` will produce a JSON payload with the author's books' titles
 *
 * We only accept object literals & arrays to `toJSON` to avoid a `JSON.stringify` oddity.
 */
export type ToJsonHint<T extends Entity> = NestedJsonHint<T> | ReadonlyArray<keyof Jsonable<T> & string>;

/**
 * Requires each custom key in the hint `H` to have a lambda, so that a misspelled key is a compile error.
 *
 * `H extends ToJsonHint<T>` can't do this by itself. When TypeScript infers `H` from an object literal, it doesn't
 * report extra keys. Once the hint has one entity key, TypeScript accepts any other key as well.
 * I.e. it accepts `{ id: true, nmae: true }`.
 *
 * A function that takes a hint should declare it as `hint: H & ValidJsonHint<T, H>`, so TypeScript still infers `H`.
 */
export type ValidJsonHint<T extends Entity, H> =
  // Check strings and arrays too, i.e. `["nmae"]` or `{ books: "ttile" }`. They have a `toString` like entities do, and
  // sharing that one key is enough for TypeScript to accept them as an object of entity keys.
  H extends string
    ? keyof Jsonable<T>
    : H extends ReadonlyArray<any>
      ? ReadonlyArray<keyof Jsonable<T>>
      : {
          [K in keyof H]: K extends keyof Jsonable<T>
            ? // Check nested hints, i.e. the `{ title: true }` in `{ books: { title: true } }`
              SubHintEntity<Jsonable<T>[K]> extends infer U extends Entity
              ? ValidJsonHint<U, H[K]>
              : // This key's value isn't an entity, so there is no sub-hint to check. `unknown` accepts any value.
                unknown
            : K extends JsonIdKey<T>
              ? unknown
              : // Any other key is either a custom key or a typo, so require a lambda.
                // Don't return `unknown` for a lambda. If the hint has no valid keys, `H` falls back to `JsonHint<T>`,
                // which allows a lambda for any key, so `unknown` would then accept `{ nmae: true }`.
                H[K] extends (entity: any) => any
                ? (entity: T) => any
                : // Use the message as the type, because TypeScript prints the type in its error (see `ValidLoadHint`)
                  [`${K & string} is not a valid JSON hint, custom keys need a function`];
        };

/** The keys that output only a relation's ids, i.e. `publisherId` for `publisher` and `bookIds` for `books`. */
type JsonIdKey<T extends Entity> =
  // `OptIdsOf` has the codegen'd singular names, i.e. `childIds` for `children`, but leaves out reactive relations.
  // Joist stores reactive relations in the database, so `toJSON` can output their ids too. Guess those keys from the
  // relation's name, i.e. `rootMentorId` for `rootMentor` and `bestReviewIds` for `bestReviews`.
  //
  // We only strip a trailing `s`, so the guess is wrong for irregular plurals. I.e. for a reactive `children`, we
  // accept `childrenIds`, but `toJSON` only knows `childIds` and throws.
  | (keyof OptIdsOf<T> & string)
  | {
      [K in keyof T & string]: T[K] extends ReactiveReference<any, any, any>
        ? `${K}Id`
        : T[K] extends Collection<any, any>
          ? never // `OptIdsOf` has the codegen'd collections. The others, i.e. `hasManyThrough`, have no id key.
          : T[K] extends ReadOnlyCollection<any, any>
            ? K extends `${infer S}s`
              ? `${S}Ids`
              : `${K}Ids`
            : never;
    }[keyof T & string];

/** The keys in `T` that we can put into a JSON payload. */
export type Jsonable<T extends Entity> = {
  -readonly [K in keyof T as JsonableValue<T[K]> extends never ? never : K]: JsonableValue<T[K]>;
};

// this should probably be `keyof T` as long as they aren't methods/AsyncMethods.
// so primitives, enums, references, collections, async properties, but also random getters.
export type JsonableValue<V> =
  V extends Reference<any, infer U, any>
    ? U
    : V extends Collection<any, infer U>
      ? U
      : V extends AsyncMethod<any, any, any>
        ? never
        : V extends Property<any, infer P>
          ? P
          : V extends ReactiveGetter<any, infer P>
            ? P
            : V;

/**
 * Provides an API to put an entity, or list of entities, into a JSON payload.
 *
 * The `hint` parameter is a JSON hint that describes what to include in the payload,
 *
 * - fields like `id`, `name`, etc.
 * - relations like m2o, o2m, m2m, and o2o
 *   - relations are allowed to provide nested hints, just like nested load hints
 * - custom fields like `fullName: (entity) => entity.firstName + ' ' + entity.lastName`
 */
export async function toJSON<T extends Entity, const H extends JsonHint<T>>(
  entity: T,
  hint: H & ValidJsonHint<T, H>,
): Promise<JsonPayload<T, H>>;

/**
 * Provides an API to put an entity, or list of entities, into a JSON payload.
 *
 * The `hint` parameter is a JSON hint that describes what to include in the payload,
 *
 * - fields like `id`, `name`, etc.
 * - relations like m2o, o2m, m2m, and o2o
 *   - relations are allowed to provide nested hints, just like nested load hints
 * - custom fields like `fullName: (entity) => entity.firstName + ' ' + entity.lastName`
 */
export async function toJSON<T extends Entity, const H extends JsonHint<T>>(
  entities: readonly T[],
  hint: H & ValidJsonHint<T, H>,
): Promise<JsonPayload<T, H>[]>;
// This overload accepts a value that may be either an entity or a list, i.e. `Author | Author[]`. Keep it last, so
// that TypeScript prints the message from `ValidJsonHint` for a misspelled key (see `EntityManager.populate`).
export async function toJSON<T extends Entity, const H extends JsonHint<T>>(
  entityOrList: T | readonly T[],
  hint: H & ValidJsonHint<T, H>,
): Promise<JsonPayload<T, H> | JsonPayload<T, H>[]>;
export async function toJSON<T extends Entity, const H extends JsonHint<T>>(
  entityOrList: T | readonly T[],
  hint: H,
): Promise<JsonPayload<T, H> | JsonPayload<T, H>[]> {
  // If called with a list, and nothing there, just early return
  if (Array.isArray(entityOrList) && entityOrList.length === 0) return [];

  // Otherwise probe to get our first entity
  const entity = Array.isArray(entityOrList) ? entityOrList[0] : entityOrList;
  // Trusted callers (i.e. hooks building an audit snapshot) see everything, like any other read
  const plugins = isInTrustedContext() ? undefined : getEmInternalApi(entity.em).pluginManager;
  // Populate runs trusted, so it is safe to load fields the caller cannot read; copyToPayload only emits fields that pass
  // the access checks. Using one full-hint populate also lets the join preloader fetch the whole tree at once.
  const loadHint = convertToLoadHint(getMetadata(entity), hint as any, true);
  await entity.em.populate(entityOrList, loadHint);
  const normHint = normalizeHint(hint as any);

  if (Array.isArray(entityOrList)) {
    const list = [] as any;
    // Omit hidden roots, like collections omit hidden members
    await Promise.all(
      visibleMembers(entity, entityOrList).map((entity) => {
        const json = {};
        list.push(json);
        return copyToPayload(plugins, json, entity, normHint);
      }),
    );
    return list;
  } else {
    if (plugins && !plugins.canViewEntity(entity)) return undefined as any;
    const json = {};
    await copyToPayload(plugins, json, entity, normHint);
    return json as any;
  }
}

/**
 * Statically types the return value of `toJSON` based on the given `hint`.
 */
export type JsonPayload<T, H> = {
  [HK in keyof NormalizeHint<H> & string]: HK extends keyof T
    ? JsonPayloadKey<T, H, HK, HK>
    : HK extends `${infer TK extends string & keyof T}Id`
      ? JsonPayloadKey<T, H, TK, HK>
      : HK extends `${infer SK extends string}Ids` // bookIds -> books
        ? // Very naive singularization to see if the guessed bookIds -> books actually exists on T to map 1:1
          `${SK}s` extends keyof T
          ? JsonPayloadKey<T, H, `${SK}s`, HK>
          : JsonPayloadCustom<NormalizeHint<H>[HK]>
        : JsonPayloadCustom<NormalizeHint<H>[HK]>;
};

type JsonPayloadKey<T, H, TK extends keyof T, HK extends keyof NormalizeHint<H>> =
  T[TK] extends Reference<any, infer U, any>
    ? JsonPayloadReference<U, NormalizeHint<H>[HK]>
    : T[TK] extends Collection<any, infer U>
      ? JsonPayloadCollection<U, NormalizeHint<H>[HK]>
      : T[TK] extends Property<any, infer U>
        ? JsonPayloadProperty<U, NormalizeHint<H>[HK]>
        : T[TK] extends ReactiveGetter<any, infer V>
          ? V
          : TK extends "id"
            ? T[TK] | null
            : T[TK];

// If the hint is true or empty, output the id, or null if no id has been assigned.
type JsonPayloadReference<U, H> = H extends true
  ? string | null
  : IsEmpty<H> extends true
    ? string | null
    : JsonPayload<U, H>;

type JsonPayloadCollection<U extends Entity, H> =
  // If this is `books: true`, use the id
  H extends true
    ? (IdOf<U> | null)[]
    : // If this is `{}`, use the id
      IsEmpty<H> extends true
      ? (IdOf<U> | null)[]
      : // Otherwise it's a nested hint
        JsonPayload<U, H>[];

type JsonPayloadProperty<P, H> =
  // If an async property returns an entity, treat it like a reference
  P extends Entity | undefined
    ? JsonPayloadReference<P, H>
    : // If an async property returns an entity[], treat it like a collection
      P extends (infer U extends Entity)[] | undefined
      ? JsonPayloadCollection<U, H>
      : // Otherwise leave it as-is
        P;

type JsonPayloadCustom<H> = H extends (...args: any) => infer V ? UnwrapPromise<V> : H;

type UnwrapPromise<T> = T extends Promise<infer U> ? U : T;

/**
 * Recursively copies the fields of `hint` from `entity` into the `payload`.
 *
 * Untrusted reads go through relations that apply `beforeGetField` and `canViewEntity`, so collections omit hidden
 * members and references to hidden targets throw `UnauthorizedAccessError`. `plugins` is `undefined` for trusted
 * callers, which skips the checks made here.
 */
async function copyToPayload(
  plugins: PluginManager | undefined,
  payload: Record<string, {}>,
  entity: any,
  hint: object,
): Promise<void> {
  // Look at each key in the hint and determine
  for (const [payloadKey, nestedHint] of Object.entries(hint)) {
    const nextHint = normalizeHint(nestedHint);
    // Watch for `companyId`
    let entityKey = payloadKey;
    if (!(entityKey in entity)) {
      const field = Object.values(getMetadata(entity).allFields).find((f) => f.fieldIdName === payloadKey);
      if (field) {
        entityKey = field.fieldName;
      }
    }
    // Skip fields the caller cannot read, instead of failing the whole payload
    if (plugins && !plugins.canReadField(entity, entityKey)) continue;
    // Look for custom props
    if (!(entityKey in entity)) {
      if (typeof nestedHint !== "function") {
        throw new Error(`Entity does not have a property ${payloadKey}`);
      }
      payload[payloadKey] = await nestedHint(entity);
    } else {
      // Match the safe no-hint default: a new entity has no id until it is flushed.
      const value = entityKey === "id" ? (entity.idMaybe ?? null) : entity[entityKey];
      if (isPrimitive(value) || value instanceof Date) {
        payload[payloadKey] = value;
      } else if (value instanceof LazyFieldImpl) {
        // Persisted arrays and objects are column data, not a graph to traverse.
        payload[payloadKey] = value.get;
      } else if (
        value instanceof AbstractRelationImpl ||
        value instanceof ReactiveFieldImpl ||
        value instanceof ReactiveGetterImpl ||
        value instanceof AsyncReactiveFieldImpl ||
        value instanceof BasePropertyImpl
      ) {
        let target;
        try {
          target = value.get;
        } catch (error) {
          // Omit a hidden reference or property target.
          // Rethrow `beforeGetField` errors and errors from derived getters.
          if (!(error instanceof UnauthorizedAccessError && error.entity === entity && error.field === entityKey)) {
            throw error;
          }
        }
        // Relations and properties already check `canViewEntity` in `.get`, while reactive getters do not.
        if (plugins && value instanceof ReactiveGetterImpl) target = visibleTarget(plugins, target);
        await copyToPayloadValue(plugins, payload, payloadKey, target, nextHint);
      } else {
        // The column's serde owns its domain value (e.g. Temporal.PlainDate, JSONB, or an enum array)
        const kind = getMetadata(entity).allFields[entityKey]?.kind;
        if (kind !== "primitive" && kind !== "enum") throw new Error(`Unable to encode value ${value} to JSON`);
        payload[payloadKey] = value;
      }
    }
  }
}

function copyToPayloadValue(
  plugins: PluginManager | undefined,
  payload: any,
  key: any,
  value: any,
  nextHint: any,
): Promise<unknown> | undefined {
  if (value === undefined || value === null || isPrimitive(value)) {
    payload[key] = value;
  } else if (isEntity(value)) {
    if (nextHint && Object.keys(nextHint).length > 0) {
      payload[key] = {};
      return copyToPayload(plugins, payload[key], value, nextHint);
    } else {
      payload[key] = value.idMaybe ?? null;
    }
  } else if (Array.isArray(value)) {
    const list = [] as any[];
    payload[key] = list;
    if (nextHint && Object.keys(nextHint).length > 0) {
      return Promise.all(
        value.map(async (item, i) => {
          if (isEntity(item)) {
            list[i] = {};
            return copyToPayload(plugins, list[i], item, nextHint);
          } else {
            // This is probably undefined
            list[i] = item;
          }
        }),
      );
    } else {
      // Entities become IDs, other members (i.e. enum collection codes) pass through
      for (const item of value) list.push(isEntity(item) ? (item.idMaybe ?? null) : item);
    }
  } else {
    payload[key] = value;
  }
}

/** Drops hidden entities from a reactive getter's return value, turning a single hidden entity into `undefined`. */
function visibleTarget(plugins: PluginManager, target: unknown): unknown {
  if (isEntity(target)) return plugins.canViewEntity(target) ? target : undefined;
  if (Array.isArray(target)) return target.filter((item) => !isEntity(item) || plugins.canViewEntity(item));
  return target;
}

function isPrimitive(value: any): boolean {
  return value === null || typeof value !== "object";
}

// A copy/paste of NormalizeHint w/o the `DropSuffix` stuff
type NormalizeHint<H> = H extends string
  ? Record<H, {}>
  : H extends ReadonlyArray<any>
    ? Record<H[number], {}>
    : { [K in keyof H]: H[K] };

type IsEmpty<T> = keyof T extends never ? true : false;
