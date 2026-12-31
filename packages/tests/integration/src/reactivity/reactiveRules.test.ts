import { MaybeAbstractEntityConstructor, getMetadata } from "joist-orm";
import {
  Author,
  Book,
  BookReview,
  Color,
  Comment,
  SmallPublisher,
  Tag,
  newAuthor,
  newBook,
  newBookReview,
  newPublisher,
  newSmallPublisher,
  newTag,
} from "src/entities";
import { insertAuthor, insertBook, insertBookReview, insertBookToTag, insertTag, select } from "src/entities/inserts";
import { newEntityManager } from "src/testEm";

const sm = expect.stringMatching;

describe("reactiveRules", () => {
  it.withCtx("runs m2o reactive rules", async ({ em }) => {
    // Given a Book with a rule on its m2o author.firstName
    const a = newAuthor(em, { firstName: "a1" });
    const b = newBook(em, { author: a });
    await em.flush();
    // Then we invoke both rules on initial save
    expect(b.transientFields.firstNameRuleInvoked).toBe(1);
    expect(b.transientFields.favoriteColorsRuleInvoked).toBe(1);
    // And when the Author.firstName changes
    a.firstName = "a2";
    await em.flush();
    // Then only the firstName validation rule runs again
    expect(b.transientFields.firstNameRuleInvoked).toBe(2);
    expect(b.transientFields.favoriteColorsRuleInvoked).toBe(1);
    // And when we change the favorite color
    a.favoriteColors = [Color.Red];
    await em.flush();
    // Then only the favoriteColors rule runs
    expect(b.transientFields.firstNameRuleInvoked).toBe(2);
    expect(b.transientFields.firstNameRuleInvoked).toBe(2);
    // And when we change something else
    a.mentor.set(newAuthor(em));
    await em.flush();
    // Then neither rule ran
    expect(b.transientFields.firstNameRuleInvoked).toBe(2);
    expect(b.transientFields.firstNameRuleInvoked).toBe(2);
  });

  describe("m2m", () => {
    it.withCtx("runs m2m reactive rules on add", async ({ em }) => {
      // Given a Book with two tags
      const b = newBook(em, { tags: [{}, {}] });
      // And a 3rd tag
      const t3 = newTag(em, 3);
      await em.flush();
      // When we hook t3 up to the book
      b.tags.add(t3);
      // Then it fails
      await expect(em.flush()).rejects.toThrow("Cannot have exactly");
    });

    it.withCtx("runs m2m reactive rules on remove", async ({ em }) => {
      // Given a Book with four tags
      const b = newBook(em, { tags: [{}, {}, {}, {}] });
      await em.flush();
      // When we remove the 1st tag
      b.tags.remove(b.tags.get[0]);
      // Then it fails
      await expect(em.flush()).rejects.toThrow("Cannot have exactly");
    });

    it.withCtx("calcs m2m reactive field on add", async ({ em }) => {
      // Given an Author with two books and one tags each
      const a = newAuthor(em, { books: [{ tags: [1] }, { tags: [2] }] });
      // And a 3rd tag
      const t3 = newTag(em, 3);
      await em.flush();
      // When we hook t3 up to the 2nd book
      a.books.get[1].tags.add(t3);
      await em.flush();
      // Then we updated the field
      expect(await select("authors")).toMatchObject([
        {
          id: 1,
          tags_of_all_books: "1, 2, 3",
        },
      ]);
    });

    it.withCtx("calcs m2m reactive field on remove", async ({ em }) => {
      // Given an Author with two books and one tags each
      const a = newAuthor(em, { books: [{ tags: [1] }, { tags: [2] }] });
      await em.flush();
      // When we remove t2 from the 2nd books
      a.books.get[1].tags.removeAll();
      await em.flush();
      // Then we updated the field
      expect(await select("authors")).toMatchObject([
        {
          id: 1,
          tags_of_all_books: "1",
        },
      ]);
    });

    it.withCtx("calcs m2m reactive field on change", async ({ em }) => {
      // Given an Author with two books and one tags each
      const a = newAuthor(em, { books: [{ tags: [1] }, { tags: [2] }] });
      await em.flush();
      // When we change the name of t2
      a.books.get[1].tags.get[0].name = "3";
      await em.flush();
      // Then we updated the field
      expect(await select("authors")).toMatchObject([
        {
          id: 1,
          tags_of_all_books: "1, 3",
        },
      ]);
    });

    it.withCtx("does not trigger over reactivity on change", async ({ em }) => {
      // Given two authors that have books
      await insertAuthor({ first_name: "a1" });
      await insertAuthor({ first_name: "a2" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertBook({ title: "b2", author_id: 2 });
      // And the 1st author's book has tag t1
      await insertTag({ name: "t1" });
      await insertBookToTag({ book_id: 1, tag_id: 1 });

      // When we add book2 to t1
      const b2 = await em.load(Book, "b:2");
      const t1 = await em.load(Tag, "t:1");
      b2.tags.add(t1);
      await em.flush();

      // Then we updated only the a:2 field
      expect(await select("authors")).toMatchObject([
        { id: 1, tags_of_all_books: "" },
        { id: 2, tags_of_all_books: "t1" },
      ]);
      // And we only needed to do 1 recalc
      expect(em.getEntities(Author).length).toBe(1);
    });

    it.withCtx("does not run m2m reactive rules for read-only hints", async ({ em }) => {
      // Given a Book with one tag, and a rule that only reads tags as read-only.
      const b = newBook(em, { tags: [1] });
      const t2 = newTag(em, 2);
      await em.flush();
      expect(b.transientFields.readOnlyTagsRuleInvoked).toBe(1);

      // When the tag collection changes.
      b.tags.add(t2);
      await em.flush();

      // Then the read-only tags rule did not run again.
      expect(b.transientFields.readOnlyTagsRuleInvoked).toBe(1);
    });
  });

  it.withCtx("only runs explicitly triggered rules when updating", async ({ em }) => {
    // Given a Book
    const b = newBook(em, { title: "b1" });
    await em.flush();
    // Then we invoke both rules on initial save
    expect(b.transientFields.rulesInvoked).toBe(1);
    expect(b.transientFields.firstNameRuleInvoked).toBe(1);
    expect(b.transientFields.favoriteColorsRuleInvoked).toBe(1);
    // And when the title changes
    b.title = "b2";
    await em.flush();
    // Then the field-level rules did not run
    expect(b.transientFields.firstNameRuleInvoked).toBe(1);
    expect(b.transientFields.favoriteColorsRuleInvoked).toBe(1);
  });

  it.withCtx("runs all rules on create", async ({ em }) => {
    // Given an author that has no mentor
    const a = newAuthor(em);
    await em.flush();
    // Then we run the mentor rule
    expect(a.transientFields.mentorRuleInvoked).toBe(1);
    // And when we do set the mentor
    a.mentor.set(newAuthor(em));
    await em.flush();
    // Then it runs again
    expect(a.transientFields.mentorRuleInvoked).toBe(2);
  });

  it.withCtx("runs rule triggered by a hook", async ({ em }) => {
    // Given an author
    const a = newAuthor(em);
    await em.flush();
    // And the rule runs b/c all rules run on create
    expect(a.transientFields.graduatedRuleInvoked).toBe(1);
    // When we change something about the author
    a.mentor.set(newAuthor(em));
    // And also tell the hook to change graduated
    a.transientFields.setGraduatedInFlush = true;
    await em.flush();
    // Then the validation rule (or async derived field) that depends on
    // `Author.graduated` runs again
    expect(a.transientFields.graduatedRuleInvoked).toBe(2);
  });

  it.withCtx("runs rule added via afterMetadata", async ({ em }) => {
    // Given a publisher
    const p = newPublisher(em, { authors: [{}] });
    await em.flush();
    // When we change their name
    p.name = "invalid";
    // Then it can be caught by a rule added in the afterMetadata callback
    await expect(em.flush()).rejects.toThrow("Name cannot be 'invalid'");
  });

  it.withCtx("runs rule on parent of an immutable field", async ({ em }) => {
    // Given a book
    const b = newBook(em);
    await em.flush();
    // And the rule runs on initial create
    expect(b.transientFields.reviewsRuleInvoked).toBe(1);
    // When we add a new review
    const br = newBookReview(em, { book: b });
    await em.flush();
    // Then the rule runs again
    expect(b.transientFields.reviewsRuleInvoked).toBe(2);
    // And when we delete the review
    em.delete(br);
    await em.flush();
    // Then the rule runs again
    expect(b.transientFields.reviewsRuleInvoked).toBe(3);
  });

  it.withCtx("skips traversing through subtype-only relations", async ({ em }) => {
    // Given we trigger an Image -> publishers -> critics (only exists on LargePublishers)
    newSmallPublisher(em, { images: [{}] });
    // Then it does not blow up (and we can't assert against the Critic rule having executed
    // b/c the scenario is that SmallPublishers don't have the `critics` relation)
    await em.flush();
  });

  it.withCtx("is not triggered by readonly o2m hints", async ({ em }) => {
    // Given we trigger an Image -> publishers -> critics (only exists on LargePublishers)
    newSmallPublisher(em, { images: [{}] });
    // Then it does not blow up (and we can't assert against the Critic rule having executed
    // b/c the scenario is that SmallPublishers don't have the `critics` relation)
    await em.flush();
  });

  it.withCtx("creates the right reactive rules", async () => {
    const fn = expect.any(Function);
    expect(getReactiveRules(Author)).toMatchObject([
      // Author's numberOfBooks codegen-d rule
      { cstr: "Author", name: sm(/AuthorCodegen.ts:\d+/), fields: ["numberOfBooks"], path: [], fn },
      // Author's lastName NotAllowedLastName rule
      { cstr: "Author", name: sm(/Author.ts:\d+/), fields: ["lastName"], path: [], fn },
      // Author's firstName/book.title validation rule
      { cstr: "Author", name: sm(/Author.ts:\d+/), fields: ["firstName"], path: [], fn },
      // Author's "cannot have 13 books" rules
      { cstr: "Author", name: sm(/Author.ts:\d+/), fields: [], path: [], fn },
      // Author's noop mentor rule
      { cstr: "Author", name: sm(/Author.ts:\d+/), fields: ["mentor"], path: [], fn },
      // Author's graduated rule that runs on hook changes
      { cstr: "Author", name: sm(/Author.ts:\d+/), fields: ["graduated"], path: [], fn },
      // Author's immutable age rule (w/o age listed b/c it is immutable, but still needs to fire on create)
      { cstr: "Author", name: sm(/Author.ts:\d+/), fields: [], path: [], fn },
      // Author's addCycleRule for mentorsRecursive
      { cstr: "Author", name: sm(/Author.ts:\d+/), fields: ["mentor"], path: [], fn },
      { cstr: "Author", name: sm(/Author.ts:\d+/), fields: ["mentor", "deletedAt"], path: ["menteesRecursive"], fn },
      { cstr: "Author", name: sm(/Author.ts:\d+/), fields: [], path: ["menteesRecursive"], fn },
      // Book's noop author.firstName rule, only depends on firstName
      { cstr: "Book", name: sm(/Book.ts:\d+/), fields: ["firstName"], path: ["books"], fn },
      // Book's "too many colors" rule, only depends on favoriteColors, not firstName:ro
      { cstr: "Book", name: sm(/Book.ts:\d+/), fields: ["favoriteColors"], path: ["books"], fn },
      // Publisher's "cannot have 13 authors" rule
      { cstr: "Publisher", name: sm(/Publisher.ts:\d+/), fields: ["publisher", "deletedAt"], path: ["publisher"], fn },
      // Publisher's numberOfBooks2 "cannot have 13 books" rule
      { cstr: "Publisher", name: sm(/Publisher.ts:\d+/), fields: ["publisher", "deletedAt"], path: ["publisher"], fn },
      // Publisher's numberOfBooks "cannot have 15 books" rule
      {
        cstr: "Publisher",
        name: sm(/Publisher.ts:\d+/),
        fields: ["publisher", "deletedAt", "numberOfBooks"],
        path: ["publisher"],
        fn,
      },
      // SmallPublisher's "cannot have >5 authors" rule
      {
        cstr: "SmallPublisher",
        name: sm(/Publisher.ts:\d+/),
        fields: ["publisher", "deletedAt"],
        path: ["publisher@SmallPublisher"],
        fn,
      },
    ]);

    expect(getReactiveRules(Book)).toMatchObject([
      // Author's firstName/book.title validation rule
      { cstr: "Author", name: sm(/Author.ts:\d+/), fields: ["author", "deletedAt", "title"], path: ["author"], fn },
      // Author's "cannot have 13 books" rule
      { cstr: "Author", name: sm(/Author.ts:\d+/), fields: ["author", "deletedAt"], path: ["author"], fn },
      // Book's noop rule on author.firstName and acknowledgements
      { cstr: "Book", name: sm(/Book.ts:\d+/), fields: ["author", "acknowledgements"], path: [], fn },
      // Book's "too many colors" rule, if author changes
      { cstr: "Book", name: sm(/Book.ts:\d+/), fields: ["author"], path: [], fn },
      // Book's "reviewsRuleInvoked", when BookReview.book is immutable field
      { cstr: "Book", name: sm(/Book.ts:\d+/), fields: [], path: [], fn },
      // Book's "numberOfBooks2" rule (this book + other books)
      { cstr: "Book", name: sm(/Book.ts:\d+/), fields: ["author", "reviewer"], path: [], fn },
      {
        cstr: "Book",
        name: sm(/Book.ts:\d+/),
        fields: ["author", "deletedAt", "title"],
        path: ["author", "books"],
        fn,
      },
      // The tags <= 3 rule
      { cstr: "Book", name: sm(/Book.ts:\d+/), fields: ["tags"], path: [], fn },
      // Book's read-only tags rule only depends on title
      { cstr: "Book", name: sm(/Book.ts:\d+/), fields: ["title"], path: [], fn },
      // Publisher's numberOfBooks2 "cannot have 13 books" rule
      {
        cstr: "Publisher",
        name: sm(/Publisher.ts:\d+/),
        fields: ["author", "deletedAt", "title"],
        path: ["author", "publisher"],
        fn,
      },
    ]);

    expect(getReactiveRules(BookReview)).toMatchObject([
      // Book's "reviewsRuleInvoked", when BookReview.book is immutable field
      { cstr: "Book", name: sm(/Book.ts:\d+/), fields: [], path: ["book"], fn },
      { cstr: "BookReview", name: sm(/BookReviewCodegen.ts:\d+/), fields: ["isPublic"], path: [], fn },
      { cstr: "BookReview", name: sm(/BookReviewCodegen.ts:\d+/), fields: ["isTest"], path: [], fn },
      { cstr: "BookReview", name: sm(/BookReviewCodegen.ts:\d+/), fields: ["isTestChain"], path: [], fn },
    ]);

    expect(getReactiveRules(SmallPublisher)).toMatchObject([
      // SmallPublisher.group is read only, so fields is `[]` instead of `["group"]`
      { cstr: "SmallPublisher", name: sm(/SmallPublisherCodegen.ts:\d+/), fields: [], path: [], fn },
      { cstr: "SmallPublisher", name: sm(/SmallPublisher.ts:\d+/), fields: [], path: [], fn },
      { cstr: "SmallPublisher", name: sm(/SmallPublisher.ts:\d+/), fields: [], path: [], fn },
    ]);
  });

  it.withCtx("runs async derived on delete", async ({ em }) => {
    // Given an entity with an async derived field
    const a = newAuthor(em);
    const b = newBook(em, { author: a });
    await em.flush();
    expect(a.numberOfBooks.get).toBe(1);
    // When the associated entity is deleted
    await em.delete(b);
    await em.flush();
    // Then it is properly recalculated
    expect(a.books.get.length).toBe(0);
    expect(a.numberOfBooks.get).toBe(0);
  });

  it.withCtx("updates derived fields that are foreign keys", async ({ em }) => {
    // Given an entity with an async derived field
    const a = newAuthor(em);
    const b = newBook(em, { author: a, reviews: [{ rating: 10 }] });
    await em.flush();

    // Then the derived field is updated
    // We will check the database directly to make sure the FK is updated
    expect(await select("authors")).toMatchObject([{ id: 1, favorite_book_id: 1 }]);
    // And then we will assert using joist's .get (as this might cause the derived field to be recalculated)
    expect(a.favoriteBook.get).toBe(b);

    // If there is a new favorite book
    const b2 = newBook(em, { author: a, reviews: [{ rating: 20 }] });
    await em.flush();
    // Then the derived field is updated
    expect(await select("authors")).toMatchObject([{ id: 1, favorite_book_id: 2 }]);
    expect(a.favoriteBook.get).toBe(b2);

    // If the favorite book is deleted
    em.delete(b2);
    await em.flush();
    // Then the derived field is updated
    expect(await select("authors")).toMatchObject([{ id: 1, favorite_book_id: 1 }]);
    expect(a.favoriteBook.get).toBe(b);
  });

  it.withCtx("loads derived fields when populated", async ({ em }) => {
    // Given an entity with an async derived field
    const a = newAuthor(em);
    newBook(em, { author: a, reviews: [{ rating: 10 }] });
    await em.flush();
    // When we load it via populate
    const em2 = newEntityManager();
    const a2 = await em2.load(Author, "a:1", "favoriteBook");
    // Then we can access it
    expect(a2.favoriteBook.get?.title).toBe("title");
    // And we didn't load its full load hint
    expect(em2.entities.length).toBe(2);
  });

  it.withCtx("queues persisted fields for population or queries at flush", async () => {
    // Given authors derive fields from their books and reviews
    let i = 0;
    // When we look up the reactables for `Book`
    const bRfs = getReactables(Book);
    // Then flush starts with the author's persisted book count
    expect(bRfs[i++]).toEqual({
      kind: "populate",
      cstr: "Author",
      name: "numberOfBooks",
      fields: ["author", "deletedAt"],
      path: ["author"],
      runOnce: false,
    });
    expect(bRfs[i++]).toEqual({
      kind: "populate",
      cstr: "Author",
      name: "bookComments",
      fields: ["author", "deletedAt"],
      path: ["author"],
      runOnce: false,
    });
    expect(bRfs[i++]).toEqual({
      kind: "populate",
      cstr: "Author",
      name: "numberOfPublicReviews",
      fields: ["author", "deletedAt"],
      path: ["author"],
      runOnce: false,
    });
    expect(bRfs[i++]).toEqual({
      kind: "populate",
      cstr: "Author",
      name: "numberOfPublicReviews2",
      fields: ["author", "deletedAt"],
      path: ["author"],
      runOnce: false,
    });
    expect(bRfs[i++]).toEqual({
      kind: "populate",
      cstr: "Author",
      name: "tagsOfAllBooks",
      fields: ["author", "deletedAt", "tags"],
      path: ["author"],
      runOnce: false,
    });
    expect(bRfs[i++]).toEqual({
      kind: "populate",
      cstr: "Author",
      name: "search",
      fields: ["author", "deletedAt", "title"],
      path: ["author"],
      runOnce: false,
    });
    expect(bRfs[i++]).toEqual({
      kind: "populate",
      cstr: "Author",
      name: "rangeOfBooks",
      fields: ["author", "deletedAt"],
      path: ["author"],
      runOnce: false,
    });
    expect(bRfs[i++]).toEqual({
      kind: "populate",
      cstr: "Author",
      name: "favoriteBook",
      fields: ["author", "deletedAt"],
      path: ["author"],
      runOnce: false,
    });
    expect(bRfs[i++]).toEqual({
      kind: "populate",
      cstr: "Author",
      name: "bestReviews",
      fields: ["author", "deletedAt"],
      path: ["author"],
      runOnce: false,
    });
    expect(bRfs[i++]).toEqual({
      kind: "reaction",
      cstr: "Book",
      name: "Book.ts:139",
      fields: ["notes", "author"],
      path: [],
      runOnce: false,
      fn: expect.any(Function),
      source: expect.any(Function),
    });
    expect(bRfs[i++]).toEqual({
      kind: "populate",
      cstr: "Book",
      name: "search",
      fields: ["author", "title"],
      path: [],
      runOnce: false,
    });
    expect(bRfs[i++]).toEqual({
      kind: "populate",
      cstr: "BookReview",
      name: "isPublic",
      fields: ["author"],
      path: ["reviews"],
      runOnce: false,
    });
    expect(bRfs[i++]).toEqual({
      kind: "populate",
      cstr: "Comment",
      name: "parentTags",
      fields: ["tags"],
      path: ["comments"],
      runOnce: false,
    });
    expect(bRfs[i++]).toEqual({
      kind: "query",
      cstr: "Publisher",
      name: "numberOfBookReviews",
      fields: ["author", "deletedAt"],
      path: ["author", "publisher"],
      runOnce: false,
    });
    expect(bRfs[i++]).toEqual({
      kind: "populate",
      cstr: "Publisher",
      name: "titlesOfFavoriteBooks",
      fields: ["title"],
      path: ["favoriteAuthor", "publisher"],
      runOnce: false,
    });
    expect(bRfs[i++]).toEqual({
      kind: "populate",
      cstr: "Publisher",
      name: "favoriteAuthor",
      fields: ["author", "deletedAt"],
      path: ["author", "publisher"],
      runOnce: false,
    });
    expect(bRfs[i++]).toEqual({
      kind: "query",
      cstr: "PublisherGroup",
      name: "numberOfBookReviewsFormatted",
      fields: ["author", "deletedAt"],
      path: ["author", "publisher", "group"],
      runOnce: false,
    });
    expect(bRfs[i++]).toEqual({
      kind: "query",
      cstr: "LargePublisher",
      name: "numberOfBookReviews",
      fields: ["author", "deletedAt"],
      path: ["author", "publisher@LargePublisher"],
      runOnce: false,
    });
    expect(bRfs[i++]).toEqual({
      kind: "populate",
      cstr: "LargePublisher",
      name: "titlesOfFavoriteBooks",
      fields: ["title"],
      path: ["favoriteAuthor", "publisher@LargePublisher"],
      runOnce: false,
    });
    expect(bRfs[i++]).toEqual({
      kind: "populate",
      cstr: "LargePublisher",
      name: "favoriteAuthor",
      fields: ["author", "deletedAt"],
      path: ["author", "publisher@LargePublisher"],
      runOnce: false,
    });
    expect(bRfs[i++]).toEqual({
      kind: "query",
      cstr: "SmallPublisher",
      name: "numberOfBookReviews",
      fields: ["author", "deletedAt"],
      path: ["author", "publisher@SmallPublisher"],
      runOnce: false,
    });
    expect(bRfs[i++]).toEqual({
      kind: "populate",
      cstr: "SmallPublisher",
      name: "titlesOfFavoriteBooks",
      fields: ["title"],
      path: ["favoriteAuthor", "publisher@SmallPublisher"],
      runOnce: false,
    });
    expect(bRfs[i++]).toEqual({
      kind: "populate",
      cstr: "SmallPublisher",
      name: "favoriteAuthor",
      fields: ["author", "deletedAt"],
      path: ["author", "publisher@SmallPublisher"],
      runOnce: false,
    });

    i = 0;
    const brRfs = getReactables(BookReview);
    expect(brRfs[i++]).toEqual({
      kind: "populate",
      cstr: "Author",
      name: "numberOfPublicReviews",
      fields: ["isPublic", "rating"],
      path: ["book", "author"],
      runOnce: false,
    });
    expect(brRfs[i++]).toEqual({
      kind: "populate",
      cstr: "Author",
      name: "numberOfPublicReviews2",
      fields: ["isPublic", "isTest", "rating"],
      path: ["book", "author"],
      runOnce: false,
    });
    expect(brRfs[i++]).toEqual({
      kind: "populate",
      cstr: "Author",
      name: "favoriteBook",
      fields: ["rating"],
      path: ["book", "author"],
      runOnce: false,
    });
    expect(brRfs[i++]).toEqual({
      kind: "populate",
      cstr: "Author",
      name: "bestReviews",
      fields: ["rating"],
      path: ["book", "author"],
      runOnce: false,
    });
    expect(brRfs[i++]).toEqual({
      kind: "populate",
      cstr: "Book",
      name: "search",
      fields: ["rating"],
      path: ["book"],
      runOnce: false,
    });
    expect(brRfs[i++]).toEqual({
      kind: "populate",
      cstr: "BookReview",
      name: "isPublic",
      fields: [],
      path: [],
      runOnce: false,
    });
    expect(brRfs[i++]).toEqual({
      kind: "populate",
      cstr: "BookReview",
      name: "isTest",
      fields: [],
      path: [],
      runOnce: false,
    });
    expect(brRfs[i++]).toEqual({
      kind: "populate",
      cstr: "BookReview",
      name: "isTestChain",
      fields: ["isTest"],
      path: [],
      runOnce: false,
    });
    expect(brRfs[i++]).toEqual({
      kind: "populate",
      cstr: "Comment",
      name: "parentTags",
      fields: ["isPublic"],
      path: ["book", "comments"],
      runOnce: false,
    });
    expect(brRfs[i++]).toEqual({
      kind: "populate",
      cstr: "Comment",
      name: "parentTags",
      fields: ["tags"],
      path: ["comment"],
      runOnce: false,
    });
    expect(brRfs[i++]).toEqual({
      kind: "query",
      cstr: "Publisher",
      name: "numberOfBookReviews",
      fields: [],
      path: ["book", "author", "publisher"],
      runOnce: false,
    });
    expect(brRfs[i++]).toEqual({
      kind: "query",
      cstr: "PublisherGroup",
      name: "numberOfBookReviewsFormatted",
      fields: [],
      path: ["book", "author", "publisher", "group"],
      runOnce: false,
    });
    expect(brRfs[i++]).toEqual({
      kind: "query",
      cstr: "LargePublisher",
      name: "numberOfBookReviews",
      fields: [],
      path: ["book", "author", "publisher@LargePublisher"],
      runOnce: false,
    });
    expect(brRfs[i++]).toEqual({
      kind: "query",
      cstr: "SmallPublisher",
      name: "numberOfBookReviews",
      fields: [],
      path: ["book", "author", "publisher@SmallPublisher"],
      runOnce: false,
    });
  });

  it.withCtx("invokes the reactive derived value the expected number of times", async ({ em }) => {
    // Given an author with books that have comments
    const a = newAuthor(em, {
      books: [{ comments: [{ text: "B1C1" }, { text: "B1C2" }] }, { comments: [{ text: "B2C1" }, { text: "B2C2" }] }],
    });
    // When I flush
    await em.flush();
    // Then I expect that the bookComments has been calc'd
    expect(a.transientFields.bookCommentsCalcInvoked).toEqual(1);
    expect(a.bookComments.fieldValue).toEqual("B1C1, B1C2, B2C1, B2C2");
    // And when a publisher with a comment is created
    const p = newPublisher(em, { authors: [a], comments: [{}, {}] });
    await em.flush();
    // Then bookComments is not recalc'd
    expect(a.transientFields.bookCommentsCalcInvoked).toEqual(1);
    // And when one of the authors book comments is touched
    const [commentB1C1] = a.books.get[0].comments.get;
    commentB1C1.text = "B1C1 - Updated";
    await em.flush();
    // Then I expect that bookComments was recalc'd
    expect(a.transientFields.bookCommentsCalcInvoked).toEqual(2);
    expect(a.bookComments.fieldValue).toEqual("B1C1 - Updated, B1C2, B2C1, B2C2");
    // And when I move the comment to be on a publisher instead
    commentB1C1.parent.set(p);
    await em.flush();
    // Then I expect that the bookComments is recalc'd
    expect(a.transientFields.bookCommentsCalcInvoked).toEqual(3);
    expect(a.bookComments.fieldValue).toEqual("B1C2, B2C1, B2C2");
  });

  describe("ReactiveFields", () => {
    it.withCtx("runs rule on new grandchild", async ({ em }) => {
      // Given a publisher that has two authors
      const p = newPublisher(em, {
        authors: [
          // And each author has 6 books
          { books: [{}, {}, {}, {}, {}, {}] },
          { books: [{}, {}, {}, {}, {}, {}] },
        ],
      });
      await em.flush();
      // When we add a 13th book to the 2nd author
      newBook(em, { author: p.authors.get[1] });
      // Then it fails
      await expect(em.flush()).rejects.toThrow("A publisher cannot have 13 books");
    });

    it.withCtx("runs rule on added children", async ({ em }) => {
      // Given a publisher that has two authors
      newPublisher(em, {
        authors: [
          // And each author has 6 books
          { books: [{}, {}, {}, {}, {}, {}] },
          { books: [{}, {}, {}, {}, {}, {}] },
        ],
      });
      await em.flush();
      // When we add a 3rd author with a single book
      newAuthor(em, { books: [{}] });
      // Then it fails
      await expect(em.flush()).rejects.toThrow("A publisher cannot have 13 books");
    });

    it.withCtx("runs rule on removed children", async ({ em }) => {
      // Given a publisher that has three authors
      const p = newPublisher(em, {
        authors: [
          // And two authors has 6+7 books
          { books: [{}, {}, {}, {}, {}, {}] },
          { books: [{}, {}, {}, {}, {}, {}, {}] },
          // And the 3rd has just 1 book
          { books: [{}] },
        ],
      });
      await em.flush();
      // When we remove the 3rd author with a single book
      p.authors.get[0].publisher.set(undefined);
      // Then it fails
      await expect(em.flush()).rejects.toThrow("A publisher cannot have 13 books");
    });

    it.withCtx("runs rule on async property change", async ({ em }) => {
      // Given a publisher that has two authors
      const p = newPublisher(em, {
        authors: [
          // And each author has 7 books (14 total)
          { books: [{}, {}, {}, {}, {}, {}, {}] },
          { books: [{}, {}, {}, {}, {}, {}, {}] },
        ],
      });
      await em.flush();
      // When we cause a book mutation that changes the Author.numberOfBooks2 async property
      p.authors.get[0].books.get[0].title = "Ignore";
      // Then it fails
      await expect(em.flush()).rejects.toThrow("A publisher cannot have 13 books");
    });

    it.withCtx("calcs recursive children on field change", async ({ em }) => {
      await insertAuthor({ first_name: "a1" });
      await insertAuthor({ first_name: "a2", mentor_id: 1 });
      await insertAuthor({ first_name: "a3", mentor_id: 2 });
      const a1 = await em.load(Author, "a:1");
      a1.firstName = "a11";
      await em.flush();
      expect(await select("authors")).toMatchObject([
        { id: 1, mentor_names: null },
        { id: 2, mentor_names: "a11" },
        { id: 3, mentor_names: "a2, a11" },
      ]);
      expect((a1.mentorNames as any).loadHint).toMatchInlineSnapshot(`
       {
         "mentorsRecursive": {},
       }
      `);
    });

    it.withCtx("calcs recursive children on foreign key change", async ({ em }) => {
      await insertAuthor({ first_name: "a1" });
      await insertAuthor({ first_name: "a2", mentor_id: 1 });
      await insertAuthor({ first_name: "a3", mentor_id: 2 });
      await insertAuthor({ first_name: "a4" });
      const [a2, a4] = await em.loadAll(Author, ["a:2", "a:4"]);
      a2.mentor.set(a4);
      await em.flush();
      expect(await select("authors")).toMatchObject([
        { id: 1, mentor_names: null },
        { id: 2, mentor_names: "a4" },
        { id: 3, mentor_names: "a2, a4" },
        { id: 4, mentor_names: null },
      ]);
    });

    it("recalculates only live books' reviews without allocating wrappers for populated o2m hops", async () => {
      // Given Ann has a live book with two reviews and a soft-deleted book with one review, and we populate them
      const graduated = new Date();
      await insertAuthor({ first_name: "Ann", age: 25, graduated, number_of_public_reviews: 2 });
      await insertBook({ author_id: 1, title: "Live" });
      await insertBook({ author_id: 1, title: "Deleted", deleted_at: new Date() });
      await insertBookReview({ book_id: 1, rating: 5, is_public: true });
      await insertBookReview({ book_id: 1, rating: 4, is_public: true });
      await insertBookReview({ book_id: 2, rating: 3, is_public: true });
      const em = newEntityManager();
      const author = await em.load(Author, "a:1", { books: { reviews: "comment" } });
      const liveBook = await em.load(Book, "b:1");
      const r1 = await em.load(BookReview, "br:1");
      const r2 = await em.load(BookReview, "br:2");
      const r3 = await em.load(BookReview, "br:3");
      // When the caller changes Ann's graduated date to another valid date and flushes
      // Ann's reviews stay public, so `numberOfPublicReviews` does not run and instantiate `author.books`.
      author.graduated = new Date(graduated.getTime() + 1000);
      await em.flush();
      // Then Joist recalculates the live book's reviews, skips the soft-deleted book's review,
      // and leaves the `books` and `reviews` wrappers unallocated.
      expect(r1.transientFields.numberOfIsPublicCalcs).toBe(1);
      expect(r2.transientFields.numberOfIsPublicCalcs).toBe(1);
      expect(r3.transientFields.numberOfIsPublicCalcs).toBe(0);
      expect((author as any).__relations?.books).toBeUndefined();
      expect((liveBook as any).__relations?.reviews).toBeUndefined();
    });

    it("recalculates reviews without calling .get when an o2m wrapper already exists", async () => {
      // Given Ann has a populated book with two reviews and an instantiated `reviews` wrapper
      const graduated = new Date();
      await insertAuthor({ first_name: "Ann", age: 25, graduated, number_of_public_reviews: 2 });
      await insertBook({ author_id: 1, title: "Live" });
      await insertBookReview({ book_id: 1, rating: 5, is_public: true });
      await insertBookReview({ book_id: 1, rating: 4, is_public: true });
      const em = newEntityManager();
      const author = await em.load(Author, "a:1", { books: { reviews: "comment" } });
      const liveBook = await em.load(Book, "b:1", "reviews");
      const r1 = await em.load(BookReview, "br:1");
      const r2 = await em.load(BookReview, "br:2");
      const getSpy = jest.spyOn(liveBook.reviews, "get", "get");
      // When the caller changes Ann's graduated date to another valid date and flushes
      // Ann's reviews stay public, so `numberOfPublicReviews` does not run and call `liveBook.reviews.get`.
      author.graduated = new Date(graduated.getTime() + 1000);
      await em.flush();
      // Then Joist recalculates both reviews without calling `reviews.get` to sort or freeze a view
      expect(r1.transientFields.numberOfIsPublicCalcs).toBe(1);
      expect(r2.transientFields.numberOfIsPublicCalcs).toBe(1);
      expect(getSpy).not.toHaveBeenCalled();
    });
  });

  describe("ReactiveReferences", () => {
    it.withCtx("runs rule on new grandchild", async ({ em }) => {
      // Given a publisher that has two authors
      const p = newPublisher(em, {
        authors: [
          // And each author has 7 books
          { books: [{}, {}, {}, {}, {}, {}, {}] },
          { books: [{}, {}, {}, {}, {}, {}, {}] },
        ],
      });
      await em.flush();
      // When we add a 15th book to the 2nd author
      newBook(em, { author: p.authors.get[1] });
      // Then it fails
      await expect(em.flush()).rejects.toThrow("A publisher cannot have 15 books");
    });

    it.withCtx("runs rule on added children", async ({ em }) => {
      // Given a publisher that has two authors
      newPublisher(em, {
        authors: [
          // And each author has 7 books
          { books: [{}, {}, {}, {}, {}, {}, {}] },
          { books: [{}, {}, {}, {}, {}, {}, {}] },
        ],
      });
      await em.flush();
      // When we add a 3rd author with a single book
      newAuthor(em, { books: [{}] });
      // Then it fails
      await expect(em.flush()).rejects.toThrow("A publisher cannot have 15 books");
    });

    it.withCtx("runs rule on removed children", async ({ em }) => {
      // Given a publisher that has three authors
      const p = newPublisher(em, {
        authors: [
          // And two authors has 7+8 books (15)
          { books: [{}, {}, {}, {}, {}, {}, {}] },
          { books: [{}, {}, {}, {}, {}, {}, {}, {}] },
          // And the 3rd has just 1 book (a 16th book)
          { books: [{}] },
        ],
      });
      await em.flush();
      // When we remove the 3rd author with a single book
      p.authors.get[0].publisher.set(undefined);
      // Then it fails
      await expect(em.flush()).rejects.toThrow("A publisher cannot have 15 books");
    });

    it.withCtx("can reference the entity's own id", async ({ em }) => {
      // Given a new author
      newAuthor(em);
      await em.flush();
      // Then the search field included the author's own id
      const rows = await select("authors");
      expect(rows[0].search).toBe("a:1 a1");
    });

    describe("numberOfPublicReviews", () => {
      it.withCtx("calculates on initial author save", async ({ em }) => {
        newAuthor(em);
        await em.flush();
        expect(await select("authors")).toMatchObject([{ id: 1, number_of_public_reviews: 0 }]);
      });

      it.withCtx("calculates on initial author save w/a matching book", async ({ em }) => {
        newAuthor(em, { age: 40, graduated: new Date(), books: [{ reviews: [{ rating: 1 }] }] });
        await em.flush();
        expect(await select("authors")).toMatchObject([{ id: 1, number_of_public_reviews: 1 }]);
      });

      it.withCtx("calculates on new review", async ({ em }) => {
        await insertAuthor({ first_name: "a1", age: 40, graduated: new Date() });
        await insertBook({ author_id: 1, title: "b1" });
        em.create(BookReview, { book: "b:1", rating: 1 });
        await em.flush();
        expect(await select("authors")).toMatchObject([{ id: 1, number_of_public_reviews: 1 }]);
      });

      it.withCtx("calculates on updated review", async ({ em }) => {
        newAuthor(em, { age: 40, graduated: new Date(), books: [{ reviews: [{ rating: 0 }] }] });
        await em.flush();
        // Use a new em to ensure nothing is cached
        const em2 = newEntityManager();
        const br = await em2.load(BookReview, "br:1");
        br.rating = 1;
        await em2.flush();
        expect(await select("authors")).toMatchObject([{ id: 1, number_of_public_reviews: 1 }]);
      });

      it.withCtx("calculates after subgraph mutations", async ({ em }) => {
        // Given two authors that have public reviews
        newAuthor(em, { age: 40, graduated: new Date(), books: [{ reviews: [{ rating: 1 }] }] });
        newAuthor(em, { age: 40, graduated: new Date(), books: [{ reviews: [{ rating: 1 }] }] });
        await em.flush();

        // Use a new em to ensure nothing is cached
        const em2 = newEntityManager();
        const a1 = await em2.load(Author, "a:1");
        // And we've initially loaded a1.numberOfPublicReviews's subgraph
        await a1.numberOfPublicReviews.load();
        // When a new book is added to the a1.numberOfPublicReviews tree
        const b2 = await em2.load(Book, "b:2");
        b2.author.set(a1);
        // Then the ReactionsManager successfully re-loaded the subgraph
        await em2.flush();
        // And the results were updated
        expect(await select("authors")).toMatchObject([
          { id: 1, number_of_public_reviews: 2 },
          { id: 2, number_of_public_reviews: 0 },
        ]);
      });

      it.withCtx("calculates on async property change", async ({ em }) => {
        // Given a public review
        newAuthor(em, { age: 40, graduated: new Date(), books: [{ reviews: [{ rating: 1, comment: {} }] }] });
        await em.flush();
        expect(await select("authors")).toMatchObject([{ id: 1, number_of_public_reviews: 1 }]);
        // Use a new em to ensure nothing is cached
        const em2 = newEntityManager();
        // When we cause the BookReview.isPublic2 async property to change
        const c = await em2.load(Comment, "comment:1");
        c.text = "Ignore";
        await em2.flush();
        // Then numberOfPublicReviews is updated
        expect(await select("authors")).toMatchObject([{ id: 1, number_of_public_reviews: 0 }]);
      });
    });
  });
});

function getReactiveRules(cstr: MaybeAbstractEntityConstructor<any>): any[] {
  return getMetadata(cstr).config.__data.reactiveRules.map((rule) => {
    const { source, cstr, ...rest } = rule;
    return { source: source.name, cstr: cstr.name, ...rest };
  });
}

function getReactables(cstr: MaybeAbstractEntityConstructor<any>): any[] {
  return getMetadata(cstr)
    .config.__data.reactables.filter((rule) => rule.reactivity === "update")
    .map((rule) => {
      const { cstr, ...rest } = rule;
      delete (rest as any)["reactivity"];
      return { cstr: cstr.name, ...rest };
    });
}
