import { AsyncLocalStorage } from "async_hooks";

// Architectural rule: cross the trusted/untrusted boundary only at user-code <-> Joist entry points (public field
// getters, `Plugin*` relation subclasses, and `EntityManager` APIs like `em.populate`). Keep internal helpers and
// hot traversal paths (e.g. `loadHints.ts`, batchloaders) free of `isInTrustedContext()` or visibility branches so
// they operate on canonical state directly.
const trustedContext = new AsyncLocalStorage<boolean>();

/** Returns true if we're inside a trusted context, i.e. hooks, reactions, validations, or defaults. */
export function isInTrustedContext(): boolean {
  return trustedContext.getStore() === true;
}

/** Runs the given function within a trusted context. */
export function runInTrustedContext<T>(fn: () => T): T {
  // Skip allocating a new AsyncLocalStorage frame when the caller is already in a trusted context.
  if (isInTrustedContext()) return fn();
  return trustedContext.run(true, fn);
}

/** Runs caller-facing serialization without inheriting the flush pipeline's trusted access. */
export function runInUntrustedContext<T>(fn: () => T): T {
  // Skip allocating a new AsyncLocalStorage frame when the caller is already untrusted.
  if (!isInTrustedContext()) return fn();
  return trustedContext.run(false, fn);
}
