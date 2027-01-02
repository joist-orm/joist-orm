import type { Reactable } from "src/config.ts";
import type { Entity } from "src/Entity.ts";
import { type EntityManager, getEmInternalApi, invokeRule } from "src/EntityManager.ts";
import {
  type EntityMetadata,
  type Field,
  type ReactablePhase,
  type ReactablesByPhase,
  getMetadata,
} from "src/EntityMetadata.ts";
import { NoIdError } from "src/index.ts";
import {
  type ReactionLogger,
  type ReactionWalk,
  globalLogger,
  noopReactionLogger,
} from "src/logging/ReactionLogger.ts";
import { followReverseHint } from "src/reactivity/reactiveHints.ts";
import type { Recalcable } from "src/relations/AbstractPropertyImpl.ts";
import { TransitionGuardErrors, type ValidationError, ValidationErrors } from "src/rules.ts";
import {
  type TransitionCallback,
  type TransitionStep,
  created,
  describeValue,
  matchesTransition,
} from "src/transitions.ts";
import { failIfAnyRejected, isPromiseLike } from "src/utils.ts";

/**
 * Manages the reactivity of tracking which source fields have changed and finding/recalculating
 * their downstream derived fields.
 *
 * Source fields are usually regular/dumb primitives, i.e. `Author.age` is a source field
 * of `Book.isPublic`, but derived fields can themselves be source fields as well.
 * Guarded state transitions share this loop; their commit callbacks wait until SQL has been flushed.
 */
