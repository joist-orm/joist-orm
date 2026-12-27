import { Plugin, sql } from "joist-orm";
import { Author, Child, SmallPublisher, newAuthorStat } from "src/entities";
import { insertAuthor, insertChild, insertPublisher, select, update } from "src/entities/inserts";
import { knex, newEntityManager } from "src/testEm";

describe("EntityManager.earlyCommit", () => {
  // Most of these tests use `Child` or `AuthorStat`, because they have no hooks, commit rules, or reactive fields.
  // Without those, `em.flush` doesn't wait for the writes before it sends the `COMMIT`.

  it("saves none of a flush's changes when one row has an optimistic lock collision", async () => {
    // Given two children that we've renamed
    await insertChild({ name: "c1" });
    await insertChild({ name: "c2" });
    const em = newEntityManager();
    const [c1, c2] = await em.find(Child, {}, { orderBy: { id: "ASC" } });
    c1.name = "c1 renamed";
    c2.name = "c2 renamed";
    // And a new child
    em.create(Child, { name: "c3" });
    // And another request has updated only the second child since we loaded it
    await update("children", { id: 2, updated_at: "2050-01-01" });
    // When we flush, then the error only has the second child's row
    await expect(em.flush()).rejects.toThrow(/^Oplock failure for children rows 2$/);
    // And the database still has both children's original names, and not the new child
    expect((await select("children")).map((row) => row.name)).toEqual(["c1", "c2"]);
  });

  it("rejects an update when another request has deleted the row", async () => {
    // Given a child that we've renamed
    await insertChild({ name: "c1" });
    const em = newEntityManager();
    const c1 = await em.load(Child, "child:1");
    c1.name = "c1 renamed";
    // And another request deleted the child since we loaded it
    await knex("children").where({ id: 1 }).delete();
    // When we flush, then we get an oplock error
    await expect(em.flush()).rejects.toThrow("Oplock failure for children rows 1");
  });

  it("saves nothing when the driver can't encode one of the flush's values", async () => {
    // Given a new author stat whose JSON can't be encoded, so the driver never sends its INSERT
    const em = newEntityManager();
    newAuthorStat(em, { json: newUnencodableValue() as object });
    // And SQL that inserts a tag when the transaction begins
    em.afterBeginSql(() => [sql`insert into tags (name, created_at, updated_at) values ('t1', now(), now())`]);
    // When we flush
    await expect(em.flush()).rejects.toThrow("cannot encode");
    // Then the tag isn't saved
    expect(await select("tags")).toEqual([]);
  });

  it("says how to install the oplock function when the database doesn't have it", async () => {
    // Given a child that we've renamed
    await insertChild({ name: "c1" });
    const em = newEntityManager();
    const c1 = await em.load(Child, "child:1");
    c1.name = "c1 renamed";
    // And a new child, whose insert is sent before the update
    em.create(Child, { name: "c2" });
    // And a database without the function, until the failed flush rolls this back
    em.afterBeginSql(() => [sql`drop function joist_oplock_failure`]);
    // When we flush
    const flushed = em.flush();
    // Then the error names the migration helper
    await expect(flushed).rejects.toThrow("add a migration that calls `createOplockFailureFunction(b)`");
  });

  it("doesn't blame the oplock function when a different function is missing", async () => {
    // Given an author whose array column we've changed
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    author.nickNames = ["n1"];
    // And a database without the function that we use for array columns, until the failed flush rolls this back
    em.afterBeginSql(() => [sql`drop function unnest_arrays`]);
    // When we flush, then the error names the function that is missing
    await expect(em.flush()).rejects.toThrow(/^function unnest_arrays\(/);
  });

  it("saves nothing when the driver can't encode an afterBeginSql value", async () => {
    // Given a new child
    const em = newEntityManager();
    em.create(Child, { name: "c1" });
    // And SQL whose value can't be encoded, so the driver never sends it
    em.afterBeginSql(() => [sql`select to_jsonb(${newUnencodableValue()}::jsonb)`]);
    // When we flush
    await expect(em.flush()).rejects.toThrow("cannot encode");
    // Then the child isn't saved
    expect(await select("children")).toEqual([]);
  });

  it("saves nothing when the COMMIT finds a broken foreign key", async () => {
    // Given a new child
    const em = newEntityManager();
    em.create(Child, { name: "c1" });
    // And SQL that inserts a book for an author that doesn't exist, which Postgres only checks when we commit
    em.afterBeginSql(() => [
      sql`insert into books (title, author_id, "order", notes, created_at, updated_at) values ('b1', 999, 1, 'n', now(), now())`,
    ]);
    // When we flush
    await expect(em.flush()).rejects.toThrow("violates foreign key constraint");
    // Then the child isn't saved
    expect(await select("children")).toEqual([]);
  });

  it("saves nothing when a plugin's afterWrite fails", async () => {
    // Given a new child
    const em = newEntityManager();
    em.create(Child, { name: "c1" });
    // And a plugin that fails after the flush has written the child
    class FailAfterWrite extends Plugin {
      afterWrite(): void {
        throw new Error("plugin failed");
      }
    }
    em.addPlugin(new FailAfterWrite());
    // When we flush
    await expect(em.flush()).rejects.toThrow("plugin failed");
    // Then the child isn't saved
    expect(await select("children")).toEqual([]);
  });

  it("runs a beforeCommit hook from the entity's base type", async () => {
    // Given a small publisher, whose base type `Publisher` has a `config.beforeCommit` hook
    await insertPublisher({ name: "p1" });
    const em = newEntityManager();
    const publisher = await em.load(SmallPublisher, "p:1");
    // When we change its city, which has no other work to run before the COMMIT
    publisher.city = "c2";
    await em.flush();
    // Then the hook ran
    expect(publisher.transientFields.changedInBeforeCommit).toEqual(["city", "updatedAt"]);
  });

  it("saves nothing when a beforeCommit hook fails", async () => {
    // Given a new child
    const em = newEntityManager();
    em.create(Child, { name: "c1" });
    // And a hook that fails after the flush has written the child
    em.beforeCommit(() => {
      throw new Error("hook failed");
    });
    // When we flush
    await expect(em.flush()).rejects.toThrow("hook failed");
    // Then the child isn't saved
    expect(await select("children")).toEqual([]);
  });

  it("rolls back an earlier flush when the em.transaction callback fails", async () => {
    // Given a transaction that flushes a new child, and then fails
    const em = newEntityManager();
    const result = em.transaction(async () => {
      em.create(Child, { name: "c1" });
      await em.flush();
      throw new Error("callback failed");
    });
    // When we wait for it to fail
    await expect(result).rejects.toThrow("callback failed");
    // Then the child isn't saved
    expect(await select("children")).toEqual([]);
  });
});

/** Returns a value that throws when a driver encodes it. Both drivers send objects as JSON. */
function newUnencodableValue(): unknown {
  return {
    toJSON() {
      throw new Error("cannot encode");
    },
  };
}
