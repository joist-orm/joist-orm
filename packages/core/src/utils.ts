import { type Entity } from "src/Entity.ts";
import { isDefined } from "src/EntityManager.ts";
import type { New } from "src/loading/loadHints.ts";
import { isReactiveField, isReference } from "src/relations/index.ts";
import { isDbIdReference } from "src/relations/Reference.ts";

export type MaybePromise<T> = T | Promise<T>;

/** Shared empty frozen array for read-only views and empty preload results. Never mutate it. */
export const EMPTY_FROZEN: readonly never[] = Object.freeze([]);

/**
 * Given a `MaybePromise` of T, invoke `callback` against `T` either immediately or via `then`.
 *
 * This is the same as:
 *
 * ```
 * const r = await maybePromise;
 * return callback(r;;
 * ```
 *
 * But saves an `await` if `maybePromise` is not actually a promise.
 */
export function maybePromiseThen<T, U>(promiseOrObj: MaybePromise<T>, callback: (obj: T) => U): MaybePromise<U> {
  return promiseOrObj instanceof Promise ? promiseOrObj.then(callback) : callback(promiseOrObj);
}

/** Returns whether `value` is a `Promise` or thenable that the caller can await. */
export function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    "then" in value &&
    typeof value.then === "function"
  );
}

export function failIfAnyRejected<T>(results: PromiseSettledResult<T>[]): T[] {
  const rejects = results.filter((r) => r.status === "rejected");
  // For now just throw the 1st rejection; this should be pretty rare
  if (rejects.length > 0 && rejects[0].status === "rejected") {
    throw rejects[0].reason;
  }
  return results.map((r) => (r as PromiseFulfilledResult<T>).value);
}

export function getOrSet<T extends Record<keyof unknown, unknown>>(
  record: T,
  key: keyof T,
  defaultValue: T[keyof T] | (() => T[keyof T]),
): T[keyof T] {
  if (record[key] === undefined) {
    record[key] = defaultValue instanceof Function ? defaultValue() : defaultValue;
  }
  return record[key];
}

/** Defines a getter that replaces itself with its computed value on first access. */
export function defineLazyGetter<T extends object, K extends keyof T>(obj: T, key: K, build: () => T[K]): void {
  Object.defineProperty(obj, key, {
    configurable: true,
    get: function getLazyProperty() {
      const value = build();
      Object.defineProperty(obj, key, { configurable: true, value });
      return value;
    },
  });
}

/**
 * A utility to ensure a Promise-returning method actually returns a promise and doesn't
 * early exit. Using `async function` guarantees these semantics, but sometimes we avoid
 * `async` as a likely-premature optimization to avoid the overhead.
 */
export function tryResolve<T>(fn: () => T): Promise<T> {
  try {
    return Promise.resolve(fn());
  } catch (e) {
    return Promise.reject(e);
  }
}

/** Returns whether `obj` has at least one key, without allocating a keys array. */
export function hasAnyKey(obj: Record<any, any> | undefined): boolean {
  for (const _ in obj) return true;
  return false;
}

export function fail(message?: string): never {
  throw new Error(message || "Failed");
}

export function remove<T>(array: T[], t: T): void {
  const index = array.indexOf(t);
  if (index > -1) {
    array.splice(index, 1);
  }
}

export function maybeRemove<T>(array: T[] | undefined, t: T): void {
  if (array) remove(array, t);
}

export function maybeAdd<T>(array: T[], t: T): void {
  if (!array.includes(t)) {
    array.push(t);
  }
}

/** Returns `items` as-is when already unique (or length <= 1), or a deduplicated copy otherwise. */
export function maybeDedupe<T>(items: T[]): T[];
export function maybeDedupe<T>(items: readonly T[]): readonly T[];
export function maybeDedupe<T>(items: readonly T[]): readonly T[] {
  if (items.length <= 1) return items;
  const unique = new Set(items);
  return unique.size === items.length ? items : [...unique];
}

export function clear<T>(array: T[]): void {
  array.splice(0, array.length);
}

/** Returns 0 inclusive to n exclusive. */
export function zeroTo(n: number): number[] {
  return [...Array(n).keys()];
}

