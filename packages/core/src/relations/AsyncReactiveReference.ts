import { ensureNotDeleted } from "src/BaseEntity.ts";
import { type Entity } from "src/Entity.ts";
import { getEmInternalApi } from "src/EntityManager.ts";
import { type ManyToOneField, getMetadata } from "src/EntityMetadata.ts";
import { checkBeforeGetField } from "src/fields.ts";
import type { LoadHint } from "src/loading/loadHints.ts";
import { lazyField } from "src/newEntity.ts";
import {
  type MaybeReactedEntity,
  type Reacted,
  type ReactiveHint,
  convertToLoadHint,
  mergeReactiveHints,
} from "src/reactivity/reactiveHints.ts";
import {
  type ReactiveReference,
  ReactiveReferenceImpl,
  type ReactiveReferenceOpts,
} from "src/relations/ReactiveReference.ts";
import { filterDeleted } from "src/relations/Reference.ts";
import { checkVisibleTarget, hasReactiveReadHook } from "src/relations/relationVisibility.ts";
import { isInTrustedContext, runInTrustedContext } from "src/trusted.ts";

/** The opts for one async reactive reference on one entity type. They set `asyncFn` and `loadHint` instead of `fn`. */
interface AsyncReactiveReferenceOpts<
  T extends Entity,
  U extends Entity,
  H1 extends ReactiveHint<T>,
  N extends never | undefined,
> extends ReactiveReferenceOpts<T, U, any, N> {
  readonly loadHint: H1;
  readonly asyncFn: (entity: Reacted<T, H1>) => Promise<MaybeReactedEntity<U> | N>;
}

export function hasAsyncReactiveReference<
  T extends Entity,
  U extends Entity,
  const H1 extends ReactiveHint<T>,
  const H2 extends ReactiveHint<T>,
>(
  loadHint: H1,
  reactiveHint: H2,
  fn: (entity: Reacted<T, H1>) => Promise<MaybeReactedEntity<U>>,
): ReactiveReference<T, U, never>;
export function hasAsyncReactiveReference<
  T extends Entity,
  U extends Entity,
  const H1 extends ReactiveHint<T>,
  const H2 extends ReactiveHint<T>,
>(
  loadHint: H1,
  reactiveHint: H2,
  fn: (entity: Reacted<T, H1>) => Promise<MaybeReactedEntity<U> | undefined>,
): ReactiveReference<T, U, undefined>;
/**
 * Creates an `AsyncReactiveReference`, a `ReactiveReference` whose `fn` is async.
 *
 * This lets `fn` call `em.findOrCreate` (or `em.find`) to pick, or create, the entity to point to.
 *
 * Like a `ReactiveReference`, `.load()` returns the stored value, unless a mutation might have changed
 * the target, in which case it reruns `fn`. `em.flush`, `em.recalc`, and `.load({ forceReload: true })`
 * also rerun `fn`. Because `fn` is async, `.get` can't rerun it, and only returns the stored value.
 *
 * So `.load()` can create entities, i.e. renaming a critic, then calling `critic.nameTag.load()`, will
 * create the new name's tag. If the critic is renamed again before `em.flush`, that tag is still created.
 *
 * Like `hasAsyncReactiveField`, the hint is split in two: the `loadHint` is both reacted-to and
 * populated before calling `fn`, while the `reactiveHint` is only reacted-to.
 *
 * Unlike `hasAsyncReactiveField`, `fn` runs before the flush writes to the database, so an `em.find` in
 * `fn` won't see this flush's changes. TODO: Add a `phase: "beforeFlush" | "afterFlush"` option, so that
 * an `fn` that calculates from `em.query` can run after the write, alongside AsyncReactiveFields.
 */
export function hasAsyncReactiveReference<
  T extends Entity,
  U extends Entity,
  const H1 extends ReactiveHint<T>,
  const H2 extends ReactiveHint<T>,
  N extends never | undefined,
>(
  loadHint: H1,
  reactiveHint: H2,
  fn: (entity: Reacted<T, H1>) => Promise<MaybeReactedEntity<U> | N>,
): ReactiveReference<T, U, N> {
  let opts: AsyncReactiveReferenceOpts<T, U, H1, N> | undefined;
  return lazyField((entity: T, _fieldName, m2o: ManyToOneField) => {
    opts ??= {
      field: m2o,
      // Merge the hints, because Joist reruns `fn` when a field in either hint changes
      reactiveHint: mergeReactiveHints(loadHint, reactiveHint),
      loadHint,
      asyncFn: fn,
    };
    const Relation = hasReactiveReadHook(entity) ? PluginAsyncReactiveReference : AsyncReactiveReferenceImpl;
    return new Relation<T, U, H1, N>(entity, opts);
  });
}

/**
 * Implements AsyncReactiveReferences.
 *
 * We reuse the `ReactiveReferenceImpl` for storing, loading, and returning our value. `.get`
 * always returns the stored value; see `_canRecalcSynchronously`.
 *
 * Then only `recalc` runs our async `fn`, which `ReactionsManager` calls during `em.flush`, and our
 * `load` calls when our target might be stale.
 */
export class AsyncReactiveReferenceImpl<
  T extends Entity,
  U extends Entity,
  H1 extends ReactiveHint<T>,
  N extends never | undefined,
