import {
  AsyncMethod,
  Collection,
  Loaded,
  Property,
  ReactiveField,
  ReactiveGetter,
  ReactiveManyToMany,
  ReactiveReference,
  Reference,
  aliases,
  cannotBeUpdated,
  hasAsyncMethod,
  hasManyDerived,
  hasManyThrough,
  hasOneDerived,
  hasProperty,
  hasReactiveAsyncMethod,
  hasReactiveField,
  hasReactiveGetter,
  hasReactiveManyToMany,
  hasReactiveProperty,
  hasReactiveReference,
  isDefined,
  withLoaded,
} from "joist-orm";

import {
  AuthorCodegen,
  Book,
  BookRange,
  BookReview,
  Comment,
  Publisher,
  Tag,
  authorConfig as config,
  authorScope as scope,
} from "./entities";

/**
 * The Author entity represents a writer who can publish books.
 *
 * Authors can have mentors (other authors) forming a recursive tree.
 * @generated Author.md
 */
export class Author extends AuthorCodegen {
  static adult = scope({ age: { gte: 18 } });
  static active = scope({ deletedAt: null });
  static popular = scope((a) => a.isPopular.eq(true));
  static popularAdult = Author.popular.adult;
  static recentAdults = scope({ age: { gte: 18 } }).orderBy({ createdAt: "DESC" });
  static recentAdultsViaAdult = Author.adult.orderBy({ createdAt: "DESC" });
  static senior = scope({ age: { gte: 65 } });
  // Top-level `or` in a scope declaration, enabled by the `FilterWithAlias` arg type
  static popularOrSenior = scope({ or: [{ isPopular: true }, { age: { gte: 65 } }] });
  static named = scope.fn((prefix: string) => (a) => a.firstName.like(`${prefix}%`));
  static named2 = scope.fn((prefix: string) => ({ firstName: { like: `${prefix}%` } }));
  // Introduces its own join aliases so the conditions can `or` across two joined tables,
  // which a plain nested filter (joins AND together) cannot express.
  static titleOrRated = scope((a) => {
    const [b, r] = aliases(Book, BookReview);
    return {
      where: { books: { as: b, reviews: { as: r } } },
      conditions: { or: [b.title.eq("b1"), r.rating.eq(3)] },
    };
  });
  // use relation filters
  /**
   * Example of an async boolean that can be navigated via a lens.
   * @generated Author.md
   */
  static hasBooks = scope({ books: true });
  static booksReviewedBy = scope.fn((reviewer: Author) => ({ books: { reviewer } }));

  /**
   * All reviews across all of this author's books.
   * @generated Author.md
   */
  readonly reviews: Collection<Author, BookReview> = hasManyThrough((author) => author.books.reviews);
  readonly reviewedBooks: Collection<Author, Book> = hasManyDerived(
    { books: "reviews" },
    {
      get: (author) => author.books.get.filter((b) => b.reviews.get.length > 0),
      // set / add / remove callbacks are totally contrived to test that they work
      set: (author, values) => {
        values.forEach((book) => {
          author.reviewedBooks.add(book);
        });
        author.books.get.filter((book) => !values.includes(book)).forEach((book) => author.reviewedBooks.remove(book));
      },
      // needs a Loaded<Book, "reviews"> or will throw
      add: (author, book) => {
        const loaded = book as Loaded<Book, "reviews">;
        author.books.add(book);
        if (loaded.reviews.get.length === 0) {
          author.em.create(BookReview, { rating: 5, book });
        }
      },
      // needs a Loaded<Book, "reviews"> or will throw
      remove: (author, book) => {
        const loaded = book as Loaded<Book, "reviews">;
        loaded.reviews.get.forEach((r) => author.em.delete(r));
      },
    },
  );

  readonly latestComment: Reference<Author, Comment, undefined> = hasOneDerived(
    { publisher: "comments", comments: {} },
    (author) => author.publisher.get?.comments.get[0] ?? author.comments.get[0],
  );

  // Example of persisted property depending on another persisted property (isPublic) that is triggered off of this entity
  // as well as a non-persisted property (isPublic2) and a regular primitive (rating)
  readonly numberOfPublicReviews: ReactiveField<Author, number> = hasReactiveField(
    { books: { reviews: ["isPublic", "isPublic2", "rating"] } },
    (a) => {
      const reviews = a.books.get.flatMap((b) => b.reviews.get);
      const filtered = reviews.filter((r) => r.isPublic.get && r.isPublic2.get && r.rating > 0);
      return filtered.length;
    },
  );

