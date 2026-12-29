import { Author, Critic, Tag, newCritic } from "src/entities";
import { insertAuthor, insertCritic, insertTag, select } from "src/entities/inserts";
import { newEntityManager } from "src/testEm";

describe("AsyncReactiveReference", () => {
  it("honors each caller's withDeleted option when they load the same stored tag", async () => {
    // Given a critic whose stored tag is in memory
    await insertTag({ name: "Ann" });
    await insertCritic({ name: "Ann", name_tag_id: 1 });
    const em = newEntityManager();
    const tag = await em.load(Tag, "t:1");
    const critic = await em.load(Critic, "c:1");
    // When two callers load the same tag
    const visible = critic.nameTag.load();
    const all = critic.nameTag.load({ withDeleted: true });
    // And we delete it before either load returns
    em.delete(tag);
    // Then only the caller who requested deleted tags receives it
    expect(await visible).toBeUndefined();
    expect(await all).toBe(tag);
  });

  it("creates its target with findOrCreate when one doesn't exist", async () => {
    // Given a new critic, and no tag with their name
    const em = newEntityManager();
    const c = newCritic(em, { name: "c1" });
    // When the critic is flushed
    await em.flush();
    // Then the critic points to a newly-created tag with their name
    expect(c.nameTag.get).toMatchEntity({ id: "t:1", name: "c1" });
  });

  it("persists the created target", async () => {
    // Given a new critic, and no tag with their name
    const em = newEntityManager();
    newCritic(em, { name: "c1" });
    // When the critic is flushed
    await em.flush();
    // Then the critic's row points to the new tag
    expect(await select("critics")).toMatchObject([{ id: 1, name: "c1", name_tag_id: 1 }]);
  });

  it("finds an existing target in the database", async () => {
    // Given a tag that already has the critic's name
    await insertTag({ name: "c1" });
    const em = newEntityManager();
    // And a new critic with that name
    const c = newCritic(em, { name: "c1" });
    // When the critic is flushed
    await em.flush();
    // Then the critic points to the existing tag, instead of a second "c1" tag
    expect(c.nameTag.get).toMatchEntity({ id: "t:1", name: "c1" });
  });

  it("shares a created target across entities in the same flush", async () => {
    // Given two new critics with the same name, and no tag with that name
    const em = newEntityManager();
    newCritic(em, { name: "c1" });
    newCritic(em, { name: "c1" });
    // When both critics are flushed
    await em.flush();
    // Then only one tag is created
    expect(await select("tags")).toMatchObject([{ id: 1, name: "c1" }]);
  });

  it("finds or creates a new target when its hint changes", async () => {
    // Given a critic that points to their name's tag
    await insertTag({ name: "c1" });
    await insertCritic({ name: "c1", name_tag_id: 1 });
    const em = newEntityManager();
    const c = await em.load(Critic, "c:1", "nameTag");
    // When the critic is renamed
    c.name = "c2";
    await em.flush();
    // Then the critic points to a newly-created tag with their new name
    expect(c.nameTag.get).toMatchEntity({ id: "t:2", name: "c2" });
  });

  it("finds or creates a new target when loaded after its hint changes", async () => {
    // Given a critic that points to their name's tag
    await insertTag({ name: "c1" });
    await insertCritic({ name: "c1", name_tag_id: 1 });
    const em = newEntityManager();
    const c = await em.load(Critic, "c:1");
    // And the critic is renamed, but not flushed
    c.name = "c2";
    // When the reference is loaded
    const tag = await c.nameTag.load();
    // Then it creates the new name's tag, like a ReactiveReference recalculates when loaded
    expect(tag).toMatchEntity({ name: "c2" });
  });

  it("cannot be accessed on a new entity before flush", async () => {
    // Given a new critic
    const em = newEntityManager();
    const c = newCritic(em, { name: "c1" });
    // When the reference is accessed before the critic is flushed
    // Then it fails because the target has not been found or created yet
    expect(() => c.nameTag.get).toThrow("Critic#1.nameTag has not been derived yet");
  });

  it("finds or creates its target from em.recalc", async () => {
    // Given a critic whose tag was never calculated, i.e. a newly-added column
    await insertCritic({ name: "c1" });
    const em = newEntityManager();
    const c = await em.load(Critic, "c:1");
    // When the critic is explicitly recalculated and flushed
    await em.recalc(c);
    await em.flush();
    // Then the critic's row points to a newly-created tag with their name
    expect(await select("critics")).toMatchObject([{ id: 1, name: "c1", name_tag_id: 1 }]);
  });

  it("returns the stored target when loaded without changes", async () => {
    // Given a critic that points to their name's tag
    await insertTag({ name: "c1" });
    await insertCritic({ name: "c1", name_tag_id: 1 });
    const em = newEntityManager();
    const c = await em.load(Critic, "c:1");
    // When the reference is loaded without the critic changing
    const tag = await c.nameTag.load();
    // Then it returns the stored tag
    expect(tag).toMatchEntity({ id: "t:1", name: "c1" });
  });

  it("does not rerun findOrCreate when loaded again without changes", async () => {
    // Given a critic that is renamed, and whose reference was loaded with the new name
    await insertTag({ name: "c1" });
    await insertCritic({ name: "c1", name_tag_id: 1 });
    const em = newEntityManager();
    const c = await em.load(Critic, "c:1");
    c.name = "c2";
    await c.nameTag.load();
    // When the reference is loaded again
    await c.nameTag.load();
    // Then it only found or created the tag the first time
    expect(c.transientFields.nameTagCalcInvoked).toBe(1);
  });

  it("populate uses the stored target even after its hint changes", async () => {
    // Given a critic that points to their name's tag
    await insertTag({ name: "c1" });
    await insertCritic({ name: "c1", name_tag_id: 1 });
    const em = newEntityManager();
    const c = await em.load(Critic, "c:1");
    // And the critic is renamed, but not flushed
    c.name = "c2";
    // When the reference is populated
    await em.populate(c, "nameTag");
    // Then it uses the stored tag, instead of finding or creating the new name's tag
    expect(c.transientFields.nameTagCalcInvoked).toBe(0);
  });

  it("reports itself as not fresh while dirty, and recalculates again after a second rename", async () => {
    // Given a critic pointing to their name's tag
    await insertTag({ name: "c1" });
    await insertCritic({ name: "c1", name_tag_id: 1 });
    const em = newEntityManager();
    const c = await em.load(Critic, "c:1", "nameTag");
    // When the critic is renamed without loading nameTag yet
    c.name = "c2";
    // Then nameTag stays loaded with the stored tag, but reports itself as not fresh
    expect(c.nameTag.isLoaded).toBe(true);
    expect((c.nameTag as any).isLoadedForRecalc).toBe(false);
    // When we load nameTag
    await c.nameTag.load();
    // Then nameTag reports itself as fresh with the new tag
    expect((c.nameTag as any).isLoadedForRecalc).toBe(true);
    expect(c.nameTag.get).toMatchEntity({ name: "c2" });
    // When the critic is renamed a second time
    c.name = "c3";
    // Then CacheManager clears the cached recalc flag so load recalculates again
    expect((c.nameTag as any).isLoadedForRecalc).toBe(false);
    await c.nameTag.load();
    expect(c.nameTag.get).toMatchEntity({ name: "c3" });
  });

  it("keeps a recalculated reference fresh across unrelated loads and writes", async () => {
    // Given a critic whose nameTag has recalculated for their new name
    await insertAuthor({ first_name: "a1" });
    await insertTag({ name: "c1" });
    await insertCritic({ name: "c1", name_tag_id: 1 });
    const em = newEntityManager();
    const c = await em.load(Critic, "c:1");
    c.name = "c2";
    await c.nameTag.load();
    expect(c.transientFields.nameTagCalcInvoked).toBe(1);
    // When an unrelated author loads and changes their name
    const a = await em.load(Author, "a:1");
    a.firstName = "a2";
    // Then the critic's nameTag stays loaded and fresh without rerunning findOrCreate
    expect(c.nameTag.isLoaded).toBe(true);
    expect((c.nameTag as any).isLoadedForRecalc).toBe(true);
    expect(await c.nameTag.load()).toMatchEntity({ name: "c2" });
    expect(c.transientFields.nameTagCalcInvoked).toBe(1);
  });
});
