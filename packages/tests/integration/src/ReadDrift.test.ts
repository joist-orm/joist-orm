import { ReadDriftError, getField, isFieldSet, runInTrustedContext } from "joist-orm";
import {
  Author,
  AuthorSchedule,
  AuthorStat,
  Book,
  Comment,
  FavoriteShape,
  LargePublisher,
  ParentGroup,
  Publisher,
  PublisherStatus,
  SmallPublisher,
  Task,
  TaskNew,
  TaskOld,
  User,
  newAuthor,
  newAuthorStat,
} from "src/entities";
import {
  insertAuthor,
  insertAuthorSchedule,
  insertBook,
  insertComment,
  insertLargePublisher,
  insertParentGroup,
  insertPublisher,
  insertSmallPublisher,
  insertTask,
  insertUser,
} from "src/entities/inserts";
import { knex, newEntityManager, pool, queries, resetQueryCount } from "src/testEm";

describe("ReadDrift", () => {
  it("batches read locks per table", async () => {
    // Given two persisted authors and a book
    await insertAuthor({ first_name: "a1" });
    // And a second author and a book belong to the read set
    await insertAuthor({ first_name: "a2" });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const authors = await em.loadAll(Author, ["a:1", "a:2"]);
    const book = await em.load(Book, "b:1");
    // When the read set contains duplicates across two tables
    em.assertUnchanged([...authors, book, authors[0]]);
    resetQueryCount();
    await em.flush();
    // Then each table is locked exactly once, in id order
    expect(shareQueries()).toEqual([
      "WITH expected AS (SELECT unnest($1::int[]) AS id, unnest($2::timestamp with time zone[]) AS updated_at) SELECT t.id AS id, date_trunc('milliseconds', t.updated_at) IS DISTINCT FROM expected.updated_at AS updated_at FROM authors t JOIN expected ON t.id = expected.id ORDER BY t.id FOR SHARE OF t",
      "WITH expected AS (SELECT unnest($1::int[]) AS id, unnest($2::timestamp with time zone[]) AS updated_at) SELECT t.id AS id, date_trunc('milliseconds', t.updated_at) IS DISTINCT FROM expected.updated_at AS updated_at FROM books t JOIN expected ON t.id = expected.id ORDER BY t.id FOR SHARE OF t",
    ]);
  });

  it("does not persist book edits when an asserted author drifts", async () => {
    // Given a persisted book and a loaded author
    await insertAuthor({ first_name: "a1" });
    // And the author has a book with its original notes
    await insertBook({ title: "b1", author_id: 1, notes: "original" });
    const em = newEntityManager();
    const book = await em.load(Book, "b:1", "author");
    // And another connection invalidates the author version
    await knex("authors").where("id", book.author.get.idUntagged).update({ updated_at: "2050-01-01" });
    // When a stale decision tries to change the book
    book.notes = "stale decision";
    em.assertUnchanged(book.author.get);
    await em.flush().catch(() => {});
    // Then the database retains the original book
    expect((await newEntityManager().load(Book, "b:1")).notes).toEqual("original");
  });

  it("reports deleted rows with tagged ids and expected versions", async () => {
    // Given a loaded author
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    // And another connection deletes the author
    await knex("authors").where("id", author.idUntagged).delete();
    // When we flush its assertion
    em.assertUnchanged(author);
    // Then the missing row is reported with the original timestamp
    await expect(em.flush()).rejects.toThrow(
      `Read drift: a:1 expected ${author.updatedAt.toISOString()}, actual deleted`,
    );
  });

  it("does not read lock entities being written", async () => {
    // Given a loaded author
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    // When the asserted author is also changed
    em.assertUnchanged(author);
    author.firstName = "changed";
    resetQueryCount();
    await em.flush();
    // Then no read-only lock is needed
    expect(shareQueries()).toEqual([]);
  });

  it("still rejects oplock collisions on entities marked for read locking", async () => {
    // Given an asserted author with a pending edit
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    em.assertUnchanged(author);
    author.firstName = "changed";
    // And another writer invalidates its version
    await knex("authors").where("id", author.idUntagged).update({ updated_at: "2050-01-01" });
    // When we flush the author edit
    const flushed = em.flush();
    // Then the existing oplock detects the collision
    await expect(flushed).rejects.toThrow("Oplock failure for authors rows");
  });

  it("read locks entities of triggered rules", async () => {
    // Given a book whose rule reads its author
    await insertAuthor({ first_name: "a1" });
    // And the author has a persisted book
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const book = await em.load(Book, "b:1", "author");
    // And its loaded author changes in another connection
    await knex("authors").where("id", book.author.get.idUntagged).update({ updated_at: "2050-01-01" });
    // When acknowledgements trigger the rule
    book.acknowledgements = "trigger rule";
    // Then its stale author dependency is rejected
    await expect(em.flush()).rejects.toThrow(ReadDriftError);
  });

  it("does not read lock regular fields without an opt-in", async () => {
    // Given a book without read locking on authorsNickNames
    await insertAuthor({ first_name: "a1" });
    // And the author has a persisted book
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const book = await em.load(Book, "b:1", "author");
    // And the author changes in another connection
    await knex("authors").where("id", book.author.get.idUntagged).update({ updated_at: "2050-01-01" });
    // When an unprotected field is changed
    book.authorsNickNames = "regular field";
    resetQueryCount();
    await em.flush();
    // Then no row locks were requested
    expect(shareQueries()).toEqual([]);
  });

  it("does not read lock entities of rules that are not triggered", async () => {
    // Given an opted-in rule on book acknowledgements and author firstName
    await insertAuthor({ first_name: "a1" });
    // And the author has a persisted book
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const book = await em.load(Book, "b:1", "author");
    // And its author changes outside this EM
    await knex("authors").where("id", book.author.get.idUntagged).update({ updated_at: "2050-01-01" });
    // When only the unrelated book order changes
    book.order = 99;
    resetQueryCount();
    await em.flush();
    // Then the rule contributes no assertions
    expect(shareQueries()).toEqual([]);
  });

  it("read locks entities of triggered reactions", async () => {
    // Given a reaction on book notes that also reads its author
    await insertAuthor({ first_name: "a1" });
    // And the author has a persisted book
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const book = await em.load(Book, "b:1", "author");
    // And its author changes in another connection
    await knex("authors").where("id", book.author.get.idUntagged).update({ updated_at: "2050-01-01" });
    // When notes trigger the reaction
    book.notes = "trigger reaction";
    // Then its stale author dependency is rejected
    await expect(em.flush()).rejects.toThrow(ReadDriftError);
  });

  it("keeps read protection after a successful flush without another request", async () => {
    // Given an asserted author whose first flush succeeds
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    em.assertUnchanged(author);
    await em.flush();
    // And the author subsequently changes
    await knex("authors").where("id", author.idUntagged).update({ updated_at: "2050-01-01" });
    // When we flush without asserting again
    const flushed = em.flush();
    // Then the original dependency still detects the changed row
    await expect(flushed).rejects.toThrow(ReadDriftError);
  });

  it("does not read lock unsaved entities", async () => {
    // Given a new author
    const em = newEntityManager();
    const author = newAuthor(em);
    // When it is asserted and saved
    em.assertUnchanged(author);
    await em.flush();
    // Then no persisted version was checked
    expect(shareQueries()).toEqual([]);
  });

  it("holds the share lock until the surrounding transaction commits", async () => {
    // Given a persisted author and an independent writer
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    const writer = await pool.connect();
    try {
      // When the read assertion is flushed inside a still-open transaction
      await em.transaction(async () => {
        em.assertUnchanged(author);
        await em.flush();
        await writer.query("SET lock_timeout = '100ms'");
        // Then a non-key update cannot acquire its row lock before we commit
        await expect(
          writer.query("UPDATE authors SET updated_at = '2050-01-01' WHERE id = $1", [author.idUntagged]),
        ).rejects.toThrow("lock timeout");
      });
    } finally {
      await writer.query("RESET lock_timeout");
      writer.release();
    }
  });

  it("read locks sibling entities reached through a reactive property's collection hint", async () => {
    // Given an author with two books
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 1 });
    const em = newEntityManager();
    const book = await em.load(Book, "b:1", { author: "numberOfBooks2" });
    // And another transaction edits the second book after Joist loaded it for the count
    await knex("books").where("id", 2).update({ updated_at: "2050-01-01" });
    // When the author becomes the first book's reviewer
    book.reviewer.set(book.author.get);
    // Then flush detects the stale second book through the author's book count
    await expect(em.flush()).rejects.toThrow("Read drift: b:2");
  });

  it("locks an unchanged author once while successfully writing its book", async () => {
    // Given a persisted book and author
    await insertAuthor({ first_name: "a1" });
    // And the author has a persisted book
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const book = await em.load(Book, "b:1", "author");
    // When a decision based on the unchanged author edits the book
    em.assertUnchanged(book.author.get);
    book.notes = "valid decision";
    resetQueryCount();
    await em.flush();
    // Then there is exactly one read-dependency locking query
    expect(shareQueries()).toEqual([
      "WITH expected AS (SELECT unnest($1::int[]) AS id, unnest($2::timestamp with time zone[]) AS updated_at) SELECT t.id AS id, date_trunc('milliseconds', t.updated_at) IS DISTINCT FROM expected.updated_at AS updated_at FROM authors t JOIN expected ON t.id = expected.id ORDER BY t.id FOR SHARE OF t",
    ]);
  });

  it("reports expected and actual versions on read drift", async () => {
    // Given a loaded author version
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    // And another connection changes the persisted version
    await knex("authors").where("id", author.idUntagged).update({ updated_at: "2050-01-01" });
    // When the loaded author is asserted
    em.assertUnchanged(author);
    // Then the diagnostic identifies the entity and both versions
    await expect(em.flush()).rejects.toThrow(
      `Read drift: a:1 expected ${author.updatedAt.toISOString()}, actual 2050-01-01T00:00:00.000Z`,
    );
  });

  it("uses the last saved version when read locking an entity", async () => {
    // Given an existing author loaded into this EM
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    // And this EM successfully updates the author
    author.firstName = "new name";
    await em.flush();
    // When the author becomes a read-only dependency in a later flush
    em.assertUnchanged(author);
    // Then its last persisted version is accepted instead of the old hydration row
    await expect(em.flush()).resolves.toEqual([]);
  });

  it("queues later table checks without waiting for an earlier row lock", async () => {
    // Given an asserted book and author, registered in reverse table order
    await insertAuthor({ first_name: "a1" });
    // And the author has a persisted book
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const book = await em.load(Book, "b:1", "author");
    const author = book.author.get;
    em.assertUnchanged([book, author]);
    // And another transaction holds a conflicting lock on the author
    const writer = await pool.connect();
    try {
      await writer.query("BEGIN");
      await writer.query("SELECT id FROM authors WHERE id = $1 FOR UPDATE", [author.idUntagged]);
      // When the author's read lock times out during flush
      await em
        .transaction(async () => {
          await em.driver.executeQuery(em, "SET LOCAL lock_timeout = '100ms'", []);
          resetQueryCount();
          await em.flush();
        })
        .catch(() => {});
      // Then both checks were submitted in table order without waiting for the author query to finish
      expect(shareQueries()).toEqual([
        "WITH expected AS (SELECT unnest($1::int[]) AS id, unnest($2::timestamp with time zone[]) AS updated_at) SELECT t.id AS id, date_trunc('milliseconds', t.updated_at) IS DISTINCT FROM expected.updated_at AS updated_at FROM authors t JOIN expected ON t.id = expected.id ORDER BY t.id FOR SHARE OF t",
        "WITH expected AS (SELECT unnest($1::int[]) AS id, unnest($2::timestamp with time zone[]) AS updated_at) SELECT t.id AS id, date_trunc('milliseconds', t.updated_at) IS DISTINCT FROM expected.updated_at AS updated_at FROM books t JOIN expected ON t.id = expected.id ORDER BY t.id FOR SHARE OF t",
      ]);
    } finally {
      await writer.query("ROLLBACK");
      writer.release();
    }
  });

  it("read locks an entity once for repeated field reads", async () => {
    // Given a persisted schedule whose overview has field-level protection
    await insertAuthor({ first_name: "a1" });
    // And the author has a persisted draft schedule
    await insertAuthorSchedule({ author_id: 1, overview: "draft" });
    const em = newEntityManager();
    const parent = await em.load(AuthorSchedule, "authorSchedule:1");
    // When application logic reads its overview repeatedly
    void parent.overview;
    void parent.overview;
    resetQueryCount();
    await em.flush();
    // Then the unchanged row is checked once inside the flush transaction
    expect(queries).toEqual([
      "BEGIN;",
      "WITH expected AS (SELECT unnest($1::int[]) AS id, unnest($2::timestamp with time zone[]) AS updated_at) SELECT t.id AS id, date_trunc('milliseconds', t.updated_at) IS DISTINCT FROM expected.updated_at AS updated_at FROM author_schedules t JOIN expected ON t.id = expected.id ORDER BY t.id FOR SHARE OF t",
      "COMMIT;",
    ]);
  });

  it("detects changes to a loaded entity", async () => {
    // Given a schedule loaded before a concurrent update
    await insertAuthor({ first_name: "a1" });
    // And the author has a persisted draft schedule
    await insertAuthorSchedule({ author_id: 1, overview: "draft" });
    const em = newEntityManager();
    const parent = await em.load(AuthorSchedule, "authorSchedule:1");
    // And another connection publishes it before application logic reads the cached value
    await knex("author_schedules")
      .where("id", parent.idUntagged)
      .update({ overview: "published", updated_at: "2050-01-01" });
    // When application logic reads the original overview
    void parent.overview;
    // Then its implicit assertion rejects the stale row
    await expect(em.flush()).rejects.toThrow(ReadDriftError);
  });

  it("merely hydrating a field does not mark it as read locked", async () => {
    // Given a persisted schedule with a configured overview
    await insertAuthor({ first_name: "a1" });
    // And the author has a persisted draft schedule
    await insertAuthorSchedule({ author_id: 1, overview: "draft" });
    const em = newEntityManager();
    // When it is loaded but its getter is never read
    await em.load(AuthorSchedule, "authorSchedule:1");
    resetQueryCount();
    await em.flush();
    // Then hydration alone adds no assertion or transaction
    expect(queries).toEqual([]);
  });

  it("setting an unchanged field does not mark it as read locked", async () => {
    // Given a loaded schedule with a configured overview
    await insertAuthor({ first_name: "a1" });
    // And the author has a persisted draft schedule
    await insertAuthorSchedule({ author_id: 1, overview: "draft" });
    const em = newEntityManager();
    const parent = await em.load(AuthorSchedule, "authorSchedule:1");
    // When a setter compares an unchanged value through internal getField
    parent.overview = "draft";
    resetQueryCount();
    await em.flush();
    // Then internal field access does not acquire a read lock
    expect(queries).toEqual([]);
  });

  it("reading an unconfigured field does not mark it as read locked", async () => {
    // Given a loaded schedule with only overview configured
    await insertAuthor({ first_name: "a1" });
    // And the author has a persisted draft schedule
    await insertAuthorSchedule({ author_id: 1, overview: "draft" });
    const em = newEntityManager();
    const parent = await em.load(AuthorSchedule, "authorSchedule:1");
    // When application logic only reads createdAt
    void parent.createdAt;
    resetQueryCount();
    await em.flush();
    // Then no locking query is added
    expect(queries).toEqual([]);
  });

  it("read locks a parent when its inherited status is read", async () => {
    // Given a book whose publisher status is draft
    await insertSmallPublisher({ name: "p1", status_id: 1 });
    // And the publisher has an author with a persisted book
    await insertAuthor({ first_name: "a1", publisher_id: 1 });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const book = await em.load(Book, "b:1", { author: "publisher" });
    const parent = book.author.get.publisher.get!;
    // When application logic uses the inherited status getter without an explicit assertion
    if (parent.status === PublisherStatus.Draft) book.notes = "allowed while draft";
    // And a concurrent transaction changes the publisher
    await knex("publishers").where("id", parent.idUntagged).update({ status_id: 2, updated_at: "2050-01-01" });
    // Then the stale decision fails instead of committing the book edit
    await expect(em.flush()).rejects.toThrow(ReadDriftError);
  });

  it("read locks entities accessed through enum boolean getters", async () => {
    // Given a loaded draft publisher
    await insertSmallPublisher({ name: "p1", status_id: 1 });
    const em = newEntityManager();
    const publisher = await em.load(SmallPublisher, "p:1");
    // When application logic uses isDraft instead of the status getter
    void publisher.isDraft;
    // And another connection changes the row version
    await knex("publishers").where("id", publisher.idUntagged).update({ updated_at: "2050-01-01" });
    // Then the convenience getter has marked the publisher for read locking
    await expect(em.flush()).rejects.toThrow(ReadDriftError);
  });

  it("read locks entities accessed through enum detail getters", async () => {
    // Given a loaded draft publisher
    await insertSmallPublisher({ name: "p1", status_id: 1 });
    const em = newEntityManager();
    const publisher = await em.load(SmallPublisher, "p:1");
    // When application logic accesses the enum details
    void publisher.statusDetails;
    // And another connection changes the row version
    await knex("publishers").where("id", publisher.idUntagged).update({ updated_at: "2050-01-01" });
    // Then the detail getter has marked the publisher for read locking
    await expect(em.flush()).rejects.toThrow(ReadDriftError);
  });

  it("read locks entities accessed through native enum getters", async () => {
    // Given an author's configured native enum field
    await insertAuthor({ first_name: "a1", favorite_shape: "circle" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    // When application logic uses a native enum convenience getter
    void author.isCircle;
    // And another connection changes the row version
    await knex("authors").where("id", author.idUntagged).update({ updated_at: "2050-01-01" });
    // Then the native enum read detects drift
    await expect(em.flush()).rejects.toThrow(ReadDriftError);
  });

  it("read locks entities accessed through enum array getters", async () => {
    // Given an author's configured enum array field
    await insertAuthor({ first_name: "a1", favorite_colors: [1] });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    // When application logic reads the enum array
    void author.favoriteColors;
    // And another connection changes an unrelated field on the same row
    await knex("authors").where("id", author.idUntagged).update({ last_name: "changed", updated_at: "2050-01-01" });
    // Then the protection detects row-level drift, not just changes to the configured field
    await expect(em.flush()).rejects.toThrow(ReadDriftError);
  });

  it("reading a cached field after flushing retains its read protection", async () => {
    // Given a protected getter read and a successful flush
    await insertAuthor({ first_name: "a1" });
    // And the author has a persisted draft schedule
    await insertAuthorSchedule({ author_id: 1, overview: "draft" });
    const em = newEntityManager();
    const parent = await em.load(AuthorSchedule, "authorSchedule:1");
    void parent.overview;
    await em.flush();
    // And another connection invalidates the still-cached entity
    await knex("author_schedules").where("id", parent.idUntagged).update({ updated_at: "2050-01-01" });
    // When application logic reads the cached getter again
    void parent.overview;
    // Then the retained assertion detects drift from the unchanged loaded version
    await expect(em.flush()).rejects.toThrow(ReadDriftError);
  });

  it("read locks entities accessed through getField", async () => {
    // Given a configured field on a loaded schedule
    await insertAuthor({ first_name: "a1" });
    // And the author has a persisted draft schedule
    await insertAuthorSchedule({ author_id: 1, overview: "draft" });
    const em = newEntityManager();
    const parent = await em.load(AuthorSchedule, "authorSchedule:1");
    // When application code reads the field without using its generated getter
    getField(parent, "overview");
    // And another connection invalidates that read
    await knex("author_schedules").where("id", parent.idUntagged).update({ updated_at: "2050-01-01" });
    // Then the direct read has the same protection as a getter read
    await expect(em.flush()).rejects.toThrow(ReadDriftError);
  });

  it("internal getField reads do not mark the entity as read locked", async () => {
    // Given a configured field on a loaded schedule
    await insertAuthor({ first_name: "a1" });
    // And the author has a persisted draft schedule
    await insertAuthorSchedule({ author_id: 1, overview: "draft" });
    const em = newEntityManager();
    const parent = await em.load(AuthorSchedule, "authorSchedule:1");
    // And another connection changes its version
    await knex("author_schedules").where("id", parent.idUntagged).update({ updated_at: "2050-01-01" });
    // When housekeeping explicitly marks its read internal
    getField(parent, "overview", true);
    resetQueryCount();
    await em.flush();
    // Then it creates neither a read assertion nor a transaction
    expect(queries).toEqual([]);
  });

  it("checking whether a field is set does not mark it as read locked", async () => {
    // Given a configured field on a loaded schedule
    await insertAuthor({ first_name: "a1" });
    // And the author has a persisted draft schedule
    await insertAuthorSchedule({ author_id: 1, overview: "draft" });
    const em = newEntityManager();
    const parent = await em.load(AuthorSchedule, "authorSchedule:1");
    // When housekeeping checks presence without reading a domain value
    isFieldSet(parent, "overview");
    resetQueryCount();
    await em.flush();
    // Then the presence check creates no assertion
    expect(queries).toEqual([]);
  });

  it("applying unchanged opts does not mark the entity as read locked", async () => {
    // Given a configured field on a loaded schedule
    await insertAuthor({ first_name: "a1" });
    // And the author has a persisted draft schedule
    await insertAuthorSchedule({ author_id: 1, overview: "draft" });
    const em = newEntityManager();
    const parent = await em.load(AuthorSchedule, "authorSchedule:1");
    // When opts application inspects the current value without changing it
    parent.set({ overview: "draft" });
    resetQueryCount();
    await em.flush();
    // Then the internal inspection does not become a protected application read
    expect(queries).toEqual([]);
  });

  it("read locks entities read by trusted business logic", async () => {
    // Given a configured field on a loaded schedule
    await insertAuthor({ first_name: "a1" });
    // And the author has a persisted draft schedule
    await insertAuthorSchedule({ author_id: 1, overview: "draft" });
    const em = newEntityManager();
    const parent = await em.load(AuthorSchedule, "authorSchedule:1");
    // When trusted domain logic reads the field, as hooks and rules do
    runInTrustedContext(() => getField(parent, "overview"));
    // And another connection invalidates the read
    await knex("author_schedules").where("id", parent.idUntagged).update({ updated_at: "2050-01-01" });
    // Then auth trust has not disabled read drift protection
    await expect(em.flush()).rejects.toThrow(ReadDriftError);
  });

  it("read locks source entities when cloning", async () => {
    // Given a configured field on a loaded schedule
    await insertAuthor({ first_name: "a1" });
    // And the author has a persisted draft schedule
    await insertAuthorSchedule({ author_id: 1, overview: "draft" });
    const em = newEntityManager();
    const parent = await em.load(AuthorSchedule, "authorSchedule:1");
    // When application logic copies the configured field into a new entity
    await em.clone(parent);
    // And another connection changes the source row
    await knex("author_schedules").where("id", parent.idUntagged).update({ updated_at: "2050-01-01" });
    // Then cloning cannot commit a protected value copied from a stale source
    await expect(em.flush()).rejects.toThrow(ReadDriftError);
  });

  it("read locks entities accessed through changes.originalValue", async () => {
    // Given a configured field on an unchanged loaded schedule
    await insertAuthor({ first_name: "a1" });
    // And the author has a persisted draft schedule
    await insertAuthorSchedule({ author_id: 1, overview: "draft" });
    const em = newEntityManager();
    const parent = await em.load(AuthorSchedule, "authorSchedule:1");
    // When application logic reads the loaded value through the changes API
    void parent.changes.overview.originalValue;
    // And another connection changes the source row
    await knex("author_schedules").where("id", parent.idUntagged).update({ updated_at: "2050-01-01" });
    // Then that domain read has not been treated as housekeeping
    await expect(em.flush()).rejects.toThrow(ReadDriftError);
  });

  it("protects a field whose first read was an internal setter comparison", async () => {
    // Given an author's protected shape has only been read by an unchanged setter
    await insertAuthor({ first_name: "a1", favorite_shape: "circle" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    author.favoriteShape = FavoriteShape.Circle;
    // When application logic reads that already-cached shape
    void author.favoriteShape;
    // And another connection invalidates the decision
    await knex("authors").where("id", 1).update({ updated_at: "2050-01-01" });
    // Then the internal read did not consume application read protection
    await expect(em.flush()).rejects.toThrow(ReadDriftError);
  });

  it("retains implicit read protection without rereading a field after flush", async () => {
    // Given an author's protected shape was read and successfully checked
    await insertAuthor({ first_name: "a1", favorite_shape: "circle" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    void author.favoriteShape;
    await em.flush();
    // And another connection changes the author after that flush
    await knex("authors").where("id", 1).update({ updated_at: "2050-01-01" });
    // When the EM flushes again without another field read
    const flushed = em.flush();
    // Then the original read remains protected
    await expect(flushed).rejects.toThrow(ReadDriftError);
  });

  it("protects a new entity after persistence without another field read", async () => {
    // Given a new author's protected shape is read before its first insert
    const em = newEntityManager();
    const author = newAuthor(em, { favoriteShape: FavoriteShape.Circle });
    void author.favoriteShape;
    await em.flush();
    // And another connection changes the newly persisted row
    await knex("authors").where("id", author.idUntagged).update({ updated_at: "2050-01-01" });
    // When the EM flushes without rereading that field
    const flushed = em.flush();
    // Then the original new-entity read was enrolled for later protection
    await expect(flushed).rejects.toThrow(ReadDriftError);
  });

  it("retains explicit assertions made before an entity was saved", async () => {
    // Given a new author is explicitly protected before persistence
    const em = newEntityManager();
    const author = newAuthor(em);
    em.assertUnchanged(author);
    await em.flush();
    // And another connection invalidates its inserted version
    await knex("authors").where("id", author.idUntagged).update({ updated_at: "2050-01-01" });
    // When the EM flushes again without asserting the author again
    const flushed = em.flush();
    // Then the original assertion detects drift
    await expect(flushed).rejects.toThrow(ReadDriftError);
  });

  it("uses a protected entity's own successful write as its next expected version", async () => {
    // Given an author is protected and then changed by this EM
    await insertAuthor({ first_name: "a1", favorite_shape: "circle" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    void author.favoriteShape;
    author.firstName = "new name";
    await em.flush();
    // When the retained dependency is checked without another write
    const flushed = em.flush();
    // Then its newly saved version passes read protection
    await expect(flushed).resolves.toEqual([]);
  });

  it("does not check entities deleted by this EM on later flushes", async () => {
    // Given an author was protected before being deleted by this EM
    await insertAuthor({ first_name: "a1", favorite_shape: "circle" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    void author.favoriteShape;
    em.delete(author);
    await em.flush();
    // When the EM flushes after its own deletion has completed
    resetQueryCount();
    await em.flush();
    // Then the deleted dependency requires neither a read check nor an empty transaction
    expect(queries).toEqual([]);
  });

  it("compares an asserted field in Postgres while locking its row", async () => {
    // Given a loaded author
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    // When a decision only depends on its first name
    em.assertUnchanged(author, ["firstName"]);
    resetQueryCount();
    await em.flush();
    // Then the row is locked, and only a drift flag for that column comes back
    expect(shareQueries()).toEqual([
      "WITH expected AS (SELECT unnest($1::int[]) AS id, unnest($2::character varying[]) AS first_name) SELECT t.id AS id, t.first_name IS DISTINCT FROM expected.first_name AS first_name FROM authors t JOIN expected ON t.id = expected.id ORDER BY t.id FOR SHARE OF t",
    ]);
  });

  it("passes a field assertion when only another column changes", async () => {
    // Given an author whose first name is asserted
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    em.assertUnchanged(author, ["firstName"]);
    // And another connection changes only its last name, bumping the row version
    await knex("authors").where("id", 1).update({ last_name: "changed", updated_at: "2050-01-01" });
    // When we flush
    const flushed = em.flush();
    // Then the unrelated change does not fail the flush
    await expect(flushed).resolves.toEqual([]);
  });

  it("rejects a field assertion when the asserted column changes", async () => {
    // Given an author whose first name is asserted
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    em.assertUnchanged(author, ["firstName"]);
    // And another connection renames the author
    await knex("authors").where("id", 1).update({ first_name: "a2" });
    // When we flush
    const flushed = em.flush();
    // Then the drift names the field with its expected and actual values
    await expect(flushed).rejects.toThrow('Read drift: a:1.firstName expected "a1", actual "a2"');
  });

  it("rejects a field assertion when the row is deleted", async () => {
    // Given an author whose first name is asserted
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    em.assertUnchanged(author, ["firstName"]);
    // And another connection deletes the author
    await knex("authors").where("id", 1).delete();
    // When we flush
    const flushed = em.flush();
    // Then the missing row is drift
    await expect(flushed).rejects.toThrow('Read drift: a:1.firstName expected "a1", actual deleted');
  });

  it("rejects a row assertion when an unrelated column changes", async () => {
    // Given an author whose whole row is asserted
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    em.assertUnchanged(author);
    // And another connection changes only its last name, bumping the row version
    await knex("authors").where("id", 1).update({ last_name: "changed", updated_at: "2050-01-01" });
    // When we flush
    const flushed = em.flush();
    // Then the row-level assertion still fails
    await expect(flushed).rejects.toThrow(ReadDriftError);
  });

  it("treats a row and a field assertion on the same entity as a row assertion", async () => {
    // Given an author whose first name is asserted
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    em.assertUnchanged(author, ["firstName"]);
    // And its whole row is also asserted
    em.assertUnchanged(author);
    // And another connection changes only its last name, bumping the row version
    await knex("authors").where("id", 1).update({ last_name: "changed", updated_at: "2050-01-01" });
    // When we flush
    const flushed = em.flush();
    // Then the row assertion fails the flush on the last-name change
    await expect(flushed).rejects.toThrow(ReadDriftError);
  });

  it("rejects a field assertion when a many-to-one foreign key changes", async () => {
    // Given two authors
    await insertAuthor({ first_name: "a1" });
    await insertAuthor({ first_name: "a2" });
    // And a book whose author is asserted
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const book = await em.load(Book, "b:1");
    em.assertUnchanged(book, ["author"]);
    // And another connection moves the book to the second author
    await knex("books").where("id", 1).update({ author_id: 2 });
    // When we flush
    const flushed = em.flush();
    // Then the drift reports the tagged ids
    await expect(flushed).rejects.toThrow('Read drift: b:1.author expected "a:1", actual "a:2"');
  });

  it("rejects a field assertion when an enum column changes", async () => {
    // Given a small publisher whose size is asserted
    await insertPublisher({ name: "p1", size_id: 1 });
    const em = newEntityManager();
    const publisher = await em.load(SmallPublisher, "p:1");
    em.assertUnchanged(publisher, ["size"]);
    // And another connection changes its size
    await knex("publishers").where("id", 1).update({ size_id: 2 });
    // When we flush
    const flushed = em.flush();
    // Then the drift reports the enum codes
    await expect(flushed).rejects.toThrow('Read drift: p:1.size expected "SMALL", actual "LARGE"');
  });

  it("rejects a field assertion when a jsonb column changes", async () => {
    // Given an author stat with some json
    await saveAuthorStat({ json: { a: 1 } });
    const em = newEntityManager();
    const stat = await em.load(AuthorStat, "as:1");
    em.assertUnchanged(stat, ["json"]);
    // And another connection changes the json
    await knex("author_stats")
      .where("id", 1)
      .update({ json: { a: 2 } });
    // When we flush
    const flushed = em.flush();
    // Then the drift reports both json values
    await expect(flushed).rejects.toThrow('Read drift: as:1.json expected {"a":1}, actual {"a":2}');
  });

  it("ignores jsonb key order when comparing a saved value", async () => {
    // Given an author stat with some json
    await saveAuthorStat({ json: { a: 1 } });
    const em = newEntityManager();
    const stat = await em.load(AuthorStat, "as:1");
    // And this EM saves json, and Postgres stores its keys in a different order
    stat.json = { zeta: { y: 1, x: 2 }, a: 1 };
    await em.flush();
    // When the saved json becomes a read dependency
    em.assertUnchanged(stat, ["json"]);
    const flushed = em.flush();
    // Then the reordered keys are not drift
    await expect(flushed).resolves.toEqual([]);
  });

  it("rejects a field assertion when an array column changes", async () => {
    // Given an author stat with some days
    await saveAuthorStat({ days: [1, 2] });
    const em = newEntityManager();
    const stat = await em.load(AuthorStat, "as:1");
    em.assertUnchanged(stat, ["days"]);
    // And another connection appends a day
    await knex("author_stats")
      .where("id", 1)
      .update({ days: [1, 2, 3] });
    // When we flush
    const flushed = em.flush();
    // Then the drift reports both arrays
    await expect(flushed).rejects.toThrow("Read drift: as:1.days expected [1,2], actual [1,2,3]");
  });

  it("rejects a field assertion when a polymorphic reference changes", async () => {
    // Given an author and a book
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    // And a comment on the book whose parent is asserted
    await insertComment({ text: "c1", parent_book_id: 1 });
    const em = newEntityManager();
    const comment = await em.load(Comment, "comment:1");
    em.assertUnchanged(comment, ["parent"]);
    // And another connection moves the comment to the author
    await knex("comments").where("id", 1).update({ parent_book_id: null, parent_author_id: 1 });
    // When we flush
    const flushed = em.flush();
    // Then the drift reports the tagged ids of both parents
    await expect(flushed).rejects.toThrow('Read drift: comment:1.parent expected "b:1", actual "a:1"');
  });

  it("rejects a field assertion when a column on a CTI subtype table changes", async () => {
    // Given a small publisher whose city, stored in small_publishers, is asserted
    await insertPublisher({ name: "p1", city: "c1" });
    const em = newEntityManager();
    const publisher = await em.load(SmallPublisher, "p:1");
    em.assertUnchanged(publisher, ["city"]);
    // And another connection changes its city
    await knex("small_publishers").where("id", 1).update({ city: "c2" });
    // When we flush
    const flushed = em.flush();
    // Then the subtype column's drift is detected
    await expect(flushed).rejects.toThrow('Read drift: p:1.city expected "c1", actual "c2"');
  });

  it("locks each CTI table that owns an asserted column, in table order", async () => {
    // Given a small publisher
    await insertPublisher({ name: "p1", city: "c1" });
    const em = newEntityManager();
    const publisher = await em.load(SmallPublisher, "p:1");
    // When a decision depends on its name, stored in publishers, and its city, stored in small_publishers
    em.assertUnchanged(publisher, ["city", "name"]);
    resetQueryCount();
    await em.flush();
    // Then the flush locks each table once, in table order
    expect(shareQueries()).toEqual([
      "WITH expected AS (SELECT unnest($1::int[]) AS id, unnest($2::character varying[]) AS name) SELECT t.id AS id, t.name IS DISTINCT FROM expected.name AS name FROM publishers t JOIN expected ON t.id = expected.id ORDER BY t.id FOR SHARE OF t",
      "WITH expected AS (SELECT unnest($1::int[]) AS id, unnest($2::text[]) AS city) SELECT t.id AS id, t.city IS DISTINCT FROM expected.city AS city FROM small_publishers t JOIN expected ON t.id = expected.id ORDER BY t.id FOR SHARE OF t",
    ]);
  });

  it("checks a column that CTI sibling subtypes both assert", async () => {
    // Given a small publisher and a large publisher, whose names both live in publishers
    await insertPublisher({ id: 1, name: "p1" });
    await insertLargePublisher({ id: 2, name: "p2" });
    const em = newEntityManager();
    const small = await em.load(SmallPublisher, "p:1");
    const large = await em.load(LargePublisher, "p:2");
    // And both names are asserted
    em.assertUnchanged(small, ["name"]);
    em.assertUnchanged(large, ["name"]);
    // And another connection renames the large publisher
    await knex("publishers").where("id", 2).update({ name: "p3" });
    // When we flush
    const flushed = em.flush();
    // Then one check of the shared column detects the rename
    await expect(flushed).rejects.toThrow('Read drift: p:2.name expected "p2", actual "p3"');
  });

  it("checks a column that STI sibling subtypes both assert", async () => {
    // Given an old task and a new task, which share the tasks table
    await insertTask({ type: "OLD", shared_subtype_field: 1 });
    await insertTask({ type: "NEW", shared_subtype_field: 2 });
    const em = newEntityManager();
    const [oldTask, newTask] = await em.loadAll(Task, ["task:1", "task:2"]);
    // And both tasks' shared subtype field is asserted
    em.assertUnchanged(oldTask as TaskOld, ["sharedSubtypeField"]);
    em.assertUnchanged(newTask as TaskNew, ["sharedSubtypeField"]);
    // And another connection changes the new task's value
    await knex("tasks").where("id", 2).update({ shared_subtype_field: 3 });
    // When we flush
    const flushed = em.flush();
    // Then one check of the shared column detects the change
    await expect(flushed).rejects.toThrow("Read drift: task:2.sharedSubtypeField expected 2, actual 3");
  });

  it("does not read lock a field assertion on a written entity", async () => {
    // Given an author whose first name is asserted
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    em.assertUnchanged(author, ["firstName"]);
    // When this EM also changes the author
    author.firstName = "changed";
    resetQueryCount();
    await em.flush();
    // Then the oplock covers it instead of a read lock
    expect(shareQueries()).toEqual([]);
  });

  it("uses the last saved value when checking a field assertion", async () => {
    // Given an author loaded into this EM
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    // And this EM successfully renames the author
    author.firstName = "a2";
    await em.flush();
    // When the first name becomes a read dependency in a later flush
    em.assertUnchanged(author, ["firstName"]);
    const flushed = em.flush();
    // Then the saved first name is accepted instead of the loaded one
    await expect(flushed).resolves.toEqual([]);
  });

  it("does not check an unloaded lazy field", async () => {
    // Given a parent group whose lazy bulk data is asserted but never loaded
    await insertParentGroup({ bulk_data: { a: 1 } });
    const em = newEntityManager();
    const group = await em.load(ParentGroup, "parentGroup:1");
    em.assertUnchanged(group, ["bulkData"]);
    // And another connection changes the bulk data
    await knex("parent_groups")
      .where("id", 1)
      .update({ bulk_data: { a: 2 } });
    // When we flush
    resetQueryCount();
    await em.flush();
    // Then the flush locks no rows, because code can't have read an unloaded value
    expect(shareQueries()).toEqual([]);
  });

  it("rejects a field assertion when a loaded lazy field changes", async () => {
    // Given a parent group whose lazy bulk data is loaded and asserted
    await insertParentGroup({ bulk_data: { a: 1 } });
    const em = newEntityManager();
    const group = await em.load(ParentGroup, "parentGroup:1");
    await group.bulkData.load();
    em.assertUnchanged(group, ["bulkData"]);
    // And another connection changes the bulk data
    await knex("parent_groups")
      .where("id", 1)
      .update({ bulk_data: { a: 2 } });
    // When we flush
    const flushed = em.flush();
    // Then the loaded value's drift is detected
    await expect(flushed).rejects.toThrow('Read drift: parentGroup:1.bulkData expected {"a":1}, actual {"a":2}');
  });

  it('detects drift after reading a field configured with "field"', async () => {
    // Given an author stat whose nullableText is configured with `"assertUnchanged": "field"`
    await saveAuthorStat({});
    await knex("author_stats").where("id", 1).update({ nullable_text: "1" });
    const em = newEntityManager();
    const stat = await em.load(AuthorStat, "as:1");
    // When application logic reads it
    void stat.nullableText;
    // And another connection changes it
    await knex("author_stats").where("id", 1).update({ nullable_text: "2" });
    // Then the implicit field assertion detects the drift
    await expect(em.flush()).rejects.toThrow('Read drift: as:1.nullableText expected "1", actual "2"');
  });

  it('ignores other columns after reading a field configured with "field"', async () => {
    // Given an author stat whose nullableText is configured with `"assertUnchanged": "field"`
    await saveAuthorStat({});
    await knex("author_stats").where("id", 1).update({ nullable_text: "1" });
    const em = newEntityManager();
    const stat = await em.load(AuthorStat, "as:1");
    // When application logic reads it
    void stat.nullableText;
    // And another connection changes only its name, bumping the row version
    await knex("author_stats").where("id", 1).update({ name: "changed", updated_at: "2050-01-01" });
    // Then the unrelated change does not fail the flush
    await expect(em.flush()).resolves.toEqual([]);
  });

  it('detects drift after a ReactiveField configured with "field" returns its stored value', async () => {
    // Given a publisher whose favoriteAuthorName is configured with `"assertUnchanged": "field"`
    await insertPublisher({ name: "p1" });
    await knex("publishers").where("id", 1).update({ favorite_author_name: "a1" });
    const em = newEntityManager();
    const publisher = await em.load(Publisher, "p:1");
    // When application logic reads the stored value, without loading the hint to recompute it
    void publisher.favoriteAuthorName.get;
    // And another connection changes the stored value
    await knex("publishers").where("id", 1).update({ favorite_author_name: "a2" });
    // Then the implicit field assertion detects the drift
    await expect(em.flush()).rejects.toThrow('Read drift: p:1.favoriteAuthorName expected "a1", actual "a2"');
  });

  it("accepts an unchanged timestamp field despite microsecond precision in the database", async () => {
    // Given an author whose created_at has microseconds, which a JS Date drops
    await insertAuthor({ first_name: "a1" });
    await knex("authors").where("id", 1).update({ created_at: "2020-01-01T00:00:00.123456Z" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    // When its millisecond-precision createdAt is asserted
    em.assertUnchanged(author, ["createdAt"]);
    const flushed = em.flush();
    // Then the dropped microseconds are not drift
    await expect(flushed).resolves.toEqual([]);
  });

  it("accepts an unchanged enum array field whose column is null", async () => {
    // Given an author whose favorite_colors column is null, which loads as an empty array
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    // When its favoriteColors are asserted
    em.assertUnchanged(author, ["favoriteColors"]);
    const flushed = em.flush();
    // Then the empty array matches the null column
    await expect(flushed).resolves.toEqual([]);
  });

  it("accepts an unchanged polymorphic reference whose components share a base type", async () => {
    // Given a small publisher
    await insertPublisher({ id: 1, name: "p1" });
    // And a user whose favoritePublisher, which has large and small components, points at the small publisher
    await insertUser({ name: "u1", favorite_publisher_small_id: 1 });
    const em = newEntityManager();
    // And the EM only knows the tagged id p:1, not whether it's a small or large publisher
    const user = await em.load(User, "u:1");
    // When the favorite publisher is asserted
    em.assertUnchanged(user, ["favoritePublisher"]);
    const flushed = em.flush();
    // Then the unchanged reference is not drift
    await expect(flushed).resolves.toEqual([]);
  });

  it("rejects a field assertion when a polymorphic reference moves to another component of the same base type", async () => {
    // Given a small publisher and a large publisher
    await insertPublisher({ id: 1, name: "p1" });
    await insertLargePublisher({ id: 2, name: "p2" });
    // And a user whose favorite publisher is the small publisher, and is asserted
    await insertUser({ name: "u1", favorite_publisher_small_id: 1 });
    const em = newEntityManager();
    const user = await em.load(User, "u:1");
    em.assertUnchanged(user, ["favoritePublisher"]);
    // And another connection changes it to the large publisher
    await knex("users").where("id", 1).update({ favorite_publisher_small_id: null, favorite_publisher_large_id: 2 });
    // When we flush
    const flushed = em.flush();
    // Then the drift reports both publishers
    await expect(flushed).rejects.toThrow('Read drift: u:1.favoritePublisher expected "p:1", actual "p:2"');
  });

  it("checks row and field assertions on the same table in one query", async () => {
    // Given two authors
    await insertAuthor({ first_name: "a1" });
    await insertAuthor({ first_name: "a2" });
    const em = newEntityManager();
    const [a1, a2] = await em.loadAll(Author, ["a:1", "a:2"]);
    // When the first author's row and the second author's first name are asserted
    em.assertUnchanged(a1);
    em.assertUnchanged(a2, ["firstName"]);
    resetQueryCount();
    await em.flush();
    // Then one query locks both rows, with drift flags for the version and the first name
    expect(shareQueries()).toEqual([
      "WITH expected AS (SELECT unnest($1::int[]) AS id, unnest($2::timestamp with time zone[]) AS updated_at, unnest($3::character varying[]) AS first_name) SELECT t.id AS id, date_trunc('milliseconds', t.updated_at) IS DISTINCT FROM expected.updated_at AS updated_at, t.first_name IS DISTINCT FROM expected.first_name AS first_name FROM authors t JOIN expected ON t.id = expected.id ORDER BY t.id FOR SHARE OF t",
    ]);
  });
});

/** Saves an author stat in its own EM, so each test can load it into a fresh EM. */
async function saveAuthorStat(opts: Parameters<typeof newAuthorStat>[1]): Promise<void> {
  const em = newEntityManager();
  newAuthorStat(em, opts);
  await em.flush();
}

/** Returns only the read drift locking queries. */
function shareQueries(): string[] {
  return queries.filter((q) => q.includes(" FOR SHARE"));
}
