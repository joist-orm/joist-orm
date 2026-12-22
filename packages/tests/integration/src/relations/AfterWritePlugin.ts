import { Plugin } from "joist-orm";

/**
 * Runs a callback in the middle of `em.flush`, so that a test can cache a value before the flush finishes.
 *
 * The callback runs after Joist writes to the database, but before Joist marks new entities as saved.
 */
export class AfterWritePlugin extends Plugin {
  constructor(private readonly callback: () => void) {
    super();
  }

  afterWrite(): void {
    this.callback();
  }
}
