import { getInstanceData } from "joist-orm";
import {
  Author,
  Comment,
  newAuthor,
  newBook,
  newParentGroup,
  newPublisherGroup,
  newSmallPublisher,
  newTag,
} from "src/entities";
import { insertAuthor } from "src/entities/inserts";
import { jan1 } from "src/testDates";
import { newEntityManager, numberOfQueries, resetQueryCount } from "src/testEm";

const inspect = Symbol.for("nodejs.util.inspect.custom");

describe("Entity", () => {
  it("passes instanceof", () => {
    const em = newEntityManager();
    const a = em.create(Author, { firstName: "a1" });
    expect(a instanceof Author).toBe(true);
  });

  it("cannot be instantiated directly", () => {
    const em = newEntityManager();
    expect(() => {
      new Author(em);
    }).toThrow("Entities must be constructed by calling em.create or em.load");
  });

  it("has toString", async () => {
    const em = newEntityManager();
    const a = newAuthor(em);
    expect(a.toString()).toBe("Author#1");
    await em.assignNewIds();
    expect(a.toString()).toBe("Author#1");
    await em.flush();
    expect(a.toString()).toBe("Author#1:1");
    const a2 = newAuthor(em);
    expect(a2.toString()).toBe("Author#2");
  });

  it("can toString a new-then-deleted entity", async () => {
    const em = newEntityManager();
    const a = newAuthor(em);
    em.delete(a);
    expect(a.toString()).toBe("Author#1");
    await em.flush();
    expect(a.toString()).toBe("Author#1");
  });

  it("can toString a new entity with existing entities", async () => {
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    const a1 = await em.load(Author, "a:1");
    const a2 = newAuthor(em);
    expect(a1.toString()).toBe("Author:1");
    expect(a2.toString()).toBe("Author#1");
    expect(a1.toTaggedString()).toBe("a:1");
    expect(a2.toTaggedString()).toBe("a#1");
  });

  it("has toTaggedString", async () => {
    const em = newEntityManager();
    const a = newAuthor(em);
    expect(a.toTaggedString()).toBe("a#1");
    await em.assignNewIds();
    expect(a.toTaggedString()).toBe("a#1");
    await em.flush();
    expect(a.toTaggedString()).toBe("a#1:1");
  });

  it("implements inspect for saved entities", async () => {
    const em = newEntityManager();
    const [a1, a2] = [newAuthor(em), newAuthor(em)];
    await em.flush();
    const a3 = newAuthor(em);
    expect((a1 as any)[inspect]()).toEqual("Author#1:1");
    expect((a2 as any)[inspect]()).toEqual("Author#2:2");
    expect((a3 as any)[inspect]()).toEqual("Author#3");
  });

  it("formats relations and properties as entity.fieldName in toString and inspect", async () => {
    // Given persisted and new entities with references, collections, properties, and async methods
    await insertAuthor({ first_name: "Ann" });
    const em = newEntityManager();
    const ann = await em.load(Author, "a:1");
    const book = newBook(em, { author: ann });
    const publisher = newSmallPublisher(em);
    const publisherGroup = newPublisherGroup(em);
    const tag = newTag(em, 1);
    const parentGroup = newParentGroup(em);
    const cases: Array<[any, string]> = [
      [ann.books, "Author:1.books"],
      [ann.tags, "Author:1.tags"],
      [ann.image, "Author:1.image"],
      [ann.publisher, "Author:1.publisher"],
      [ann.favoriteBook, "Author:1.favoriteBook"],
      [ann.bestReviews, "Author:1.bestReviews"],
      [ann.mentorsRecursive, "Author:1.mentorsRecursive"],
      [ann.latestComment, "Author:1.latestComment"],
      [ann.reviews, "Author:1.reviews"],
      [ann.reviewedBooks, "Author:1.reviewedBooks"],
      [ann.numberOfBooks, "Author:1.numberOfBooks"],
      [ann.latestComments, "Author:1.latestComments"],
      [ann.numberOfBooks2, "Author:1.numberOfBooks2"],
      [ann.booksTitles, "Author:1.booksTitles"],
      [ann.booksWithTitle, "Author:1.booksWithTitle"],
      [ann.hasLowerCaseFirstName, "Author:1.hasLowerCaseFirstName"],
      [book.author, "Book#1.author"],
      [publisher.allImages, "SmallPublisher#1.allImages"],
      [publisher.logoColors, "SmallPublisher#1.logoColors"],
      [publisher.numberOfAuthors, "SmallPublisher#1.numberOfAuthors"],
      [publisherGroup.critics, "PublisherGroup#1.critics"],
      [tag.authors, "Tag#1.authors"],
      [parentGroup.bulkData, "ParentGroup#1.bulkData"],
    ];
    resetQueryCount();
    // When callers format or inspect each relation and property
    // Then both toString and Node's custom inspect method return the entity.fieldName label without querying
    for (const [relation, expected] of cases) {
      expect(relation.toString()).toBe(expected);
      expect(relation[inspect]()).toBe(expected);
    }
    expect(numberOfQueries).toBe(0);
  });

  it("can toJSON a new entity", () => {
    const em = newEntityManager();
    const a = newAuthor(em);
    expect(a.toJSON()).toMatchObject({
      id: null,
    });
  });

  it("can toJSON a new entity with a new m2o", () => {
    const em = newEntityManager();
    const a = newAuthor(em);
    const b = newBook(em, { author: a });
    expect(b.toJSON()).toMatchObject({ id: null });
  });

  it("does not expose the metadata via Object.keys/enumerable properties", async () => {
    await insertAuthor({ first_name: "f" });
    const em = newEntityManager();
    const author = await em.load(Author, "1");
    // This method will blow up if it recurses into the metadata
    deepCopyAndNormalize(author);
    // Otherwise we don't assert on this b/c the behavior is different between
    // the with/without joist-transform-properties test runs
    // expect(copy).toMatchInlineSnapshot;
  });

  describe("set", () => {
    it("can set a field", () => {
      const em = newEntityManager();
      const a = newAuthor(em);
      const b = newBook(em, { author: a });
      expect(b.toJSON()).toMatchObject({ id: null });
    });

    it("setting optional fields to null is allowed", () => {
      const em = newEntityManager();
      const author = em.create(Author, { firstName: "a1" });
      author.set({ lastName: null });
      expect(author.lastName).toBeUndefined();
    });

    it("cannot set with a null required field", async () => {
      const em = newEntityManager();
      const a1 = em.create(Author, { firstName: "a1" });
      // @ts-expect-error
      a1.set({ firstName: null });
      await expect(em.flush()).rejects.toThrow("firstName is required");
    });

    it("cannot set an invalid field", async () => {
      const em = newEntityManager();
      const a1 = em.create(Author, { firstName: "a1" });
      expect(() => {
        // @ts-expect-error
        a1.set({ fooBar: null });
      }).toThrow("Unknown field fooBar");
    });

    it("cannot set over an async field", async () => {
      const em = newEntityManager();
      const a1 = em.create(Author, { firstName: "a1" });
      expect(() => {
        a1.set({ latestComments: [] } as any);
      }).toThrow("Invalid argument, cannot set over latestComments PropertyImpl");
    });

    it("cannot set over a Property in em.create", () => {
      const em = newEntityManager();
      expect(() => {
        em.create(Author, { firstName: "a1", latestComments: [] });
      }).toThrow("Invalid argument, cannot set over latestComments PropertyImpl");
    });

    it("throws when setting a hasOneDerived relation", async () => {
      // Given a new author with a derived latestComment relation
      const em = newEntityManager();
      const a1 = em.create(Author, { firstName: "a1" });
      // When a caller tries to set latestComment through entity.set
      // Then set throws an error naming the author and field
      expect(() => {
        a1.set({ latestComment: [] } as any);
      }).toThrow("'set' not implemented on Author#1.latestComment");
    });

    it("cannot set over a reactive field", async () => {
      const em = newEntityManager();
      const a1 = em.create(Author, { firstName: "a1" });
      expect(() => {
        a1.set({ numberOfPublicReviews: 2 } as any);
      }).toThrow("Invalid argument, cannot set over numberOfPublicReviews ReactiveFieldImpl");
    });

    it("cannot set over a ReactiveField in em.create", () => {
      const em = newEntityManager();
      expect(() => {
        em.create(Author, { firstName: "a1", numberOfPublicReviews: 2 });
      }).toThrow("Invalid argument, cannot set over numberOfPublicReviews ReactiveFieldImpl");
    });

    it("cannot set over a ReactiveField in em.createPartial", () => {
      const em = newEntityManager();
      expect(() => {
        // @ts-expect-error
        em.createPartial(Author, { numberOfPublicReviews: 2 });
      }).toThrow("Invalid argument, cannot set over numberOfPublicReviews ReactiveFieldImpl");
    });

    it("cannot set over a ReactiveReference in set", () => {
      const em = newEntityManager();
      const a1 = em.create(Author, { firstName: "a1" });
      expect(() => {
        // @ts-expect-error
        a1.set({ favoriteBook: undefined });
      }).toThrow("Cannot set Author#1.favoriteBook ReactiveReference directly.");
    });

    it("cannot set over a ReactiveReference in em.create", () => {
      const em = newEntityManager();
      expect(() => {
        em.create(Author, { firstName: "a1", favoriteBook: 123 });
      }).toThrow("ReactiveReference Author#1.favoriteBook cannot be set via opts");
    });

    it("cannot set over a ReactiveReference in em.createPartial", () => {
      const em = newEntityManager();
      expect(() => {
        // @ts-expect-error
        em.createPartial(Author, { favoriteBook: 123 });
      }).toThrow("ReactiveReference Author#1.favoriteBook cannot be set via opts");
    });

    it("ignores sets of the same value", async () => {
      await insertAuthor({ first_name: "a1" });
      const em = newEntityManager();
      const a1 = await em.load(Author, "1");
      a1.firstName = "a1";
      expect(getInstanceData(a1).originalData).toEqual({});
    });

    it("ignores date sets of the same value", async () => {
      await insertAuthor({ first_name: "a1", initials: "a", number_of_books: 1, graduated: jan1 });
      const em = newEntityManager();
      const a1 = await em.load(Author, "1");
      a1.graduated = jan1;
      expect(getInstanceData(a1).originalData).toEqual({});
    });
  });

  describe("setPartial", () => {
    it("treats undefined as leave", () => {
      const em = newEntityManager();
      const author = em.create(Author, { firstName: "a1" });
      author.setPartial({ firstName: undefined });
      expect(author.firstName).toEqual("a1");
    });

    it("cannot set an invalid field", async () => {
      const em = newEntityManager();
      const a1 = em.create(Author, { firstName: "a1" });
      expect(() => {
        // @ts-expect-error
        a1.setPartial({ fooBar: null });
      }).toThrow("Unknown field fooBar");
    });

    it("can setPartial with a null required field", async () => {
      const em = newEntityManager();
      const a1 = em.create(Author, { firstName: "a1" });
      // Accepting partial-update style inputs is allowed at compile-time, but throws at runtime
      a1.setPartial({ firstName: null });
      await expect(em.flush()).rejects.toThrow("firstName is required");
    });

    it("setPartial defaults to ignoredUndefined", async () => {
      const em = newEntityManager();
      const a1 = em.create(Author, { firstName: "a1" });
      a1.setPartial({ firstName: undefined });
      expect(a1.firstName).toEqual("a1");
    });
  });

  it("fails when trying to use `this` inside a property callback", async () => {
    const em = newEntityManager();
    const author = newAuthor(em);
    const result = author.thisTestProp.load();
    await expect(result).rejects.toThrow("Cannot use 'this' in a property callback");
  });

  it("always has a transientFields", async () => {
    const em = newEntityManager();
    const author = newAuthor(em);
    const comment = em.create(Comment, { parent: author, text: "c1" });
    expect(comment.transientFields).toEqual({});
  });

  it("isolates nested transientFields across entity instances", async () => {
    // Given two authors whose transientFields declare nested objects, arrays, and a Map
    const em = newEntityManager();
    const a1 = newAuthor(em);
    const a2 = newAuthor(em);
    // When we mutate the first author's transientFields
    a1.transientFields.beforeFlushRan = true;
    a1.transientFields.reactions.direct = 3;
    a1.transientFields.reactions.observedNickNames.push("n1");
    a1.transientFields.taggedBooks.set("tag1", []);
    // Then the second author keeps its own unmodified defaults
    expect(a2.transientFields.beforeFlushRan).toBe(false);
    expect(a2.transientFields.reactions.direct).toBe(0);
    expect(a2.transientFields.reactions.observedNickNames).toEqual([]);
    expect(a2.transientFields.taggedBooks.size).toBe(0);
  });
});

// Based on the deep copy that was tripping up Webstorm
function deepCopyAndNormalize(value: any) {
  const active: unknown[] = [];
  return (function doCopy(value, path): any {
    if (value == null) {
      return value;
    }
    if (typeof value === "number" || typeof value === "boolean" || typeof value === "string") {
      return value;
    }
    if (value instanceof RegExp) {
      return value;
    }

    if (active.indexOf(value) !== -1) {
      return "[Circular reference found] Truncated by IDE";
    }
    active.push(value);
    try {
      if (Array.isArray(value)) {
        return value.map(function (element, i) {
          return doCopy(element, `${path}.${i}`);
        });
      }

      if (isObject(value)) {
        var keys = Object.keys(value);
        keys.sort();
        var ret: any = {};
        keys.forEach(function (key) {
          // If we hint anything with `.tagName` assume its metadata
          if (key === "tagName") {
            throw new Error(`Recursed into the metadata: ${path}`);
          }
          ret[key] = doCopy(value[key], `${path}.${key}`);
        });
        return ret;
      }
      return value;
    } finally {
      active.pop();
    }
  })(value, "value");
}

function isObject(val: any): boolean {
  return val === Object(val);
}