  // Example of persisted property depending on another persisted property (isPublic) that is triggered off of this entity
  // another persisted property (isTest) that is triggered off of a related entity (Review.comment.text)
  // as well as a regular primitive (rating)
  readonly numberOfPublicReviews2: ReactiveField<Author, number> = hasReactiveField(
    { books: { reviews: ["isPublic", "isTest", "rating"] } },
    (a) =>
      a.books.get.flatMap((b) => b.reviews.get).filter((r) => r.isPublic.get && !r.isTest.get && r.rating > 0).length,
  );

  readonly tagsOfAllBooks: ReactiveField<Author, string> = hasReactiveField(
    // Watch `age` as a dummy tag so tests verify `CacheManager` clears this cache when an immutable field changes.
    { books: { tags: "name" }, age: {} },
    (a) =>
      [
        // Include a dummy "age" tag just to make a test case possible
        ...(a.age ? [`age-${a.age}`] : []),
        ...a.books.get.flatMap((b) => b.tags.get).map((t) => t.name),
      ].join(", "),
  );

  readonly search: ReactiveField<Author, string> = hasReactiveField({ books: "title", firstName: {} }, (a) => {
    const { books } = withLoaded(a);
    return [a.id, a.firstName, ...books.map((b) => b.title)].filter(isDefined).join(" ");
  });

  /**
   * Example of a ReactiveField that watches through an o2o relation.
   * @generated Author.md
   */
  readonly imageFileName: ReactiveField<Author, string | undefined> = hasReactiveField(
    { image: "fileName" },
    (a) => a.image.get?.fileName,
  );

  readonly nickNamesUpper: ReactiveField<Author, string[]> = hasReactiveField("nickNames", (a) =>
    (a.nickNames ?? []).map((n) => n.toUpperCase()),
  );

  // this prop should fail if loaded to test preventing `this` usage in props/relations/fields
  readonly thisTestProp: Property<Author, any> = hasProperty({}, () => this.search);

  public transientFields = {
    taggedBooks: new Map<string, Book[]>(), // For testing invalidation of cached results in hasReactiveAsyncMethod.
    idsOfBooks: undefined as unknown[] | undefined, // For testing invalidation when `em.assignNewIds` assigns ids.
    numberOfBooksCache: undefined as number | undefined, // For testing intermediate cache invalidation in hasReactiveField.
    // For testing `onInvalidate` callbacks on `numberOfBooks`
    onNumberOfBooksInvalidate: undefined as (() => void) | undefined,
    beforeFlushRan: false,
    beforeCreateRan: false,
    beforeCreateAsyncRan: false,
    beforeUpdateRan: false,
    beforeDeleteRan: false,
    afterValidationRan: false,
    beforeCommitRan: false,
    afterCommitRan: false,
    afterCommitIdIsSet: false,
    afterCommitIsNewEntity: false,
    afterCommitIsDeletedEntity: false,
    setGraduatedInFlush: false,
    // For testing hooks that set or clear an immutable field
    ageInBeforeCreate: undefined as { age: number | undefined } | undefined,
    setPublisherInFlush: undefined as Publisher | undefined,
    setTagsInFlush: undefined as Tag[] | undefined,
    deleteTagDuringReaction: undefined as Tag | undefined,
    firstIsNotLastNameRuleInvoked: 0,
    mentorRuleInvoked: 0,
    ageRuleInvoked: 0,
    numberOfBooksCalcInvoked: 0,
    mentorNamesCalcInvoked: 0,
    menteeNamesCalcInvoked: 0,
    bookCommentsCalcInvoked: 0,
    favoriteBookCalcInvoked: 0,
    bestReviewsCalcInvoked: 0,
    graduatedRuleInvoked: 0,
    deleteDuringFlush: false,
    reactToNickNames: true, // some tests want this reaction, some don't
    reactions: {
      direct: 0,
      m2o: 0,
      o2m: 0,
      m2m: 0,
      rf: 0,
      rr: 0,
      setViaHook: 0,
      immutable: 0,
      afterMetadata: 0,
      runOnce: 0,
      observedNickNames: [] as string[],
      observedPublishers: [] as any[],
    },
  };

