import { BaseEntity } from "joist-core";

import { type MatchedEntity } from "./toMatchEntity.ts";
export type { Context } from "./context.ts";
export { type ContextFn, makeRun, makeRunEach, newContext, run, runEach } from "./run.ts";
export { RunPlugin } from "./RunPlugin.ts";
export { seed, type SeedConfig } from "./seed.ts";
export { toMatchEntity } from "./toMatchEntity.ts";

export interface CustomMatcherResult {
  pass: boolean;
  message: () => string;
}

declare global {
  namespace jest {
    interface Matchers<R extends void | Promise<void>, T = {}> {
      toMatchEntity(expected: MatchedEntity<T>): CustomMatcherResult;
    }
  }
}
// @ts-ignore
declare module "expect" {
  interface Matchers<R extends void | Promise<void>, T = unknown> {
    toMatchEntity(expected: MatchedEntity<T>): CustomMatcherResult;
  }
}

// @ts-ignore
declare module "bun:test" {
  interface Matchers<T = unknown> {
    toMatchEntity(expected: MatchedEntity<T>): CustomMatcherResult;
  }
}

// @ts-ignore
declare module "vitest" {
  interface Matchers<R, T = {}> {
    toMatchEntity(expected: MatchedEntity<T>): R;
  }
  interface AsymmetricMatchersContaining {
    toMatchEntity(expected: MatchedEntity<any>): void;
  }
}

/**
 * A custom equality tester for Jest, i.e. install it like:
 *
 * ```
 * import { expect } from "@jest/globals";
 * expect.addEqualityTesters([areEntitiesEqual]);
 * ```
 *
 * This is necessary because Jest's `expect` uses deep equality for instances
 * of classes. An entity's only own keys hold the ORM's internal state, i.e.
 * `__relations`, because all domain properties are getters on the prototype.
 * Without this tester, Jest would walk that state, which reaches the whole
 * EntityManager, instead of comparing the two entities' identities.
 */
export function areEntitiesEqual(a: unknown, b: unknown) {
  if (a instanceof BaseEntity && b instanceof BaseEntity) {
    return a === b || (a.em !== b.em && !a.isNewEntity && !b.isNewEntity && a.id === b.id);
  } else if (typeof a === "string" && b instanceof BaseEntity) {
    return a === b.id;
  } else if (typeof b === "string" && a instanceof BaseEntity) {
    return b === a.id;
  } else {
    return undefined;
  }
}
