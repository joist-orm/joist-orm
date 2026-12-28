import { type Property, hasReactiveProperty } from "joist-orm";

import { SmallPublisherGroupCodegen, smallPublisherGroupConfig as config } from "./entities";

export class SmallPublisherGroup extends SmallPublisherGroupCodegen {
  transientFields = {
    smallPublisherBeforeFlushRan: false,
    // For testing reactions to soft deletes of publishers, whose `group` cannot be updated
    observedPublishers: [] as string[][],
  };

  // For testing that a cached count recalculates after a soft delete, when the collection's members are
  // `SmallPublisher`s that inherit `deletedAt` from `Publisher`
  readonly numberOfPublishers: Property<SmallPublisherGroup, number> = hasReactiveProperty(
    { publishers: "name" },
    (g) => g.publishers.get.length,
  );
}

/** For testing reactions to soft deletes of publishers, whose `group` cannot be updated. */
config.addReaction("observePublishers", "publishers", (g) => {
  g.transientFields.observedPublishers.push(g.publishers.get.map((p) => p.name));
});
