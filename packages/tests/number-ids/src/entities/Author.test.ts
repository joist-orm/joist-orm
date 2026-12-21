import { Author, newAuthor } from "src/entities";
import { insertAuthor } from "src/entities/inserts";
import { newEntityManager } from "src/setupDbTests";

describe("Author", () => {
  it("can load an entity with a number id", async () => {
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    const a1 = await em.find(Author, {});
    expect(a1[0].id).toEqual(1);
  });

  it("can create entities with number ids", async () => {
    const em = newEntityManager();
    const a1 = newAuthor(em);
    const a2 = newAuthor(em);
    await em.flush();
    expect(a1.id).toEqual(1);
    expect(a2.id).toEqual(2);
  });

  it("finds an author created with an explicit number id", async () => {
    // Given an author created with its id already chosen
    const em = newEntityManager();
    const a1 = em.create(Author, { id: 7, firstName: "a1" });
    // When we look the author up by its tagged id
    const found = em.getEntity("a:7");
    // Then we get the created author
    expect(found).toBe(a1);
  });

  it("can load entities number ids", async () => {
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    const a1 = await em.load(Author, 1);
    expect(a1.id).toEqual(1);
  });

  it("can run multiple find calls", async () => {
    const em = newEntityManager();
    const q1 = em.find(Author, { firstName: { eq: "a1" } });
    const q2 = em.find(Author, { lastName: { eq: "l1" } });
    await Promise.all([q1, q2]);
  });

  it("does not cache an unassigned ID across persistence", async () => {
    // Given a new author whose optional ID has already been read
    const em = newEntityManager();
    const author = newAuthor(em);
    void author.idMaybe;
    void author.idMaybe;
    // When persistence assigns its numeric ID
    await em.flush();
    void author.id;
    // Then repeated ID reads use the newly assigned numeric value
    expect(author.idMaybe).toBe(1);
  });
});