  /**
   * Example of using populate within an entity on itself.
   * @generated Author.md
   */
  get withLoadedBooks(): Promise<Loaded<Author, "books">> {
    return this.populate("books");
  }

  /**
   * Implements the business logic for a (synchronous) persisted derived value.
   * @generated Author.md
   */
  get initials(): string {
    return (this.firstName || "")[0] + (this.lastName !== undefined ? this.lastName[0] : "");
  }

  /**
   * Implements the business logic for an unpersisted derived value.
   * @generated Author.md
   */
  get fullName(): string {
    return this.firstName + (this.lastName ? ` ${this.lastName}` : "");
  }

  /**
   * Implements the business logic for an unpersisted derived value.
   * @generated Author.md
   */
  set fullName(fullName: string) {
    const [firstName, lastName] = fullName.split(" ");
    this.firstName = firstName;
    this.lastName = lastName;
  }

  /**
   * For testing `upsert` with setter-only properties.
   * @generated Author.md
   */
  set fullName2(fullName: string) {
    const [firstName, lastName] = fullName.split(" ");
    this.firstName = firstName;
    this.lastName = lastName;
  }

  /**
   * Implements a public API for controlling access to a protected field (`wasEverPopular`).
   * @generated Author.md
   */
  get isPopular(): boolean | undefined {
    return super.isPopular;
  }

  /**
   * Implements a public API for controlling access to a protected field (`wasEverPopular`).
   * @generated Author.md
   */
  set isPopular(isPopular: boolean | undefined) {
    super.isPopular = isPopular;
    // Testing protected fields
    if (isPopular && !this.wasEverPopular) {
      super.setWasEverPopular(true);
    }
  }

  /** Example of an async boolean that can be navigated via a lens. */
  async hasBooks(): Promise<boolean> {
    return (await this.books.load()).length > 0;
  }

  /**
   * Example of a derived async property that can be calculated via a populate hint.
   * @generated Author.md
   */
  readonly numberOfBooks: ReactiveField<Author, number> = hasReactiveField(
    // Include firstName to ensure `.get` uses the load hint (and not the full reactive hint)
    // when evaluating whether to eval our lambda during pre-flush calls.
    ["books", "firstName"],
    (a) => {
      a.transientFields.numberOfBooksCalcInvoked++;
      return (a.transientFields.numberOfBooksCache ??= a.books.get.length);
    },
    {
      onInvalidate: (a) => {
        a.transientFields.numberOfBooksCache = undefined;
        a.transientFields.onNumberOfBooksInvalidate?.();
      },
    },
  );

  /**
   * Example of a ReactiveField that uses a recursive parent relation.
   * @generated Author.md
   */
  readonly mentorNames: ReactiveField<Author, string | undefined> = hasReactiveField(
    { mentorsRecursive: "firstName" },
    (a) => {
      a.transientFields.mentorNamesCalcInvoked++;
      return a.mentorsRecursive.get.flatMap((m) => m.firstName).join(", ");
    },
  );

  /**
   * Example of a ReactiveField that uses a recursive child relation.
   * @generated Author.md
   */
  readonly menteeNames: ReactiveField<Author, string | undefined> = hasReactiveField(
    { menteesRecursive: "firstName" },
    (a) => {
      a.transientFields.menteeNamesCalcInvoked++;
      return a.menteesRecursive.get.flatMap((m) => m.firstName).join(", ");
    },
  );

  readonly reputationScore: Property<Author, number> = hasProperty({ mentor: "reputationScore" }, (a) => {
    return a.mentor.get?.reputationScore.get ?? 0;
  });

  /**
   * Example of a Property that recursively loads the same property from its mentor.
   * @generated Author.md
   */
  readonly nameWithMentor: Property<Author, string> = hasProperty({ mentor: "nameWithMentor" }, (a) => {
    return a.mentor.get ? `${a.mentor.get.nameWithMentor.get}${a.firstName}` : a.firstName;
  });

  /**
   * Example of a derived async enum.
   * @generated Author.md
   */
  readonly rangeOfBooks: ReactiveField<Author, BookRange> = hasReactiveField(["books"], (a) => {
    return a.books.get.length > 10 ? BookRange.Lot : BookRange.Few;
  });

