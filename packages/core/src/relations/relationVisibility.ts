import { type Entity, isEntity } from "src/Entity.ts";
import { getEmInternalApi } from "src/EntityManager.ts";
import { getMetadata } from "src/EntityMetadata.ts";
import { type PluginManager, hasBeforeGetField, hasCanViewEntity } from "src/PluginManager.ts";
import { isInTrustedContext } from "src/trusted.ts";

/** Selects the plugin implementation when the materialized relation is constructed. */
export function hasReactiveReadHook(entity: Entity): boolean {
  if (!entity.em) return false;
  const plugins = getEmInternalApi(entity.em).pluginManager;
  return plugins.hasHook("beforeGetField") || plugins.hasHook("canViewEntity");
}

/** Projects a plugin-aware collection without changing its canonical membership. */
export function filterVisible<U extends Entity>(entity: Entity, field: string, values: readonly U[]): U[] {
  return visibleMembers(entity, values, field);
}

/**
 * Returns all members for trusted reads and only caller-visible members for untrusted reads, without caching.
 *
 * Pass `field` to check access to the collection itself. JSON roots omit it because they have no field.
 * Collection getters use `VisibleMembersCache` instead, which repeats these checks but caches the filtered array.
 */
export function visibleMembers<U extends Entity>(entity: Entity, values: readonly U[], field?: string): U[] {
  if (isInTrustedContext()) return values as U[];
  const plugins = getEmInternalApi(entity.em).pluginManager;
  if (field !== undefined) plugins.beforeGetField(entity, field);
  if (!(plugins.fieldReadHooks & hasCanViewEntity)) return values as U[];
  return filterMembers(plugins, values);
}

/**
 * Caches a plugin collection's untrusted caller-visible members, so repeated `get`s skip `canViewEntity` and
 * return the same array.
 */
export class VisibleMembersCache<U extends Entity> {
  // We keep one cached result for `get` and one for `getWithDeleted`, not one per user. An app creates one EM per
  // request, so every untrusted read comes from the same user. Trusted reads skip the cache and get every member.
  #get: VisibleSnapshot<U> | undefined;
  #getWithDeleted: VisibleSnapshot<U> | undefined;

  constructor(private readonly relation: { entity: Entity; fieldName: string }) {}

  /** Returns the caller-visible subset of `members`, the collection's complete `get` or `getWithDeleted` array. */
  read(members: readonly U[], withDeleted?: boolean): U[] {
    if (isInTrustedContext()) return members as U[];
    const { entity } = this.relation;
    const plugins = getEmInternalApi(entity.em).pluginManager;

    // A collection either replaces `members` or calls `reset()` when its watched fields change.
    // Plugins must call `invalidatePermissions()` when their decisions change independently of those fields.
    // Joist also bumps `visibilityVersion` when adding a visibility plugin, assigning ids, or saving new entities.
    const cached = withDeleted ? this.#getWithDeleted : this.#get;
    if (cached?.members === members && cached.version === plugins.visibilityVersion) {
      return cached.visible;
    }

    if (plugins.fieldReadHooks & hasBeforeGetField) {
      plugins.beforeGetField(entity, this.relation.fieldName);
    }
    // Joist also creates a `PluginReactiveManyToMany` when the EM has only a `beforeGetField` hook, so there may be
    // no `canViewEntity` hook to apply.
    if (!(plugins.fieldReadHooks & hasCanViewEntity)) return members as U[];

    const snapshot = {
      members,
      version: plugins.visibilityVersion,
      visible: filterMembers(plugins, members),
    };
    if (withDeleted) this.#getWithDeleted = snapshot;
    else this.#get = snapshot;
    return snapshot.visible;
  }

  /** Drops cached visible subsets so collections that reuse frozen `members` arrays re-run `canViewEntity`. */
  reset(): void {
    this.#get = undefined;
    this.#getWithDeleted = undefined;
  }
}

