import { type Property, hasReactiveProperty } from "joist-orm";

import { TagCodegen, tagConfig as config } from "./entities";

export class Tag extends TagCodegen {
  // For testing that a cached count recalculates after a soft delete, even though its hint doesn't list `deletedAt`
  readonly numberOfBooks: Property<Tag, number> = hasReactiveProperty({ books: "title" }, (t) => t.books.get.length);
  // For testing that a cached count recalculates after a soft delete of a subtype, i.e. a `SmallPublisher`
  readonly numberOfPublishers: Property<Tag, number> = hasReactiveProperty(
    { publishers: "name" },
    (t) => t.publishers.get.length,
  );
}

// Example of a trigger for a many-to-many field
config.touchOnChange("books");

config.beforeFlush("books", (tag) => {
  // this is an arbritrary logic to identify that this hook fired on unit tests, the relevant logic here is the `tag.changes.fields.includes("books")`
  const firstBookTitle = tag.books.get?.[0]?.title ?? "";
  const shouldChangeTagName = firstBookTitle === "Tags Changed" || firstBookTitle.includes("To be changed by hook");
  if (tag.changes.fields.includes("books") && shouldChangeTagName) {
    tag.name = `Books Changed`;
  }
});

// For testing that review and commit replay do not duplicate entities created by dry-run beforeCreate hooks.
config.beforeCreate((tag) => {
  if (tag.name === "create sibling") tag.em.create(Tag, { name: "generated sibling" });
});
