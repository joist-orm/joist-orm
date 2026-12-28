import { ChildItemCodegen, childItemConfig as config } from "./entities";

export class ChildItem extends ChildItemCodegen {
  transientFields = {
    // For testing the `observeGroupName` reaction
    observedGroupNames: [] as (string | undefined)[],
  };
}

/** Ensure we're hooked up to the right parent group. */
config.addRule({ parentItem: "parentGroup", childGroup: "parentGroup" }, (ci) => {
  if (ci.parentItem.get.parentGroup.get !== ci.childGroup.get.parentGroup.get) {
    return "Mismatched parent groups";
  }
});

/** For testing reactions to an immutable field, when moving the item to a new group doesn't trigger the reaction. */
config.addReaction("observeGroupName", { childGroup_ro: "name" }, (ci) => {
  ci.transientFields.observedGroupNames.push(ci.childGroup.get.name);
});