  /**
   * Example of a derived async property that can be calculated via a populate hint through a polymorphic reference.
   * @generated Author.md
   */
  readonly bookComments: ReactiveField<Author, string> = hasReactiveField(
    // ...and throw in hasLowerCaseFirstName to test ReactiveGetters
    { books: { comments: "text" }, hasLowerCaseFirstName: {} },
    (a) => {
      a.transientFields.bookCommentsCalcInvoked++;
      return a.books.get
        .flatMap((b) => b.comments.get)
        .map((c) => c.text)
        .join(", ");
    },
  );

  readonly favoriteBook: ReactiveReference<Author, Book, undefined> = hasReactiveReference(
    // The 'cache invalidates transitive RFs' test in ReactiveField.test.ts relies on BookReview.rating
    // changes triggering a `favoriteBook` to recalc, to exercise transitive RF recalcs. This is fine,
    // but we've thought about `reviews_ro` short-circuiting the reactivity, so we might have to update
    // this test, if we do end up having this short-circuit.
    { books: { reviews_ro: "rating" } },
    (a) => {
      a.transientFields.favoriteBookCalcInvoked++;
      const books = a.books.get;
      if (books.length === 0) {
        return undefined;
      }
      const ratings = books.flatMap((b) => b.reviews.get).map((r) => r.rating);
      if (ratings.length === 0) return books[0];
      const bestRating = Math.max(...ratings);
      return books.find((b) => b.reviews.get.some((r) => r.rating === bestRating));
    },
  );

  // should add two RFs for favoriteBookTagNames & rootMentorNumberOfBooks to show reactivity across RRs

  // For testing ReactiveReferences in entities with recursive relations
  readonly rootMentor: ReactiveReference<Author, Author, undefined> = hasReactiveReference("mentorsRecursive", (a) => {
    return a.mentorsRecursive.get[a.mentorsRecursive.get.length - 1];
  });

  /**
   * Example of a ReactiveManyToMany - a derived m2m that auto-calculates its membership.
   * @generated Author.md
   */
  readonly bestReviews: ReactiveManyToMany<Author, BookReview> = hasReactiveManyToMany(
    { books: { reviews: "rating" } },
    (a) => {
      a.transientFields.bestReviewsCalcInvoked++;
      return a.books.get.flatMap((b) => b.reviews.get).filter((r) => r.rating >= 5);
    },
  );

  /**
   * Example of a closure table.
   * @generated Author.md
   */
  readonly menteesClosure: ReactiveManyToMany<Author, Author> = hasReactiveManyToMany("menteesRecursive", (a) => {
    return [a, ...a.menteesRecursive.get];
  });

  /**
   * Example of an async property that can be loaded via a populate hint.
   * @generated Author.md
   */
  readonly numberOfBooks2: Property<Author, number> = hasReactiveProperty({ books: "title" }, (a) => {
    // Use the title to test reactivity to a hasReactiveProperty calc changing
    return a.books.get.filter((b) => b.title !== "Ignore").length;
  });

