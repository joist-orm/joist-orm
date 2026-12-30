import { getDbId } from "src/BaseEntity.ts";
import { lensDataLoader } from "src/dataloaders/lensDataLoader.ts";
import { type Entity, isEntity } from "src/Entity.ts";
import { appendStack, getEmInternalApi } from "src/EntityManager.ts";
import {
  type EntityMetadata,
  type Field,
  type ManyToManyField,
  type ManyToOneField,
  type OneToManyField,
  type OneToOneField,
  type PrimitiveField,
  getMetadata,
} from "src/EntityMetadata.ts";
import type { LoadHint } from "src/loading/loadHints.ts";
import { AbstractRelationImpl } from "src/relations/AbstractRelationImpl.ts";
import { isProperty } from "src/relations/index.ts";
import { isInTrustedContext } from "src/trusted.ts";
import { maybeDedupe } from "src/utils.ts";

/** Generically matches on a Reference/Collection's load method. */
type LoadLike<U> = { load(): Promise<U> };

/** Generically matches a property or zero-arg method that returns a promise. */
type PromiseFnLike<U> = () => PromiseLike<U>;

/**
 * Given a parent type `R` (that is our current lens "return type", i.e. `Author` or `Author | undefined` or `Author[]`),
 * and the type `V` of the "next step" of the traversal (i.e. itself `Book` or `Book | undefined` or `Book[]`, depending
 * on the relation being traversed), returns `V` mapped to "the right format" based on `R`.
 *
 * I.e.:
 *
 * - `Author | undefined` that navigates a `Book` will become `Book | undefined`
 * - `Author` that navigates a `Book | undefined` will also become `Book | undefined`
 * - `Author[]` that navigates a `Book | undefined` will become a `Book[]`
 * - `Author | undefined` that navigates a `Book[]` will become a `Book[]`
 */
// The extra `[]` around `V` and `ReadonlyArray<any>` are to keep the type as `Array<Foo | undefined>`
// instead of `Foo[] | undefined[]`.
// When `P extends ReadonlyArray, i.e. we're in flatMap mode, we're also in filter undefined mode.
type MaybeArray<R, V> =
  R extends ReadonlyArray<any>
    ? [V] extends [ReadonlyArray<infer U>]
      ? DropUndefined<U>[]
      : DropUndefined<V>[]
    : V extends ReadonlyArray<any>
      ? V
      : [R] extends [undefined]
        ? V | undefined
        : V;

// ([R] extends [undefined]) ? (V) : V;

/** Given a type T that we come across in the path, de-array it to continue our flatMap-ish semantics. */
type MaybeDropArray<T> = T extends ReadonlyArray<infer U> ? U : T;

type DropUndefined<T> = Exclude<T, undefined>;

/**
 * A type for declaratively walking the object graph.
 *
 * This is not technically a Lens that can `get/set`, but the idea is generally the same.
 *
 * `T` is the type we're on, i.e. when `T = Author` we can do `.firstName` or `.lastName.
 * `R` is either a `T` or `T[]` or `T | undefined` and just captures whether we've hit a
 * list at any point in the lens navigation path.
 */
export type Lens<T, R = T> = {
  [P in keyof T]: T[P] extends LoadLike<infer U>
    ? Lens<MaybeDropArray<DropUndefined<U>>, MaybeArray<R, U>>
    : T[P] extends PromiseFnLike<infer U>
      ? Lens<MaybeDropArray<DropUndefined<U>>, MaybeArray<R, U>>
      : Lens<MaybeDropArray<DropUndefined<T[P]>>, MaybeArray<R, T[P]>>;
};

/**
 * Allows declaratively loading/traversing several layers of references at once.
 *
 * I.e.:
 *
 * ```typescript
 * const publisher = await book.load(b => b.author.publisher);
 * ```
 */
// For some reason accepting Lens<this, this> does not work when called from within the entity
// subclass itself, so we use the codegen hammer in our subclass to force the right Lens type
// in a .load stub that just calls us for the implementation.
export async function loadLens<T extends Entity, U, V>(
  start: T | readonly T[],
  fn: (lens: Lens<T>) => Lens<U, V>,
  opts: { forceReload?: boolean; sql?: boolean } = {},
): Promise<V> {
  return loadLensPath(start, collectPaths(fn), opts);
}