> extends ReactiveReferenceImpl<T, U, any, N> {
  // Whether we've rerun `fn` since the last mutation to our hint, so repeated `.load()` calls don't rerun it
  #isRecalced = false;
  declare protected readonly opts: AsyncReactiveReferenceOpts<T, U, H1, N>;

  constructor(entity: T, opts: AsyncReactiveReferenceOpts<T, U, H1, N>) {
    super(entity, opts);
  }

  /** Reruns our async `fn` and stores its result. */
  override recalcSyncOrAsync(): Promise<U | N> {
    return this.recalc();
  }

  /**
   * Populates our load hint, reruns our async `fn`, and stores its result.
   *
   * `ReactionsManager` calls this during `em.flush`, when our hint has changed, and `em.recalc` /
   * `.load({ forceReload: true })` call it to backfill/fix stored values outside of `em.flush`.
   *
   * If `fn` uses `em.findOrCreate`, rerunning it within the same flush will find the entity that the
   * prior run created (`findOrCreate` checks new entities in memory), so it doesn't create duplicates.
   */
  override async recalc(opts?: { withDeleted?: boolean; forceReload?: true }): Promise<U | N> {
    ensureNotDeleted(this.entity, "pending");
    const value = await (this._recalcPromise ??= this.entity.em
      .populate(this.entity, { hint: this.loadHint, forceReload: opts?.forceReload })
      .then(() => this.opts.asyncFn(this.entity as Reacted<T, H1>))
      .then((value) => {
        const entity = value as U | N;
        this._setImpl(entity);
        this._markLoaded(entity);
        // Sync after `_markLoaded` because `_setImpl` and `onAnyLoad` can advance our target version.
        // Otherwise the next check sees a version mismatch and clears `#isRecalced`, forcing `fn` to rerun.
        this._maybeResetCache();
        this.#isRecalced = true;
        return entity;
      })
      .finally(() => {
        // Reset so that the next flush reruns `fn`, and also so that a failed `fn`, i.e. due to a
        // `NoIdError`, is retried by `ReactionsManager`
        this._recalcPromise = undefined;
      }));
    return filterDeleted(value, opts?.withDeleted === true);
  }

  /** Only populate our `loadHint`, and leave our `reactiveHint`-only data in the database. */
  override get loadHint(): LoadHint<T> {
    const meta = getMetadata(this.entity);
    return (meta.config.__data.cachedReactiveLoadHints[this.fieldName] ??= convertToLoadHint(meta, this.opts.loadHint));
  }

  /**
   * Whether `load` should rerun `fn`, b/c a mutation might have changed our target since we last ran it.
   *
   * This uses the same `isMaybePendingRecalc` check as `ReactiveReference`, which can report
   * false positives, i.e. renaming one critic marks every critic's `nameTag` as maybe-dirty.
   */
  protected override get needsAsyncRecalc(): boolean {
    this._maybeResetCache();
    if (this.#isRecalced) return false;
    const { isValidating, rm } = getEmInternalApi(this.entity.em);
    // Validation rules can't mutate entities, so don't let them create any
    return !isValidating && rm.isMaybePendingRecalc(this.entity, this.fieldName);
  }

  /**
   * Returns whether this reference still needs an async `recalc()`.
   *
   * Unlike `CacheManager.isPendingRecalc`, which stays `true` until `em.flush()`, this flips to `false` once
   * `recalc()` sets `#isRecalced`. That lets `isLoadedForRecalc` return `true` before flush even though async
   * references cannot recalculate synchronously.
   */
  protected override get isPendingRecalc(): boolean {
    const cacheManager = this._maybeResetCache();
    return !this.#isRecalced && cacheManager.isPendingRecalc(this.cacheTargetId);
  }

  protected override _resetCache(): void {
    super._resetCache();
    this.#isRecalced = false;
  }
}

/** Type guard utility for determining if an entity field is an AsyncReactiveReference. */
export function isAsyncReactiveReference(maybe: any): maybe is ReactiveReference<any, any, any> {
  return maybe instanceof AsyncReactiveReferenceImpl;
}

/** Applies policy to derived targets, see `PluginReactiveReference`. */
class PluginAsyncReactiveReference<
  T extends Entity,
  U extends Entity,
  H1 extends ReactiveHint<T>,
  N extends never | undefined,
> extends AsyncReactiveReferenceImpl<T, U, H1, N> {
  override async load(opts?: { withDeleted?: boolean; forceReload?: true }): Promise<U | N> {
    checkBeforeGetField(this.entity, this.fieldName);
    const target = await runInTrustedContext(() => super.load(opts));
    return this._check(target);
  }

  override get isLoaded(): boolean {
    return runInTrustedContext(() => super.isLoaded);
  }

  override get get(): U | N {
    checkBeforeGetField(this.entity, this.fieldName);
    const target = runInTrustedContext(() => super.get);
    return this._check(target);
  }

  override get getWithDeleted(): U | N {
    checkBeforeGetField(this.entity, this.fieldName);
    const target = runInTrustedContext(() => super.getWithDeleted);
    return this._check(target);
  }

  override get isLoadedForRecalc(): boolean {
    return runInTrustedContext(() => super.isLoadedForRecalc);
  }

  override async recalc(opts?: { withDeleted?: boolean; forceReload?: true }): Promise<U | N> {
    checkBeforeGetField(this.entity, this.fieldName);
    const target = await runInTrustedContext(() => super.recalc(opts));
    return this._check(target);
  }

  /** Checks visibility when returning the target entity. */
  private _check<V extends Entity | undefined>(value: V): V {
    if (value !== undefined && !isInTrustedContext()) checkVisibleTarget(this.entity, this.fieldName, value);
    return value;
  }
}
