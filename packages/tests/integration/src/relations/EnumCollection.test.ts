import { run } from "joist-test-utils";
import { del, insertPublisher, insertPublisherLogoColor, select } from "src/entities/inserts";
import { newEntityManager, numberOfQueries, queries, resetQueryCount } from "src/testEm";

import { Color, Publisher, SmallPublisher, newSmallPublisher } from "../entities";

describe("EnumCollection", () => {
  it("can save a new entity with an enum collection", async () => {
    const em = newEntityManager();
    newSmallPublisher(em, { name: "p1", logoColors: [Color.Red, Color.Blue] });
    await em.flush();
    expect(await select("publisher_logo_colors")).toMatchObject([
      { publisher_id: 1, logo_color_id: 1 },
      { publisher_id: 1, logo_color_id: 3 },
    ]);
  });

  it("can load an enum collection", async () => {
    await insertPublisher({ id: 1, name: "p1" });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 3 });
    const em = newEntityManager();
    const p = await em.load(Publisher, "p:1", "logoColors");
    expect(p.logoColors.get).toEqual([Color.Red, Color.Blue]);
  });

  it("throws when get is called while unloaded", async () => {
    await insertPublisher({ id: 1, name: "p1" });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
    const em = newEntityManager();
    const p = await em.load(Publisher, "p:1");
    expect(() => ((p as SmallPublisher).logoColors as any).get).toThrow("logoColors.get was called when not loaded");
  });

  it("can add and remove", async () => {
    await insertPublisher({ id: 1, name: "p1" });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
    const em = newEntityManager();
    const p = await em.load(SmallPublisher, "p:1", "logoColors");
    p.logoColors.add(Color.Green);
    p.logoColors.remove(Color.Red);
    expect(p.logoColors.get).toEqual([Color.Green]);
    await em.flush();
    expect(await select("publisher_logo_colors")).toMatchObject([{ publisher_id: 1, logo_color_id: 2 }]);
  });

  it("can set against a loaded collection", async () => {
    await insertPublisher({ id: 1, name: "p1" });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 2 });
    const em = newEntityManager();
    const p = await em.load(SmallPublisher, "p:1", "logoColors");
    p.logoColors.set([Color.Green, Color.Blue]);
    await em.flush();
    const em2 = newEntityManager();
    const p2 = await em2.load(Publisher, "p:1", "logoColors");
    expect(p2.logoColors.get).toEqual([Color.Green, Color.Blue]);
  });

  it("can set against an unloaded collection", async () => {
    await insertPublisher({ id: 1, name: "p1" });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 2 });
    const em = newEntityManager();
    const p = await em.load(SmallPublisher, "p:1");
    p.logoColors.set([Color.Blue]);
    await em.flush();
    expect(await select("publisher_logo_colors")).toMatchObject([{ publisher_id: 1, logo_color_id: 3 }]);
  });

  it("can check includes", async () => {
    await insertPublisher({ id: 1, name: "p1" });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
    const em = newEntityManager();
    const p = await em.load(SmallPublisher, "p:1");
    expect(await p.logoColors.includes(Color.Red)).toBe(true);
    expect(await p.logoColors.includes(Color.Blue)).toBe(false);
  });

  it("can filter by membership", async () => {
    await insertPublisher({ id: 1, name: "p1" });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
    await insertPublisher({ id: 2, name: "p2" });
    await insertPublisherLogoColor({ publisher_id: 2, logo_color_id: 3 });
    const em = newEntityManager();
    const ps = await em.find(Publisher, { logoColors: Color.Red });
    expect(ps.map((p) => p.name)).toEqual(["p1"]);
  });

  it("can filter by membership in a list", async () => {
    await insertPublisher({ id: 1, name: "p1" });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
    await insertPublisher({ id: 2, name: "p2" });
    await insertPublisherLogoColor({ publisher_id: 2, logo_color_id: 3 });
    await insertPublisher({ id: 3, name: "p3" });
    await insertPublisherLogoColor({ publisher_id: 3, logo_color_id: 2 });
    const em = newEntityManager();
    const ps = await em.find(Publisher, { logoColors: [Color.Red, Color.Blue] });
    expect(ps.map((p) => p.name)).toEqual(["p1", "p2"]);
  });

  it("lazily loads with a single query (no second table fetch)", async () => {
    await insertPublisher({ id: 1, name: "p1" });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 3 });
    const em = newEntityManager();
    const p = await em.load(SmallPublisher, "p:1");
    resetQueryCount();
    expect(await p.logoColors.load()).toEqual([Color.Red, Color.Blue]);
    expect(queries).toMatchInlineSnapshot(`
     [
       "SELECT "plc".* FROM publisher_logo_colors AS plc WHERE plc.publisher_id = ANY($1) ORDER BY plc.id ASC",
     ]
    `);
  });

  it("filters via the join table", async () => {
    await insertPublisher({ id: 1, name: "p1" });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
    const em = newEntityManager();
    resetQueryCount();
    await em.find(SmallPublisher, { logoColors: Color.Red });
    expect(queries).toMatchInlineSnapshot(`
     [
       "SELECT sp.*, sp_b0.*, sp.id as id FROM small_publishers AS sp LEFT OUTER JOIN publishers AS sp_b0 ON sp.id = sp_b0.id WHERE EXISTS (SELECT 1 FROM publisher_logo_colors AS plc WHERE sp.id = plc.publisher_id AND plc.logo_color_id = $1) ORDER BY sp.id ASC LIMIT $2",
     ]
    `);
  });

  it("can populate across multiple entities", async () => {
    await insertPublisher({ id: 1, name: "p1" });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 2 });
    await insertPublisher({ id: 2, name: "p2" });
    await insertPublisherLogoColor({ publisher_id: 2, logo_color_id: 3 });
    const em = newEntityManager();
    const ps = await em.find(Publisher, {}, { populate: "logoColors" });
    expect(ps[0].logoColors.get).toEqual([Color.Red, Color.Green]);
    expect(ps[1].logoColors.get).toEqual([Color.Blue]);
  });

  it("returns an empty array when there are no rows", async () => {
    await insertPublisher({ id: 1, name: "p1" });
    const em = newEntityManager();
    const p = await em.load(SmallPublisher, "p:1", "logoColors");
    expect(p.logoColors.get).toEqual([]);
  });

  it("populates an empty collection as loaded-and-empty", async () => {
    await insertPublisher({ id: 1, name: "p1" });
    const em = newEntityManager();
    const [p] = await em.find(Publisher, {}, { populate: "logoColors" });
    expect(p.logoColors.isLoaded).toBe(true);
    expect(p.logoColors.get).toEqual([]);
  });

  it("saving with an empty array writes no rows", async () => {
    const em = newEntityManager();
    newSmallPublisher(em, { name: "p1", logoColors: [] });
    await em.flush();
    expect(await select("publisher_logo_colors")).toEqual([]);
  });

  it("orders codes by enum id regardless of insertion order", async () => {
    await insertPublisher({ id: 1, name: "p1" });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 3 });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 2 });
    const em = newEntityManager();
    const p = await em.load(SmallPublisher, "p:1", "logoColors");
    expect(p.logoColors.get).toEqual([Color.Red, Color.Green, Color.Blue]);
  });

  it("dedupes duplicate codes when saving", async () => {
    const em = newEntityManager();
    newSmallPublisher(em, { name: "p1", logoColors: [Color.Red, Color.Red, Color.Blue] });
    await em.flush();
    expect(await select("publisher_logo_colors")).toMatchObject([
      { publisher_id: 1, logo_color_id: 1 },
      { publisher_id: 1, logo_color_id: 3 },
    ]);
  });

  it("ignores adding a color that is already present", async () => {
    await insertPublisher({ id: 1, name: "p1" });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
    const em = newEntityManager();
    const p = await em.load(SmallPublisher, "p:1", "logoColors");
    p.logoColors.add(Color.Red);
    expect(p.logoColors.get).toEqual([Color.Red]);
    resetQueryCount();
    await em.flush();
    expect(numberOfQueries).toBe(0);
    expect(await select("publisher_logo_colors")).toMatchObject([{ publisher_id: 1, logo_color_id: 1 }]);
  });

  it("adding then removing the same color before flush is a no-op", async () => {
    await insertPublisher({ id: 1, name: "p1" });
    const em = newEntityManager();
    const p = await em.load(SmallPublisher, "p:1", "logoColors");
    p.logoColors.add(Color.Red);
    p.logoColors.remove(Color.Red);
    expect(p.logoColors.get).toEqual([]);
    resetQueryCount();
    await em.flush();
    expect(numberOfQueries).toBe(0);
    expect(await select("publisher_logo_colors")).toEqual([]);
  });

  it("removing then re-adding a persisted color is a no-op", async () => {
    await insertPublisher({ id: 1, name: "p1" });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
    const em = newEntityManager();
    const p = await em.load(SmallPublisher, "p:1", "logoColors");
    p.logoColors.remove(Color.Red);
    p.logoColors.add(Color.Red);
    expect(p.logoColors.get).toEqual([Color.Red]);
    resetQueryCount();
    await em.flush();
    expect(numberOfQueries).toBe(0);
    expect(await select("publisher_logo_colors")).toMatchObject([{ publisher_id: 1, logo_color_id: 1 }]);
  });

  it("setting the same values issues no writes", async () => {
    await insertPublisher({ id: 1, name: "p1" });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 3 });
    const em = newEntityManager();
    const p = await em.load(SmallPublisher, "p:1", "logoColors");
    p.logoColors.set([Color.Red, Color.Blue]);
    resetQueryCount();
    await em.flush();
    expect(numberOfQueries).toBe(0);
  });

  it("removeAll clears the collection", async () => {
    await insertPublisher({ id: 1, name: "p1" });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 3 });
    const em = newEntityManager();
    const p = await em.load(SmallPublisher, "p:1", "logoColors");
    p.logoColors.removeAll();
    expect(p.logoColors.get).toEqual([]);
    await em.flush();
    expect(await select("publisher_logo_colors")).toEqual([]);
  });

  it("set([]) clears the collection", async () => {
    await insertPublisher({ id: 1, name: "p1" });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
    const em = newEntityManager();
    const p = await em.load(SmallPublisher, "p:1", "logoColors");
    p.logoColors.set([]);
    await em.flush();
    expect(await select("publisher_logo_colors")).toEqual([]);
  });

  it("cascades the join rows when the entity is deleted", async () => {
    await insertPublisher({ id: 1, name: "p1" });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 3 });
    const em = newEntityManager();
    const p = await em.load(SmallPublisher, "p:1");
    em.delete(p);
    await em.flush();
    expect(await select("publisher_logo_colors")).toEqual([]);
  });

  it("does not insert join rows for a new entity that is deleted before flush", async () => {
    const em = newEntityManager();
    const p = newSmallPublisher(em, { name: "p1", logoColors: [Color.Red] });
    em.delete(p);
    await em.flush();
    expect(await select("publisher_logo_colors")).toEqual([]);
  });

  it("drops pending changes when a loaded-and-mutated entity is deleted", async () => {
    await insertPublisher({ id: 1, name: "p1" });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
    const em = newEntityManager();
    const p = await em.load(SmallPublisher, "p:1", "logoColors");
    p.logoColors.add(Color.Green);
    p.logoColors.remove(Color.Red);
    em.delete(p);
    // Should not try to INSERT/DELETE join rows against the now-deleted publisher
    await em.flush();
    expect(await select("publisher_logo_colors")).toEqual([]);
  });

  it("returns a matching entity only once when multiple colors match", async () => {
    await insertPublisher({ id: 1, name: "p1" });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 3 });
    const em = newEntityManager();
    const ps = await em.find(Publisher, { logoColors: [Color.Red, Color.Blue] });
    expect(ps.map((p) => p.name)).toEqual(["p1"]);
  });

  it("batch loads multiple collections in a single query", async () => {
    await insertPublisher({ id: 1, name: "p1" });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
    await insertPublisher({ id: 2, name: "p2" });
    await insertPublisherLogoColor({ publisher_id: 2, logo_color_id: 3 });
    const em = newEntityManager();
    const [p1, p2] = await Promise.all([em.load(SmallPublisher, "p:1"), em.load(SmallPublisher, "p:2")]);
    resetQueryCount();
    const [c1, c2] = await Promise.all([p1.logoColors.load(), p2.logoColors.load()]);
    expect(numberOfQueries).toBe(1);
    expect(c1).toEqual([Color.Red]);
    expect(c2).toEqual([Color.Blue]);
  });

  describe("changes", () => {
    it("exposes added/removed/changed", async () => {
      await insertPublisher({ id: 1, name: "p1" });
      await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
      const em = newEntityManager();
      const p = await em.load(SmallPublisher, "p:1", "logoColors");
      p.logoColors.add(Color.Blue);
      p.logoColors.remove(Color.Red);
      expect(p.changes.logoColors.added).toEqual([Color.Blue]);
      expect(p.changes.logoColors.removed).toEqual([Color.Red]);
      expect(p.changes.logoColors.changed).toEqual([Color.Blue, Color.Red]);
      expect(p.changes.logoColors.hasChanged).toBe(true);
      expect(p.changes.logoColors.hasUpdated).toBe(true);
      expect(p.changes.fields).toEqual(["logoColors"]);
    });

    it("exposes the original values", async () => {
      await insertPublisher({ id: 1, name: "p1" });
      await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
      await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 3 });
      const em = newEntityManager();
      const p = await em.load(SmallPublisher, "p:1", "logoColors");
      p.logoColors.add(Color.Green);
      p.logoColors.remove(Color.Red);
      expect(await p.changes.logoColors.originalValues).toEqual([Color.Red, Color.Blue]);
    });

    it("is unchanged when not mutated", async () => {
      await insertPublisher({ id: 1, name: "p1" });
      await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
      const em = newEntityManager();
      const p = await em.load(SmallPublisher, "p:1", "logoColors");
      expect(p.changes.logoColors.hasChanged).toBe(false);
      expect(p.changes.logoColors.hasUpdated).toBe(false);
      expect(p.changes.fields).toEqual([]);
    });

    it("reports hasChanged but not hasUpdated for a new entity", async () => {
      const em = newEntityManager();
      const p = newSmallPublisher(em, { name: "p1", logoColors: [Color.Red] });
      expect(p.changes.logoColors.added).toEqual([Color.Red]);
      expect(p.changes.logoColors.removed).toEqual([]);
      expect(p.changes.logoColors.hasChanged).toBe(true);
      expect(p.changes.logoColors.hasUpdated).toBe(false);
      expect(await p.changes.logoColors.originalValues).toEqual([]);
    });

    it("reports no logoColors change on an unchanged publisher when another publisher edits its colors", async () => {
      // Given two persisted publishers that each have Red loaded in logoColors
      await insertPublisher({ id: 1, name: "p1" });
      await insertPublisher({ id: 2, name: "p2" });
      await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
      await insertPublisherLogoColor({ publisher_id: 2, logo_color_id: 1 });
      const em = newEntityManager();
      const [p1, p2] = await em.loadAll(SmallPublisher, ["p:1", "p:2"], "logoColors");
      // When the second publisher swaps Red for Blue
      p2.logoColors.remove(Color.Red);
      p2.logoColors.add(Color.Blue);
      // Then the first publisher reports no change while the second publisher reports logoColors
      expect(p1.changes.logoColors.hasChanged).toBe(false);
      expect(p1.changes.fields).toEqual([]);
      expect(p2.changes.logoColors.hasChanged).toBe(true);
      expect(p2.changes.fields).toEqual(["logoColors"]);
    });

    it("clears a logoColors change after a caller removes a color and flushes", async () => {
      // Given a persisted publisher with Red loaded in logoColors
      await insertPublisher({ id: 1, name: "p1" });
      await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
      const em = newEntityManager();
      const p = await em.load(SmallPublisher, "p:1", "logoColors");
      // When we remove Red and flush
      p.logoColors.remove(Color.Red);
      await em.flush();
      // Then the publisher reports no logoColors change after the flush completes
      expect(p.changes.logoColors.hasChanged).toBe(false);
      expect(p.changes.fields).toEqual([]);
      expect(p.changes.logoColors.removed).toEqual([]);
    });

    it("reports no logoColors change when a caller force-reloads after another writer deletes a color", async () => {
      // Given a persisted publisher with Red loaded in logoColors
      await insertPublisher({ id: 1, name: "p1" });
      await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
      const em = newEntityManager();
      const p = await em.load(SmallPublisher, "p:1", "logoColors");
      // And another writer deletes the color link in the database
      await del("publisher_logo_colors", 1);
      // When we force-reload the publisher's logoColors
      await p.populate({ hint: "logoColors", forceReload: true });
      // Then the publisher no longer has Red and reports no local change
      expect(p.logoColors.get).toEqual([]);
      expect(p.changes.logoColors.hasChanged).toBe(false);
      expect(p.changes.fields).toEqual([]);
      expect(p.changes.logoColors.removed).toEqual([]);
    });

    it("does not create JoinRows until a caller edits logoColors, and still updates a captured status", async () => {
      // Given a persisted publisher before Joist loads or edits publisher_logo_colors
      await insertPublisher({ id: 1, name: "p1" });
      const em = newEntityManager();
      const p = await em.load(SmallPublisher, "p:1");
      // When we capture p.changes.logoColors and check hasChanged and fields
      const status = p.changes.logoColors;
      expect(status.hasChanged).toBe(false);
      expect(p.changes.fields).toEqual([]);
      // Then the EntityManager still has no JoinRows for publisher_logo_colors
      expect((em as any).__api.getJoinRows("publisher_logo_colors")).toBeUndefined();
      // When we add Blue to logoColors
      p.logoColors.add(Color.Blue);
      // Then the captured status reports Blue
      expect(status.hasChanged).toBe(true);
      expect(status.added).toEqual([Color.Blue]);
      expect(p.changes.fields).toEqual(["logoColors"]);
    });
  });

  describe("reactions", () => {
    it("fires when a color is added to an existing publisher", async () => {
      await insertPublisher({ id: 1, name: "p1" });
      const em = newEntityManager();
      const p = await em.load(SmallPublisher, "p:1", "logoColors");
      p.logoColors.add(Color.Red);
      await em.flush();
      expect(p.transientFields.logoColorsReactionInvoked).toBeGreaterThan(0);
      expect(p.transientFields.observedLogoColors).toEqual([Color.Red]);
    });

    it("fires when a color is removed", async () => {
      await insertPublisher({ id: 1, name: "p1" });
      await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
      await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 3 });
      const em = newEntityManager();
      const p = await em.load(SmallPublisher, "p:1", "logoColors");
      p.logoColors.remove(Color.Red);
      await em.flush();
      expect(p.transientFields.observedLogoColors).toEqual([Color.Blue]);
    });

    it("fires when creating a publisher with colors", async () => {
      const em = newEntityManager();
      const p = newSmallPublisher(em, { name: "p1", logoColors: [Color.Blue] });
      await em.flush();
      expect(p.transientFields.logoColorsReactionInvoked).toBeGreaterThan(0);
      expect(p.transientFields.observedLogoColors).toEqual([Color.Blue]);
    });

    it("does not fire when an unrelated field changes", async () => {
      await insertPublisher({ id: 1, name: "p1" });
      await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
      const em = newEntityManager();
      const p = await em.load(SmallPublisher, "p:1");
      p.name = "p1b";
      await em.flush();
      expect(p.transientFields.logoColorsReactionInvoked).toBe(0);
    });
  });

  describe("clone", () => {
    it("is not copied by a shallow clone (same as other m2ms)", async () => {
      await insertPublisher({ id: 1, name: "p1" });
      await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
      const em = newEntityManager();
      const p = await em.load(SmallPublisher, "p:1", "logoColors");
      const p2 = await em.clone(p);
      expect(await p2.logoColors.load()).toEqual([]);
    });

    it("cannot be deep-cloned (same as other m2ms)", async () => {
      await insertPublisher({ id: 1, name: "p1" });
      await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
      const em = newEntityManager();
      const p = await em.load(SmallPublisher, "p:1", "logoColors");
      await expect(em.clone(p, { deep: { logoColors: {} } })).rejects.toThrow("Uncloneable relation: logoColors");
    });
  });

  describe("fork", () => {
    it("carries the collection into the forked em without pending changes", async () => {
      await insertPublisher({ id: 1, name: "p1" });
      await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
      await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 3 });
      const em = newEntityManager();
      await em.load(SmallPublisher, "p:1", "logoColors");
      const em2 = em.fork();
      resetQueryCount();
      const p2 = em2.getEntity("p:1") as SmallPublisher;
      // The collection is carried in-memory (no db hit)...
      expect((p2.logoColors as any).get).toEqual([Color.Red, Color.Blue]);
      expect(numberOfQueries).toBe(0);
      // ...and mirrored as already-persisted, so the fork sees no spurious inserts.
      expect((p2 as any).changes.logoColors.hasChanged).toBe(false);
    });
  });

  describe("importEntity", () => {
    // `em.importEntity` is the other caller (besides `em.fork`) of `EnumCollection.import`.
    it("imports a loaded collection across ems without pending changes", async () => {
      await insertPublisher({ id: 1, name: "p1" });
      await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
      await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 3 });
      const em1 = newEntityManager();
      const p1 = await em1.load(SmallPublisher, "p:1", "logoColors");
      const em2 = newEntityManager();
      resetQueryCount();
      const p2 = em2.importEntity(p1, "logoColors");
      expect(p2.logoColors.isLoaded).toBe(true);
      expect(p2.logoColors.get).toEqual([Color.Red, Color.Blue]);
      expect(numberOfQueries).toBe(0);
      // Mirrored as already-persisted, so the receiving em sees no spurious inserts.
      expect(p2.changes.logoColors.hasChanged).toBe(false);
    });
  });

  describe("run() / RunPlugin", () => {
    it.withCtx("mirrors add/remove into the original em's loaded collection", async (ctx) => {
      await insertPublisher({ id: 1, name: "p1" });
      await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
      // The original em has the collection loaded...
      const p = await ctx.em.load(SmallPublisher, "p:1", "logoColors");
      expect(p.logoColors.get).toEqual([Color.Red]);
      // ...a `run` block mutates it in its own em...
      await run(ctx, async (innerCtx) => {
        const ip = await innerCtx.em.load(SmallPublisher, "p:1", "logoColors");
        ip.logoColors.add(Color.Blue);
        ip.logoColors.remove(Color.Red);
        await innerCtx.em.flush();
      });
      // ...and the original em's already-loaded collection reflects it, without re-querying.
      resetQueryCount();
      expect(p.logoColors.get).toEqual([Color.Blue]);
      expect(numberOfQueries).toBe(0);
    });

    it.withCtx("mirrors a new entity's collection into the original em", async (ctx) => {
      const p = await run(ctx, async (innerCtx) => {
        const ip = newSmallPublisher(innerCtx.em, { name: "p1", logoColors: [Color.Green] });
        await innerCtx.em.flush();
        return ip;
      });
      expect(p.logoColors.get).toEqual([Color.Green]);
    });
  });

  describe("caching", () => {
    it("reuses the frozen array until set changes the collection", () => {
      // Given a publisher with a red logo
      const publisher = newSmallPublisher(newEntityManager(), { logoColors: [Color.Red] });
      // When we read its colors twice
      const colors = publisher.logoColors.get;
      // Then we get the same immutable list
      expect(publisher.logoColors.get).toBe(colors);
      expect(Object.isFrozen(colors)).toBe(true);
      // When the publisher replaces its logo colors
      publisher.logoColors.set([Color.Blue, Color.Green]);
      // Then the new list follows enum order
      expect(publisher.logoColors.get).toEqual([Color.Green, Color.Blue]);
    });

    it("reuses logo colors when a publisher changes name", () => {
      // Given a publisher with a red logo
      const publisher = newSmallPublisher(newEntityManager(), { logoColors: [Color.Red] });
      const colors = publisher.logoColors.get;
      // When the publisher changes name
      publisher.name = "New name";
      // Then the publisher keeps its color list
      expect(publisher.logoColors.get).toBe(colors);
    });
  });

  it("includes externally added values after a forced reload", async () => {
    // Given a publisher whose empty list of logo colors has been read
    await insertPublisher({ id: 1, name: "p1" });
    const publisher = await newEntityManager().load(SmallPublisher, "p:1", "logoColors");
    expect(publisher.logoColors.get).toEqual([]);
    // And another writer adds red
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
    // When the publisher reloads the collection
    await publisher.logoColors.load({ forceReload: true });
    // Then red appears in the list
    expect(publisher.logoColors.get).toEqual([Color.Red]);
  });

  it("shows the value on reload when another writer adds it back after we saw it missing", async () => {
    // Given a publisher whose logo includes red
    await insertPublisher({ name: "p1" });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
    const publisher = await newEntityManager().load(SmallPublisher, "p:1", "logoColors");
    // When another writer removes red and the publisher reloads
    await del("publisher_logo_colors", 1);
    await publisher.logoColors.load({ forceReload: true });
    // Then the logo has no colors
    expect(publisher.logoColors.get).toEqual([]);
    // When the writer adds red back
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
    await publisher.logoColors.load({ forceReload: true });
    // Then the publisher sees red again
    expect(publisher.logoColors.get).toEqual([Color.Red]);
  });

  it("saves the value when we add it back after reloading the collection without it", async () => {
    // Given a publisher whose logo includes red
    await insertPublisher({ name: "p1" });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
    const em = newEntityManager();
    const publisher = await em.load(SmallPublisher, "p:1", "logoColors");
    // And we reload the colors after another writer removes red
    await del("publisher_logo_colors", 1);
    await publisher.logoColors.load({ forceReload: true });
    // When we add red back
    publisher.logoColors.add(Color.Red);
    await em.flush();
    // Then Joist saves red as the publisher's only logo color
    expect(await select("publisher_logo_colors")).toMatchObject([{ publisher_id: 1, logo_color_id: 1 }]);
  });

  it("preserves pending additions while importing removals", async () => {
    // Given a publisher whose logo includes red
    await insertPublisher({ name: "p1" });
    await insertPublisherLogoColor({ publisher_id: 1, logo_color_id: 1 });
    const em = newEntityManager();
    const publisher = await em.load(SmallPublisher, "p:1", "logoColors");
    // And we add blue locally while another writer removes red
    publisher.logoColors.add(Color.Blue);
    await del("publisher_logo_colors", 1);
    const source = await newEntityManager().load(SmallPublisher, "p:1", "logoColors");
    // When we import the updated colors
    em.importEntity(source, "logoColors");
    // Then only our pending blue remains
    expect(publisher.logoColors.get).toEqual([Color.Blue]);
  });
});
