import { cannotBeUpdated } from "joist-orm";

import { ChildGroupCodegen, childGroupConfig as config } from "./entities";

export class ChildGroup extends ChildGroupCodegen {
  transientFields = {
    // For testing hooks that set an immutable field on a new entity that no `update` reactable watches
    nameInBeforeCreate: undefined as string | undefined,
  };
}

/** For testing `ChildItem`'s `observeGroupName` reaction to an immutable field. */
config.addRule(cannotBeUpdated("name"));

config.beforeCreate((cg) => {
  if (cg.transientFields.nameInBeforeCreate) cg.name = cg.transientFields.nameInBeforeCreate;
});