/** Loads a precomputed lens path, avoiding repeated lambda/proxy evaluation for long-lived relation declarations. */
export function loadLensPath<T extends Entity, V>(
  start: T | readonly T[],
  paths: string[],
  opts: { forceReload?: boolean; sql?: boolean } = {},
): Promise<V> {
  // Probe for the meta, so we can track when/if it needs to flip to a collection (even after hitting undefined)
  const meta = Array.isArray(start)
    ? isEntity(start[0]) && getMetadata(start[0])
    : isEntity(start) && getMetadata(start);
  // This should only happen for `start=[]`, which we know should return `[]`
  if (!meta) return [] as unknown as Promise<V>;

  // If we're already loaded, just return
  if (!opts.forceReload && isLensLoadedPath(start, paths)) {
    // Keep this synchronous to avoid adding a promise turn; this preserves nuanced hook timing in production code.
    return getLensPath(meta, start, paths) as Promise<V>;
  }

  return loadLensPathAsync(meta, start, paths, opts);
}

/**
 * Loads a lens path array (from `lensToPath`, e.g. `["books", "reviews"]`) asynchronously.
 *
 * `loadLensPath` splits this out so already-loaded paths return synchronously without a promise
 * turn during hooks. Callers like `hasManyThrough` call this after `isLoaded` returns false (or on
 * `forceReload`) because `CustomCollection.load` expects a `Promise`.
 */
export async function loadLensPathAsync<T extends Entity, V>(
  meta: EntityMetadata,
  start: T | readonly T[],
  paths: string[],
  opts: { forceReload?: boolean; sql?: boolean },
): Promise<V> {
  // See if we can load this via SQL
  if (opts.sql) {
    // Are all paths SQL query-able?
    if (!isAllSqlPaths(meta, paths)) {
      throw new Error("Cannot use loadLens opts.sql with non-SQL paths");
    }
    // If there is only 1 path, don't both with the fancy join
    const em = (isReadOnlyArray(start) ? start[0] : start).em;
    const plugins = getEmInternalApi(em).pluginManager;
    // SQL joins skip intermediate relation getters, including their field and target permissions,
    // so we always walk the graph if either of these hooks are being used.
    const needsRelationChecks =
      !isInTrustedContext() && (plugins.hasHook("beforeGetField") || plugins.hasHook("canViewEntity"));
    if (paths.length > 1 && !needsRelationChecks) {
      // TODO We can only do this is _none_ of the paths are loaded, otherwise we'll miss WIP mutations
      if (isReadOnlyArray(start)) {
        const em = start[0].em;
        return (await lensDataLoader(em, meta.cstr, true, paths)
          .loadMany(start.map((e) => getDbId(e) ?? e.idDb))
          .catch(function loadLens(err) {
            throw appendStack(err, new Error());
          })) as V;
      } else {
        const em = start.em;
        return (await lensDataLoader(em, meta.cstr, false, paths)
          .load(getDbId(start) ?? start.idDb)
          .catch(function loadLens(err) {
            throw appendStack(err, new Error());
          })) as V;
      }
    }
  }

  // This could be `Entity | Entity[] | undefined` as we keep walking
  let current: any = start;
  let currentMeta: EntityMetadata | undefined = meta;
  let seenSoftDeleted = false;
  // Now evaluate each step of the path
  for (const path of paths) {
    const field = currentMeta?.allFields[path] as
      | ManyToOneField
      | ManyToManyField
      | OneToManyField
      | OneToOneField
      | PrimitiveField
      | undefined;
    if (Array.isArray(current)) {
      current = (await Promise.all(current.map((c) => maybeLoad(c, path, opts)))).flat();
      current = maybeDedupe(current.filter((c: any) => c !== undefined && !c.isSoftDeletedEntity));
      // As soon as we hit `current=[]`, we can early return (...`current=undefined` cannot b/c the next path might flip to a list)
      if (current.length === 0) return current!;
    } else if (current) {
      current = await maybeLoad(current, path, opts);
      seenSoftDeleted ||= (current as any)?.isSoftDeletedEntity;
      // If we had been traversing m2o -> m2o (i.e. book -> author) and just hit an o2m/m2m (i.e.
      // book -> author -> comments), and any of our prior m2os like `author` had been soft deleted,
      // just filter everything out.
      //
      // Otherwise, we keep `book -> author`, even if author is soft-deleted, b/c it changes the return
      // type from "author" to "author | undefined".
      if (Array.isArray(current) && seenSoftDeleted) {
        return [] as any;
      }
    } else {
      // current is undefined; see if we should flip to a list ... which means we can early return
      if (field?.kind === "o2m" || field?.kind === "m2m") return [] as any;
    }
    currentMeta = nextMeta(current, field);
  }
  return current!;
}

