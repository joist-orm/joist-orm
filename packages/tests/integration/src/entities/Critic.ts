import { Property, ReactiveReference, hasAsyncReactiveReference, hasReactiveProperty } from "joist-orm";

import { CriticCodegen, PublisherGroup, Tag, criticConfig as config } from "./entities";

export class Critic extends CriticCodegen {
  public transientFields = {
    // For testing how often the nameTag AsyncReactiveReference reruns its lambda
    nameTagCalcInvoked: 0,
  };

  // For testing returning Reacted<...> from hasReactiveProperty
  readonly filteredGroup: Property<Critic, PublisherGroup | undefined> = hasReactiveProperty(
    "group",
    (c) => c.group.get,
  );

  // For testing an AsyncReactiveReference that finds or creates its target entity
  readonly nameTag: ReactiveReference<Critic, Tag, undefined> = hasAsyncReactiveReference("name", {}, (c) => {
    c.transientFields.nameTagCalcInvoked++;
    return c.em.findOrCreate(Tag, { name: c.name });
  });
}

/** For testing walking through subtype relations. */
config.addRule({ favoriteLargePublisher: "images" }, () => {});
