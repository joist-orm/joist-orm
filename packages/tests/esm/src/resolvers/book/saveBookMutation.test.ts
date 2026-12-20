import { newAuthor } from "src/entities/index.js";
import { saveBook } from "src/resolvers/book/saveBookMutation.js";
import { makeRunInputMutation } from "src/resolvers/testUtils.js";

describe("saveBook", () => {
  it.withCtx("creates an entity with a many-to-one reference by ID", async (ctx) => {
    // Given Ann is an author
    const ann = newAuthor(ctx.em, { firstName: "Ann" });
    // When the mutation receives Ann's ID for a new book
    const result = await runSave(ctx, () => ({ title: "Draft", authorId: ann.id }));
    // Then the returned book lists Ann as its author
    expect(await result.book).toMatchEntity({ title: "Draft", author: ann });
  });
});

const runSave = makeRunInputMutation(saveBook);