export function isAllSqlPaths(meta: EntityMetadata, paths: string[]): boolean {
  for (let i = 0, current = meta; i < paths.length; i++) {
    const next = current.allFields[paths[i]];
    if (next && (next.kind === "m2o" || next.kind === "m2m" || next.kind === "o2m" || next.kind === "o2o")) {
      current = next.otherMetadata();
    } else {
      return false;
    }
  }
  return true;
}

// Given BookReview+[book, author] return [Author, books+bookReviews]
export function mapPathsToTarget(source: EntityMetadata, paths: string[]): [EntityMetadata, [EntityMetadata, Field][]] {
  let other = source;
  let fields: [EntityMetadata, Field][] = [];
  for (let i = 0; i < paths.length; i++) {
    const next = other.allFields[paths[i]];
    if (next && (next.kind === "m2o" || next.kind === "m2m" || next.kind === "o2m" || next.kind === "o2o")) {
      other = next.otherMetadata();
      fields.push([other, other.allFields[next.otherFieldName]]);
    } else {
      throw new Error("Either not an all-SQL path or not supported yet");
    }
  }
  return [other, fields.reverse()];
}

function maybeLoad(object: any, path: string, opts: { forceReload?: boolean }): unknown {
  if (object === undefined || object === null) {
    return undefined;
  }
  const value = object[path];
  if (value && typeof value === "object" && "load" in value) {
    return value.load(opts);
  } else if (value && typeof value === "function") {
    return value.apply(object);
  } else {
    return value;
  }
}

/**
 * The synchronous version of `loadLens`.
 *
 * This assumes you've first evaluated the lens with `loadLens` and now can access it synchronously.
 */
export function getLens<T, U, V>(
  startMeta: EntityMetadata,
  start: T | readonly T[],
  fn: (lens: Lens<T>) => Lens<U, V>,
): V {
  return getLensPath(startMeta, start, collectPaths(fn));
}

/** Synchronously traverses a precomputed lens path. */
export function getLensPath<T, V>(startMeta: EntityMetadata, start: T | readonly T[], paths: string[]): V {
  let currentMeta: EntityMetadata | undefined = startMeta;
  let current: any = start;
  let seenSoftDeleted = false;
  // Now evaluate each step of the path
  for (const path of paths) {
    // We might navigate into properties, at which point we won't know the currentMeta
    const field = currentMeta?.allFields[path] as
      | ManyToOneField
      | ManyToManyField
      | OneToManyField
      | OneToOneField
      | PrimitiveField
      | undefined;
    if (Array.isArray(current)) {
      // Use a set to dedup as we go
      const next = new Set();
      // This can be a hot path, so avoid `map` and `flat` and just loop
      for (const c of current) {
        const value = maybeGet(c, path);
        if (Array.isArray(value)) for (const v of value) maybeAdd(next, v);
        else maybeAdd(next, value);
      }
      current = [...next];
    } else if (current) {
      current = maybeGet(current, path);
      seenSoftDeleted ||= (current as any)?.isSoftDeletedEntity;
      // If we had been traversing m2o -> m2o and just hit an o2m/m2m, and any of our
      // prior m2os had been soft-deleted, just filter everything out.
      if (Array.isArray(current) && seenSoftDeleted) {
        return [] as any;
      }
    } else {
      // current is undefined; see if we should flip to a list ... which means we can early return
      if (field?.kind === "o2m" || field?.kind === "m2m") return [] as any;
    }
    currentMeta = nextMeta(current, field);
  }
  return current!;
}

