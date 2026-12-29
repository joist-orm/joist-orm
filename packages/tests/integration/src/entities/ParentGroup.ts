import { type AsyncMethod, type Property, hasReactiveAsyncMethod, hasReactiveProperty } from "joist-orm";

import { ParentGroupCodegen, parentGroupConfig as config } from "./entities";

export class ParentGroup extends ParentGroupCodegen {
  // For testing a reactive property that becomes loaded when its lazy column loads or is set directly
  readonly hasBulkData: Property<ParentGroup, boolean> = hasReactiveProperty({ bulkData: {} }, (pg) => {
    return pg.bulkData.get !== undefined;
  });

  // For testing `onInvalidate` running during `LazyField.set` after the column is marked loaded
  readonly bulkDataSummary: AsyncMethod<ParentGroup, [], boolean> = hasReactiveAsyncMethod(
    { bulkData: {} },
    (pg) => pg.bulkData.get !== undefined,
    { onInvalidate: (pg) => pg.transientFields.onBulkDataInvalidate?.() },
  );

  public transientFields = {
    observedBulkData: [] as (Object | undefined)[],
    onBulkDataInvalidate: undefined as (() => void) | undefined,
    onReaction: undefined as ((pg: ParentGroup) => void | Promise<void>) | undefined,
    setBulkDataInFlush: undefined as Object | undefined,
    reactions: {
      parentItemsUpdatedAt: 0,
    },
  };
}

// Testing reacting to updatedAt changes
config.addReaction({ parentItems: "updatedAt" }, (pg) => {
  pg.transientFields.reactions.parentItemsUpdatedAt += 1;
});

// Runs a test hook during a flush reaction using only a primitive hint (`"name"`), so it needs no async relation load
config.addReaction("onReaction", "name", (pg) => pg.transientFields.onReaction?.(pg));

// For testing the lazy field `bulkData` gets preloaded when another field in the rule is changed
config.addRule({ requiredData: {}, bulkData: {} }, (pg) => {
  pg.transientFields.observedBulkData.push(pg.bulkData.get);
});

// For testing a hook that sets the lazy field `bulkData` without loading it first
config.beforeFlush((pg) => {
  if (pg.transientFields.setBulkDataInFlush) {
    pg.bulkData.set(pg.transientFields.setBulkDataInFlush);
    pg.transientFields.setBulkDataInFlush = undefined;
  }
});
