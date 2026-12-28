import { ReactiveField, hasReactiveField } from "joist-orm";

import { TaskThirdCodegen, taskThirdConfig as config } from "./entities";

/**
 * A third subtype, so `stiType` arrays can cover some subtypes but not all of them.
 * @generated TaskThird.md
 */
export class TaskThird extends TaskThirdCodegen {
  get syncDerived(): string | undefined {
    return "SyncDerivedThird";
  }

  readonly asyncDerived: ReactiveField<TaskThird, string | undefined> = hasReactiveField(
    { syncDerived: [], copiedFrom: "durationInDays" },
    (t) => `${t.syncDerived} AsyncDerived${t.copiedFrom.get ? ` (${t.copiedFrom.get.durationInDays})` : ""}`,
  );
}

/** For testing that a new entity calculates a ReactiveField instead of returning the field's default. */
config.setDefault("asyncDerived", "not calculated yet");
