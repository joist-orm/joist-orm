import { assertLoaded, isLoaded } from "joist-orm";
import { Author, Publisher, SmallPublisher, newAuthor, newBook } from "src/entities";
import { insertAuthor, insertComment, insertPublisher } from "src/entities/inserts";
import { AfterWritePlugin } from "src/relations/AfterWritePlugin";
import { newEntityManager } from "src/testEm";

describe("AsyncProperty", () => {
  it("reuses a cached isLoaded check without rechecking its dependencies", () => {
    // Given two books by the same author
    const em = newEntityManager();
    const author = newAuthor(em);
    const first = newBook(em, { author });
    const second = newBook(em, { author });
    const checkCommentsLoaded = jest.spyOn(author.comments, "isLoaded", "get");
    // When both books check whether the author can list the latest comments
    isLoaded(first, { author: { latestComments: {} } });
    isLoaded(second, { author: { latestComments: {} } });
    // Then Joist checks whether the author's comments are loaded only once
    expect(checkCommentsLoaded).toHaveBeenCalledTimes(1);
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

  it("caches .get across repeated reads", () => {
    // Given Ann has her latest comments ready
    const em = newEntityManager();
    const ann = newAuthor(em, { firstName: "Ann" });
    const readComments = jest.spyOn(ann.comments, "get", "get");
    // When the caller reads her latest comments twice
    const first = ann.latestComments.get;
    const second = ann.latestComments.get;
    // Then Joist reuses the cached result without reading the comments collection again
    expect(second).toBe(first);
    expect(readComments).toHaveBeenCalledTimes(1);
  });

  it("recalculates .get when a field changes", () => {
    // Given Ann has cached her name with her mentor
    const em = newEntityManager();
    const ann = newAuthor(em, { firstName: "Ann" });
    expect(ann.nameWithMentor.get).toBe("Ann");
    // When Ann changes her first name
    ann.firstName = "Anne";
    // Then Joist recalculates her name
    expect(ann.nameWithMentor.get).toBe("Anne");
  });

  it("recalculates .get when populate force-reloads the property", async () => {
    // Given Ann has cached her latest comments
    await insertAuthor({ first_name: "Ann" });
    await insertComment({ text: "First", parent_author_id: 1 });
    const em = newEntityManager();
    const ann = await em.load(Author, "1", "latestComments");
    expect(ann.latestComments.get.map((c) => c.text)).toEqual(["First"]);
    // And another transaction adds a second comment
    await insertComment({ text: "Second", parent_author_id: 1 });
    // When Joist force-reloads her latest comments
    await em.populate(ann, { hint: "latestComments", forceReload: true });
    // Then her latest comments include both comments
    expect(ann.latestComments.get.map((c) => c.text)).toEqual(["First", "Second"]);
  });

  it("recalculates .get when a field changes, even if its callback updates a ReactiveField", async () => {
    // Given Ann has loaded her books
    await insertAuthor({ first_name: "Ann" });
    const em = newEntityManager();
    const ann = await em.load(Author, "1", ["books", "numberOfBooks", "nameWithBookCount"]);
    // And she has a new book, so reading her name with its count also updates `numberOfBooks`.
    // That update clears Joist's caches while the property is still calculating.
    newBook(em, { author: ann });
    expect(ann.nameWithBookCount.get).toBe("Ann (1)");
    // When Ann changes her first name
    ann.firstName = "Anna";
    // Then the property returns the new name
    expect(ann.nameWithBookCount.get).toBe("Anna (1)");
  });

  it("recalculates .get after flush saves new entities", async () => {
    // Given Ann has a new book
    await insertAuthor({ first_name: "Ann" });
    const em = newEntityManager();
    const ann = await em.load(Author, "1", "unsavedBooks");
    newBook(em, { author: ann });
    // And a plugin reads her unsaved books after Joist writes the book, but before Joist marks it as saved
    em.addPlugin(new AfterWritePlugin(() => void ann.unsavedBooks.get));
    // When Joist saves the book
    await em.flush();
    // Then Ann has no unsaved books
    expect(ann.unsavedBooks.get).toEqual([]);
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

  it("loads the value when a caller retries after a failed load", async () => {
    // Given a persisted publisher with one author
    await insertPublisher({ name: "p1" });
    await insertAuthor({ first_name: "a1", publisher_id: 1 });
    const em = newEntityManager();
    const p = await em.load(Publisher, "p:1");
    // And the first count query fails
    jest.spyOn(em, "findCount").mockRejectedValueOnce(new Error("temporary error"));
    await expect(p.numberOfAuthors.load()).rejects.toThrow("temporary error");
    // When the caller retries loading the author count
    const count = await p.numberOfAuthors.load();
    // Then Joist runs the query again and caches the result
    expect(count).toBe(1);
    assertLoaded(p, "numberOfAuthors");
    expect(p.numberOfAuthors.get).toBe(1);
  });

  it("ignores a superseded load when a flush resets the property in flight", async () => {
    // Given a persisted publisher whose first count query stays pending
    await insertPublisher({ name: "p1" });
    await insertAuthor({ first_name: "a1", publisher_id: 1 });
    const em = newEntityManager();
    const p = await em.load(Publisher, "p:1");
    let resolveStale!: (count: number) => void;
    jest.spyOn(em, "findCount").mockReturnValueOnce(
      new Promise<number>((resolve) => {
        resolveStale = resolve;
      }),
    );
    const staleLoad = p.numberOfAuthors.load();
    // When a second author is flushed while the first load is still in flight
    newAuthor(em, { publisher: p });
    await em.flush();
    // And the stale first query then resolves with the old count
    resolveStale(1);
    expect(await staleLoad).toBe(1);
    // Then the stale result leaves the property unloaded so the next load fetches the fresh count
    expect(p.numberOfAuthors.isLoaded).toBe(false);
    expect(await p.numberOfAuthors.load()).toBe(2);
  });
});