/** Holds one `members` array, its caller-visible subset, and the visibility version when `filterMembers` ran. */
type VisibleSnapshot<U> = {
  members: readonly U[];
  version: number;
  visible: U[];
};

/** Checks field access and target visibility before returning a referenced entity. */
export function checkVisibleReference<V extends Entity | undefined>(entity: Entity, field: string, value: V): V {
  if (isInTrustedContext()) return value;
  const plugins = getEmInternalApi(entity.em).pluginManager;
  plugins.beforeGetField(entity, field);
  if (value === undefined) return value;
  checkVisibleTarget(entity, field, value);
  return value;
}

/**
 * For untrusted callers, throws `UnauthorizedAccessError` on a hidden entity or drops hidden entities from an array.
 *
 * Leaves the input array untouched so callers that cache it keep the unfiltered list for trusted reads.
 */
export function checkVisiblePropertyValue<V>(entity: Entity, field: string, plugins: PluginManager, value: V): V {
  if (!(plugins.fieldReadHooks & hasCanViewEntity) || isInTrustedContext()) return value;
  if (isEntity(value)) {
    checkVisibleTarget(entity, field, value);
    return value;
  }
  if (Array.isArray(value)) return filterMembers(plugins, value) as V;
  return value;
}

/**
 * Builds the full collection value for `super.set`, keeping existing members the caller cannot see.
 *
 * I.e. suppose `book.tags` has `[fiction, sciFi, secretTag]` and a caller cannot see `secretTag`.
 * When they call `book.tags.set([fiction])`, we return `[fiction, secretTag]` so `super.set` drops
 * `sciFi` without deleting `secretTag`.
 */
export function reconstructFullNewValue<U extends Entity>(
  entity: Entity,
  field: string,
  values: readonly U[],
  current: () => readonly U[],
): readonly U[] {
  const plugins = getEmInternalApi(entity.em).pluginManager;
  if (!isInTrustedContext()) plugins.beforeGetField(entity, field);
  plugins.beforeSetField(entity, field, values);
  if (isInTrustedContext()) return values;
  for (const value of values) checkVisibleTarget(entity, field, value);
  const valuesSet = new Set(values);
  const hidden: U[] = [];
  for (const value of current()) {
    // Check `valuesSet` first so we skip calling `canViewEntity` again for kept members.
    if (!valuesSet.has(value) && !plugins.canViewEntity(value)) hidden.push(value);
  }
  return hidden.length === 0 ? values : [...values, ...hidden];
}

/** Checks explicit join edits, leaving inverse percolation to canonical bookkeeping. */
export function checkVisibleMutation(entity: Entity, field: string, value: Entity): void {
  getEmInternalApi(entity.em).pluginManager.beforeSetField(entity, field, value);
  if (isInTrustedContext()) return;
  checkVisibleTarget(entity, field, value);
}

/** Target visibility is independent of permission to read the owner's relationship field. */
export function checkVisibleTarget(entity: Entity, field: string, target: Entity): void {
  if (!getEmInternalApi(entity.em).pluginManager.canViewEntity(target)) {
    throw new UnauthorizedAccessError(entity, field);
  }
}

/** Lets JSON projection omit an invisible target without swallowing other read failures. */
export class UnauthorizedAccessError extends Error {
  constructor(
    readonly entity: Entity,
    readonly field: string,
  ) {
    super(`No read permission for ${getMetadata(entity).type}.${field} target`);
  }
}

/** Asks `canViewEntity` about each entity item, and returns the visible items in their original order. */
function filterMembers<U>(plugins: PluginManager, values: readonly U[]): U[] {
  let visible: U[] | undefined;
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    if (!isEntity(value) || plugins.canViewEntity(value)) {
      visible?.push(value);
    } else {
      // Allocate a copy only when `canViewEntity` hides an item, starting with the visible items before `i`.
      visible ??= values.slice(0, i);
    }
  }
  // Freeze the filtered array so callers can't mutate it.
  return visible ? (Object.freeze(visible) as U[]) : (values as U[]);
}
