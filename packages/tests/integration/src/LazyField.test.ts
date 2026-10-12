import { assertLoaded, getInstanceData, isLoaded } from "joist-orm";
import { ChildItem, ParentGroup, newChildItem } from "src/entities";
import { insertParentGroup } from "src/entities/inserts";
import { isSqlite, newEntityManager, queries, resetQueryCount } from "src/testEm";

describe("LazyField", () => {
  it("distinguishes an unloaded column from a loaded SQL NULL", async () => {
    // Given a ParentGroup with no optional bulk data
    await insertParentGroup({ name: "pg1" });
    // And a hydrated ParentGroup whose lazy column was excluded from the SELECT
    const em = newEntityManager();
    const pg = await em.load(ParentGroup, "parentGroup:1");
    const { data } = getInstanceData(pg);
    // When inspecting bulkData before loading the lazy column
    // Then the column is unloaded and has no cached value
    expect(pg.bulkData.isLoaded).toBe(false);
    expect("bulkData" in data).toBe(false);

    // When loading bulkData from its SQL NULL column
    // Then the field is loaded with an explicitly cached undefined
    expect(await pg.bulkData.load()).toBeUndefined();
    expect(pg.bulkData.isLoaded).toBe(true);
    expect("bulkData" in data).toBe(true);
    expect(data.bulkData).toBeUndefined();
    // And query tracking starts again after the first lazy load
    resetQueryCount();
    // When loading bulkData again
    // Then the cached undefined is returned without another query
    expect(await pg.bulkData.load()).toBeUndefined();
    expect(queries).toEqual([]);
  });

  it("is excluded from the entity's default SELECT", async () => {
    // Given a ParentGroup whose bulk data is stored but lazy
    await insertParentGroup({ name: "pg1", bulk_data: { key: "value" } });
    const em = newEntityManager();
    resetQueryCount();

    // When the ParentGroup is loaded without its bulk data
    const pg = await em.load(ParentGroup, "parentGroup:1");

    // Then the bulk-data column remains absent from the hydrated row
    expect("bulkData" in getInstanceData(pg).data).toBe(false);
    // The load lists columns explicitly and omits `bulk_data`
    if (!isSqlite)
      expect(queries).toMatchInlineSnapshot(`
     [
       "SELECT pg.id, pg.name, pg.created_at, pg.updated_at, pg.eager_embedding FROM parent_groups AS pg WHERE pg.id = ANY($1) ORDER BY pg.id ASC LIMIT $2",
     ]
    `);
  });

  it("stays unloaded when a SQL lens loads its entity", async () => {
    // Given ParentGroup pg1 has lazy bulkData and a ChildGroup with a ChildItem
    const setupEm = newEntityManager();
    newChildItem(setupEm, { childGroup: { parentGroup: { name: "pg1", bulkData: { key: "value" } } } });
    await setupEm.flush();
    const em = newEntityManager();
    const ci = await em.load(ChildItem, "ci:1");
    resetQueryCount();
    // When the caller loads pg1 from the ChildItem through a SQL lens
    const pg = await ci.load((c) => c.childGroup.parentGroup, { sql: true });
    // Then the lens query omits lazy columns and leaves bulkData unloaded
    expect(queries).toMatchInlineSnapshot(`
     [
       "SELECT pg.id, pg.name, pg.created_at, pg.updated_at, pg.eager_embedding, "ci".id as __source_id FROM parent_groups AS pg JOIN child_groups AS cg ON cg.parent_group_id = pg.id JOIN child_items AS ci ON ci.child_group_id = cg.id WHERE ci.id = ANY($1) ORDER BY pg.id ASC LIMIT $2",
     ]
    `);
    expect(pg.bulkData.isLoaded).toBe(false);
    expect(await pg.bulkData.load()).toEqual({ key: "value" });
  });

  it("throws if get is accessed before being loaded", async () => {
    await insertParentGroup({ name: "pg1", bulk_data: { key: "value" } });
    const em = newEntityManager();
    const pg = await em.load(ParentGroup, "parentGroup:1");
    expect(pg.bulkData.isLoaded).toBe(false);
    // `.get` isn't statically available until loaded (like AsyncProperty), so cast to prove it throws
    expect(() => (pg.bulkData as any).get).toThrow("bulkData has not been loaded yet");
  });

  it("can lazy load the column on demand", async () => {
    // Given a ParentGroup whose bulk data has not been loaded
    await insertParentGroup({ name: "pg1", bulk_data: { key: "value" } });
    const em = newEntityManager();
    const pg = await em.load(ParentGroup, "parentGroup:1");
    resetQueryCount();
    // When its bulk data is requested
    // Then the persisted value becomes available
    expect(await pg.bulkData.load()).toEqual({ key: "value" });
    // Which was a single SELECT of just the id + column
    if (!isSqlite)
      expect(queries).toMatchInlineSnapshot(`
     [
       "SELECT pg.id as id, pg.bulk_data FROM parent_groups AS pg WHERE pg.id = ANY($1) LIMIT $2",
     ]
    `);
  });

  it("can be populated and then accessed synchronously", async () => {
    await insertParentGroup({ name: "pg1", bulk_data: { key: "value" } });
    const em = newEntityManager();
    const pg = await em.load(ParentGroup, "parentGroup:1", "bulkData");
    expect(pg.bulkData.get).toEqual({ key: "value" });
  });

  it("does not re-query once loaded", async () => {
    await insertParentGroup({ name: "pg1", bulk_data: { key: "value" } });
    const em = newEntityManager();
    const pg = await em.load(ParentGroup, "parentGroup:1");
    await pg.bulkData.load();
    resetQueryCount();
    await pg.bulkData.load();
    expect(queries).toEqual([]);
  });

  it("batches lazy loads across multiple entities into one query", async () => {
    // Given two ParentGroups with different unloaded bulk data
    await insertParentGroup({ name: "pg1", bulk_data: { a: 1 } });
    await insertParentGroup({ name: "pg2", bulk_data: { a: 2 } });
    const em = newEntityManager();
    const [pg1, pg2] = await em.loadAll(ParentGroup, ["parentGroup:1", "parentGroup:2"]);
    resetQueryCount();
    // When both lazy columns are requested concurrently
    const [d1, d2] = await Promise.all([pg1.bulkData.load(), pg2.bulkData.load()]);

    // Then each ParentGroup receives its own bulk data
    expect(d1).toEqual({ a: 1 });
    expect(d2).toEqual({ a: 2 });
    // And the lazy-column batch loader uses one query on either backend
    expect(queries).toHaveLength(1);
    if (!isSqlite)
      expect(queries).toMatchInlineSnapshot(`
     [
       "SELECT pg.id as id, pg.bulk_data FROM parent_groups AS pg WHERE pg.id = ANY($1) LIMIT $2",
     ]
    `);
  });

  it("loads the column when a caller retries after a failed load", async () => {
    // Given a ParentGroup with bulk data in the database
    await insertParentGroup({ name: "pg1", bulk_data: { key: "value" } });
    const em = newEntityManager();
    const pg = await em.load(ParentGroup, "parentGroup:1");
    // And the first lazy-column query fails
    const spy = jest.spyOn(em.driver, "executeFind").mockRejectedValueOnce(new Error("temporary error"));
    try {
      await expect(pg.bulkData.load()).rejects.toThrow("temporary error");
      // When the caller retries loading bulkData
      const data = await pg.bulkData.load();
      // Then Joist runs the query again and loads the column
      expect(data).toEqual({ key: "value" });
      expect(pg.bulkData.isLoaded).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it("is immediately readable on a new entity without loading", async () => {
    const em = newEntityManager();
    const pg = em.create(ParentGroup, { name: "pg1", bulkData: { key: "value" }, requiredData: {} });
    // New entities keep the value in-memory, so there's nothing to lazy-load
    expect(pg.bulkData.isLoaded).toBe(true);
    expect((pg.bulkData as any).get).toEqual({ key: "value" });
  });

  it("can set the lazy column on create and persist it", async () => {
    const em = newEntityManager();
    em.create(ParentGroup, { name: "pg1", bulkData: { key: "value" }, requiredData: {} });
    await em.flush();
    // A fresh load excludes it, but populating makes it available
    const em2 = newEntityManager();
    const pg = await em2.load(ParentGroup, "parentGroup:1", "bulkData");
    expect(pg.bulkData.get).toEqual({ key: "value" });
  });

  it("can update the lazy column and flush it", async () => {
    await insertParentGroup({ name: "pg1", bulk_data: { key: "before" } });
    const em = newEntityManager();
    const pg = await em.load(ParentGroup, "parentGroup:1");
    pg.bulkData.set({ key: "after" });
    await em.flush();

    const em2 = newEntityManager();
    const pg2 = await em2.load(ParentGroup, "parentGroup:1", "bulkData");
    expect(pg2.bulkData.get).toEqual({ key: "after" });
  });

  it("can unset the lazy column without loading it", async () => {
    await insertParentGroup({ name: "pg1", bulk_data: { key: "before" } });
    const em = newEntityManager();
    const pg = await em.load(ParentGroup, "parentGroup:1");
    // The unloaded column also reads as undefined, but the set still registers as a change
    pg.bulkData.set(undefined);
    await em.flush();

    const em2 = newEntityManager();
    const pg2 = await em2.load(ParentGroup, "parentGroup:1", "bulkData");
    expect(pg2.bulkData.get).toBeUndefined();
  });

  it("can blind-overwrite and then unset the lazy column", async () => {
    await insertParentGroup({ name: "pg1", bulk_data: { key: "before" } });
    const em = newEntityManager();
    const pg = await em.load(ParentGroup, "parentGroup:1");
    // The unset must not look like a "revert" of the overwrite (the original db value is unknown)
    pg.bulkData.set({ key: "after" });
    pg.bulkData.set(undefined);
    await em.flush();

    const em2 = newEntityManager();
    const pg2 = await em2.load(ParentGroup, "parentGroup:1", "bulkData");
    expect(pg2.bulkData.get).toBeUndefined();
  });

  it("does not require an optional lazy column to be set on create", async () => {
    const em = newEntityManager();
    em.create(ParentGroup, { name: "pg1", requiredData: {} });
    await em.flush();
    const em2 = newEntityManager();
    const pg = await em2.load(ParentGroup, "parentGroup:1", "bulkData");
    expect(pg.bulkData.get).toBeUndefined();
  });

  describe("required (notNull) lazy columns", () => {
    it("requires the column to be set on create", async () => {
      const em = newEntityManager();
      // `requiredData` is a required opt at compile-time; omitting it fails validation at flush
      em.create(ParentGroup, { name: "pg1" } as any);
      await expect(em.flush()).rejects.toThrow("requiredData is required");
    });

    it("errors when unsetting the column on an existing entity", async () => {
      await insertParentGroup({ name: "pg1", required_data: { key: "value" } });
      const em = newEntityManager();
      const pg = await em.load(ParentGroup, "parentGroup:1");
      await pg.requiredData.load();
      pg.requiredData.set(undefined as any);
      await expect(em.flush()).rejects.toThrow("requiredData is required");
    });

    it("errors when unsetting a column that is not loaded", async () => {
      await insertParentGroup({ name: "pg1", required_data: { key: "value" } });
      const em = newEntityManager();
      const pg = await em.load(ParentGroup, "parentGroup:1");
      // Even though the unloaded column also reads as undefined, the set registers as a change
      pg.requiredData.set(undefined as any);
      await expect(em.flush()).rejects.toThrow("requiredData is required");
    });

    it("can blind-overwrite a column that is not loaded", async () => {
      await insertParentGroup({ name: "pg1", required_data: { key: "before" } });
      const em = newEntityManager();
      const pg = await em.load(ParentGroup, "parentGroup:1");
      // Setting a real value without loading first is fine, i.e. to avoid fetching a large blob just to replace it
      pg.requiredData.set({ key: "after" });
      // And the (unknown) original value doesn't leak the internal not-loaded marker
      expect(pg.changes.requiredData.hasChanged).toBe(true);
      expect(pg.changes.requiredData.originalValue).toBeUndefined();
      await em.flush();

      const em2 = newEntityManager();
      const pg2 = await em2.load(ParentGroup, "parentGroup:1", "requiredData");
      expect(pg2.requiredData.get).toEqual({ key: "after" });
    });

    it("does not false-fire required when the column is not loaded on an unrelated update", async () => {
      await insertParentGroup({ name: "pg1", required_data: { key: "value" } });
      const em = newEntityManager();
      const pg = await em.load(ParentGroup, "parentGroup:1");
      // Change only `name`; never load/touch the required lazy column
      pg.name = "renamed";
      await em.flush();
      // No false "required" error, and the value is preserved (excluded from the batch UPDATE)
      const em2 = newEntityManager();
      const pg2 = await em2.load(ParentGroup, "parentGroup:1", "requiredData");
      expect(pg2.name).toBe("renamed");
      expect(pg2.requiredData.get).toEqual({ key: "value" });
    });
  });

  it("preserves an unloaded lazy column when another entity in the batch updates it", async () => {
    await insertParentGroup({ name: "pg1", bulk_data: { key: "one" } });
    await insertParentGroup({ name: "pg2", bulk_data: { key: "two" } });
    const em = newEntityManager();
    const [pg1, pg2] = await em.loadAll(ParentGroup, ["parentGroup:1", "parentGroup:2"]);
    // pg1 loads + changes its lazy column; pg2 never loads it and changes only `name`
    await pg1.bulkData.load();
    pg1.bulkData.set({ key: "one-updated" });
    pg2.name = "pg2-updated";
    await em.flush();

    // pg2's bulk_data must be preserved, not nulled by pg1's lazy-column change sharing the batch
    const em2 = newEntityManager();
    const [r1, r2] = await em2.loadAll(ParentGroup, ["parentGroup:1", "parentGroup:2"], "bulkData");
    expect(r1.bulkData.get).toEqual({ key: "one-updated" });
    expect(r2.bulkData.get).toEqual({ key: "two" });
    expect(r2.name).toBe("pg2-updated");
  });

  it("preloads a lazy field declared in a validation rule hint", async () => {
    // Given a ParentGroup whose bulk data is stored in an unloaded lazy column
    await insertParentGroup({ name: "pg1", bulk_data: { key: "value" } });
    const em = newEntityManager();
    const pg = await em.load(ParentGroup, "parentGroup:1");
    // When another field changes, triggering a rule that watches both columns
    pg.requiredData.set({ key: "updated" });
    await em.flush();
    // Then the rule reads the persisted bulk data synchronously
    expect(pg.transientFields.observedBulkData).toEqual([{ key: "value" }]);
  });

  it("runs a validation rule when its lazy field changes", async () => {
    // Given a ParentGroup with persisted bulk data
    await insertParentGroup({ name: "pg1", bulk_data: { key: "before" } });
    const em = newEntityManager();
    const pg = await em.load(ParentGroup, "parentGroup:1");
    // When changing the bulk data
    pg.bulkData.set({ key: "after" });
    await em.flush();
    // Then the rule observes the changed bulk data
    expect(pg.transientFields.observedBulkData).toEqual([{ key: "after" }]);
  });

  it("changes an unloaded jsonb column even when set to its persisted value", async () => {
    // Given a ParentGroup with persisted bulk data that has not been loaded
    await insertParentGroup({ name: "pg1", bulk_data: { key: "value" } });
    const em = newEntityManager();
    const pg = await em.load(ParentGroup, "parentGroup:1");
    // When the bulk data is set to a deep-equal copy of the unloaded value
    pg.bulkData.set({ key: "value" });
    // Then the bulk data is changed, because its persisted value is unknown
    expect(pg.changes.bulkData.hasChanged).toBe(true);
  });

  it("does not update a column that was set before load to its persisted value", async () => {
    // Given a ParentGroup with persisted bulk data that has not been loaded
    await insertParentGroup({ name: "pg1", bulk_data: { key: "value" } });
    const em = newEntityManager();
    const pg = await em.load(ParentGroup, "parentGroup:1");
    // And the bulk data is set to a deep-equal copy without loading it
    pg.bulkData.set({ key: "value" });
    // And query tracking starts before the flush
    resetQueryCount();
    // When flushing
    await em.flush();
    // Then the flush loads the bulk data to compare it, and issues no UPDATE
    expect(queries).toMatchInlineSnapshot(`
     [
       "SELECT pg.id as id, pg.bulk_data FROM parent_groups AS pg WHERE pg.id = ANY($1) LIMIT $2",
     ]
    `);
  });

  it("does not run rules for a column that was set before load to its persisted value", async () => {
    // Given a ParentGroup with persisted bulk data that has not been loaded
    await insertParentGroup({ name: "pg1", bulk_data: { key: "value" } });
    const em = newEntityManager();
    const pg = await em.load(ParentGroup, "parentGroup:1");
    // And the bulk data is set to a deep-equal copy without loading it
    pg.bulkData.set({ key: "value" });
    // When flushing
    await em.flush();
    // Then the rule that watches the bulk data does not run
    expect(pg.transientFields.observedBulkData).toEqual([]);
  });

  it("reports the persisted value as the original value of a column that was set before load", async () => {
    // Given a ParentGroup with persisted bulk data that has not been loaded
    await insertParentGroup({ name: "pg1", bulk_data: { key: "before" } });
    const em = newEntityManager();
    const pg = await em.load(ParentGroup, "parentGroup:1");
    // And the bulk data is set to a different value without loading it
    pg.bulkData.set({ key: "after" });
    // When validating the change without saving it
    await em.flush({ dryRun: "validate" });
    // Then the original bulk data is the persisted value
    expect(pg.changes.bulkData.originalValue).toEqual({ key: "before" });
  });

  it("does not update a column that a hook set before load to its persisted value", async () => {
    // Given a ParentGroup with persisted bulk data that has not been loaded
    await insertParentGroup({ name: "pg1", bulk_data: { key: "value" } });
    const em = newEntityManager();
    const pg = await em.load(ParentGroup, "parentGroup:1");
    // And its name is changed
    pg.name = "pg2";
    // And its beforeFlush hook will set the bulk data to a deep-equal copy without loading it
    pg.transientFields.setBulkDataInFlush = { key: "value" };
    // And query tracking starts before the flush
    resetQueryCount();
    // When flushing
    await em.flush();
    // Then the UPDATE writes the name but not the bulk data
    expect(queries).toMatchInlineSnapshot(`
     [
       "SELECT pg.id as id, pg.bulk_data FROM parent_groups AS pg WHERE pg.id = ANY($1) LIMIT $2",
       "BEGIN;",
       "WITH data AS (SELECT unnest($1::int[]) as id, unnest($2::text[]) as name, unnest($3::timestamp with time zone[]) as updated_at, unnest($4::timestamptz[]) as __original_updated_at), updated AS (UPDATE parent_groups SET name = data.name, updated_at = data.updated_at FROM data WHERE parent_groups.id = data.id AND date_trunc('milliseconds', parent_groups.updated_at) = data.__original_updated_at RETURNING parent_groups.id) SELECT joist_oplock_failure('parent_groups', $1::int[], array_agg(id)) FROM updated HAVING count(*) <> cardinality($1::int[])",
       "COMMIT;",
     ]
    `);
  });

  it("does not update a SQL NULL column that was unset before load", async () => {
    // Given a ParentGroup with no bulk data, which has not been loaded
    await insertParentGroup({ name: "pg1" });
    const em = newEntityManager();
    const pg = await em.load(ParentGroup, "parentGroup:1");
    // And the bulk data is unset without loading it
    pg.bulkData.set(undefined);
    // And query tracking starts before the flush
    resetQueryCount();
    // When flushing
    await em.flush();
    // Then the flush loads the bulk data to compare it, and issues no UPDATE
    expect(queries).toMatchInlineSnapshot(`
     [
       "SELECT pg.id as id, pg.bulk_data FROM parent_groups AS pg WHERE pg.id = ANY($1) LIMIT $2",
     ]
    `);
  });

  it("stays loaded after flushing the entity", async () => {
    // Given an existing ParentGroup with loaded bulk data
    await insertParentGroup({ name: "pg1", bulk_data: { key: "before" } });
    const em = newEntityManager();
    const pg = await em.load(ParentGroup, "parentGroup:1", "bulkData");
    // When updating the entity and flushing
    pg.name = "pg2";
    pg.bulkData.set({ key: "after" });
    await em.flush();
    // Then the lazy column remains loaded with the flushed value and needs no reload query
    expect(pg.bulkData.isLoaded).toBe(true);
    expect(pg.bulkData.get).toEqual({ key: "after" });
    resetQueryCount();
    expect(await pg.bulkData.load()).toEqual({ key: "after" });
    expect(queries).toEqual([]);
  });

  it("marks a dependent property loaded after a caller loads the column directly", async () => {
    // Given a ParentGroup whose bulk data isn't loaded
    await insertParentGroup({ name: "pg1", bulk_data: { key: "value" } });
    const em = newEntityManager();
    const pg = await em.load(ParentGroup, "parentGroup:1");
    // And we already checked that the property watching bulkData isn't loaded
    expect(isLoaded(pg, "hasBulkData")).toBe(false);
    // When we load bulkData directly
    await pg.bulkData.load();
    // Then the property reports itself as loaded and sees the bulk data
    assertLoaded(pg, "hasBulkData");
    expect(pg.hasBulkData.get).toBe(true);
  });

  it("marks a dependent property loaded after a caller sets the unloaded column directly", async () => {
    // Given a ParentGroup whose bulk data isn't loaded
    await insertParentGroup({ name: "pg1", bulk_data: { key: "one" } });
    const em = newEntityManager();
    const pg = await em.load(ParentGroup, "parentGroup:1");
    // And we already checked that the property watching bulkData isn't loaded
    expect(isLoaded(pg, "hasBulkData")).toBe(false);
    // When we set the unloaded bulkData directly
    pg.bulkData.set({ key: "updated" });
    // Then the dependent property reports itself as loaded and sees the new value
    assertLoaded(pg, "hasBulkData");
    expect(pg.hasBulkData.get).toBe(true);
  });
});
