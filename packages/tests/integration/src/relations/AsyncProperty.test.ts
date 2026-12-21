import { isLoaded } from "joist-orm";
import { Author, Publisher, SmallPublisher, newAuthor, newBook } from "src/entities";
import { insertAuthor, insertPublisher } from "src/entities/inserts";
import { newEntityManager } from "src/testEm";

describe("AsyncProperty", () => {
  it("caches isLoaded", () => {
    // Given two books by the same author
    const em = newEntityManager();
    const author = newAuthor(em);
    const first = newBook(em, { author });
    const second = newBook(em, { author });
    const readComments = jest.spyOn(author.comments, "get", "get");
    // When both books check whether the author can list the latest comments
    isLoaded(first, { author: { latestComments: {} } });
    isLoaded(second, { author: { latestComments: {} } });
    // Then Joist reads the collection once for the load check and skips building the list for each book
    expect(readComments).toHaveBeenCalledTimes(1);
  });

  it("rechecks a property when a reference changes", async () => {
    // Given Ann has loaded her latest comments
    await insertAuthor({ first_name: "Ann" });
    const em = newEntityManager();
    const ann = await em.load(Author, "1", "latestComments");
    // And Joist hasn't loaded the publisher's comments
    await insertPublisher({ name: "Press" });
    const publisher = await em.load(Publisher, "1");
    // When Ann joins the publisher
    ann.publisher.set(publisher);
    // Then her latest comments now depend on the publisher's unloaded comments
    expect(ann.latestComments.isLoaded).toBe(false);
  });

  it("reports a property as loaded after the caller loads its missing dependencies", async () => {
    // Given Ann's comments haven't loaded
    await insertAuthor({ first_name: "Ann" });
    const ann = await newEntityManager().load(Author, "1");
    // And Joist has already checked whether Ann can list her latest comments
    void ann.latestComments.isLoaded;
    // When Ann loads her comments directly
    await ann.comments.load();
    // Then Ann can list her latest comments
    expect(ann.latestComments.isLoaded).toBe(true);
  });

  it("can load recursive properties", async () => {
    await insertAuthor({ first_name: "m1" });
    await insertAuthor({ first_name: "a1", mentor_id: 1 });
    const em = newEntityManager();
    const [mentor, author] = await em.loadAll(Author, ["a:1", "a:2"]);
    const names = await Promise.all([mentor.nameWithMentor.load(), author.nameWithMentor.load()]);
    expect(names).toEqual(["m1", "m1a1"]);
  });

  it("can load recursive properties with populate", async () => {
    await insertAuthor({ first_name: "m1" });
    await insertAuthor({ first_name: "a1", mentor_id: 1 });
    const em = newEntityManager();
    const [mentor, author] = await em.loadAll(Author, ["a:1", "a:2"], "nameWithMentor");
    const names = [mentor.nameWithMentor.get, author.nameWithMentor.get];
    expect(names).toEqual(["m1", "m1a1"]);
  });

  it("throws when loading a new entity", async () => {
    const em = newEntityManager();
    const p = em.create(SmallPublisher, { name: "p1", city: "c1" });
    expect(() => p.numberOfAuthors.load()).toThrow("has not been flushed yet");
  });

  it("returns the count for persisted entities", async () => {
    const em = newEntityManager();
    const p = em.create(SmallPublisher, { name: "p1", city: "c1" });
    em.create(Author, { firstName: "a1", publisher: p });
    em.create(Author, { firstName: "a2", publisher: p });
    await em.flush();
    const result = await p.numberOfAuthors.load();
    expect(result).toBe(2);
  });

  it("caches the value until flush", async () => {
    const em = newEntityManager();
    const p = em.create(SmallPublisher, { name: "p1", city: "c1" });
    em.create(Author, { firstName: "a1", publisher: p });
    await em.flush();
    expect(await p.numberOfAuthors.load()).toBe(1);
    expect(p.numberOfAuthors.get).toBe(1);
    // Add another author and flush
    em.create(Author, { firstName: "a2", publisher: p });
    await em.flush();
    // After flush, the cached value is invalidated
    expect(p.numberOfAuthors.isLoaded).toBe(false);
    expect(await p.numberOfAuthors.load()).toBe(2);
  });

  it("throws if accessing get before load", async () => {
    const em = newEntityManager();
    const p = em.create(SmallPublisher, { name: "p1", city: "c1" });
    await em.flush();
    expect(() => p.numberOfAuthors.get).toThrow("AsyncProperty has not been loaded yet");
  });

  it("can be loaded via populate hint", async () => {
    const em = newEntityManager();
    const p = em.create(SmallPublisher, { name: "p1", city: "c1" });
    em.create(Author, { firstName: "a1", publisher: p });
    em.create(Author, { firstName: "a2", publisher: p });
    await em.flush();
    const loaded = await em.populate(p, "numberOfAuthors");
    expect(loaded.numberOfAuthors.get).toBe(2);
  });
});
