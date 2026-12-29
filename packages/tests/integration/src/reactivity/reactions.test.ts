import { expect } from "@jest/globals";
import {
  type Entity,
  type EntityMetadata,
  type MaybeAbstractEntityConstructor,
  Plugin,
  getInstanceData,
  getMetadata,
} from "joist-orm";
import {
  Author,
  Book,
  BookReview,
  ChildGroup,
  ChildItem,
  Image,
  ImageType,
  LargePublisher,
  ParentGroup,
  ParentItem,
  Publisher,
  SmallPublisher,
  SmallPublisherGroup,
  Tag,
  TaskItem,
  TaskNew,
  TaskOld,
  User,
  newAuthor,
  newBook,
  newBookReview,
  newChildItem,
  newLargePublisher,
  newParentGroup,
  newParentItem,
  newPublisher,
  newSmallPublisher,
} from "src/entities";
import {
  insertAuthor,
  insertAuthorToTag,
  insertBook,
  insertBookReview,
  insertLargePublisher,
  insertPublisher,
  insertSmallPublisher,
  insertSmallPublisherGroup,
  insertTag,
  insertTask,
  insertTaskItem,
  insertUser,
  select,
} from "src/entities/inserts";
import { jan1 } from "src/testDates";
import { newEntityManager } from "src/testEm";

