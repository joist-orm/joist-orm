import type { Entity } from "src/Entity.ts";
import { getEmInternalApi } from "src/EntityManager.ts";
import { getMetadata } from "src/EntityMetadata.ts";
import type { PluginManager } from "src/PluginManager.ts";
import { isInTrustedContext } from "src/trusted.ts";

/** Selects the plugin implementation when the materialized relation is constructed. */
export function hasReactiveReadHook(entity: Entity): boolean {
  if (!entity.em) return false;
  const plugins = getEmInternalApi(entity.em).pluginManager;
  return plugins.hasHook("beforeGetField") || plugins.hasHook("canViewEntity");
}

/** Invalidates visibility on the first assignment because a policy can depend on hasBeenSet alone. */
export function invalidateVisibilityOnFirstSet(relation: { entity: Entity; hasBeenSet: boolean }): void {
  if (!relation.hasBeenSet) getEmInternalApi(relation.entity.em).pluginManager.invalidateVisibility();
}

/** Checks field access even when `find` misses. Checks the requested member independently of the cached list. */
export function filterVisible<U extends Entity>(entity: Entity, field: string, value: U | undefined): U | undefined {
  const plugins = visibilityPlugins(entity, field);
  return plugins && value && !plugins.canViewEntity(value) ? undefined : value;
}

type VisibleSnapshot<U> = { source: readonly U[]; version: number; visible: U[] };

/** Shares visible members between loads and getters with the same deletion policy. */
export class CollectionVisibility<U extends Entity> {
  #get: VisibleSnapshot<U> | undefined;
  #getWithDeleted: VisibleSnapshot<U> | undefined;

  constructor(private readonly entity: Entity) {}

  /**
   * Returns the members visible to the caller, or the complete source for trusted reads.
   *
   * ReactiveManyToMany omits `field` because it checks access before calculating membership.
   */
  read(source: readonly U[], withDeleted = false, field?: string): U[] {
    const plugins = visibilityPlugins(this.entity, field);
    // Trusted callers and EMs without canViewEntity can use the complete source.
    // A reactive collection may have only a beforeGetField hook.
    if (!plugins) return source as U[];
    const version = plugins.visibilityVersion;
    // During flush or standalone ID assignment, a decision can change while the driver is still writing.
    if (version === undefined) return filterMembers(plugins, source);
    const cached = withDeleted ? this.#getWithDeleted : this.#get;
    // A reload can replace the source array without changing permissions. A plugin can revoke access
    // without replacing the array. I.e. if version changes from 3 to 4, recheck the same books.
    if (cached?.source === source && cached.version === version) return cached.visible;

    // Remember all-visible results too, so a second read skips the scan.
    const snapshot = { source, version, visible: filterMembers(plugins, source) };
    if (withDeleted) this.#getWithDeleted = snapshot;
    else this.#get = snapshot;
    // Editing an already dirty field can change visibility without changing the version.
    // Clear this snapshot on edits even if a pending load still holds the same source.
    getEmInternalApi(this.entity.em).isLoadedCache.addNaive(this);
    return snapshot.visible;
  }

  /** Clears the cached results for both deletion policies. */
  resetIsLoaded(): void {
    this.#get = undefined;
    this.#getWithDeleted = undefined;
  }
}

/** Checks JSON roots afresh, even if the caller passed a frozen array. */
export function visibleMembers<U extends Entity>(entity: Entity, values: readonly U[]): U[] {
  const plugins = visibilityPlugins(entity);
  return plugins ? filterMembers(plugins, values) : (values as U[]);
}

/**
 * Checks public access to the supplied field, even when Joist can reuse the visible members.
 *
 * Returns the plugin manager only when the caller needs member visibility checks.
 */
function visibilityPlugins(entity: Entity, field?: string): PluginManager | undefined {
  if (isInTrustedContext()) return undefined;
  const plugins = getEmInternalApi(entity.em).pluginManager;
  if (field !== undefined) plugins.beforeGetField(entity, field);
  return plugins.hasHook("canViewEntity") ? plugins : undefined;
}

/** Preserves member order and freezes any filtered copy so callers cannot edit it. */
function filterMembers<U extends Entity>(plugins: PluginManager, values: readonly U[]): U[] {
  let visible: U[] | undefined;
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    if (plugins.canViewEntity(value)) {
      visible?.push(value);
    } else {
      // Keep the original array until the plugin hides a member. I.e. if it hides B in [A, B, C],
      // i is 1 and visible starts as [A]. The next iteration appends C.
      visible ??= values.slice(0, i);
    }
  }
  return visible ? (Object.freeze(visible) as U[]) : (values as U[]);
}

/** Checks field access and target visibility before returning a referenced entity. */
export function checkVisibleReference<V extends Entity | undefined>(entity: Entity, field: string, value: V): V {
  if (isInTrustedContext()) return value;
  const plugins = getEmInternalApi(entity.em).pluginManager;
  plugins.beforeGetField(entity, field);
  if (value === undefined) return value;
  checkVisibleTarget(entity, field, value);
  return value;
}

/** Replaces the public membership while retaining invisible members in canonical state. */
export function replaceVisible<U extends Entity>(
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
  return [...values, ...current().filter((value) => !plugins.canViewEntity(value) && !values.includes(value))];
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
