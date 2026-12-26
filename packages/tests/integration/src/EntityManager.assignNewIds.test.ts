import { getMetadata, isNew, setOpt } from "joist-orm";
import { newEntityManager } from "src/testEm";

import { Author, newAuthor, newPublisher } from "./entities";

describe("EntityManager.assignNewIds", () => {
  it("can assign entity IDs on request", async () => {
    const em = newEntityManager();

    // Given an entity
    const p1 = newPublisher(em, { name: "p1", authors: [{}] });
    expect(p1.idMaybe).toBeUndefined();

    // When I ask to assign the ids
    await em.assignNewIds();
    // Then the ID was set appropriately and the entity is still considered new
    expect(p1.id).toEqual("p:1");
    expect(p1.isNewEntity).toEqual(true);
    expect(isNew(p1)).toEqual(true);
    expect(em.getEntity("p:1")).toMatchEntity(p1);

    // And when I flush
    await em.flush();
    // Then the id remains the same and the entity is no longer new
    expect(p1.id).toEqual("p:1");
    expect(p1.isNewEntity).toEqual(false);
    expect(isNew(p1)).toEqual(false);
  });

  it("batches when requesting assigned ids", async () => {
    const em = newEntityManager();

    // Given an entity
    const p1 = newPublisher(em, { name: "p1" });
    expect(p1.idMaybe).toBeUndefined();
    const p2 = newPublisher(em, { name: "p2" });
    expect(p2.idMaybe).toBeUndefined();

    await Promise.all([em.assignNewIds(), em.assignNewIds()]);
    expect(p1.id).toEqual("p:1");
    expect(p1.isNewEntity).toEqual(true);
    expect(isNew(p1)).toEqual(true);
    expect(p2.id).toEqual("p:2");
    expect(p2.isNewEntity).toEqual(true);
    expect(isNew(p2)).toEqual(true);

    // expect next id is 3
    const p3 = newPublisher(em, { name: "p3" });
    await em.assignNewIds();
    expect(p3.id).toEqual("p:3");
  });

  it("does not allow opts to replace a preassigned ID", async () => {
    // Given a new publisher whose ID is already assigned and registered
    const em = newEntityManager();
    const publisher = newPublisher(em, { name: "p1" });
    await em.assignNewIds();
    // When application opts attempt to replace that identity before insertion
    // Then the assigned ID is immutable even though the entity is still new
    expect(() => setOpt(getMetadata(publisher), publisher, "id", "p:999")).toThrow("Cannot change assigned id");
  });

  it("assigns sequence IDs only to unassigned inserts in a mixed batch", async () => {
    // Given an author with an explicit ID between two unassigned authors
    const em = newEntityManager();
    const first = newAuthor(em, { firstName: "a1" });
    const explicit = em.create(Author, { id: "a:100", firstName: "a100" });
    const third = newAuthor(em, { firstName: "a3" });
    // When we flush all three authors together
    await em.flush();
    // Then only the two unassigned authors consume sequence IDs and the explicit ID stays intact
    expect(first.id).toEqual("a:1");
    expect(explicit.id).toEqual("a:100");
    expect(third.id).toEqual("a:2");
  });
});