describe("reactions", () => {
  it.withCtx("creates the right internal reactions", async () => {
    const fn = expect.any(Function);
    expect(getInternalReactions(Author)).toMatchObject([
      { name: "direct", hint: "firstName", fn, runOnce: false },
      { name: "m2o", hint: { publisher: "name" }, fn, runOnce: false },
      { name: "o2m", hint: { mentees: "firstName" }, fn, runOnce: false },
      { name: "m2m", hint: { tags: "name" }, fn, runOnce: false },
      { name: "rf", hint: "search", fn, runOnce: false },
      { name: "rr", hint: "rootMentor", fn, runOnce: false },
      { name: "setViaHook", hint: "graduated", fn, runOnce: false },
      { name: "deleteTag", hint: "graduated", fn, runOnce: false },
      { name: "immutable", hint: { publisher: "type" }, fn, runOnce: false },
      { name: "observeNickNames", hint: "nickNames", fn, runOnce: false },
      { name: "runOnce", hint: "nickNames", fn, runOnce: true },
      { name: expect.stringMatching(/^Author.ts:\d+$/), hint: "ssn", fn, runOnce: false },
    ]);
    expect(getInternalReactions(User)).toMatchObject([{ name: "poly", hint: { favoritePublisher: "name" }, fn }]);
  });

  it.withCtx("creates the right reaction targets", async () => {
    // Given reactions configured on authors, publishers, and their subtypes
    const fn = expect.any(Function);
    // When their hints are reversed to the entities that trigger them
    // Then Publisher changes trigger the applicable author and publisher reactions
    expect(getReactions(Publisher)).toMatchObject([
      {
        kind: "reaction",
        cstr: Author,
        fields: ["name"],
        path: ["authors"],
        source: Publisher,
        reactivity: "update",
        name: "m2o",
        fn,
      },
      {
        kind: "reaction",
        cstr: Author,
        fields: ["type"],
        path: ["authors"],
        source: Publisher,
        reactivity: "immutable",
        name: "immutable",
        fn,
      },
      {
        kind: "reaction",
        cstr: Publisher,
        fields: ["name"],
        path: [],
        source: Publisher,
        reactivity: "update",
        name: "ctiHintIsolation",
        fn,
      },
      {
        kind: "reaction",
        cstr: Publisher,
        fields: ["logoColors"],
        path: [],
        source: Publisher,
        reactivity: "update",
        name: "logoColorsReaction",
        fn,
      },
    ]);
    // When SmallPublisher-specific hints are reversed
    // Then its changes trigger the user's publisher reaction, and its group's reaction
    expect(getReactions(SmallPublisher)).toMatchObject([
      {
        kind: "reaction",
        cstr: User,
        fields: ["name"],
        path: ["users"],
        source: SmallPublisher,
        reactivity: "update",
        name: "poly",
        fn,
      },
      {
        kind: "reaction",
        cstr: SmallPublisherGroup,
        fields: ["deletedAt"],
        path: ["group"],
        source: SmallPublisher,
        reactivity: "update",
        name: "observePublishers",
        fn,
      },
      {
        kind: "reaction",
        cstr: SmallPublisherGroup,
        fields: ["group"],
        path: ["group"],
        source: SmallPublisher,
        reactivity: "immutable",
        name: "observePublishers",
        fn,
      },
    ]);
    // When LargePublisher-specific hints are reversed
    // Then its name changes trigger the user's publisher reaction
    expect(getReactions(LargePublisher)).toMatchObject([
      {
        kind: "reaction",
        cstr: User,
        fields: ["name"],
        path: ["users"],
        source: LargePublisher,
        reactivity: "update",
        name: "poly",
        fn,
      },
    ]);
    // When tag name hints are reversed
    // Then tags trigger their authors' reactions
    expect(getReactions(Tag)).toMatchObject([
      {
        kind: "reaction",
        cstr: Author,
        fields: ["name"],
        path: ["authors"],
        source: Tag,
        reactivity: "update",
        name: "m2m",
        fn,
      },
    ]);
    // When parent-item hints are reversed
    // Then item changes trigger their group's reaction
    expect(getReactions(ParentItem).filter((r) => r.cstr === ParentGroup)).toMatchObject([
      {
        kind: "reaction",
        cstr: ParentGroup,
        fields: ["parentGroup", "updatedAt"],
        path: ["parentGroup"],
        source: ParentItem,
        reactivity: "update",
        name: expect.stringMatching(/^ParentGroup.ts:\d+$/),
        fn,
        runOnce: false,
      },
    ]);
    // When author hints are reversed
    // Then each author field triggers the applicable author reactions
    expect(getReactions(Author)).toMatchObject([
      {
        kind: "reaction",
        cstr: Author,
        fields: ["firstName"],
        path: [],
        source: Author,
        reactivity: "update",
        name: "direct",
        fn,
        runOnce: false,
      },
      {
        kind: "reaction",
        cstr: Author,
        fields: ["publisher"],
        path: [],
        source: Author,
        reactivity: "update",
        name: "m2o",
        fn,
        runOnce: false,
      },
      {
        kind: "reaction",
        cstr: Author,
        fields: [],
        path: [],
        source: Author,
        reactivity: "update",
        name: "o2m",
        fn,
        runOnce: false,
      },
      {
        kind: "reaction",
        cstr: Author,
        fields: ["mentor", "deletedAt", "firstName"],
        path: ["mentor"],
        source: Author,
        reactivity: "update",
        name: "o2m",
        fn,
        runOnce: false,
      },
      {
        kind: "reaction",
        cstr: Author,
        fields: ["tags"],
        path: [],
        source: Author,
        reactivity: "update",
        name: "m2m",
        fn,
        runOnce: false,
      },
      {
        kind: "reaction",
        cstr: Author,
        fields: ["search"],
        path: [],
        source: Author,
        reactivity: "update",
        name: "rf",
        fn,
        runOnce: false,
      },
      {
        kind: "reaction",
        cstr: Author,
        fields: ["rootMentor"],
        path: [],
        source: Author,
        reactivity: "update",
        name: "rr",
        fn,
        runOnce: false,
      },
      {
        kind: "reaction",
        cstr: Author,
        fields: ["graduated"],
        path: [],
        source: Author,
        reactivity: "update",
        name: "setViaHook",
        fn,
        runOnce: false,
      },
      {
        kind: "reaction",
        cstr: Author,
        fields: ["graduated"],
        path: [],
        source: Author,
        reactivity: "update",
        name: "deleteTag",
        fn,
        runOnce: false,
      },
      {
        kind: "reaction",
        cstr: Author,
        fields: ["publisher"],
        path: [],
        source: Author,
        reactivity: "update",
        name: "immutable",
        fn,
        runOnce: false,
      },
      {
        kind: "reaction",
        cstr: Author,
        fields: ["nickNames"],
        path: [],
        source: Author,
        reactivity: "update",
        name: "observeNickNames",
        fn,
        runOnce: false,
      },
      {
        kind: "reaction",
        cstr: Author,
        fields: ["nickNames"],
        path: [],
        source: Author,
        reactivity: "update",
        name: "runOnce",
        fn,
        runOnce: true,
      },
      {
        kind: "reaction",
        cstr: Author,
        fields: ["ssn"],
        path: [],
        source: Author,
        reactivity: "update",
        name: expect.stringMatching(/^Author.ts:\d+$/),
        fn,
        runOnce: false,
      },
      {
        kind: "reaction",
        cstr: Book,
        fields: ["firstName"],
        path: ["books"],
        source: Author,
        reactivity: "read-only",
        name: "Book.ts:139",
        fn,
        runOnce: false,
      },
    ]);
  });

  it.withCtx("only runs explicitly triggered reactions when updating", async ({ em }) => {
    // Given an author
    await insertAuthor({ first_name: "a1" });
    const a = await em.load(Author, "a:1");
    // And then we update firstName
    a.firstName = "new name";
    await em.flush();
    // Then only the direct field reaction should run
    expect(a.transientFields.reactions).toEqual({
      direct: 1,
      immutable: 0,
      m2m: 0,
      m2o: 0,
      o2m: 0,
      rf: 1, // this is indirectly dependent on firstName, so it will run too
      rr: 0,
      setViaHook: 0,
      afterMetadata: 0,
      runOnce: 0,
      observedNickNames: [],
      observedPublishers: [],
    });
  });

  it.withCtx("manually runs a named reaction", async ({ em }) => {
    await insertAuthor({ first_name: "a1" });
    await insertAuthor({ id: 2, first_name: "a2" });
    const authors = await em.find(Author, {}, { orderBy: { id: "ASC" } });

    await em.recalc(authors, "direct");

    expect(authors.map((a) => a.transientFields.reactions.direct)).toEqual([1, 1]);
    expect(authors.map((a) => a.transientFields.reactions.m2o)).toEqual([0, 0]);
  });

  it.withCtx("loads a manually-run reaction's hint", async ({ em }) => {
    await insertPublisher({ name: "p1" });
    await insertAuthor({ first_name: "a1", publisher_id: 1 });
    const author = await em.load(Author, "a:1");

    await em.recalc(author, "m2o");

    expect(author.transientFields.reactions.m2o).toBe(1);
    expect(author.transientFields.reactions.observedPublishers).toMatchEntity([{ id: "p:1" }]);
  });

  it.withCtx("rejects an unknown manually-run reaction", async ({ em }) => {
    await insertAuthor({ first_name: "a1" });
    const author = await em.load(Author, "a:1");

    await expect(em.recalc(author, "missing")).rejects.toThrow("Reaction 'missing' not found on Author");
    expect(author.transientFields.reactions.direct).toBe(0);
  });

  it.withCtx("runs all reactions on create", async ({ em }) => {
    // Given a new author
    const a = newAuthor(em);
    // When we flush
    await em.flush();
    // Then we run all the reactions
    expect(a.transientFields.reactions).toMatchEntity({
      direct: 1,
      immutable: 1,
      m2m: 1,
      m2o: 1,
      o2m: 1,
      rf: 2, // this runs on the initial loop due to being created, then again after search changes in the second loop
      rr: 1,
      setViaHook: 1,
      afterMetadata: 1,
      runOnce: 1,
      observedNickNames: ["a1"],
      observedPublishers: [undefined],
    });
    // And when we trigger another flush where the author is no longer new
    em.touch(a);
    await em.flush();
    // Then they shouldn't run again
    expect(a.transientFields.reactions).toMatchEntity({
      direct: 1,
      immutable: 1,
      m2m: 1,
      m2o: 1,
      o2m: 1,
      rf: 2,
      rr: 1,
      setViaHook: 1,
      afterMetadata: 1,
      runOnce: 1,
      observedNickNames: ["a1"],
      observedPublishers: [undefined],
    });
  });

  it.withCtx("reactions can observe sync defaults", async ({ em }) => {
    // Given a new book that is created
    const b = newBook(em);
    // And the default was immediately applied
    expect(b.notes).toBe("Notes for title");
    // But the reaction does not immediately run
    expect(b.transientFields.reactions.observedNotes).toEqual([]);
    // When we flush
    await em.flush();
    // Then the reaction runs & observes the default value
    expect(b.transientFields.reactions.observedNotes).toEqual(["Notes for title"]);
  });

  it.withCtx("reactions can observe async defaults", async ({ em }) => {
    // Given a new author w/a publisher
    const a = em.create(Author, { firstName: "a1", publisher: newPublisher(em) });
    // And the default was not applied yet
    expect(a.nickNames).toBe(undefined);
    // And nor was the reaction ran
    expect(a.transientFields.reactions.observedNickNames).toEqual([]);
    // When we flush
    await em.flush();
    // Then the reaction technically runs first (with RF field calcs) and observes
    // no nickNames, but then the nickName is set/mutated, the reaction runs again
    expect(a.transientFields.reactions.observedNickNames).toEqual(["", "a1,aL"]);
  });

  it.withCtx("runs reaction triggered by a hook", async ({ em }) => {
    // Given an author with a reaction that is triggered by a hook
    const a = newAuthor(em);
    await em.flush();
    // And the reaction runs b/c all reactions run on create
    expect(a.transientFields.reactions.setViaHook).toBe(1);
    // When we cause graduated to update
    em.touch(a);
    a.transientFields.setGraduatedInFlush = true;
    await em.flush();
    // Then the reaction runs again
    expect(a.transientFields.reactions.setViaHook).toBe(2);
  });

  it.withCtx("runs reactions added via afterMetadata", async ({ em }) => {
    // Given an author
    await insertAuthor({ first_name: "a1" });
    const a = await em.load(Author, "a:1");
    // When we change their ssn
    a.ssn = "new ssn";
    await em.flush();
    // Then it runs the reaction added in afterMetadata
    expect(a.transientFields.reactions.afterMetadata).toBe(1);
  });

  it.withCtx("runs reactions on parent of an immutable field", async ({ em }) => {
    // Given an author with a publisher
    await insertPublisher({ name: "p1" });
    await insertPublisher({ id: 2, name: "p2" });
    await insertAuthor({ first_name: "a1", publisher_id: 1 });
    const a = await em.load(Author, "a:1");
    const p2 = await em.load(Publisher, "p:2");
    // When we change the publisher
    a.publisher.set(p2);
    await em.flush();
    // Then the reaction runs
    expect(a.transientFields.reactions.immutable).toBe(1);
    // And when we clear the publisher
    a.publisher.set(undefined);
    await em.flush();
    // Then the reaction runs again
    expect(a.transientFields.reactions.immutable).toBe(2);
  });

  it.withCtx(
    "runs reactions on a parent when a child with an immutable foreign key is soft-deleted",
    async ({ em }) => {
      // Given an existing group with two publishers, whose `group` cannot be updated
      await insertSmallPublisherGroup({ id: 1, name: "g1" });
      await insertSmallPublisher({ id: 1, name: "p1", group_id: 1 });
      await insertSmallPublisher({ id: 2, name: "p2", group_id: 1 });
      const group = await em.load(SmallPublisherGroup, "pg:1");
      const p1 = await em.load(SmallPublisher, "p:1");
      // When we soft-delete one publisher
      p1.deletedAt = new Date();
      await em.flush();
      // Then the group's reaction runs, and only sees the other publisher
      expect(group.transientFields.observedPublishers).toEqual([["p2"]]);
    },
  );

  it.withCtx(
    "runs reactions when a hook sets an immutable field on a new entity without other reactions",
    async (ctx) => {
      // Given an existing item
      newChildItem(ctx.em);
      await ctx.em.flush();
      const em = newEntityManager();
      const item = await em.load(ChildItem, "ci:1", { childGroup: ["childGroup", "parentGroup"] });
      const { childGroup, parentGroup } = item.childGroup.get;
      // And we move the item to a new group. This doesn't run any reactions, because `ChildItem` only watches the
      // group's `name`, and marks `childGroup` as read-only.
      const group = em.create(ChildGroup, { childGroup: childGroup.get, parentGroup: parentGroup.get });
      item.childGroup.set(group);
      // And a `beforeCreate` hook sets the new group's name, which cannot be updated
      group.transientFields.nameInBeforeCreate = "g2";
      // When we flush
      await em.flush();
      // Then the item's reaction sees the new name
      expect(item.transientFields.observedGroupNames).toEqual(["g2"]);
    },
  );

  describe("m2o reactions", () => {
    it.withCtx("run on set", async ({ em }) => {
      // Given an Author
      await insertPublisher({ name: "p1" });
      await insertAuthor({ first_name: "a1" });
      const p = await em.load(Publisher, "p:1");
      const a = await em.load(Author, "a:1");
      expect(a.transientFields.reactions.m2o).toBe(0);
      // When we set the publisher
      a.publisher.set(p);
      await em.flush();
      // Then the reaction runs
      expect(a.transientFields.reactions.m2o).toBe(1);
    });

    it.withCtx("run on unset", async ({ em }) => {
      // Given an Author with a publisher
      await insertPublisher({ name: "p1" });
      await insertAuthor({ first_name: "a1", publisher_id: 1 });
      const p = await em.load(Publisher, "p:1");
      const a = await em.load(Author, "a:1");
      expect(a.transientFields.reactions.m2o).toBe(0);
      // When we unset the publisher
      a.publisher.set(undefined);
      await em.flush();
      // Then the reaction runs
      expect(a.transientFields.reactions.m2o).toBe(1);
    });

    it.withCtx("run on change", async ({ em }) => {
      // Given an Author with a publisher
      await insertPublisher({ name: "p1" });
      await insertAuthor({ first_name: "a1", publisher_id: 1 });
      const p = await em.load(Publisher, "p:1");
      const a = await em.load(Author, "a:1");
      expect(a.transientFields.reactions.m2o).toBe(0);
      // When we unset the publisher
      p.name = "p2";
      await em.flush();
      // Then the reaction runs
      expect(a.transientFields.reactions.m2o).toBe(1);
    });

    it.withCtx("run when m2o is set and reverted to original within a hook during flush", async ({ em }) => {
      // Given an Author with publisher p1
      await insertPublisher({ name: "p1" });
      await insertPublisher({ id: 2, name: "p2" });
      await insertAuthor({ first_name: "a1", publisher_id: 1 });
      const [p1, p2] = await em.loadAll(Publisher, ["p:1", "p:2"]);
      const a = await em.load(Author, "a:1");
      expect(a.transientFields.reactions.m2o).toBe(0);
      // When we modify the publisher but then expect it to be reverted
      a.publisher.set(p2);
      a.transientFields.setPublisherInFlush = p1;
      await em.flush();
      // Then the reaction saw both the changed & restored value
      expect(a.transientFields.reactions.observedPublishers).toMatchEntity([p2, p1]);
    });

    it.withCtx("run on delete", async ({ em }) => {
      // Given an Author with a publisher
      await insertPublisher({ name: "p1" });
      await insertAuthor({ first_name: "a1", publisher_id: 1 });
      const p = await em.load(Publisher, "p:1");
      const a = await em.load(Author, "a:1");
      expect(a.transientFields.reactions.m2o).toBe(0);
      // When we delete the publisher
      em.delete(p);
      await em.flush();
      // Then the reaction runs
      expect(a.transientFields.reactions.m2o).toBe(1);
    });

    it.withCtx("skips hard-deleted and soft-deleted books when walking a loaded o2m collection", async ({ em }) => {
      // Given an author with three persisted books in the loaded books collection
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "bActive", author_id: 1 });
      await insertBook({ title: "bSoft", author_id: 1 });
      await insertBook({ title: "bHard", author_id: 1 });
      const a1 = await em.load(Author, "a:1", "books");
      const [bActive, bSoft, bHard] = a1.books.get;
      // And the caller soft-deletes one book and hard-deletes another
      bSoft.softDelete();
      em.delete(bHard);
      // When the author's first name changes
      a1.firstName = "a1 updated";
      await em.flush();
      // Then only the active book runs its reactive rule
      expect(bActive.transientFields.firstNameRuleInvoked).toBe(1);
      expect(bSoft.transientFields.firstNameRuleInvoked).toBe(0);
      expect(bHard.transientFields.firstNameRuleInvoked).toBe(0);
    });
  });

  describe("o2m reactions", () => {
    it.withCtx("run on add", async ({ em }) => {
      // Given an Author with a mentee and another author without a mentor
      await insertAuthor({ first_name: "a1" });
      await insertAuthor({ first_name: "a2", mentor_id: 1 });
      await insertAuthor({ first_name: "a3" });
      const a1 = await em.load(Author, "a:1");
      const a3 = await em.load(Author, "a:3");
      expect(a1.transientFields.reactions.o2m).toBe(0);
      // When we add a mentee to the author
      a1.mentees.add(a3);
      await em.flush();
      // Then it runs the reaction
      expect(a1.transientFields.reactions.o2m).toBe(1);
    });

    it.withCtx("run on remove", async ({ em }) => {
      // Given an Author with two mentees
      await insertAuthor({ first_name: "a1" });
      await insertAuthor({ first_name: "a2", mentor_id: 1 });
      await insertAuthor({ first_name: "a3", mentor_id: 1 });
      const a1 = await em.load(Author, "a:1", "mentees");
      const a3 = await em.load(Author, "a:3");
      expect(a1.transientFields.reactions.o2m).toBe(0);
      // When we remove a mentee
      a1.mentees.remove(a3);
      await em.flush();
      // Then it runs the reaction
      expect(a1.transientFields.reactions.o2m).toBe(1);
    });

    it.withCtx("run on delete", async ({ em }) => {
      // Given an Author with two mentees
      await insertAuthor({ first_name: "a1" });
      await insertAuthor({ first_name: "a2", mentor_id: 1 });
      await insertAuthor({ first_name: "a3", mentor_id: 1 });
      const a1 = await em.load(Author, "a:1");
      const a3 = await em.load(Author, "a:3");
      expect(a1.transientFields.reactions.o2m).toBe(0);
      // When we delete a mentee
      em.delete(a3);
      await em.flush();
      // Then it runs the reaction
      expect(a1.transientFields.reactions.o2m).toBe(1);
    });

    it.withCtx("run on change", async ({ em }) => {
      // Given an Author with two mentees
      await insertAuthor({ first_name: "a1" });
      await insertAuthor({ first_name: "a2", mentor_id: 1 });
      await insertAuthor({ first_name: "a3", mentor_id: 1 });
      const a1 = await em.load(Author, "a:1", "mentees");
      const a3 = await em.load(Author, "a:3");
      expect(a1.transientFields.reactions.o2m).toBe(0);
      // When we change a mentee
      a3.firstName = "new name";
      await em.flush();
      // Then it runs the reaction
      expect(a1.transientFields.reactions.o2m).toBe(1);
    });

    it.withCtx("do not trigger over reactivity on change", async ({ em }) => {
      // Given an Author with two mentees
      await insertAuthor({ first_name: "a1" });
      await insertAuthor({ first_name: "a2", mentor_id: 1 });
      await insertAuthor({ first_name: "a3", mentor_id: 1 });
      const a1 = await em.load(Author, "a:1", "mentees");
      const [a2, a3] = a1.mentees.get;
      expect(a1.transientFields.reactions.o2m).toBe(0);
      expect(a2.transientFields.reactions.o2m).toBe(0);
      expect(a3.transientFields.reactions.o2m).toBe(0);
      // When we change a mentee
      a3.firstName = "new name";
      await em.flush();
      // Then it runs the reaction only on the mentor
      expect(a1.transientFields.reactions.o2m).toBe(1);
      expect(a2.transientFields.reactions.o2m).toBe(0);
      expect(a3.transientFields.reactions.o2m).toBe(0);
    });

    it.withCtx("updates both authors when an existing book moves to a new unsaved author", async ({ em }) => {
      // Given a persisted author who owns a book
      await insertAuthor({ first_name: "a1", number_of_books: 1, search: "a:1 a1 b1" });
      await insertBook({ title: "b1", author_id: 1 });
      const a1 = await em.load(Author, "a:1");
      const b1 = await em.load(Book, "b:1");
      // And a new unsaved author
      const a2 = newAuthor(em, { firstName: "a2" });
      // When the book moves to the new author and changes its title
      b1.author.set(a2);
      b1.title = "b1 renamed";
      await em.flush();
      // Then the previous author recalculates without the book and the new author includes it
      expect(a1.numberOfBooks.get).toBe(0);
      expect(a1.search.get).toBe("a:1 a1");
      expect(a2.numberOfBooks.get).toBe(1);
      expect(a2.search.get).toBe(`${a2.id} a2 b1 renamed`);
    });

    it.withCtx("updates an unloaded previous author when a book moves to another author", async ({ em }) => {
      // Given two persisted authors, where the EntityManager holds only the second author and the first author's book
      await insertAuthor({ first_name: "a1", number_of_books: 1, search: "a:1 a1 b1" });
      await insertAuthor({ first_name: "a2", number_of_books: 0, search: "a:2 a2" });
      await insertBook({ title: "b1", author_id: 1 });
      const a2 = await em.load(Author, "a:2");
      const b1 = await em.load(Book, "b:1");
      // When the book moves from the unloaded author to the loaded author
      b1.author.set(a2);
      await em.flush();
      // Then both the previous author and the new author recalculate their derived fields
      expect(await select("authors")).toMatchObject([
        { id: 1, number_of_books: 0, search: "a:1 a1" },
        { id: 2, number_of_books: 1, search: "a:2 a2 b1" },
      ]);
      expect(a2.numberOfBooks.get).toBe(1);
      expect(a2.search.get).toBe("a:2 a2 b1");
    });

    it.withCtx("keeps a soft-deleted m2o target and skips a hard-deleted target", async ({ em }) => {
      // Given a soft-deleted author and an active author, each with a book whose author reference stays uncreated
      await insertAuthor({ first_name: "aSoft", deleted_at: jan1, search: "a:1 aSoft b1" });
      await insertAuthor({ first_name: "aHard", search: "a:2 aHard b2" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertBook({ title: "b2", author_id: 2 });
      const [aSoft, aHard] = await em.loadAll(Author, ["a:1", "a:2"]);
      const [b1, b2] = await em.find(Book, {}, { orderBy: { id: "ASC" } });
      // And the caller hard-deletes the active author before flushing
      em.delete(aHard);
      // When both books change their titles
      b1.title = "b1 updated";
      b2.title = "b2 updated";
      await em.flush();
      // Then the soft-deleted author recalculates its search field while the hard-deleted author does not
      expect(aSoft.search.get).toBe("a:1 aSoft b1 updated");
      expect(aHard.transientFields.reactions.rf).toBe(0);
    });

    it.withCtx("reports only the denied read when an earlier book's author also fails to load", async ({ em }) => {
      // Given two books whose authors are not loaded
      await insertAuthor({ first_name: "a1" });
      await insertAuthor({ first_name: "a2" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertBook({ title: "b2", author_id: 2 });
      const [b1, b2] = await em.loadAll(Book, ["b:1", "b:2"]);
      // And a plugin that rejects every author query and denies reading the second book's author
      em.addPlugin(
        new (class extends Plugin {
          beforeFind(meta: EntityMetadata): void {
            if (meta.type === "Author") throw new Error("Cannot query authors");
          }

          beforeGetField(entity: Entity, field: string): void {
            if (entity === b2 && field === "author") throw new Error("Cannot read author");
          }
        })(),
      );
      // When both books change their titles, so the flush looks for each book's author
      b1.title = "b1 updated";
      b2.title = "b2 updated";
      const flush = em.flush();
      // Then the flush rejects with the denied read
      await expect(flush).rejects.toThrow("Cannot read author");
      // And the first author's failed load does not become an unhandled rejection, which would fail this test
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  });

  describe("o2m updatedAt reactions", () => {
    it.withCtx("run when updatedAt is bumped by a child update", async (ctx) => {
      const { em } = ctx;
      // Given a ParentGroup with a ParentItem
      const pg = newParentGroup(em);
      const pi = newParentItem(em, { parentGroup: pg });
      await em.flush();
      pg.transientFields.reactions.parentItemsUpdatedAt = 0;
      // When we change the child so its updatedAt is bumped by flush
      pi.name = "pi2";
      await em.flush();
      // Then the parent reaction watching parentItems.updatedAt runs
      expect(pg.transientFields.reactions.parentItemsUpdatedAt).toBe(1);
    });

    it.withCtx("run when updatedAt is bumped by touch", async (ctx) => {
      const { em } = ctx;
      // Given a ParentGroup with a ParentItem
      const pg = newParentGroup(em);
      const pi = newParentItem(em, { parentGroup: pg });
      await em.flush();
      pg.transientFields.reactions.parentItemsUpdatedAt = 0;
      // When we touch the child so its updatedAt is bumped by flush
      em.touch(pi);
      await em.flush();
      // Then the parent reaction watching parentItems.updatedAt runs
      expect(pg.transientFields.reactions.parentItemsUpdatedAt).toBe(1);
    });
  });

  describe("m2m reactions", () => {
    it.withCtx("run on add", async ({ em }) => {
      // Given an Author with a tag
      await insertAuthor({ first_name: "a1" });
      await insertTag({ name: "t1" });
      await insertTag({ name: "t2" });
      await insertAuthorToTag({ author_id: 1, tag_id: 1 });
      const a = await em.load(Author, "a:1");
      const t = await em.load(Tag, "t:2");
      expect(a.transientFields.reactions.m2m).toBe(0);
      // When we add another tag to the author
      a.tags.add(t);
      await em.flush();
      // Then it runs the reaction
      // Note: there is an issue with the way we handle unloaded m2m relations that causes this to run twice.  We get
      // queued by the initial add, and then again when maybeApplyAddedAndRemovedBeforeLoaded is called when the
      // reaction itself populates the field.  This is a bug that we should fix, but it's ok for now because reactions
      // should be idempotent so it's just a performance issue.
      expect(a.transientFields.reactions.m2m).toBe(2);
    });

    it.withCtx("run on remove", async ({ em }) => {
      // Given an Author with two tags
      await insertAuthor({ first_name: "a1" });
      await insertTag({ name: "t1" });
      await insertTag({ name: "t2" });
      await insertAuthorToTag({ author_id: 1, tag_id: 1 });
      await insertAuthorToTag({ author_id: 1, tag_id: 2 });
      const a = await em.load(Author, "a:1");
      const t = await em.load(Tag, "t:1");
      expect(a.transientFields.reactions.m2m).toBe(0);
      // When we remove a tag
      a.tags.remove(t);
      await em.flush();
      // Then it runs the reaction
      // Note: there is an issue with the way we handle unloaded m2m relations that causes this to run twice.  We get
      // queued by the initial remove, and then again when maybeApplyAddedAndRemovedBeforeLoaded is called when the
      // reaction itself populates the field.  This is a bug that we should fix, but it's ok for now because reactions
      // should be idempotent so it's just a performance issue.
      expect(a.transientFields.reactions.m2m).toBe(2);
    });

    it.withCtx("run on delete", async ({ em }) => {
      // Given an Author with two tags
      await insertAuthor({ first_name: "a1" });
      await insertTag({ name: "t1" });
      await insertTag({ name: "t2" });
      await insertAuthorToTag({ author_id: 1, tag_id: 1 });
      await insertAuthorToTag({ author_id: 1, tag_id: 2 });
      const a = await em.load(Author, "a:1");
      const t = await em.load(Tag, "t:1");
      expect(a.transientFields.reactions.m2m).toBe(0);
      // When we delete a tag
      em.delete(t);
      await em.flush();
      // Then it runs the reaction
      // Note: there is an issue with the way we handle unloaded m2m relations that causes this to run twice.  We get
      // queued by the initial delete, and then again when maybeApplyAddedAndRemovedBeforeLoaded is called when the
      // reaction itself populates the field.  This is a bug that we should fix, but it's ok for now because reactions
      // should be idempotent so it's just a performance issue.
      expect(a.transientFields.reactions.m2m).toBe(2);
    });

    it.withCtx("run on change", async ({ em }) => {
      // Given an Author with a tag
      await insertAuthor({ first_name: "a1" });
      await insertTag({ name: "t1" });
      await insertAuthorToTag({ author_id: 1, tag_id: 1 });
      const a = await em.load(Author, "a:1");
      const t = await em.load(Tag, "t:1");
      expect(a.transientFields.reactions.m2m).toBe(0);
      // When we change the tag
      t.name = "3";
      await em.flush();
      // Then it runs the reaction
      expect(a.transientFields.reactions.m2m).toBe(1);
    });

    it.withCtx("do not trigger over reactivity on change", async ({ em }) => {
      // Given two authors
      await insertAuthor({ first_name: "a1" });
      await insertAuthor({ first_name: "a2" });
      // And the first author has a tag
      await insertTag({ name: "t1" });
      await insertAuthorToTag({ author_id: 1, tag_id: 1 });
      const [a1, a2] = await em.find(Author, {});
      const t = await em.load(Tag, "t:1");
      expect(a1.transientFields.reactions.m2m).toBe(0);
      expect(a2.transientFields.reactions.m2m).toBe(0);
      // When we add the tag to the second author
      a2.tags.add(t);
      await em.flush();
      // Then the first author's reaction is not triggered but the second author's reaction is
      expect(a1.transientFields.reactions.m2m).toBe(0);
      // Note: there is an issue with the way we handle unloaded m2m relations that causes this to run twice.  We get
      // queued by the initial remove, and then again when maybeApplyAddedAndRemovedBeforeLoaded is called when the
      // reaction itself populates the field.  This is a bug that we should fix, but it's ok for now because reactions
      // should be idempotent so it's just a performance issue.
      expect(a2.transientFields.reactions.m2m).toBe(2);
    });

    it.withCtx(
      "skips hard-deleted targets and keeps soft-deleted targets when a loaded m2m includes soft deletes",
      async ({ em }) => {
        // Given a tag with three authors in its loaded m2m collection, which includes soft-deleted authors
        await insertAuthor({ first_name: "aActive" });
        await insertAuthor({ first_name: "aSoft" });
        await insertAuthor({ first_name: "aHard" });
        await insertTag({ name: "t1" });
        await insertAuthorToTag({ author_id: 1, tag_id: 1 });
        await insertAuthorToTag({ author_id: 2, tag_id: 1 });
        await insertAuthorToTag({ author_id: 3, tag_id: 1 });
        const tag = await em.load(Tag, "t:1", "authors");
        const [aActive, aSoft, aHard] = tag.authors.get;
        // And the caller soft-deletes one author and hard-deletes another
        aSoft.softDelete();
        em.delete(aHard);
        // When the tag's name changes
        tag.name = "t1 updated";
        await em.flush();
        // Then the active and soft-deleted authors run the m2m reaction while the hard-deleted author does not
        expect(aActive.transientFields.reactions.m2m).toBe(1);
        expect(aSoft.transientFields.reactions.m2m).toBe(1);
        expect(aHard.transientFields.reactions.m2m).toBe(0);
      },
    );
  });

  describe("polymorphic reactions", () => {
    it.withCtx("run on set", async ({ em }) => {
      // Given a user with no favorite publisher
      await insertSmallPublisher({ name: "p1" });
      await insertUser({ name: "u1" });
      const p = await em.load(SmallPublisher, "p:1");
      const u = await em.load(User, "u:1");
      expect(u.transientFields.reactions.poly).toBe(0);
      // When we set the favorite publisher
      u.favoritePublisher.set(p);
      await em.flush();
      // Then the reaction runs
      expect(u.transientFields.reactions.poly).toBe(1);
    });

    it.withCtx("run on unset", async ({ em }) => {
      // Given a user with a favorite publisher
      await insertSmallPublisher({ name: "p1" });
      await insertUser({ name: "u1", favorite_publisher_small_id: 1 });
      const u = await em.load(User, "u:1");
      expect(u.transientFields.reactions.poly).toBe(0);
      // When we unset the favorite publisher
      u.favoritePublisher.set(undefined);
      await em.flush();
      // Then the reaction runs
      expect(u.transientFields.reactions.poly).toBe(1);
    });

    it.withCtx("run on change", async ({ em }) => {
      // Given a user with a favorite publisher
      await insertSmallPublisher({ name: "p1" });
      await insertUser({ name: "u1", favorite_publisher_small_id: 1 });
      const p = await em.load(SmallPublisher, "p:1");
      const u = await em.load(User, "u:1");
      expect(u.transientFields.reactions.poly).toBe(0);
      // When we update the publisher
      p.name = "new name";
      await em.flush();
      // Then the reaction runs
      expect(u.transientFields.reactions.poly).toBe(1);
    });

    it.withCtx("run on delete", async ({ em }) => {
      // Given a user with a favorite publisher
      await insertSmallPublisher({ name: "p1" });
      await insertUser({ name: "u1", favorite_publisher_small_id: 1 });
      const p = await em.load(SmallPublisher, "p:1");
      const u = await em.load(User, "u:1");
      expect(u.transientFields.reactions.poly).toBe(0);
      // When we delete the publisher
      em.delete(p);
      await em.flush();
      // Then the reaction runs
      expect(u.transientFields.reactions.poly).toBe(1);
    });
  });

  describe("reactive field reactions", () => {
    it.withCtx("runs rule on change", async ({ em }) => {
      // Given an author
      await insertAuthor({ first_name: "a1" });
      const a = await em.load(Author, "a:1");
      expect(a.transientFields.reactions.rf).toBe(0);
      // When we change the author's first name to cause the reactive field to run
      a.firstName = "new name";
      await em.flush();
      // Then the reaction runs
      expect(a.transientFields.reactions.rf).toBe(1);
    });

    it.withCtx("runs when an o2o target is deleted", async ({ em }) => {
      // Given an author with an image whose filename has been captured by a ReactiveField
      await insertAuthor({ first_name: "a1", image_file_name: "i1" });
      const author = await em.load(Author, "a:1");
      const image = em.create(Image, { type: ImageType.AuthorImage, author, fileName: "i1" });
      // And we briefly see the filename
      expect(await author.imageFileName.load()).toBe("i1");
      // When the FK-owning side of the o2o is deleted
      em.delete(image);
      await em.flush();
      // Then the ReactiveField should be recalculated from the old Image.author path
      expect(await select("authors")).toMatchObject([{ id: 1, image_file_name: null }]);
      expect(await select("images")).toEqual([]);
    });

    it.withCtx("runs for an intermediate m2o value observed by a ReactiveField", async ({ em }) => {
      // Given a book assigned to a1 and two other possible authors
      await insertAuthor({ first_name: "a1", search: "a:1 a1 b1" });
      await insertAuthor({ first_name: "a2", search: "a:2 a2" });
      await insertAuthor({ first_name: "a3", search: "a:3 a3" });
      await insertBook({ title: "b1", author_id: 1 });
      const [a1, a2, a3] = await em.find(Author, {}, { orderBy: { id: "ASC" } });
      const b1 = await em.load(Book, "b:1");

      // When a2 observes the transient book assignment before the book moves to a3
      b1.author.set(a2);
      expect(await a2.search.load()).toBe("a:2 a2 b1");
      b1.author.set(a3);
      expect(getInstanceData(b1).getReferenceHistory("author")).toEqual([1, 2]);
      await em.flush();

      // Then every owner that has observed the book gets recalculated
      expect(await select("authors")).toMatchObject([
        { id: 1, search: "a:1 a1" },
        // Before fixing the bug, this would be the stale value fo `a:2 a2 b1` from the
        // `a2.search.load()` line above, b/c we would only walk [a1,a3] during flush,
        // and not the transiently-observed a2.
        { id: 2, search: "a:2 a2" },
        { id: 3, search: "a:3 a3 b1" },
      ]);
      expect(a1.search.get).toBe("a:1 a1");
      expect(a2.search.get).toBe("a:2 a2");
      expect(a3.search.get).toBe("a:3 a3 b1");
    });
  });

  describe("reactive reference reactions", () => {
    it.withCtx("runs on set", async ({ em }) => {
      // Given two authors
      await insertAuthor({ first_name: "a1" });
      await insertAuthor({ first_name: "a2" });
      const [a1, a2] = await em.find(Author, {}, { orderBy: { id: "ASC" } });
      expect(a2.transientFields.reactions.rr).toBe(0);
      // When one is assigned as a mentor to the other causing rootMentor to update
      a2.mentor.set(a1);
      await em.flush();
      // Then the reaction runs
      expect(a2.transientFields.reactions.rr).toBe(1);
    });

    it.withCtx("runs on unset", async ({ em }) => {
      // Given an author with a mentor
      await insertAuthor({ first_name: "a1" });
      await insertAuthor({ first_name: "a2", mentor_id: 1, root_mentor_id: 1 });
      const [, a2] = await em.find(Author, {}, { orderBy: { id: "ASC" } });
      expect(a2.transientFields.reactions.rr).toBe(0);
      // When the mentor is unset causing rootMentor to update
      a2.mentor.set(undefined);
      await em.flush();
      // Then the reaction runs
      expect(a2.transientFields.reactions.rr).toBe(1);
    });

    // We don't support reacting to changes through a reactive reference, so no test for this for now

    it.withCtx("runs on delete", async ({ em }) => {
      // Given an author with a mentor
      await insertAuthor({ first_name: "a1" });
      await insertAuthor({ first_name: "a2", mentor_id: 1, root_mentor_id: 1 });
      const [a1, a2] = await em.find(Author, {}, { orderBy: { id: "ASC" } });
      expect(a2.transientFields.reactions.rr).toBe(0);
      // When the mentor is deleted causing rootMentor to update
      em.delete(a1);
      await em.flush();
      // Then the reaction runs
      expect(a2.transientFields.reactions.rr).toBe(1);
    });
  });

  describe("runOnce", () => {
    it.withCtx("only runs once per flush when true", async ({ em }) => {
      // Given an author
      await insertAuthor({ first_name: "a1" });
      const a = await em.load(Author, "a:1");
      expect(a.transientFields.reactions.runOnce).toBe(0);
      // When a field is set to a value that would cause the reaction to run multiple times normally
      a.nickNames = []; // The hook will set this to ["a1ster"] which would ordinarily cause the reaction to run twice
      await em.flush();
      // Then the reaction runs exactly once
      expect(a.nickNames).toEqual(["a1ster"]);
      expect(a.transientFields.reactions.runOnce).toBe(1);
      // When we set the value again and flush
      a.nickNames = [];
      await em.flush();
      // Then the reaction has run one more time
      expect(a.nickNames).toEqual(["a1ster"]);
      expect(a.transientFields.reactions.runOnce).toBe(2);
    });
  });

  describe("CTI and STI subtype hint isolation", () => {
    it.withCtx(
      "computes load hints per subtype when a base reaction's hint resolves through subtype-overridden async properties",
      async ({ em }) => {
        // Given a Publisher reaction whose hint resolves through `commentParentInfo`, which is
        // overridden in SmallPublisher with `selfReferential: []` and in LargePublisher with
        // `critics: []` (each subtype-only). When `name` changes on both subtypes in the same
        // flush, the reaction's wrappedFn fires for each entity. Pre-fix, a single closure-cached
        // `loadHint` was computed from the first entity's meta and reused for the sibling subtype,
        // causing `Invalid load hint 'critics' on SmallPublisher` (or vice versa).
        await insertAuthor({ first_name: "spotlight" });
        await insertLargePublisher({ id: 1, name: "lp", spotlight_author_id: 1 });
        await insertSmallPublisher({ id: 2, name: "sp" });
        const [lp, sp] = await Promise.all([em.load(LargePublisher, "p:1"), em.load(SmallPublisher, "p:2")]);
        lp.name = "lp!";
        sp.name = "sp!";
        await em.flush();
      },
    );

    it.withCtx("filters CTI subtypes when walking an uncreated m2o with a type suffix", async ({ em }) => {
      // Given a small publisher and a large publisher, each with an author whose publisher reference stays uncreated
      await insertSmallPublisher({ id: 1, name: "sp" });
      await insertLargePublisher({ id: 2, name: "lp" });
      await insertAuthor({ first_name: "a1", publisher_id: 1 });
      await insertAuthor({ first_name: "a2", publisher_id: 2 });
      const sp = await em.load(SmallPublisher, "p:1");
      const lp = await em.load(LargePublisher, "p:2");
      const [a1, a2] = await em.find(Author, {}, { orderBy: { id: "ASC" } });
      // When both authors change their first names
      a1.firstName = "a1 updated";
      a2.firstName = "a2 updated";
      await em.flush();
      // Then the small publisher recalculates its subtype field and the large publisher stays unchanged
      expect(sp.allAuthorNames.get).toBe("a1 updated");
      expect(lp.name).toBe("lp");
    });

    it.withCtx("filters STI targets when walking reverse hints across mixed task subtypes", async ({ em }) => {
      // Given two old tasks where the second copies the first, a new task, and a task item referencing both
      await insertAuthor({ first_name: "a1" });
      await insertTask({ id: 1, type: "OLD", author_id: 1, special_old_field: 1, async_derived: "stale" });
      await insertTask({
        id: 2,
        type: "OLD",
        author_id: 1,
        special_old_field: 1,
        copied_from_id: 1,
        async_derived: "stale",
      });
      await insertTask({ id: 3, type: "NEW", author_id: 1, async_derived: "stale" });
      await insertTaskItem({ old_task_id: 1, new_task_id: 3 });
      const t1 = await em.load(TaskOld, "task:1", "copiedTo");
      const t2 = await em.load(TaskOld, "task:2");
      const t3 = await em.load(TaskNew, "task:3");
      const ti = await em.load(TaskItem, "ti:1");
      // When the first old task updates its field and the item moves its oldTask reference to the second old task
      t1.specialOldField = 2;
      ti.oldTask.set(t2);
      await em.flush();
      // Then both old tasks and the new task recalculate without subtype errors
      expect(t1.asyncDerived.get).toBe("SyncDerivedOld AsyncDerived");
      expect(t2.asyncDerived.get).toBe("SyncDerivedOld AsyncDerived");
      expect(t3.asyncDerived.get).toBe("SyncDerivedNew AsyncDerived");
    });
  });

  describe("created and deleted entities", () => {
    it.withCtx("runs reactions when another reaction creates an entity", async ({ em }) => {
      // Given a new author and a parent group whose reaction creates a second author
      em.create(Author, { firstName: "a1" });
      const pg = newParentGroup(em);
      let a2: Author | undefined;
      pg.transientFields.onReaction = (group) => {
        group.transientFields.onReaction = undefined;
        a2 = group.em.create(Author, { firstName: "a2" });
      };
      // When we flush
      await em.flush();
      // Then the second author runs its reactions and computes its book count
      expect(a2).toBeDefined();
      expect(a2!.transientFields.reactions.direct).toBe(1);
      expect(a2!.transientFields.reactions.m2o).toBe(1);
      expect(a2!.transientFields.reactions.observedNickNames).toEqual(["", "a2"]);
      expect(a2!.numberOfBooks.get).toBe(0);
    });

    it.withCtx("runs reactions and reactive queries for new entities", async ({ em }) => {
      // Given a new publisher with no reviews and a new publisher with one book review
      const pEmpty = newSmallPublisher(em, { name: "pEmpty" });
      const pWithReview = newSmallPublisher(em, { name: "pWithReview" });
      const a = newAuthor(em, { publisher: pWithReview });
      const b = newBook(em, { author: a });
      newBookReview(em, { book: b, rating: 5 });
      // When we flush
      await em.flush();
      // Then each publisher runs its reaction and calculates its book review count
      expect(pEmpty.transientFields.logoColorsReactionInvoked).toBe(1);
      expect(pEmpty.transientFields.numberOfBookReviewCalcs).toBe(1);
      expect(pEmpty.numberOfBookReviews.get).toBe(0);
      expect(pWithReview.transientFields.logoColorsReactionInvoked).toBe(1);
      expect(pWithReview.transientFields.numberOfBookReviewCalcs).toBe(1);
      expect(pWithReview.numberOfBookReviews.get).toBe(1);
    });

    it.withCtx("runs inherited reactions and reactive queries once for each new subtype", async ({ em }) => {
      // Given a new small publisher and a new large publisher
      const sp = newSmallPublisher(em, { name: "sp" });
      const lp = newLargePublisher(em, { name: "lp", spotlightAuthor: newAuthor(em) });
      // When we flush
      await em.flush();
      // Then each publisher runs its inherited reaction and reactive query once
      expect(sp.transientFields.logoColorsReactionInvoked).toBe(1);
      expect(lp.transientFields.logoColorsReactionInvoked).toBe(1);
      expect(sp.transientFields.numberOfBookReviewCalcs).toBe(1);
      expect(lp.transientFields.numberOfBookReviewCalcs).toBe(1);
    });

    it.withCtx(
      "recalculates read-only dependencies for merged entities alongside newly created entities",
      async ({ em }) => {
        // Given two graduated authors and one ungraduated author whose book has two non-public reviews
        await insertAuthor({ id: 1, first_name: "a1", age: 30, graduated: jan1, number_of_public_reviews: 1 });
        await insertAuthor({ id: 2, first_name: "a2", age: 30, number_of_public_reviews: 0 });
        await insertAuthor({ id: 3, first_name: "a3", age: 30, graduated: jan1, number_of_public_reviews: 0 });
        await insertBook({ id: 1, title: "b1", author_id: 1 });
        await insertBook({ id: 2, title: "b2", author_id: 2 });
        await insertBook({ id: 3, title: "b3", author_id: 3 });
        await insertBookReview({ id: 1, book_id: 1, rating: 1, is_public: true });
        await insertBookReview({ id: 2, book_id: 2, rating: 1, is_public: false });
        await insertBookReview({ id: 3, book_id: 2, rating: 1, is_public: false });
        const [a1, a2, a3] = await em.loadAll(Author, ["a:1", "a:2", "a:3"]);
        const [b1, b2, b3] = await em.loadAll(Book, ["b:1", "b:2", "b:3"]);
        const [br2Moved, br3Deleted] = await em.loadAll(BookReview, ["br:2", "br:3"]);
        // When we merge b2 into b1, delete one merged review, create a review on b3, and flush
        await em.merge(b1, [b2]);
        em.delete(br3Deleted);
        const brNew = newBookReview(em, { book: b3, rating: 1 });
        await em.flush();
        // Then the moved review and new review both become public, and each author updates its public review count
        expect(br2Moved.isPublic.get).toBe(true);
        expect(a1.numberOfPublicReviews.get).toBe(2);
        expect(a2.numberOfPublicReviews.get).toBe(0);
        expect(a3.numberOfPublicReviews.get).toBe(1);
        expect(brNew.isPublic.get).toBe(true);
      },
    );

    it.withCtx("runs reactions for a new entity when a field changes and reverts before flush", async ({ em }) => {
      // Given a new author with no nicknames
      const a = em.create(Author, { firstName: "a1" });
      // And we assign a temporary nickname and revert it back to undefined
      a.nickNames = ["temp"];
      a.nickNames = undefined;
      // When we flush
      await em.flush();
      // Then the author still runs its nickname reaction
      expect(a.transientFields.reactions.observedNickNames).toEqual([""]);
    });

    it.withCtx(
      "skips a runOnce reaction when a mid-flush change reverts, and runs it on a later update",
      async ({ em }) => {
        // Given two existing authors, a new author, and a parent group whose reaction changes and reverts a2
        await insertAuthor({ id: 1, first_name: "a1", nick_names: ["n1"] });
        await insertAuthor({ id: 2, first_name: "a2", nick_names: ["n2"] });
        const [a1, a2] = await em.loadAll(Author, ["a:1", "a:2"]);
        const a3 = em.create(Author, { firstName: "a3" });
        const pg = newParentGroup(em);
        // And a1 updates its nicknames before flush
        a1.nickNames = ["n1-updated"];
        pg.transientFields.onReaction = (group) => {
          group.transientFields.onReaction = undefined;
          a2.nickNames = ["temp"];
          a2.nickNames = ["n2"];
        };
        // When we flush
        await em.flush();
        // Then a1 and a3 each run the runOnce reaction, and a2 does not
        expect(a1.transientFields.reactions.runOnce).toBe(1);
        expect(a3.transientFields.reactions.runOnce).toBe(1);
        expect(a2.transientFields.reactions.runOnce).toBe(0);
        // When a2 updates its nicknames and we flush again
        a2.nickNames = ["n2-updated"];
        await em.flush();
        // Then a2 runs the runOnce reaction
        expect(a2.transientFields.reactions.runOnce).toBe(1);
      },
    );
    it.withCtx(
      "recalculates a reactive field when a reaction changes and reverts a new entity's field",
      async ({ em }) => {
        // Given a new parent group and a new author whose nicknames start unset
        const pg = newParentGroup(em);
        const a = em.create(Author, { firstName: "a1", nickNames: undefined });
        // And the parent group's reaction sets a temporary nickname, yields so nickNamesUpper
        // calculates from it, and then reverts nicknames back to undefined
        pg.transientFields.onReaction = async (group) => {
          group.transientFields.onReaction = undefined;
          a.nickNames = ["temp"];
          await Promise.resolve();
          a.nickNames = undefined;
        };
        // When we flush
        await em.flush();
        // Then the author keeps undefined nicknames and recalculates nickNamesUpper to empty
        expect(a.nickNames).toBeUndefined();
        expect(a.nickNamesUpper.get).toEqual([]);
      },
    );

    it.withCtx("throws an earlier async reaction's error before a later sync field's error", async ({ em }) => {
      // Given an existing book in memory
      await insertAuthor({ id: 1, first_name: "a1" });
      await insertBook({ id: 1, title: "b1", author_id: 1 });
      const book = await em.load(Book, "b:1");
      // And a new parent group queues an async reaction before a new review queues a sync reactive field
      const pg = newParentGroup(em);
      pg.transientFields.onReaction = async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        throw new Error("async reaction failed");
      };
      const review = newBookReview(em, { book });
      review.transientFields.onIsTestCalc = () => {
        throw new Error("sync rf failed");
      };
      // When we flush
      // Then flush throws the async reaction's error even though the sync field threw first
      await expect(em.flush()).rejects.toThrow("async reaction failed");
    });

    it.withCtx("throws an earlier sync field's error before a later async reaction's error", async ({ em }) => {
      // Given an existing book in memory
      await insertAuthor({ id: 1, first_name: "a1" });
      await insertBook({ id: 1, title: "b1", author_id: 1 });
      const book = await em.load(Book, "b:1");
      // And a new review queues a sync reactive field before a new parent group queues an async reaction
      const review = newBookReview(em, { book });
      review.transientFields.onIsTestCalc = () => {
        throw new Error("sync rf failed");
      };
      const pg = newParentGroup(em);
      pg.transientFields.onReaction = async () => {
        await Promise.resolve();
        throw new Error("async reaction failed");
      };
      // When we flush
      // Then flush throws the sync field's error
      await expect(em.flush()).rejects.toThrow("sync rf failed");
    });

    it.withCtx(
      "retries a sync reactive field after assigning ids and defers a deleted entity's TypeError",
      async ({ em }) => {
        // Given an author and book whose search dependencies are in memory
        await insertAuthor({ id: 1, first_name: "a1" });
        await insertBook({ id: 1, title: "b1", author_id: 1 });
        const author = await em.load(Author, "a:1");
        const book = await em.load(Book, "b:1", ["author", "reviews"]);
        // And we delete the author and edit the book so book.search hits a sync TypeError during flush
        em.delete(author);
        book.title = "b1-updated";
        // And we create a new author whose search field throws a sync NoIdError until flush assigns ids
        const a2 = newAuthor(em, { firstName: "a2" });
        // When we flush
        await em.flush();
        // Then Joist deletes the book via cascade without failing on the TypeError and retries a2.search
        expect(book.isDeletedEntity).toBe(true);
        expect(a2.search.get).toBe("a:2 a2");
      },
    );
  });
});

function getInternalReactions(cstr: MaybeAbstractEntityConstructor<any>): any[] {
  return getMetadata(cstr).config.__data.reactions;
}

function getReactions(cstr: MaybeAbstractEntityConstructor<any>): any[] {
  return getMetadata(cstr).config.__data.reactables.filter((r) => r.kind === "reaction");
}
