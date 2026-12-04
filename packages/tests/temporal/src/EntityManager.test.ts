import { setLastNow } from "joist-orm";
import { Author } from "src/entities";
import { knex, newEntityManager } from "src/setupDbTests";

describe("EntityManager", () => {
  it("changes updatedAt even when the previous write was in the same millisecond", async () => {
    // Given an author with an updatedAt one minute ahead, so that the real clock stays behind it during the test
    const writtenAt = new Date(Date.now() + 60_000);
    await knex.insert({ firstName: "a1", birthday: "2000-01-01", updated_at: writtenAt }).into("authors");
    // And we load updatedAt in the session's UTC timezone, while Joist creates new timestamps in Los Angeles time
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    expect(author.updatedAt.timeZoneId).toBe("UTC");
    // And the next flush uses that same millisecond, because Joist's clock moves 1ms past `lastNow`
    setLastNow(new Date(writtenAt.getTime() - 1));
    try {
      // When the author is renamed
      author.firstName = "a2";
      await em.flush();
      // Then updatedAt is 1ms later than the previous write
      expect(author.updatedAt.epochMilliseconds).toBe(writtenAt.getTime() + 1);
    } finally {
      // Reset `lastNow` so that later tests use the real clock
      setLastNow(undefined);
    }
  });
});
