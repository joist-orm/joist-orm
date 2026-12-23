import { newPublisher } from "src/entities";
import { newEntityManager } from "src/setupDbTests";

import { select } from "./inserts";

describe("Publisher", () => {
  it.withCtx("assigns ids when the table name needs quotes", async () => {
    // Given a new publisher, whose `"Publisher"` table name needs quotes because it has a capital letter
    const em = newEntityManager();
    const p = newPublisher(em, { name: "p1" });
    // When we flush
    await em.flush();
    // Then the publisher has the first id from the `"Publisher_id_seq"` sequence
    expect(p.id).toBe("publisher:1");
    // And the row is in the db
    expect(await select("Publisher")).toMatchObject([{ id: 1, name: "p1" }]);
  });
});