  // For testing that a cached property watching `id` recalculates after `em.assignNewIds`
  readonly idsOfBooks: Property<Author, unknown[]> = hasReactiveProperty({ books: "id" }, (a) =>
    a.books.get.map((b) => b.idMaybe),
  );
  // For testing that `em.assignNewIds` tells applications to clear their own caches
  readonly cachedIdsOfBooks: AsyncMethod<Author, [], unknown[]> = hasReactiveAsyncMethod(
    { books: "id" },
    (a) => (a.transientFields.idsOfBooks ??= a.books.get.map((b) => b.idMaybe)),
    { onInvalidate: (a) => (a.transientFields.idsOfBooks = undefined) },
  );
  // For testing that a cached property recalculates after `em.flush` sets `updatedAt`
  readonly bookUpdateTimes: Property<Author, number[]> = hasReactiveProperty({ books: "updatedAt" }, (a) =>
    a.books.get.map((b) => b.updatedAt.getTime()),
  );
  // For testing a property that is still calculating when its callback updates a ReactiveField and clears caches
  readonly nameWithBookCount: Property<Author, string> = hasProperty(
    "books",
    (a) => `${a.firstName} (${a.numberOfBooks.get})`,
  );
  // For testing that a property can still read `favoriteBook`'s stored entity after the author gains a book
  readonly favoriteBookTitle: Property<Author, string | undefined> = hasProperty(
    "favoriteBook",
    (a) => a.favoriteBook.get?.title,
  );
  // For testing that a property can still read `bestReviews`' stored members after the author gains a book
  readonly numberOfBestReviews: Property<Author, number> = hasProperty("bestReviews", (a) => a.bestReviews.get.length);
  // For testing that a `hasOneDerived` can still read `favoriteBook`'s stored entity after the author gains a book
  readonly favoriteBookCopy: Reference<Author, Book, undefined> = hasOneDerived(
    "favoriteBook",
    (a) => a.favoriteBook.get,
  );
  // For testing that a `hasManyDerived` can still read `bestReviews`' stored members after the author gains a book
  readonly bestReviewsCopy: Collection<Author, BookReview> = hasManyDerived("bestReviews", {
    get: (a) => a.bestReviews.get,
  });
  // For testing that a `hasReactiveAsyncMethod` can read the stored `numberOfBooks` without loading `books`
  readonly numberOfBooksPlus: AsyncMethod<Author, [number], number> = hasReactiveAsyncMethod(
    "numberOfBooks",
    (a, n) => a.numberOfBooks.get + n,
  );
  // For testing that a property isn't loaded when the author has a book with unloaded reviews
  readonly numberOfReviews: Property<Author, number> = hasReactiveProperty(
    { books: "reviews" },
    (a) => a.books.get.flatMap((b) => b.reviews.get).length,
  );
  // For testing that cached values recalculate after `em.flush` saves a new book
  readonly unsavedBooks: Property<Author, Book[]> = hasProperty("books", (a) =>
    a.books.get.filter((b) => b.isNewEntity),
  );
  readonly unsavedBooksCollection: Collection<Author, Book> = hasManyDerived("books", {
    get: (a) => a.books.get.filter((b) => b.isNewEntity),
  });

  /**
   * Example of an async property that returns an entity.
   * @generated Author.md
   */
  readonly latestComment2: Property<Author, Comment | undefined> = hasReactiveProperty(
    { publisher: "comments", comments: {} },
    (author) => author.publisher.get?.comments.get[0] ?? author.comments.get[0],
  );

  /**
   * Example of an async property that has a conflicting/overlapping reactive hint with ^.
   * @generated Author.md
   */
  readonly allPublisherAuthorNames: Property<Author, string | undefined> = hasReactiveProperty(
    { publisher: { authors: "firstName" } },
    (author) => author.publisher.get?.authors.get.flatMap((a) => a.firstName).join(),
  );

  /**
   * Example of an async property that returns a list of entities.
   * @generated Author.md
   */
  readonly latestComments: Property<Author, Comment[]> = hasProperty(
    { publisher: "comments", comments: {} },
    (author) => [...(author.publisher.get?.comments.get ?? []), ...author.comments.get],
  );

  /**
   * For testing reacting to poly CommentParent properties.
   * @generated Author.md
   */
  readonly commentParentInfo: Property<Author, string> = hasReactiveProperty(
    "numberOfBooks",
    (a) => `books=${a.numberOfBooks.get}`,
  );

  readonly booksWithTitle: AsyncMethod<Author, [string], Book[]> = hasReactiveAsyncMethod(
    { books: "title" },
    (a, title) =>
      // Include silly `title.trim().length > 0` check to ensure we're not called during `populate`
      title.trim().length > 0
        ? a.books.get.filter((b) => b.title.includes(title)).map((b) => b.fullNonReactiveAccess)
        : [],
  );

  readonly taggedBooksWithTitle: AsyncMethod<Author, [string, string], Book[]> = hasReactiveAsyncMethod(
    { booksWithTitle: {}, books: { tags: "name" } },
    (a, title, tag) => {
      const key = JSON.stringify([title, tag]);
      const cache = a.transientFields.taggedBooks;
      if (cache.has(key)) return cache.get(key)!;
      const titled = a.booksWithTitle.call(title);
      const result = a.books.get
        .filter((b) => titled.includes(b.fullNonReactiveAccess) && b.tags.get.some((t) => t.name === tag))
        .map((b) => b.fullNonReactiveAccess);
      cache.set(key, result);
      return result;
    },
    { onInvalidate: (a) => a.transientFields.taggedBooks.clear() },
  );