export function groupBy<T, Y = T, K = string>(list: readonly T[], fn: (x: T) => K, valueFn?: (x: T) => Y): Map<K, Y[]> {
  const result = new Map<K, Y[]>();
  list.forEach((o) => {
    const group = fn(o);
    if (!result.has(group)) {
      result.set(group, []);
    }
    result.get(group)!.push(valueFn === undefined ? (o as any as Y) : valueFn(o));
  });
  return result;
}

/**
 * Groups `items` by `getKey`, skipping `undefined` keys, and allocates each group's array at its exact length.
 *
 * Use this when callers retain or freeze the grouped arrays, because `.push()` over-allocates in V8 (1 -> 19 slots).
 */
export function groupByExact<T, K>(items: readonly T[], getKey: (item: T) => K | undefined): Map<K, T[]> {
  const len = items.length;
  const groups = new Map<K, number | T[]>();
  if (len === 0) return groups as Map<K, T[]>;
  // Store each key's head index in `groups` and link item indexes through `next` (`-1` ends a list) with
  // running `counts`. Walking backward prepends each index so the second loop reads items in input order.
  // I.e. for `[b0(a1), b1(a2), b2(a1)]`: `a1` gets `groups(a1) = 0`, `next[0] = 2`, `next[2] = -1`, `counts[0] = 2`.
  const next = new Int32Array(len);
  const counts = new Int32Array(len);
  // Hold the active run's `(lastKey, lastHead)` in locals so clustered rows skip `Map.get`/`Map.set` until the key changes.
  let lastKey: K | undefined;
  let lastHead = -1;
  for (let i = len - 1; i >= 0; i--) {
    const key = getKey(items[i]);
    if (key === undefined) continue;
    if (lastHead !== -1 && key === lastKey) {
      next[i] = lastHead;
      counts[i] = counts[lastHead] + 1;
      lastHead = i;
      continue;
    }
    if (lastHead !== -1) groups.set(lastKey!, lastHead);
    const prev = groups.get(key) as number | undefined;
    if (prev === undefined) {
      next[i] = -1;
      counts[i] = 1;
    } else {
      next[i] = prev;
      counts[i] = counts[prev] + 1;
    }
    lastKey = key;
    lastHead = i;
  }
  if (lastHead !== -1) groups.set(lastKey!, lastHead);
  // Replace each key's head index in `groups` with its exact-sized `T[]` so we don't allocate a second `Map`.
  groups.forEach((head, key, map) => {
    const headIdx = head as number;
    const count = counts[headIdx];
    if (count === 1) {
      map.set(key, [items[headIdx]]);
    } else if (count === 2) {
      map.set(key, [items[headIdx], items[next[headIdx]]]);
    } else {
      const list = new Array<T>(count);
      let idx = headIdx;
      for (let k = 0; k < count; k++) {
        list[k] = items[idx];
        idx = next[idx];
      }
      map.set(key, list);
    }
  });
  return groups as Map<K, T[]>;
}

export function indexBy<T, Y = T, K = string>(list: T[], fn: (x: T) => K, valueFn?: (x: T) => Y): Map<K, Y> {
  const result = new Map<K, Y>();
  list.forEach((o) => {
    const group = fn(o);
    result.set(group, valueFn === undefined ? (o as any as Y) : valueFn(o));
  });
  return result;
}

export function batched<T>(list: Array<T>, n: number): T[][] {
  const result = [] as T[][];
  for (let i = 0; i < list.length; i += n) {
    result.push(list.slice(i, i + n));
  }
  return result;
}

export function partition<T>(array: ReadonlyArray<T>, f: (el: T) => boolean): [T[], T[]] {
  const trueElements: T[] = [];
  const falseElements: T[] = [];
  array.forEach((el) => {
    if (f(el)) {
      trueElements.push(el);
    } else {
      falseElements.push(el);
    }
  });
  return [trueElements, falseElements];
}

// Utility function to wrap an object or value in an array, unless it's already an array
export function toArray<T>(maybeArray: T | T[] | undefined | null): T[] {
  return Array.isArray(maybeArray) ? maybeArray : maybeArray === undefined || maybeArray === null ? [] : [maybeArray];
}

// Utility type to strip off null and defined and infer only T.
export type NullOrDefinedOr<T> = T | null | undefined;

