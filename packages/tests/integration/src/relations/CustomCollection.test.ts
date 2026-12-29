import { CustomCollection, type Entity, type Loaded, Plugin } from "joist-orm";
import { insertAuthor, insertBook, insertBookReview, insertImage, insertPublisher } from "src/entities/inserts";
import { AfterWritePlugin } from "src/relations/AfterWritePlugin";
import { newEntityManager } from "src/testEm";

import { Author, Book, Image, ImageType, Publisher, newAuthor, newBook, newBookReview } from "../entities";

describe("CustomCollection", () => {
  it("can load a collection", async () => {
    await insertPublisher({ name: "p" });
    await insertAuthor({ first_name: "a1", publisher_id: 1 });
    await insertBook({ title: "b1", author_id: 1 });
    await insertImage({ file_name: "i1", type_id: 3, publisher_id: 1 });
    await insertImage({ file_name: "i2", type_id: 2, author_id: 1 });
    await insertImage({ file_name: "i3", type_id: 1, book_id: 1 });

    const em = newEntityManager();
    const publisher = await em.load(Publisher, "1");
    const images = await publisher.allImages.load();
    expect(images).toHaveLength(3);
  });

  it("can populate a collection", async () => {
    await insertPublisher({ name: "p" });
    await insertAuthor({ first_name: "a1", publisher_id: 1 });
    await insertBook({ title: "b1", author_id: 1 });
    await insertImage({ file_name: "i1", type_id: 3, publisher_id: 1 });
    await insertImage({ file_name: "i2", type_id: 2, author_id: 1 });
    await insertImage({ file_name: "i3", type_id: 1, book_id: 1 });

    const em = newEntityManager();
    const publisher = await em.load(Publisher, "1", "allImages");
    expect(publisher.allImages.get).toHaveLength(3);
  });

  it("updates cached membership when a nested relation changes", async () => {
    // Given a publisher and an author with one image each
    await insertPublisher({ name: "p" });
    await insertAuthor({ first_name: "a1", publisher_id: 1 });
    await insertBook({ title: "b1", author_id: 1 });
    await insertImage({ file_name: "i1", type_id: 3, publisher_id: 1 });
    await insertImage({ file_name: "i2", type_id: 2, author_id: 1 });

    const em = newEntityManager();
    const book = await em.load(Book, "1", "image");
    const publisher = await em.load(Publisher, "1", "allImages");

    // And the publisher's images have already been read
    expect(publisher.allImages.get).toHaveLength(2);
    // When we add an image to the book
    em.create(Image, { book, type: ImageType.BookImage, fileName: "i3" });
    // Then the publisher also sees the book's image
    expect(publisher.allImages.get).toHaveLength(3);
  });

  it("can set a collection", async () => {
    await insertPublisher({ name: "p" });
    await insertAuthor({ first_name: "a1", publisher_id: 1 });
    await insertBook({ title: "b1", author_id: 1 });
    await insertImage({ file_name: "i1", type_id: 3, publisher_id: 1 });
    await insertImage({ file_name: "i2", type_id: 2, author_id: 1 });
    await insertImage({ file_name: "i3", type_id: 1, book_id: 1 });

    const em = newEntityManager();
    const publisher = await em.load(Publisher, "1", "allImages");
    const [i1, i2, i3] = await em.loadAll(Image, ["1", "2", "3"], "owner");
    const i4 = em.createPartial(Image, { fileName: "i4" });

    // need to account for sorting based on image type
    expect(publisher.allImages.get).toEqual([i3, i2, i1]);
    publisher.allImages.set([i2, i4]);
    await em.flush();
    expect(publisher.allImages.get).toEqual([i2, i4]);
  });

  it("can add to a collection", async () => {
    await insertPublisher({ name: "p" });
    await insertAuthor({ first_name: "a1", publisher_id: 1 });
    await insertBook({ title: "b1", author_id: 1 });
    await insertImage({ file_name: "i1", type_id: 3, publisher_id: 1 });
    await insertImage({ file_name: "i2", type_id: 2, author_id: 1 });
    await insertImage({ file_name: "i3", type_id: 1, book_id: 1 });

    const em = newEntityManager();
    const publisher = await em.load(Publisher, "1", "allImages");
    const [i1, i2, i3] = await em.loadAll(Image, ["1", "2", "3"], "owner");
    const i4 = em.createPartial(Image, { fileName: "i4" });

    // need to account for sorting based on image type
    expect(publisher.allImages.get).toEqual([i3, i2, i1]);
    publisher.allImages.add(i4);
    await em.flush();
    expect(publisher.allImages.get).toEqual([i3, i2, i1, i4]);
  });

  it("can remove from a collection", async () => {
    await insertPublisher({ name: "p" });
    await insertAuthor({ first_name: "a1", publisher_id: 1 });
    await insertBook({ title: "b1", author_id: 1 });
    await insertImage({ file_name: "i1", type_id: 3, publisher_id: 1 });
    await insertImage({ file_name: "i2", type_id: 2, author_id: 1 });
    await insertImage({ file_name: "i3", type_id: 1, book_id: 1 });

    const em = newEntityManager();
    const publisher = await em.load(Publisher, "1", "allImages");
    const [i1, i2, i3] = await em.loadAll(Image, ["1", "2", "3"], "owner");

    // need to account for sorting based on image type
    expect(publisher.allImages.get).toEqual([i3, i2, i1]);
    publisher.allImages.remove(i2);
    await em.flush();
    expect(publisher.allImages.get).toEqual([i3, i1]);
  });

  it.each(["get", "getWithDeleted"] as const)("reuses the frozen result of %s for hasManyThrough", (getter) => {
    // Given an author with a book review
    const author = newAuthor(newEntityManager(), { books: [{ reviews: [{}] }] });
    // When we follow the books to their reviews
    const reviews = author.reviews[getter];
    // Then the next read returns the same immutable list
    expect(author.reviews[getter]).toBe(reviews);
    expect(Object.isFrozen(reviews)).toBe(true);
  });

  it("includes an entity in hasManyDerived when a nested change makes it match the filter", () => {
    // Given an author with no reviewed books
    const em = newEntityManager();
    const author = newAuthor(em, { books: [{}] });
    const [book] = author.books.get;
    expect(author.reviewedBooks.get).toEqual([]);
    // When the book receives its first review
    newBookReview(em, { book });
    // Then it appears in the author's reviewed books
    expect(author.reviewedBooks.get).toMatchEntity([book]);
  });

  it("includes new members in hasManyThrough when we force a nested collection to reload", async () => {
    // Given an author whose book has no reviews
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    const author = await newEntityManager().load(Author, "a:1", { books: "reviews", reviews: {} });
    expect(author.reviews.get).toEqual([]);
    // And another transaction adds a review
    await insertBookReview({ book_id: 1, rating: 5 });
    // When the book reloads its reviews
    await author.books.get[0].populate({ hint: "reviews", forceReload: true });
    // Then the author sees the new review through the book
    expect(author.reviews.get).toMatchEntity(["br:1"]);
  });

  it("updates cached membership after a forced reload of a one-to-one reference", async () => {
    // Given a publisher whose only book has no image
    await insertPublisher({ name: "p1" });
    await insertAuthor({ first_name: "a1", publisher_id: 1 });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const publisher = await em.load(Publisher, "p:1", "allImages");
    const book = await em.load(Book, "b:1");
    expect(publisher.allImages.get).toEqual([]);
    // And another writer adds the cover
    await insertImage({ file_name: "cover", type_id: 1, book_id: 1 });
    // When the book reloads its image
    await book.populate({ hint: "image", forceReload: true });
    // Then the publisher sees the new cover
    expect(publisher.allImages.get).toMatchEntity([{ fileName: "cover" }]);
  });

  it("hides a cached member when the plugin revokes access without an ORM mutation", async () => {
    // Given an author with one review
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBookReview({ book_id: 1, rating: 5 });
    // And a reader who can initially see it
    class ReviewPolicy extends Plugin {
      #showReviews = true;
      canViewEntity(entity: Entity): boolean {
        return this.#showReviews || entity.id !== "br:1";
      }
      hideReviews(): void {
        this.#showReviews = false;
        this.invalidatePermissions();
      }
    }
    const em = newEntityManager();
    const policy = new ReviewPolicy();
    em.addPlugin(policy);
    const author = await em.load(Author, "a:1", "reviews");
    expect(author.reviews.get).toHaveLength(1);
    // When the plugin revokes the reader's access without an ORM mutation
    policy.hideReviews();
    // Then the cached review is hidden
    expect(author.reviews.get).toEqual([]);
  });

  it("reports hasManyThrough as loaded after importing its dependencies", async () => {
    // Given an author whose books have not been loaded
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBookReview({ book_id: 1, rating: 5 });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    expect(author.reviews.isLoaded).toBe(false);
    // And another entity manager has loaded the book and its reviews
    const source = await newEntityManager().load(Author, "a:1", { books: "reviews" });
    // When we import those relations into the original author
    em.importEntity(source, { books: "reviews" });
    // Then Joist reports the author's reviews as loaded
    expect(author.reviews.isLoaded).toBe(true);
  });

  it("reports hasManyThrough as loaded when we populate only its dependencies", async () => {
    // Given we checked the author's reviews before loading any books
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBookReview({ book_id: 1, rating: 5 });
    const author = await newEntityManager().load(Author, "a:1");
    expect(author.reviews.isLoaded).toBe(false);
    // When we load the books and their reviews
    await author.populate({ books: "reviews" });
    // Then Joist reports the author's reviews as loaded
    expect(author.reviews.isLoaded).toBe(true);
  });

  it("updates dependent collections when a custom add callback changes external state", () => {
    // Given an author who keeps a list of featured books outside the database
    const author = newAuthor(newEntityManager(), { books: [{}] });
    const featuredBooks: Book[] = [];
    const featured = CustomCollection.create<Author, Book>(author, {
      isLoaded: (a) => a.books.isLoaded,
      load: (a) => a.books.load(),
      get: () => featuredBooks,
      add: (_, book) => featuredBooks.push(book),
    });
    // And another collection lists the books the author hasn't featured yet
    const remaining = CustomCollection.create<Author, Book>(author, {
      isLoaded: () => featured.isLoaded,
      load: () => featured.load(),
      get: () => author.books.get.filter((book) => !featured.get.includes(book)),
    });
    const [book] = remaining.get;
    // When the author features their only book
    featured.add(book);
    // Then no books remain
    expect(remaining.get).toHaveLength(0);
  });

  it("updates cached membership after importing an entity without a load hint", async () => {
    // Given an author and a book loaded in different entity managers
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    const source = await newEntityManager().load(Book, "b:1");
    // And a custom collection lists only the author's books already in memory
    const booksInMemory = CustomCollection.create<Author, Book>(author, {
      isLoaded: () => true,
      load: (a) => a.books.load(),
      get: (a) => em.entities.filter((e): e is Book => e instanceof Book && e.author.id === a.id),
    });
    expect(booksInMemory.get).toEqual([]);
    // When we import just the book from another entity manager
    const book = em.importEntity(source);
    // Then the author sees the book without loading the full collection
    expect(booksInMemory.get).toMatchEntity([book]);
  });

  it("preserves unrelated reactive caches when a custom collection mutates external state", async () => {
    // Given an author with a cached reactive field
    const em = newEntityManager();
    const author = newAuthor(em, { books: [{}] });
    await em.flush();
    expect(author.numberOfBooks.get).toBe(1);
    const calcsBefore = author.transientFields.numberOfBooksCalcInvoked;
    // And a custom collection that stores featured books outside Joist
    const featuredBooks: Book[] = [];
    const featured = CustomCollection.create<Author, Book>(author, {
      isLoaded: (a) => a.books.isLoaded,
      load: (a) => a.books.load(),
      get: () => featuredBooks,
      add: (_, book) => featuredBooks.push(book),
    });
    // When the custom collection adds a book to its external list
    featured.add(author.books.get[0]);
    // Then the reactive field reuses its cached value without recalculating
    expect(author.numberOfBooks.get).toBe(1);
    expect(author.transientFields.numberOfBooksCalcInvoked).toBe(calcsBefore);
  });

  it("preserves unrelated reactive caches when force-reloading a custom collection", async () => {
    // Given an author with a cached reactive field
    const em = newEntityManager();
    const author = newAuthor(em, { books: [{}] });
    await em.flush();
    expect(author.numberOfBooks.get).toBe(1);
    const calcsBefore = author.transientFields.numberOfBooksCalcInvoked;
    // And a loaded custom collection that stores featured books outside Joist
    const featuredBooks: Book[] = [];
    const featured = CustomCollection.create<Author, Book>(author, {
      isLoaded: () => true,
      load: async () => {},
      get: () => featuredBooks,
    });
    expect(featured.get).toEqual([]);
    // When we force-reload the custom collection
    await featured.load({ forceReload: true });
    // Then the reactive field reuses its cached value without recalculating
    expect(author.numberOfBooks.get).toBe(1);
    expect(author.transientFields.numberOfBooksCalcInvoked).toBe(calcsBefore);
  });

  it("recalculates .get after flush saves new entities", async () => {
    // Given an author has a new book
    const em = newEntityManager();
    const author = newAuthor(em, { books: [{}] });
    // And a plugin caches their unsaved books after Joist writes the book, but before Joist marks it as saved
    const cacheUnsavedBooks = () =>
      void (author as Loaded<Author, "unsavedBooksCollection">).unsavedBooksCollection.get;
    em.addPlugin(new AfterWritePlugin(cacheUnsavedBooks));
    // When Joist saves the book
    await em.flush();
    // Then the author has no unsaved books
    expect(await author.unsavedBooksCollection.load()).toEqual([]);
  });

  it("hides a deleted member from get when a caller reads getWithDeleted first", () => {
    // Given an author with two books
    const em = newEntityManager();
    const author = newAuthor(em, { books: [{ title: "b1" }, { title: "b2" }] });
    const [b1, b2] = author.books.get;
    // And a custom collection whose callback returns both books even after deletion
    const allBooks = CustomCollection.create<Author, Book>(author, {
      isLoaded: (a) => a.books.isLoaded,
      load: (a) => a.books.load(),
      get: () => author.books.getWithDeleted,
    });
    // And we already read both the active and with-deleted lists
    expect(allBooks.get).toMatchEntity([b1, b2]);
    expect(allBooks.getWithDeleted).toMatchEntity([b1, b2]);
    // When we delete b1 and read getWithDeleted first
    em.delete(b1);
    expect(allBooks.getWithDeleted).toMatchEntity([b1, b2]);
    // Then get hides the deleted book
    expect(allBooks.get).toMatchEntity([b2]);
  });

  it("includes a new member in getWithDeleted when a caller reads get first", () => {
    // Given an author with one review
    const em = newEntityManager();
    const author = newAuthor(em, { books: [{ reviews: [{ rating: 5 }] }] });
    const [book] = author.books.get;
    // And we already read both the active and with-deleted lists
    const [r1] = author.reviews.get;
    expect(author.reviews.getWithDeleted).toMatchEntity([r1]);
    // When the book gains a second review and we read get first
    const r2 = newBookReview(em, { book, rating: 4 });
    expect(author.reviews.get).toMatchEntity([r1, r2]);
    // Then getWithDeleted also includes the new review
    expect(author.reviews.getWithDeleted).toMatchEntity([r1, r2]);
  });

  it("stays loaded and refreshes members during forceReload when a stale read is pending", async () => {
    // Given an author whose book has one review
    await insertAuthor({ id: 1, first_name: "a1" });
    await insertBook({ id: 1, title: "b1", author_id: 1 });
    await insertBookReview({ id: 1, book_id: 1, rating: 5 });
    // And a second author whose books stay unloaded
    await insertAuthor({ id: 2, first_name: "a2", number_of_books: 1 });
    await insertBook({ id: 2, title: "b2", author_id: 2 });
    const em = newEntityManager();
    const a1 = await em.load(Author, "a:1", "reviews");
    const a2 = await em.load(Author, "a:2");
    // And a2 gains a book while its books are unloaded, so reading numberOfBooks caches a stale stored value
    newBook(em, { author: a2, title: "b3" });
    expect(a2.numberOfBooks.get).toBe(1);
    // And we already cached both the active and with-deleted review lists for a1
    expect(a1.reviews.get).toMatchEntity(["br:1"]);
    expect(a1.reviews.getWithDeleted).toMatchEntity(["br:1"]);
    // And another writer adds a second review in the database
    await insertBookReview({ id: 2, book_id: 1, rating: 4 });
    // When we force-reload a1's reviews while the stale read is pending
    await a1.populate({ hint: "reviews", forceReload: true });
    // Then the relation stays loaded and both getters include the second review
    expect(a1.reviews.isLoaded).toBe(true);
    expect(a1.reviews.get).toMatchEntity(["br:1", "br:2"]);
    expect(a1.reviews.getWithDeleted).toMatchEntity(["br:1", "br:2"]);
  });
});
