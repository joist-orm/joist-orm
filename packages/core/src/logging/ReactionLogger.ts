import ansis from "ansis";
import { type Reactable, type ReactiveRule } from "src/config.ts";
import { type Entity } from "src/Entity.ts";
import { type EntityManager } from "src/EntityManager.ts";
import type { Todo } from "src/flush/Todo.ts";
import type { ReactiveActionGroup } from "src/reactivity/ReactionsManager.ts";
import { maybeDedupe } from "src/utils.ts";

const { gray, green, yellow, white } = ansis;

export let globalLogger: ReactionLogger | undefined = undefined;
type WriteFn = (line: string) => void;
export type ReactionWalk = {
  todo: Entity[];
  r: Reactable | ReactiveRule;
  entities: Entity[];
};

export class ReactionLogger {
  private writeFn: WriteFn;

  // We default to process.stdout.write to side-step around Jest's console.log instrumentation
  constructor(writeFn: WriteFn = process.stdout.write.bind(process.stdout)) {
    this.writeFn = writeFn;
  }

  now(): number {
    return performance.now();
  }

  logQueued(entity: Entity, fieldName: string, r: Reactable): void {
    this.#log(
      green.bold(`${entity.toTaggedString()}`) + yellow(`.${fieldName}`),
      gray(`changed, queuing`),
      green.bold(`${entity.toTaggedString()}`) + yellow(maybeDotPath(r)) + yellow(r.name),
    );
  }

  logQueuedAll(entity: Entity, reason: string, r: Reactable): void {
    this.#log(
      green.bold(`${entity.toTaggedString()}`),
      gray(`${reason}, queuing`),
      green.bold(`${entity.toTaggedString()}`) + green(maybeDotPath(r)) + yellow(r.name),
    );
  }

  logStartingRecalc(em: EntityManager, kind: "reactables" | "reactiveQueries"): void {
    this.#log(
      white.bold(`Recalculating reactive ${kind === "reactiveQueries" ? "queries" : "fields"} values...`),
      this.#entityCount(em),
    );
  }

  logStartingValidate(em: EntityManager, todos: Record<string, Todo>): void {
    const count = Object.values(todos).reduce(
      (sum, t) => sum + t.inserts.length + t.updates.length + t.deletes.length,
      0,
    );
    this.#log(white.bold(`Validating from ${count} changed entities...`), this.#entityCount(em));
  }

  /** Logs completed walks in deterministic shortest-path order. */
  logWalks(walks: readonly (ReactionWalk | undefined)[], action: "recalc" | "validate"): void {
    const ordered = walks.filter((walk) => walk !== undefined).sort((a, b) => a.r.path.length - b.r.path.length);
    for (const { todo, r, entities } of ordered) {
      const from = todo[0].constructor.name;
      this.#log(
        " ", // indent
        gray(`Walked`),
        white(`${todo.length}`),
        green.bold(`${from}`) + green(`.${r.path.length === 0 ? "(self)" : r.path.join(".")}`),
        gray("paths, found"),
        white(`${entities.length}`),
        green.bold(`${r.cstr.name}`) + green(".") + yellow(r.name),
        gray(`to ${action}`),
      );
      if (entities.length > 0) {
        this.#log(
          "   ", // indent
          gray("["),
          todo.map((e) => e.toTaggedString()).join(" "),
          gray("] -> ["),
          maybeDedupe(entities)
            .map((e) => e.toTaggedString())
            .join(" "),
          gray("]"),
        );
      }
    }
  }

  /** After finding the RFs/RQFs/Reactions to recalc, we call their `.recalcSyncOrAsync` to update. */
  logLoadingStart(em: EntityManager, groups: readonly ReactiveActionGroup[]): void {
    let count = 0;
    for (const { entities } of groups) count += entities.length;
    this.#log(" ", gray("Loading"), String(count), gray("actions..."), this.#entityCount(em));
    const ordered = [...groups].sort((a, b) => a.r.path.length - b.r.path.length);
    // One group can mix subtypes (i.e. SmallPublisher and LargePublisher); split by concrete class name for logging.
    const byClassAndName = new Map<string, { className: string; r: Reactable; entities: Entity[] }>();
    for (const { r, entities } of ordered) {
      for (const entity of entities) {
        const className = entity.constructor.name;
        const key = `${className},${r.name}`;
        let entry = byClassAndName.get(key);
        if (!entry) byClassAndName.set(key, (entry = { className, r, entities: [] }));
        entry.entities.push(entity);
      }
    }
    for (const { className, r, entities } of byClassAndName.values()) {
      this.#log(
        "   ",
        green.bold(className) + green(".") + yellow(r.name),
        gray("-> ["),
        entities.map((e) => e.toTaggedString()).join(" "),
        gray("]"),
      );
    }
  }

  /** We've completed loading/evaling the reactions. */
  logLoadingEnd(em: EntityManager, millis: number): void {
    this.#log("   ", gray("took"), String(Math.floor(millis)), gray("millis"), this.#entityCount(em));
  }

  #entityCount(em: EntityManager): string {
    return gray("(em.entities=") + em.entities.length + gray(")");
  }

  #log(...line: string[]): void {
    this.writeFn(`${line.join(" ")}\n`);
  }
}

export function setReactionLogging(enabled: boolean): void;
export function setReactionLogging(logger: ReactionLogger): void;
export function setReactionLogging(arg: boolean | ReactionLogger): void {
  globalLogger = typeof arg === "boolean" ? (arg ? new ReactionLogger() : undefined) : arg;
}

function maybeDotPath(r: Reactable): string {
  return r.path.length > 0 ? `.${r.path.join(".")}.` : ".";
}

class NoopReactionLogger extends ReactionLogger {
  now(): number {
    return 0;
  }

  logQueued(entity: Entity, fieldName: string, r: Reactable): void {}

  logQueuedAll(entity: Entity, reason: string, r: Reactable): void {}

  logStartingRecalc(em: EntityManager, kind: "reactables" | "reactiveQueries"): void {}

  logStartingValidate(em: EntityManager, todos: Record<string, Todo>): void {}

  logWalks(walks: readonly (ReactionWalk | undefined)[], action: "recalc" | "validate"): void {}

  logLoadingStart(em: EntityManager, groups: readonly ReactiveActionGroup[]): void {}

  logLoadingEnd(em: EntityManager, millis: number): void {}
}

/** A shared no-op logger that avoids optional chaining in hot reaction paths. */
export const noopReactionLogger: ReactionLogger = new NoopReactionLogger();