  // Example of an AsyncMethod without params, i.e. for a calc that we only want calculated when
  // explicitly called, vs. AsyncProperties that implicitly call `.get` whenever loaded.
  readonly booksTitles: AsyncMethod<Author, [], string> = hasAsyncMethod("books", (a) =>
    a.books.get.map((b) => b.title).join(", "),
  );

  /**
   * For testing metrics on a promise-returning AsyncMethod that counts persisted books.
   * @generated Author.md
   */
  readonly persistedBookCount: AsyncMethod<Author, [], Promise<number>> = hasAsyncMethod({}, (a) =>
    a.em.findCount(Book, { author: a.id }),
  );

  // Example of a reactive getter that can always be gotten
  readonly hasLowerCaseFirstName: ReactiveGetter<Author, boolean> = hasReactiveGetter(
    "hasLowerCaseFirstName",
    "firstName",
    (a) => a.firstName.toLowerCase() === a.firstName,
  );
}

config.cascadeDelete("books");
config.cascadeDelete("image");

// Example of a simple rule that runs on every flush
config.addRule((a) => {
  a.transientFields.firstIsNotLastNameRuleInvoked++;
  if (a.firstName && a.firstName === a.lastName) {
    return "firstName and lastName must be different";
  }
});

// Example of a rule returning a field and code
config.addRule((a) => {
  if (a.lastName === "NotAllowedLastName") {
    return { code: "invalid-name", field: "lastName", message: "lastName is invalid" };
  }
});

// Example of a reactive rule returning a field and code
config.addRule("lastName", (a) => {
  if (!a.isNewEntity) {
    return { code: "invalid-name", field: "lastName", message: "lastName cannot be changed" };
  }
});

// Example of returning multiple validation errors as string[]
config.addRule((a) => {
  if (a.firstName === "very bad") {
    return ["First Name is invalid one", "First Name is invalid two"];
  }
});

// Example of returning multiple validation errors as { message: string }[]
// Nov 2023: I don't remember why/if we're using this format vs. just raw string[]s
config.addRule((a) => {
  if (a.firstName === "very bad message") {
    return [{ message: "First Name is invalid one" }, { message: "First Name is invalid two" }];
  }
});

// Example of reactive rule being fired on Book change
config.addRule({ books: ["title"], firstName: {} }, (a) => {
  if (a.books.get.length > 0 && a.books.get.find((b) => b.title === a.firstName)) {
    return "A book title cannot be the author's firstName";
  }
});

// Example of reactive rule being fired on Book insertion/deletion
config.addRule("books", (a) => {
  if (a.books.get.length === 13) {
    return "An author cannot have 13 books";
  }
});

// Example of rule that is always run even if the field is not set
config.addRule("mentor", (a) => {
  a.transientFields.mentorRuleInvoked++;
});

// Example of rule that is run when set-via-hook field runs
config.addRule("graduated", (a) => {
  a.transientFields.graduatedRuleInvoked++;
});

// Example of cannotBeUpdated
config.addRule(cannotBeUpdated("age"));

// Example of a rule against an immutable field
config.addRule("age", (a) => {
  a.transientFields.ageRuleInvoked++;
});

config.cascadeDelete("books");

config.addCycleRule("mentorsRecursive", (a) => `Author ${a.firstName} has a cycle in their mentor chain`);

// For testing cross-entity default dependencies, i.e. for Book.notes
// And for testing reactions observing async defaults
config.setDefault(
  "nickNames", // Reusing `nickNames` which is also used for testing `string[]` columns
  { publisher: "name", firstName: {} }, // Add a load hint to make this async, so it doesn't just run-first for free
  (a) => [
    a.firstName,
    ...(a.publisher.get ? [a.firstName.substring(0, 1) + a.publisher.get.name.substring(0, 1)] : []),
  ],
);

// direct field reaction
config.addReaction("direct", "firstName", (a) => {
  a.transientFields.reactions.direct += 1;
});

// m2o reaction
config.addReaction("m2o", { publisher: "name" }, (a) => {
  a.transientFields.reactions.m2o += 1;
  a.transientFields.reactions.observedPublishers.push(a.publisher.get);
});

// o2m reaction
config.addReaction("o2m", { mentees: "firstName" }, (a) => {
  a.transientFields.reactions.o2m += 1;
});