export class ReactionsManager {
  /**
   * Tracks every `Reactable` queued in this flush, in first-seen order.
   *
   * Field setters store entities in each reactable's `todo` set, because a field change only triggers the
   * reactables watching that field (i.e. changing `b1.title` queues only `Author.titlesOfBooks`).
   *
   * `em.create`-d and `em.delete`-d entities still register their reactable keys here once per entity type
   * (with `todo: undefined`), so this map stays the master ordered list. The entities themselves live in a
   * single shared `Set` in `#allBuckets` so we reuse one `Set` across all `R` reactables on that type.
   */
  #pendingReactables: Map<Reactable, PendingReactable> = new Map();
  /**
   * Tracks `em.create`-d and `em.delete`-d entities in one shared `Set` per metadata reactable list.
   *
   * I.e. `em.create`-ing 50k authors with 20 reactables registers those 20 keys in `pendingReactables` once
   * (with `todo: undefined`), and adds each author once to `Author`'s shared `Set` (50k adds instead of 1M).
   * At flush, all 20 reactables reuse that single `Set` instead of each building and copying its own `todo`/`done`.
   *
   * Each `ReactablePhase` has its own `AllReactablesBuckets` so pre-flush `reactables` and post-flush `reactiveQueries`
   * drain independently without clearing the other phase's work.
   */
  #allBuckets: Record<ReactablePhase, AllReactablesBuckets> = {
    reactables: new AllReactablesBuckets(),
    reactiveQueries: new AllReactablesBuckets(),
  };
  /** Queued state changes, including changes made by callbacks, are processed in reaction passes. */
  #pendingTransitions: PendingTransition[] = [];
  /**
   * Initial assignments are collapsed until reactions first see the entity.
   *
   * Each entity keeps one creation step per transition field. Each step is also in `pendingTransitions`, and
   * later assignments update its `to` in place. An entity usually has one or two transition fields, so a
   * short array is cheaper than a nested Map.
   */
  #transitionCreations: Map<Entity, PendingTransition[]> = new Map();
  /** New entities that reactions have seen, so their assignments are transitions. */
  #postCreationWindowEntities: Set<Entity> = new Set();
  /** Only matching callbacks are retained until SQL and final validation finish. */
  #pendingCommitTransitions: PendingCommitCallback[] = [];
  /** Failed actions to retry post-hooks, deduped by target field name -> entity (rare error path). */
  #actionsPendingTypeErrors: Map<string, Map<Entity, Reactable>> = new Map();
  /**
   * A map of entity tagName -> fields that have been marked as dirty.
   *
   * The key of the map is "just" the tag name, instead of a specific entity, b/c at the time of
   * being marked dirty, we only have the upstream/source entity + fieldName that has changed, and
   * not the 1-or-more downstream/target entities that will actually recalc.
   *
   * Instead, we just track the dirty fields by type-of-entity, which is enough for `isPendingRecalc`.
   */
  #dirtyFields: Map<string, Set<string>> = new Map();
  /**
   * Tracks which entities have already run a `runOnce` reactable, keyed by the target field
   * name -> entities. We key on `r.name` (not `r` itself) b/c two `Reactable`s reverse-indexed
   * from different source paths can target the same derived field, and must dedupe together.
   * Keying the outer map by field name (of which there are few) instead of by entity (of which
   * there are many) means we allocate just one `Set` per distinct field name, rather than a
   * `Set` per entity or the old per-action `${entity.toTaggedString()}_${r.name}` key strings.
   */
  #processedActions: Map<string, Set<Entity>> = new Map();
  #needsRecalc = { populate: false, query: false, reaction: false };
  // Accessible for EntityManager.runValidation to reuse
  logger: ReactionLogger;
  #em: EntityManager;
  /** These are NPEs that *might* have been from invalid m2o fields, so we only throw them after validation. */
  #suppressedTypeErrors: Error[] = [];

  constructor(em: EntityManager, logger: ReactionLogger = globalLogger ?? noopReactionLogger) {
    this.#em = em;
    this.logger = logger;
  }

  /**
   * Called by `setField` before changing an enum field, to check and queue the transition.
   *
   * An entity has no previous state until Joist's reactions have seen it, so every assignment to a new
   * entity until then is part of its creation. I.e. `em.create` then `entity.status = Open`, or a factory
   * setting a default and then a `withStatus` value, or `em.findOrCreate` creating then upserting, all
   * create the entity as `Open`. Creation isn't checked against the `transitions` table.
   */
  queueTransition(entity: Entity, fieldName: string, from: unknown, to: unknown): void {
    const meta = getMetadata(entity);
    const transitions = meta.transitions!.get(fieldName);
    if (!transitions) return;
    // If this is a new entity still within its creation window, only keep the last step
    if (entity.isNewEntity && !this.#postCreationWindowEntities.has(entity)) {
      let creations = this.#transitionCreations.get(entity);
      if (!creations) this.#transitionCreations.set(entity, (creations = []));
      const existing = creations.find((pending) => pending.fieldName === fieldName);
      if (existing) {
        existing.step.to = to;
      } else {
        const pending = { entity, fieldName, step: { from: created, to } };
        creations.push(pending);
        this.#pendingTransitions.push(pending);
      }
    } else {
      // Base and subtype tables are all checked, so each type can only restrict its base type's changes
      for (const table of transitions.tables) {
        if (table.get(from)?.includes(to)) continue;
        const message = `Cannot change ${fieldName} from ${describeValue(meta, fieldName, from)} to ${describeValue(meta, fieldName, to)}`;
        throw new ValidationErrors([{ entity, message }]);
      }
      this.#pendingTransitions.push({ entity, fieldName, step: { from, to } });
    }
  }

  /** Forgets a field's creation transition after a factory assigns its trusted initial value. */
  forgetCreationTransition(entity: Entity, fieldName: string): void {
    const creations = this.#transitionCreations.get(entity);
    const i = creations?.findIndex((pending) => pending.fieldName === fieldName) ?? -1;
    if (i === -1) return;
    // Remove it from both lists, so `needsRecalc` doesn't run an empty reaction pass for it
    const [pending] = creations!.splice(i, 1);
    this.#pendingTransitions.splice(this.#pendingTransitions.lastIndexOf(pending), 1);
  }

  /** Returns whether callbacks need a commit phase, even if there are no net SQL changes. */
  hasPendingCommitTransitions(): boolean {
    return this.#pendingCommitTransitions.some((pending) => !pending.entity.isDeletedEntity);
  }

  /** Runs the queued callbacks after all SQL and validation succeed, without rechecking guards. */
  async runCommitTransitions(): Promise<void> {
    const batch = this.#pendingCommitTransitions.splice(0);
    for (const wave of groupIntoEntityWaves(batch)) {
      const results = await Promise.allSettled(
        wave.map(async (pending) => {
          if (!pending.entity.isDeletedEntity) {
            await pending.callback.run(pending.entity, this.#em.ctx, pending.step, pending.callback.evaluation);
          }
        }),
      );
      failIfAnyRejected(results);
    }
  }

  /** Queues reactions and reactive fields that need to run because this field changed. */
  queueDownstreamReactables(entity: Entity, field: Field): void {
    if (!field.downstream) return;
    for (const r of field.downstream) {
      if (!this.#shouldReact(entity, r)) continue;
      // We always queue the reactable/entity, even if we're mid-flush or even mid-recalc, to avoid:
      // - firstName is changed from a1 to a2
      // - this triggers firstName's reactable to `Author.initials` to be queued
      // - during the 1st em.flush loop, we recalc `Author.initials` and it didn't change
      // - during the 1st em.flush loop, a hook changes firstName from a2 to b2
      // - if we skip re-queuing firstName's reactables, we will miss that initials needs
      //   its `.load()` called again so that it's `setField` marks `initials` as
      //   dirty, otherwise it will be left out of any INSERTs/UPDATEs.
      // Setters stay synchronous because recalcPendingReactables finds the affected entities later.
      const pending = this.#getPending(r);
      (pending.todo ??= new Set()).add(entity);
      this.#needsRecalc[r.kind] = true;
      this.logger.logQueued(entity, field.fieldName, r);
    }
  }

  /**
   * Cancels pending work when its only source field reverts.
   * If the reactable already ran, queues it again to use the restored value.
   */
  dequeueDownstreamReactables(entity: Entity, field: Field): void {
    if (!field.downstream) return;
    for (const r of field.downstream) {
      if (!this.#shouldReact(entity, r)) continue;
      // Skip if nothing queued `r` in this flush; there is no work to cancel or re-run.
      const pending = this.#pendingReactables.get(r);
      if (!pending) continue;
      if (this.#hasWalked(r, pending, entity)) {
        // Ironically, if we've already run this reactable, asking to dequeue probably means
        // we need to run it again (to recalc its value), b/c this could be a mid-flush change, i.e.:
        // - firstName = a1 from db
        // - firstName is changed to a2, triggers initials reactable
        // - firstName is changed back to a1, which is the original value, so setField
        //   thinks we can dequeue the reactable
        // - but actually our reactable needs to be re-run with the restored value
        (pending.todo ??= new Set()).add(entity);
        this.#needsRecalc[r.kind] = true;
      } else if (r.fields.length === 1) {
        // We can only delete/dequeue a reaction if `fieldName` is the only or last field
        // that had triggered `r` to run. Since we don't track that currently, i.e. we'd
        // need to have a `Pending.dirtyFields`, for now just only dequeue if `r` only
        // has one field (which is us) anyway.
        // Delete only from `pending.todo`, leaving `#allBuckets` intact. If caller code sets and
        // reverts a field on a new entity before flush, that entity still runs its create work.
        pending.todo?.delete(entity);
      }
    }
  }

  /** Queues all downstream reactables when Joist creates or deletes `entity`. */
  queueAllDownstreamFields(entity: Entity, reason: "created" | "deleted"): void {
    const byPhase = this.#getReactablesByPhase(entity);
    if (byPhase.reactables.length > 0) {
      this.#addToBucket(this.#allBuckets.reactables, byPhase.reactables, entity);
    }
    if (byPhase.reactiveQueries.length > 0) {
      this.#addToBucket(this.#allBuckets.reactiveQueries, byPhase.reactiveQueries, entity);
    }
    if (this.logger !== noopReactionLogger) {
      // Iterate `byPhase.all` instead of the split phase lists so reaction logs stay in registration order.
      for (const r of byPhase.all) {
        this.logger.logQueuedAll(entity, reason, r);
      }
    }
  }

  /**
   * Returns whether this field might be pending recalc.
   *
   * This is technically a guess, b/c our reaction infra may not yet have crawled from an upstream
   * source field down to the `N` specific target entities that need recalced, and instead just
   * knows "it will need to do that soon" i.e. at the next `em.flush`.
   *
   * So, instead this is a heuristic that reports if `fieldName` has been marked dirty for _some_
   * entities of type `entity`, but we don't technically know if that's _this_ entity.
   *
   * I.e. this might return false positives, but should never return false negatives.
   */
  isMaybePendingRecalc(entity: Entity, fieldName: string): boolean {
    return this.#getDirtyFields(getMetadata(entity)).has(fieldName);
  }

  hasPendingReactiveQueries(): boolean {
    return this.#needsRecalc.query;
  }

  /**
   * Given source `Reactable` "reverse indexes" that have been queued as dirty by calls
   * to setters, `em.register`, or `em.delete`, asynchronously walks/crawls to the downstream
   * derived fields and calls `.recalc()` on them to calc.
   *
   * We also do this in a loop to handle reactive fields depending on other reactive fields.
   */
  async recalcPendingReactables(kind: ReactablePhase, validateOnly = false) {
    if (this.needsRecalc(kind)) this.logger.logStartingRecalc(this.#em, kind);

    let loops = 0;
    while (this.needsRecalc(kind)) {
      // Reactions are about to see every new entity so far, so later assignments to them are transitions
      this.#endTransitionCreations();
      // ...we probably should only loop for `kind=reactables` Reactables, and `kind=reactiveQueries`
      // AsyncReactiveFields should probably only have a single loop, after which we return and
      // let `em.flush` push the latest values to the db, so our 2nd-order AsyncReactiveFields
      // will see the latest value.
      if (kind === "reactables") {
        this.#needsRecalc.populate = false;
        this.#needsRecalc.reaction = false;
      } else {
        this.#needsRecalc.query = false;
      }

      // Drain this phase's pending work before the first await. Any walk or action that creates
      // or mutates an entity then queues into a fresh `todo` or `#allBuckets` entry for the next pass.
      const isQueries = kind === "reactiveQueries";
      const drainedByReactable = this.#allBuckets[kind].drain();
      const snapshot: { r: Reactable; sources: Set<Entity> }[] = [];
      for (const [r, pending] of this.#pendingReactables) {
        if (isQueries ? r.kind !== "query" : r.kind === "query") continue;
        const todo = pending.todo && pending.todo.size > 0 ? pending.todo : undefined;
        pending.todo = undefined;
        if (todo) {
          // Reuse `todo` as `done` on the first pass to avoid copying the Set. This is safe
          // because `combineSourceSets` and `followReverseHint` only read `todo`, and nothing
          // writes to `pending.done` until the next pass.
          if (!pending.done) {
            pending.done = todo;
          } else {
            for (const entity of todo) pending.done.add(entity);
          }
        }
        const sources = combineSourceSets(todo, drainedByReactable?.get(r));
        if (sources) snapshot.push({ r, sources });
      }

      const isLogging = this.logger !== noopReactionLogger;
      const groups = await this.#resolveGroups(snapshot, isLogging);

      // Collect rejections without aborting the pass so actions that need an assigned id or hit a
      // transient TypeError can retry later in the flush.
      const startTime = this.logger.now();
      let rejections: ActionRejection[] | undefined;
      if (groups.length > 0) {
        const dispatcher = new ActionDispatcher(this.#em.ctx);
        for (const { r, entities } of groups) {
          for (const entity of entities) dispatcher.invoke(r, entity);
        }
        rejections = await dispatcher.finish();
      }
      const endTime = this.logger.now();
      this.logger.logLoadingEnd(this.#em, endTime - startTime);

      // This loop's actions are already unique by (name, entity), and `groups` ran each `r` contiguously
      let groupsPendingAssignedIds: Map<Reactable, ReactiveActionGroup> | undefined;
      const failures: any[] = [];
      if (rejections !== undefined) {
        for (const { r, entity, reason } of rejections) {
          // Let `author.id` and `book.author.get.firstName` errors run again after flush/hooks fills them in
          if (reason instanceof NoIdError) {
            let group = (groupsPendingAssignedIds ??= new Map()).get(r);
            if (!group) groupsPendingAssignedIds.set(r, (group = { r, entities: [] }));
            group.entities.push(entity);
          } else if (reason instanceof TypeError) {
            this.#addPendingTypeError(r, entity);
          } else {
            failures.push(reason);
          }
        }
      }

      // If we have any actions that need to be re-run because they failed due to a missing id, then we assign ids and
      // re-run them.
      if (groupsPendingAssignedIds !== undefined) {
        const retryGroups = [...groupsPendingAssignedIds.values()];
        await this.#em.assignNewIds();
        if (isLogging) this.logger.logLoadingStart(this.#em, retryGroups);
        const startTime = this.logger.now();
        const retry = new ActionDispatcher(this.#em.ctx);
        for (const { r, entities } of retryGroups) {
          for (const entity of entities) retry.invoke(r, entity);
        }
        const retryRejections = await retry.finish();
        const endTime = this.logger.now();
        this.logger.logLoadingEnd(this.#em, endTime - startTime);
        if (retryRejections !== undefined) {
          for (const { r, entity, reason } of retryRejections) {
            if (reason instanceof TypeError) {
              this.#addPendingTypeError(r, entity);
            } else {
              failures.push(reason);
            }
          }
        }
      }

      if (failures.length > 0) throw failures[0];
      if (kind === "reactables") {
        await this.#processPendingTransitions(validateOnly);
      }
      // Record any successful actions that should only run once so we don't run them again
      for (const { r, entities } of groups) {
        if (!r.runOnce) continue;
        let set = this.#processedActions.get(r.name);
        if (!set) this.#processedActions.set(r.name, (set = new Set()));
        for (const entity of entities) set.add(entity);
      }
      // This should generally not happen, only if two reactive fields depend on each other,
      // which in theory should probably be caught/blow up in the `configureMetadata` step,
      // but if it's not caught sooner, at least don't infinite loop.
      if (loops++ > 50) {
        throw new Error("recalc looped too many times, probably a circular dependency");
      }
    }
  }

  async recalcPendingTypeErrors() {
    const pending = this.#actionsPendingTypeErrors;
    this.#actionsPendingTypeErrors = new Map();

    const startTime = this.logger.now();
    const dispatcher = new ActionDispatcher(this.#em.ctx);
    for (const byEntity of pending.values()) {
      for (const [entity, r] of byEntity) {
        if (!entity.isDeletedEntity) dispatcher.invoke(r, entity);
      }
    }
    const rejections = await dispatcher.finish();
    const endTime = this.logger.now();
    this.logger.logLoadingEnd(this.#em, endTime - startTime);

    const failures: any[] = [];
    if (rejections !== undefined) {
      for (const { reason } of rejections) {
        if (reason instanceof TypeError) {
          // Defer to the validation error to catch this
          this.#suppressedTypeErrors.push(reason);
        } else {
          failures.push(reason);
        }
      }
    }
    if (failures.length > 0) throw failures[0];
  }

  get hasPendingTypeErrors(): boolean {
    return this.#actionsPendingTypeErrors.size > 0;
  }

  /**
   * Whether flush still has reactions or transitions to process.
   *
   * I.e. signing an advance and then revoking the signature restores its original status,
   * so the entity itself may look "not changed", but both already-queued transitions might
   * end up making writes.
   */
  get hasPendingWork(): boolean {
    if (
      this.#pendingTransitions.length ||
      this.hasPendingCommitTransitions() ||
      this.hasPendingTypeErrors ||
      this.#allBuckets.reactables.hasPending ||
      this.#allBuckets.reactiveQueries.hasPending
    ) {
      return true;
    }
    for (const { todo } of this.#pendingReactables.values()) {
      if (todo && todo.size > 0) return true;
    }
    return false;
  }

  /** Clears pending reaction and transition work after a successful flush, including flushes with no SQL. */
  clear(): void {
    this.#pendingReactables = new Map();
    this.#allBuckets.reactables.clear();
    this.#allBuckets.reactiveQueries.clear();
    this.#processedActions.clear();
    this.#pendingTransitions.length = 0;
    this.#transitionCreations.clear();
    this.#postCreationWindowEntities.clear();
    this.#pendingCommitTransitions.length = 0;
    this.#needsRecalc = { populate: false, query: false, reaction: false };
    // The flush recalculated every pending field, so nothing is maybe-dirty until the next mutation.
    // This also keeps `dirtyFields` in sync with `pendingReactables`, because `#getPending` only
    // marks a field dirty when it creates that field's pending entry.
    this.#dirtyFields.clear();
  }

  setLogger(logger: ReactionLogger | undefined): void {
    this.logger = logger ?? noopReactionLogger;
  }

  clearSuppressedTypeErrors(): void {
    this.#suppressedTypeErrors = [];
  }

  throwIfAnySuppressedTypeErrors(): void {
    if (this.#suppressedTypeErrors.length > 0) {
      throw this.#suppressedTypeErrors[0];
    }
  }

  /**
   * Walks each queued reactable's reverse hint and returns `{ r, entities }` batches to run.
   *
   * Grouping entities under their `Reactable` (i.e. `{ r: Author.search, entities: [a1, a2, ...] }`) instead
   * of building one `{ r, entity }` wrapper object per entity avoids 50k wrapper allocations on bulk flushes.
   * Each entity appears at most once per `r.name` across all batches in the pass.
   */
  async #resolveGroups(
    snapshot: { r: Reactable; sources: Set<Entity> }[],
    isLogging: boolean,
  ): Promise<ReactiveActionGroup[]> {
    // Dedupe actions by (target field name, entity); see `#processedActions` for why we key on `r.name`.
    const seen = new Map<string, Set<Entity>>();
    const groups: ReactiveActionGroup[] = [];
    const walksToLog: ReactionWalk[] | undefined = isLogging ? [] : undefined;
    let reverseItems: { r: Reactable; sources: Set<Entity> }[] | undefined;

    for (const item of snapshot) {
      // Collect same-entity reactables before reverse walks so dispatch order stays identical whether
      // a reverse walk resolves synchronously in memory or asynchronously from Postgres.
      if (item.r.path.length === 0) {
        this.#collectGroup(item.r, item.sources, item.sources, seen, groups, walksToLog);
      } else {
        (reverseItems ??= []).push(item);
      }
    }

    if (reverseItems !== undefined) {
      let pendingWalks:
        | { r: Reactable; sources: Set<Entity>; walked: Set<Entity> | Promise<Set<Entity>> }[]
        | undefined;
      let walkPromises: Promise<Set<Entity>>[] | undefined;
      try {
        for (let i = 0; i < reverseItems.length; i++) {
          const { r, sources } = reverseItems[i];
          const walked = followReverseHint(sources, r.path);
          // Skip `Promise.all` when every walk resolves in memory. Run async multi-hop walks concurrently so DataLoader
          // batches their queries, then collect pending walks in snapshot order.
          if (walked instanceof Promise) {
            (pendingWalks ??= []).push({ r, sources, walked });
            (walkPromises ??= []).push(walked);
          } else if (pendingWalks !== undefined) {
            // Queue sync walks behind earlier async walks so `groups` and `walksToLog` stay in snapshot order
            // regardless of which relations are in memory.
            pendingWalks.push({ r, sources, walked });
          } else {
            this.#collectGroup(r, sources, walked, seen, groups, walksToLog);
          }
        }
      } catch (err) {
        // Attach no-op handlers so an earlier async walk does not become an unhandled rejection if a later walk throws.
        if (walkPromises !== undefined) {
          for (let i = 0; i < walkPromises.length; i++) walkPromises[i].catch(() => {});
        }
        throw err;
      }
      if (walkPromises !== undefined && pendingWalks !== undefined) {
        const resolved = await Promise.all(walkPromises);
        let asyncIndex = 0;
        for (let i = 0; i < pendingWalks.length; i++) {
          const { r, sources, walked } = pendingWalks[i];
          const entities = walked instanceof Promise ? resolved[asyncIndex++] : walked;
          this.#collectGroup(r, sources, entities, seen, groups, walksToLog);
        }
      }
    }

    if (walksToLog !== undefined) {
      this.logger.logWalks(walksToLog, "recalc");
      this.logger.logLoadingStart(this.#em, groups);
    }
    return groups;
  }

  /** Filters one walk's downstream entities into a dispatch group and optional log entry. */
  #collectGroup(
    r: Reactable,
    sources: Set<Entity>,
    entities: Iterable<Entity>,
    seen: Map<string, Set<Entity>>,
    groups: ReactiveActionGroup[],
    walksToLog: ReactionWalk[] | undefined,
  ): void {
    let seenEntities = seen.get(r.name);
    if (!seenEntities) seen.set(r.name, (seenEntities = new Set()));
    const processed = r.runOnce ? this.#processedActions.get(r.name) : undefined;
    const entitiesToLog: Entity[] | undefined = walksToLog !== undefined ? [] : undefined;
    const groupEntities: Entity[] = [];
    for (const entity of entities) {
      if (entity.isDeletedEntity || !(entity instanceof r.cstr)) continue;
      if (entitiesToLog !== undefined) entitiesToLog.push(entity);
      // Multiple walks in this pass can target the same `r.name` (e.g. two dependent fields changed).
      // Dedupe by `(r.name, entity)` so each action runs at most once per loop.
      if (seenEntities.has(entity)) continue;
      // Skip `runOnce` reactables that already ran for this entity in an earlier pass.
      if (processed !== undefined && processed.has(entity)) continue;
      seenEntities.add(entity);
      groupEntities.push(entity);
    }
    if (groupEntities.length > 0) {
      groups.push({ r, entities: groupEntities });
    }
    if (walksToLog !== undefined && entitiesToLog !== undefined) {
      walksToLog.push({ r, todo: [...sources], entities: entitiesToLog });
    }
  }

  /** Remembers a TypeError'd action to retry post-hooks, deduped by (target field name, entity). */
  #addPendingTypeError(r: Reactable, entity: Entity): void {
    let byEntity = this.#actionsPendingTypeErrors.get(r.name);
    if (!byEntity) this.#actionsPendingTypeErrors.set(r.name, (byEntity = new Map()));
    byEntity.set(entity, r);
  }

  needsRecalc(kind: ReactablePhase): boolean {
    return kind === "reactables"
      ? this.#needsRecalc.populate || this.#needsRecalc.reaction || this.#pendingTransitions.length > 0
      : this.#needsRecalc.query;
  }

  /**
   * Ends the creation of every new entity so far, before each loop of reactions.
   *
   * After this, assignments to those entities are transitions, i.e. an Approval created as `Requested`
   * that a reaction then auto-approves records `Requested -> Approved`.
   */
  #endTransitionCreations(): void {
    for (const entity of this.#transitionCreations.keys()) this.#postCreationWindowEntities.add(entity);
    this.#transitionCreations.clear();
  }

  /**
   * Evaluates each pending transition's guards once, then dispatches its matching callbacks.
   *
   * I.e. Pending -> Signed -> Pending restores an advance's original status, but the Signed guard must still run.
   * Callbacks can append more transitions; taking one batch leaves those for the next reaction pass.
   * Each wave processes one step per entity, so populate requests batch across entities without
   * allowing an entity's next transition to overtake its previous callbacks.
   *
   * We might eventually treat A -> B -> A as an undo and ignore both transitions before reactions
   * have seen them. For now, each transition is meaningful, even when the final state is unchanged.
   */
  async #processPendingTransitions(validateOnly: boolean): Promise<void> {
    // Ordinary reactions may have created more entities during this pass.
    this.#endTransitionCreations();
    if (this.#pendingTransitions.length === 0) return;
    const batch = this.#pendingTransitions.splice(0);
    const waves = groupIntoEntityWaves(batch);
    for (let i = 0; i < waves.length; i++) {
      const wave = waves[i];
      const guardResults = await Promise.allSettled(wave.map((pending) => this.#evaluateTransitionGuards(pending)));
      const errors = failIfAnyRejected(guardResults).flat();
      if (errors.length > 0) {
        // Only a validate-only flush can retry on this EM, so other flushes skip rebuilding the queue.
        if (!validateOnly) throw new ValidationErrors(errors);
        // Retry the rejected wave and later waves before transitions queued by earlier callbacks.
        // Reuse the drained batch; spreading a large queue into unshift can exceed JS's argument limit.
        batch.length = 0;
        for (let j = i; j < waves.length; j++) {
          for (const pending of waves[j]) batch.push(pending);
        }
        for (const pending of this.#pendingTransitions) batch.push(pending);
        this.#pendingTransitions = batch;
        throw new TransitionGuardErrors(errors);
      }
      const callbackResults = await Promise.allSettled(wave.map((pending) => this.#runTransitionCallbacks(pending)));
      failIfAnyRejected(callbackResults);
    }
  }

  /** Evaluates one transition's matching guards before any callbacks in its wave run. */
  async #evaluateTransitionGuards(pending: PendingTransition): Promise<ValidationError[]> {
    const { entity, fieldName, step } = pending;
    if (entity.isDeletedEntity || step.from === created) return [];
    const guards = getMetadata(entity)
      .transitions!.get(fieldName)!
      .guards.filter((guard) => matchesTransition(guard.matcher, step));
    const results = await Promise.allSettled(guards.map((guard) => invokeRule(entity, () => guard.run(entity, step))));
    return failIfAnyRejected(results).flat();
  }

  /** Runs one entity's callbacks in registration order after all guards in the wave have passed. */
  async #runTransitionCallbacks(pending: PendingTransition): Promise<void> {
    const { entity, fieldName, step } = pending;
    if (entity.isDeletedEntity) return;
    for (const callback of getMetadata(entity).transitions!.get(fieldName)!.callbacks) {
      if (entity.isDeletedEntity) break;
      if (!matchesTransition(callback.matcher, step)) continue;
      if (callback.phase === "commit") {
        this.#pendingCommitTransitions.push({ entity, callback, step });
      } else {
        await callback.run(entity, this.#em.ctx, step, callback.evaluation);
      }
    }
  }

  /** Adds `entity` to the bucket for `list` and registers `list`'s reactables as pending when created. */
  #addToBucket(buckets: AllReactablesBuckets, list: readonly Reactable[], entity: Entity): void {
    if (buckets.add(list, entity)) {
      for (const r of list) {
        // Register each reactable when we create the bucket, not at flush, so `isMaybePendingRecalc`
        // sees `dirtyFields` immediately and `pendingReactables` keeps first-queued order.
        this.#getPending(r);
        this.#needsRecalc[r.kind] = true;
      }
    }
  }

  #getPending(r: Reactable): PendingReactable {
    let pending = this.#pendingReactables.get(r);
    if (!pending) {
      pending = { todo: undefined, done: undefined };
      this.#pendingReactables.set(r, pending);
      // The dirty field name is constant per reactable, so mark it once on the first
      // queue instead of paying the `getMetadata` + map lookup on every queued entity.
      this.#getDirtyFields(getMetadata(r.cstr)).add(r.name);
    }
    return pending;
  }

  #getDirtyFields(meta: EntityMetadata): Set<string> {
    let dirty = this.#dirtyFields.get(meta.tagName);
    if (!dirty) {
      dirty = new Set();
      this.#dirtyFields.set(meta.tagName, dirty);
    }
    return dirty;
  }

  /** Returns `entity`'s reactables split by flush phase, including read-only ones during a merge. */
  #getReactablesByPhase(entity: Entity): ReactablesByPhase {
    // Merging entities can change normally-immutable foreign keys (i.e. reassigning `BookReview.book`
    // when merging two books), so they must also recalculate read-only reactables.
    const meta = getMetadata(entity);
    return getEmInternalApi(this.#em).isMerging(entity)
      ? meta.reactablesByPhaseIncludingReadOnly!
      : meta.reactablesByPhase!;
  }

  /** Returns true when `r` should run after one of its fields on `entity` changes. */
  #shouldReact(entity: Entity, r: Reactable): boolean {
    if (r.reactivity === "update") return true;
    // Immutable fields can still change while an entity is new, i.e. in `em.create`, `beforeCreate`, or async defaults.
    if (r.reactivity === "immutable" && entity.isNewEntity) return true;
    // See `#getReactablesByPhase` for the merge exception.
    return getEmInternalApi(this.#em).isMerging(entity);
  }

  /** Returns whether this flush has already walked `r` for `entity`. */
  #hasWalked(r: Reactable, pending: PendingReactable, entity: Entity): boolean {
    if (pending.done?.has(entity)) return true;
    const phase: ReactablePhase = r.kind === "query" ? "reactiveQueries" : "reactables";
    const buckets = this.#allBuckets[phase];
    if (!buckets.hasDoneBuckets) return false;
    const meta = getMetadata(entity);
    // Ordinary creates and deletes walk in `reactablesByPhase`, which holds only `update` reactables.
    // Merges walk in `reactablesByPhaseIncludingReadOnly`, which includes `update`, `immutable`, and `read-only` reactables.
    if (r.reactivity === "update" && buckets.hasDone(meta.reactablesByPhase![phase], entity)) return true;
    return buckets.hasDone(meta.reactablesByPhaseIncludingReadOnly![phase], entity);
  }
}

/**
 * Tracks `em.create`-d and `em.delete`-d entities for one `ReactablePhase`, grouped by metadata reactable list.
 *
 * Mirrors `PendingReactable`'s `todo`/`done` lifecycle across hooks and repeated `recalcPendingReactables`
 * calls until `clear()`, while sharing one `Set` across all reactables in a list instead of copying every
 * entity into each reactable's own `todo` and `done` sets.
 */
class AllReactablesBuckets {
  readonly #todo = new Map<readonly Reactable[], Set<Entity>>();
  readonly #done = new Map<readonly Reactable[], Set<Entity>>();

  get hasPending(): boolean {
    return this.#todo.size > 0;
  }

  get hasDoneBuckets(): boolean {
    return this.#done.size > 0;
  }

  /** Adds `entity` to `list`'s pending bucket; returns `true` when this call creates the bucket. */
  add(list: readonly Reactable[], entity: Entity): boolean {
    let bucket = this.#todo.get(list);
    if (!bucket) {
      bucket = new Set();
      this.#todo.set(list, bucket);
      bucket.add(entity);
      return true;
    }
    bucket.add(entity);
    return false;
  }

  /** Returns whether `entity` has already been walked in `list` during this flush. */
  hasDone(list: readonly Reactable[], entity: Entity): boolean {
    return this.#done.get(list)?.has(entity) ?? false;
  }

  /**
   * Empties `#todo`, moves its entities into `#done`, and groups the drained buckets by `Reactable`.
   * Returns `undefined` when no buckets are pending.
   */
  drain(): Map<Reactable, Set<Entity>[]> | undefined {
    if (this.#todo.size === 0) return undefined;
    // Multiple buckets can contain the same `Reactable`, so collect an array of bucket Sets per `Reactable`.
    // For example, `SmallPublisher` and `LargePublisher` share base `Publisher` reactables, and
    // merging vs. non-merging entities of one type use separate lists.
    const byReactable = new Map<Reactable, Set<Entity>[]>();
    for (const [list, entities] of this.#todo) {
      // Move the drained `Set` into `#done` on the first pass, and merge into it on later passes.
      // That keeps every walked entity in `#done` while `byReactable` only walks this pass's `entities`.
      const doneBucket = this.#done.get(list);
      if (!doneBucket) {
        this.#done.set(list, entities);
      } else {
        for (const entity of entities) doneBucket.add(entity);
      }
      for (const r of list) {
        let sets = byReactable.get(r);
        if (!sets) byReactable.set(r, (sets = []));
        sets.push(entities);
      }
    }
    this.#todo.clear();
    return byReactable;
  }

  /** Clears both pending and walked buckets after a flush completes. */
  clear(): void {
    this.#todo.clear();
    this.#done.clear();
  }
}

/** Tracks field-changed entities for one `Reactable` during the current flush. */
interface PendingReactable {
  /** Field-changed entities waiting for the next pass. `undefined` until a setter queues one, and after a pass drains it. */
  todo: Set<Entity> | undefined;
  /** Field-changed entities from earlier passes. `undefined` until a pass drains a non-empty `todo`. */
  done: Set<Entity> | undefined;
}

/** Downstream entities queued to run one `Reactable` in the current pass. */
export interface ReactiveActionGroup {
  r: Reactable;
  entities: Entity[];
}

/** A failed reactable invocation, tagged with its dispatch index for deterministic ordering. */
interface ActionRejection {
  index: number;
  r: Reactable;
  entity: Entity;
  reason: unknown;
}

/**
 * Dispatches reactables for one pass, avoiding `Promise` and `allSettled` overhead when actions run synchronously.
 *
 * Sync throws and async promise rejections are collected and sorted by dispatch order in `finish()` so
 * `failures[0]`, `NoIdError` retries, and pending `TypeError`s stay deterministic.
 */
class ActionDispatcher {
  readonly #ctx: unknown;
  #index = 0;
  // Parallel arrays for in-flight async actions (allocated only if an action returns a promise).
  // Kept flat instead of `{ index, r, entity }[]` to avoid a wrapper allocation per entity on bulk async flushes,
  // while still knowing which `(index, r, entity)` rejected when `Promise.allSettled` finishes.
  #promises: PromiseLike<unknown>[] | undefined;
  #promiseIndices: number[] | undefined;
  #promiseReactables: Reactable[] | undefined;
  #promiseEntities: Entity[] | undefined;
  #rejections: ActionRejection[] | undefined;

  constructor(ctx: unknown) {
    this.#ctx = ctx;
  }

  /** Runs one reactable on `entity`, queueing any returned promise and recording sync throws. */
  invoke(r: Reactable, entity: Entity): void {
    const index = this.#index++;
    try {
      let maybePromise: PromiseLike<unknown> | undefined;
      if (r.kind === "reaction") {
        const res = r.fn(entity, this.#ctx);
        if (isPromiseLike(res)) maybePromise = res;
      } else {
        // Call `recalcSyncOrAsync()` instead of `load()`, because `load()` may return a stored value instead of
        // recalculating. Sync-capable relations return `undefined` when their dependencies are already loaded.
        maybePromise = ((entity as any)[r.name] as Recalcable).recalcSyncOrAsync();
      }
      if (maybePromise !== undefined) {
        if (this.#promises === undefined) {
          this.#promises = [];
          this.#promiseIndices = [];
          this.#promiseReactables = [];
          this.#promiseEntities = [];
        }
        this.#promises.push(maybePromise);
        this.#promiseIndices!.push(index);
        this.#promiseReactables!.push(r);
        this.#promiseEntities!.push(entity);
      }
    } catch (reason) {
      (this.#rejections ??= []).push({ index, r, entity, reason });
    }
  }

  /** Awaits any queued promises and returns all rejections in dispatch order. */
  async finish(): Promise<ActionRejection[] | undefined> {
    if (this.#promises !== undefined) {
      // Sync passes skip this block entirely. Async passes use `Promise.allSettled` instead of
      // per-promise `.then` handlers so we avoid allocating a closure and derived Promise per action.
      const results = await Promise.allSettled(this.#promises);
      for (let i = 0; i < results.length; i++) {
        const result = results[i];
        if (result.status === "rejected") {
          (this.#rejections ??= []).push({
            index: this.#promiseIndices![i],
            r: this.#promiseReactables![i],
            entity: this.#promiseEntities![i],
            reason: result.reason,
          });
        }
      }
    }
    if (this.#rejections !== undefined && this.#rejections.length > 1) {
      // We record sync throws before `Promise.allSettled` finishes. I.e. if action 0 rejects
      // asynchronously and action 1 throws synchronously, `#rejections` holds [1, 0]. Sort by `index`.
      this.#rejections.sort((a, b) => a.index - b.index);
    }
    return this.#rejections;
  }
}

/** A transition awaiting its guards and callbacks. */
interface PendingTransition {
  entity: Entity;
  fieldName: string;
  step: TransitionStep;
}

/** A matching commit callback whose transition's guards have already passed. */
interface PendingCommitCallback {
  entity: Entity;
  callback: TransitionCallback;
  step: TransitionStep;
}

/**
 * Merges a reactable's field-queued entities with its drained `#allBuckets` sets into one read-only `Set`.
 * Returns `undefined` when neither input has entities.
 */
function combineSourceSets(todo: Set<Entity> | undefined, buckets: Set<Entity>[] | undefined): Set<Entity> | undefined {
  if (!buckets) return todo;
  // `#addToBucket` only creates non-empty buckets, so return a lone bucket directly without copying.
  if (!todo && buckets.length === 1) return buckets[0];
  const combined = new Set<Entity>();
  if (todo) {
    for (const entity of todo) combined.add(entity);
  }
  for (const bucket of buckets) {
    for (const entity of bucket) combined.add(entity);
  }
  return combined;
}

/** Groups queued work into parallel waves while preserving each entity's input order. */
function groupIntoEntityWaves<T extends { entity: Entity }>(batch: readonly T[]): T[][] {
  const waves: T[][] = [];
  const waveByEntity = new Map<Entity, number>();
  // I.e. [ba1 Signed, ba1 Paid, ba2 Signed] becomes [[ba1 Signed, ba2 Signed], [ba1 Paid]].
  for (const pending of batch) {
    const wave = waveByEntity.get(pending.entity) ?? 0;
    (waves[wave] ??= []).push(pending);
    waveByEntity.set(pending.entity, wave + 1);
  }
  return waves;
}
