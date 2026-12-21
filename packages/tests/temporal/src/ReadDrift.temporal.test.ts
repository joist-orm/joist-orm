import { ReadDriftError, Temporal } from "joist-orm";
import { Author, Book } from "src/entities";
import { knex, newEntityManager } from "src/setupDbTests";

describe("ReadDrift.temporal", () => {
  it("accepts an unchanged microsecond-precision version", async () => {
    // Given an author whose version has database microsecond precision
    await knex
      .insert({ firstName: "a1", birthday: "2000-01-01", updated_at: "2050-01-01T00:00:00.123456Z" })
      .into("authors");
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    // When its loaded version is asserted
    em.assertUnchanged(author);
    // Then the unchanged version succeeds
    await expect(em.flush()).resolves.toEqual([]);
  });

  it("detects drift smaller than a millisecond", async () => {
    // Given a loaded microsecond-precision author version
    await knex
      .insert({ firstName: "a1", birthday: "2000-01-01", updated_at: "2050-01-01T00:00:00.123456Z" })
      .into("authors");
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    // And another connection advances the version by one microsecond
    await knex("authors").where("id", author.idUntagged).update({ updated_at: "2050-01-01T00:00:00.123457Z" });
    // When its loaded version is asserted
    em.assertUnchanged(author);
    // Then the microsecond drift is rejected
    await expect(em.flush()).rejects.toThrow(ReadDriftError);
  });

  it("compares instants across session timezones", async () => {
    // Given an author loaded from a UTC session
    await knex.insert({ firstName: "a1", birthday: "2000-01-01" }).into("authors");
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    // When the assertion is checked in a transaction using a different timezone
    em.assertUnchanged(author);
    await em.transaction(async () => {
      await em.driver.executeQuery(em, "SET LOCAL TIME ZONE 'America/New_York'", []);
      // Then the same instant is accepted despite its different textual offset
      await expect(em.flush()).resolves.toEqual([]);
    });
  });

  it("compares a saved zoned field as an instant, not by its time zone", async () => {
    // Given a book loaded into this EM
    await knex.insert({ firstName: "a1", birthday: "2000-01-01" }).into("authors");
    await knex.insert({ title: "b1", author_id: 1, published_at: "2020-01-01T00:00:00Z" }).into("book");
    const em = newEntityManager();
    const book = await em.load(Book, "b:1");
    // And this EM saves a publication instant in Tokyo time, which loads back in Los Angeles time
    book.publishedAt = Temporal.ZonedDateTime.from("2021-01-01T09:00:00+09:00[Asia/Tokyo]");
    await em.flush();
    // When the saved instant becomes a read dependency
    em.assertUnchanged(book, ["publishedAt"]);
    const flushed = em.flush();
    // Then the same instant in a different time zone is not drift
    await expect(flushed).resolves.toEqual([]);
  });

  it("compares a saved zoned array field as instants, not by their time zones", async () => {
    // Given a book loaded into this EM
    await knex.insert({ firstName: "a1", birthday: "2000-01-01" }).into("authors");
    await knex.insert({ title: "b1", author_id: 1, published_at: "2020-01-01T00:00:00Z" }).into("book");
    const em = newEntityManager();
    const book = await em.load(Book, "b:1");
    // And this EM saves instants in Tokyo time, which load back in Los Angeles time
    book.timestampTzs = [Temporal.ZonedDateTime.from("2021-01-01T09:00:00+09:00[Asia/Tokyo]")];
    await em.flush();
    // When the saved instants become a read dependency
    em.assertUnchanged(book, ["timestampTzs"]);
    const flushed = em.flush();
    // Then the same instants in a different time zone are not drift
    await expect(flushed).resolves.toEqual([]);
  });
});