export function assertNever(x: never): never {
  throw new Error("Unexpected object: " + x);
}

export function abbreviation(tableName: string): string {
  return tableName
    .split("_")
    .map((w) => w[0])
    .join("");
}

/**
 * Utility method for casting `entity` to a `New` entity.
 *
 * Note that we don't actually do any runtime checks; a very simple one would be if the id is undefined,
 * but we want this method to be used in tests that are post-`flush` but still "know" the entity is
 * effectively new / fully loaded.
 *
 * Granted, we could do a runtime check that all relations are loaded.
 */
export function asNew<T extends Entity>(entity: T): New<T> {
  return entity as New<T>;
}

export function compareValues(av: any, bv: any, direction: "ASC" | "DESC"): number {
  const d = direction === "ASC" ? 1 : -1;
  if (isReactiveField(av)) {
    av = !av.isSet ? -1 : av.get;
  }
  if (isReactiveField(bv)) {
    bv = !bv.isSet ? -1 : bv.get;
  }
  if (isReference(av) && isReference(bv)) {
    const aIsNew = av.isLoaded && (av as any).get?.isNewEntity;
    const bIsNew = bv.isLoaded && (bv as any).get?.isNewEntity;
    const bothSame = (aIsNew && bIsNew) || (!aIsNew && !bIsNew);
    if (!bothSame) {
      if (aIsNew) return 1 * d; // New entities are always "greater than" loaded entities
      if (bIsNew) return -1 * d; // Loaded entities are always "less than" new entities
    }
    if (isDbIdReference(av) && isDbIdReference(bv)) {
      const aId = av.idDbMaybe;
      const bId = bv.idDbMaybe;
      // Among new entities, sort ones without a preassigned DbId after ones that already have one.
      if (aIsNew && bIsNew && (aId === undefined) !== (bId === undefined)) {
        return (aId === undefined ? 1 : -1) * d;
      }
      av = aId ?? (av.isLoaded && (av as any).get?.$clientId) ?? undefined;
      bv = bId ?? (bv.isLoaded && (bv as any).get?.$clientId) ?? undefined;
    } else {
      av = av.idTaggedMaybe ?? (av.isLoaded && (av as any).get?.$clientId) ?? undefined;
      bv = bv.idTaggedMaybe ?? (bv.isLoaded && (bv as any).get?.$clientId) ?? undefined;
    }
  }
  if (!isDefined(av) || !isDefined(bv)) {
    return !av && !bv ? 0 : (!av ? 1 : -1) * d;
  } else if (typeof av === "number" && typeof bv === "number") {
    return (av - bv) * d;
  } else if (typeof av === "string" && typeof bv === "string") {
    return av.localeCompare(bv) * d;
  } else if (av instanceof Date && bv instanceof Date) {
    return ((av as Date).getTime() - (bv as Date).getTime()) * d;
  } else {
    throw new Error(`Unsupported sortBy values ${av}, ${bv}`);
  }
}

/** A ~naive deep merge that requires already-normalized hints and will mutate `source`. */
// https://gist.github.com/ahtcx/0cd94e62691f539160b32ecda18af3d6
export function mergeNormalizedHints(target: any, source: any): void {
  for (const key of Object.keys(source)) {
    // We assume both target & source are already normalized, i.e. we won't have
    // source="books" and target={books: "title"}. They will both be {books: ...}.
    if (target[key]) {
      mergeNormalizedHints(source[key], target[key]);
    }
  }
  Object.assign(target, source);
}

const newLine = /\n/g;
const doubleSpace = /  +/g;

export function cleanStringValue(value: unknown): string | undefined {
  // If this is not a string, coerce it -- or maybe fail?
  let s = typeof value !== "string" && value !== undefined && value !== null ? String(value) : value;
  // We always trim to remove leading/trailing spaces
  s = typeof s === "string" ? s.trim() : s;
  // And if it's empty string, we swap to undefined (null in the db)
  return s === "" || s === null ? undefined : s;
}

/** Strips new lines/indentation from our `UPDATE` string; doesn't do any actual SQL param escaping/etc. */
export function cleanSql(sql: string): string {
  return sql.trim().replace(newLine, "").replace(doubleSpace, " ");
}
