import { type Property, hasReactiveProperty } from "joist-orm";

import { SmallPublisherGroupCodegen, smallPublisherGroupConfig as config } from "./entities";

export class SmallPublisherGroup extends SmallPublisherGroupCodegen {
  // For testing that a cached count recalculates after a soft delete, when the collection's members are
  // `SmallPublisher`s that inherit `deletedAt` from `Publisher`
  readonly numberOfPublishers: Property<SmallPublisherGroup, number> = hasReactiveProperty(
    { publishers: "name" },
    (g) => g.publishers.get.length,
  );
}

// remove once you have actual rules/hooks
config.placeholder();