// m2m reaction
config.addReaction("m2m", { tags: "name" }, (a) => {
  a.transientFields.reactions.m2m += 1;
});

// reactive field reaction
config.addReaction("rf", "search", (a) => {
  a.transientFields.reactions.rf += 1;
});

// reactive reference reaction
config.addReaction("rr", "rootMentor", (a) => {
  a.transientFields.reactions.rr += 1;
});

// set-via-hook reaction
config.addReaction("setViaHook", "graduated", (a) => {
  a.transientFields.reactions.setViaHook += 1;
});

// Tests em.delete-ing an entity (particularly a newly-created entity) from a reaction
config.addReaction("deleteTag", "graduated", (a) => {
  const tag = a.transientFields.deleteTagDuringReaction;
  if (!tag) return;
  a.transientFields.deleteTagDuringReaction = undefined;
  a.em.delete(tag);
});

// immutable field reaction
config.addReaction("immutable", { publisher: "type" }, (a) => {
  a.transientFields.reactions.immutable += 1;
});

// afterMetadata reaction
config.afterMetadata(() => {
  config.addReaction("ssn", (a) => {
    a.transientFields.reactions.afterMetadata += 1;
  });
});

// For testing reactions observing defaults
config.addReaction({ name: "observeNickNames" }, "nickNames", (a) => {
  a.transientFields.reactions.observedNickNames.push(a.nickNames?.join(",") ?? "");
});

config.addReaction({ name: "runOnce", runOnce: true }, "nickNames", (a) => {
  if (!a.transientFields.reactToNickNames) return;
  if (a.nickNames !== undefined && a.nickNames.length === 0) a.nickNames = [a.firstName + "ster"];
  a.transientFields.reactions.runOnce += 1;
});

// Example accessing ctx from beforeFlush
config.beforeFlush(async (_, ctx) => {
  await ctx.makeApiCall("Author.beforeFlush");
});

// Example setting a field during flush
config.beforeFlush(async (author) => {
  author.transientFields.beforeFlushRan = true;
  if (author.transientFields.setGraduatedInFlush) {
    author.graduated = new Date();
  }
});

// Example setting publisher during flush (to test mid-flush m2o reaction dequeue bug)
config.beforeFlush(async (author) => {
  if (author.transientFields.setPublisherInFlush) {
    author.publisher.set(author.transientFields.setPublisherInFlush);
    author.transientFields.setPublisherInFlush = undefined;
  }
});

// Example setting an m2m during flush, without loading it first
config.beforeFlush(async (author) => {
  if (author.transientFields.setTagsInFlush) {
    author.tags.set(author.transientFields.setTagsInFlush);
    author.transientFields.setTagsInFlush = undefined;
  }
});

// Example deleting during a flush
config.beforeFlush(async (author, { em }) => {
  if (author.transientFields.deleteDuringFlush) {
    em.delete(author);
  }
});

config.beforeCreate((author) => {
  author.transientFields.beforeCreateRan = true;
  if (author.transientFields.ageInBeforeCreate) author.set(author.transientFields.ageInBeforeCreate);
});

config.beforeCreate((author) => {
  author.transientFields.beforeCreateAsyncRan = true;
  return Promise.resolve("testing not void");
});

config.beforeUpdate((author) => {
  author.transientFields.beforeUpdateRan = true;
});

config.afterValidation((author) => {
  author.transientFields.afterValidationRan = true;
});

config.beforeDelete((author) => {
  author.transientFields.beforeDeleteRan = true;
});

config.beforeCommit((author) => {
  author.transientFields.beforeCommitRan = true;
});

config.afterCommit((author) => {
  // make sure we're still a new entity even though the id has been set
  author.transientFields.afterCommitRan = true;
  author.transientFields.afterCommitIdIsSet = author.id !== undefined;
  author.transientFields.afterCommitIsNewEntity = author.isNewEntity;
  author.transientFields.afterCommitIsDeletedEntity = author.isDeletedEntity;
});

config.addConstraintMessage("authors_publisher_id_unique_index", "There is already a publisher with a Jim");
// For testing guards on a derived enum field that has no transition callbacks.
config.addTransitionRule("rangeOfBooks", { to: "Lot" }, (a) => {
  if (a.firstName === "BlockedByGuard") return "Cannot give a blocked author a lot of books";
});