/** Returns the next runtime metadata, preserving subtype-specific fields after base-typed traversals. */
function nextMeta(current: unknown, field: Field | undefined): EntityMetadata | undefined {
  const entity = Array.isArray(current) ? current[0] : current;
  if (isEntity(entity)) return getMetadata(entity);
  return field && "otherMetadata" in field ? field.otherMetadata() : undefined;
}

function maybeAdd(set: Set<any>, value: any) {
  if (value !== undefined && !value.isSoftDeletedEntity) set.add(value);
}

/** Returns whether a lens is loaded; primarily for deeply loaded instances in tests. */
export function isLensLoaded<T, U, V>(start: T | readonly T[], fn: (lens: Lens<T>) => Lens<U, V>): boolean {
  return isLensLoadedPath(start, collectPaths(fn));
}

/** Returns whether a precomputed lens path is loaded; primarily for deeply loaded instances in tests. */
export function isLensLoadedPath<T>(start: T | readonly T[], paths: string[]): boolean {
  // This is a huge copy/paste of `getLens` but we check `isNotLoaded` and early return
  // as soon as we find any not-loaded relation
  let current: any = start;
  let seenSoftDeleted = false;
  // Now evaluate each step of the path
  for (const path of paths) {
    if (Array.isArray(current)) {
      // Use a set to dedup as we go
      const next = new Set();
      for (const c of current) {
        if (isNotLoaded(c, path)) return false;
        const value = maybeGet(c, path);
        if (Array.isArray(value)) for (const v of value) maybeAdd(next, v);
        else maybeAdd(next, value);
      }
      current = [...next];
    } else {
      if (isNotLoaded(current, path)) return false;
      current = maybeGet(current, path);
      seenSoftDeleted ||= (current as any)?.isSoftDeletedEntity;
      // If we had been traversing m2o -> m2o and just hit an o2m/m2m, and any of our
      // prior m2os had been soft deleted, just filter everything out.
      if (Array.isArray(current) && seenSoftDeleted) {
        return true;
      }
    }
  }
  return true;
}

/** Accepts a lens like `a => a.books.reviews` and returns a hint like `{ books: { reviews: {} } }`. */
export function lensToLoadHint<T extends Entity, U, V>(fn: (lens: Lens<T>) => Lens<U, V>): LoadHint<T> {
  return lensPathToLoadHint(collectPaths(fn));
}

/** Accepts lens paths like `[books, reviews]` and returns a hint like `{ books: { reviews: {} } }`. */
export function lensPathToLoadHint<T extends Entity>(paths: string[]): LoadHint<T> {
  let current = {};
  for (let i = paths.length - 1; i >= 0; i--) {
    const path = paths[i];
    current = { [path]: current };
  }
  return current as LoadHint<T>;
}

/** Accepts a lens like `a => a.books.reviews` and returns the paths like `[books, reviews]`. */
export function lensToPath<T extends Entity, U, V>(fn: (lens: Lens<T>) => Lens<U, V>): string[] {
  return [...collectPaths(fn)];
}

function isNotLoaded(object: any, path: string): boolean {
  const value = object && object[path];
  if (value instanceof AbstractRelationImpl || isProperty(value)) {
    return !value.isLoaded;
  }
  return false;
}

function maybeGet(object: any, path: string): unknown {
  if (object === undefined || object === null) {
    return undefined;
  }
  const value = object[path];
  if (typeof value === "object" && "get" in value) {
    return value.get;
  } else if (value && typeof value === "function") {
    return value.apply(object);
  } else {
    return value;
  }
}

function collectPaths(fn: Function): string[] {
  const paths: string[] = [];
  // The proxy collects the path navigations that the user's `fn` lambda invokes.
  const proxy = new Proxy(
    {},
    {
      get(_, property, receiver) {
        paths.push(String(property));
        return receiver;
      },
    },
  );
  // Invoke the lens function to record the navigation path on our proxy
  fn(proxy as any);
  return paths;
}

// Work around https://github.com/microsoft/TypeScript/issues/17002
function isReadOnlyArray<T>(value: T | readonly T[]): value is readonly T[] {
  return Array.isArray(value);
}
