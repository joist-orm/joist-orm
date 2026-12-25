import {
  Author,
  SmallPublisher,
  SmallPublisherGroup,
  newSmallPublisher,
  newSmallPublisherGroup,
  newTag,
} from "src/entities";
import { insertAuthor, select, update } from "src/entities/inserts";
import { newEntityManager, queries } from "src/testEm";

describe("EntityManager.noTxn", () => {
  it("skips the BEGIN and COMMIT", async () => {
    // Given two new tags
    const em = newEntityManager();
    newTag(em, { name: "t1" });
    newTag(em, { name: "t2" });
    // When we flush them without a transaction
    await em.flush({ transaction: false });
    // Then we only assigned their ids and ran one INSERT
    expect(queries).toMatchInlineSnapshot(`
     [
       "select nextval('tags_id_seq') from generate_series(1, 2)",
       "WITH data AS (SELECT unnest($1::int[]) as id, unnest($2::citext[]) as name, unnest($3::timestamp with time zone[]) as created_at, unnest($4::timestamp with time zone[]) as updated_at) INSERT INTO tags (id, name, created_at, updated_at) SELECT * FROM data",
     ]
    `);
    // And the tags are saved
    expect(await select("tags")).toMatchObject([{ name: "t1" }, { name: "t2" }]);
  });

  it("inserts entity types in the order they were created", async () => {
    // Given a new publisher group, and then a new publisher in it
    const em = newEntityManager();
    const group = newSmallPublisherGroup(em, { name: "pg1" });
    newSmallPublisher(em, { name: "p1", group });
    // When we flush them without a transaction
    await em.flush({ transaction: false });
    // Then both are saved
    expect(await select("publisher_groups")).toMatchObject([{ id: 1, name: "pg1" }]);
    expect(await select("publishers")).toMatchObject([{ name: "p1", group_id: 1 }]);
  });

  it("fails when a child is created before its parent", async () => {
    // Given a new publisher, and then a new publisher group for it
    const em = newEntityManager();
    const publisher = em.create(SmallPublisher, { name: "p1", city: "c1" });
    publisher.group.set(em.create(SmallPublisherGroup, { name: "pg1" }));
    // When we flush them without a transaction
    const result = em.flush({ transaction: false });
    // Then Postgres rejects the publisher, because its group isn't saved yet
    await expect(result).rejects.toThrow("publishers_group_id_fkey");
  });

  it("keeps the new entities when a later UPDATE fails", async () => {
    // Given an author that we loaded and renamed
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    author.firstName = "a2";
    // And another request updated the author since then
    await update("authors", { id: 1, updated_at: new Date("2050-01-01T00:00:00Z") });
    // And a new tag
    newTag(em, { name: "t1" });
    // When we flush them without a transaction
    await expect(em.flush({ transaction: false })).rejects.toThrow("Oplock failure");
    // Then the tag is saved
    expect(await select("tags")).toMatchObject([{ name: "t1" }]);
  });

  it("rejects a dry run instead of saving its changes", async () => {
    // Given a new tag
    const em = newEntityManager();
    newTag(em, { name: "t1" });
    // When we ask for a dry run without a transaction to roll back
    await expect(em.flush({ transaction: false, dryRun: true })).rejects.toThrow("Dry runs");
    // Then the tag is not saved
    expect(await select("tags")).toEqual([]);
  });

  it("can still flush after it rejects a dry run", async () => {
    // Given a new tag
    const em = newEntityManager();
    newTag(em, { name: "t1" });
    // And we asked for a dry run without a transaction to roll back
    await expect(em.flush({ transaction: false, dryRun: true })).rejects.toThrow("Dry runs");
    // When we flush without the dry run
    await em.flush({ transaction: false });
    // Then the tag is saved
    expect(await select("tags")).toMatchObject([{ name: "t1" }]);
  });

  it("stays in the caller's transaction", async () => {
    // Given a caller that flushes a new tag inside a transaction
    const em = newEntityManager();
    const result = em.transaction(async () => {
      newTag(em, { name: "t1" });
      await em.flush({ transaction: false });
      // When the caller's transaction fails
      throw new Error("caller failed");
    });
    await expect(result).rejects.toThrow("caller failed");
    // Then Postgres rolled back the tag
    expect(await select("tags")).toEqual([]);
  });
});
