import { convertToLoadHint, getMetadata, isLoaded } from "joist-orm";
import { Author, Book, BookReview, Publisher, newAuthor, newBook } from "src/entities";
import { insertAuthor, insertBook, insertBookReview, insertPublisher } from "src/entities/inserts";
import { newEntityManager } from "src/testEm";

describe("hasReactiveProperty", () => {
  it("caches isLoaded", () => {
    // Given two books by the same author
    const em = newEntityManager();
    const author = newAuthor(em);
    const first = newBook(em, { author });
    const second = newBook(em, { author });
    const hint = convertToLoadHint<Book>(getMetadata(Book), { author: "numberOfBooks2" });
    const checkBooks = jest.spyOn(author.books, "isLoaded", "get");
    // When both books check whether the author can calculate the book count
    isLoaded(first, hint);
    isLoaded(second, hint);
    // Then Joist checks the author's collection once
    expect(checkBooks).toHaveBeenCalledTimes(1);
  });

  it("checks whether a property is loaded without calculating its value", async () => {
    // Given a review with its comment loaded
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ author_id: 1, title: "First" });
    await insertBookReview({ book_id: 1, rating: 5 });
    const em = newEntityManager();
    const review = await em.load(BookReview, "1", "comment");
    // When Joist checks whether the review has enough information to determine visibility
    isLoaded(review, { isPublic2: {} });
    // Then the review has yet to calculate its visibility
    expect(review.transientFields.numberOfIsPublic2Calcs).toBe(0);
  });

  it("loads a property's dependencies without calculating its value", async () => {
    // Given a review whose comment is still unloaded
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ author_id: 1, title: "First" });
    await insertBookReview({ book_id: 1, rating: 5 });
    const em = newEntityManager();
    const review = await em.load(BookReview, "1");
    // When Joist populates the review's visibility property twice
    await em.populate(review, { isPublic2: {} });
    await em.populate(review, { isPublic2: {} });
    // Then Joist has yet to calculate the review's visibility
    expect(review.transientFields.numberOfIsPublic2Calcs).toBe(0);
  });

  it("recognizes a direct load after an earlier check found missing dependencies", async () => {
    // Given an author whose books haven't loaded
    await insertAuthor({ first_name: "Ann" });
    const em = newEntityManager();
    const author = await em.load(Author, "1");
    // And Joist has already checked whether it can calculate the book count
    void author.numberOfBooks2.isLoaded;
    // When the author loads the books directly
    await author.books.load();
    // Then the author can calculate the count
    expect(author.numberOfBooks2.isLoaded).toBe(true);
  });

  it("invalidates isLoaded when a collection gains a member with unloaded dependencies", async () => {
    // Given a review whose visibility dependencies are unloaded
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ author_id: 1, title: "First" });
    await insertBookReview({ book_id: 1, rating: 5 });
    const em = newEntityManager();
    const review = await em.load(BookReview, "1");
    // And a second book can report its public review count
    const book = newBook(em);
    void book.commentParentInfo.isLoaded;
    // When the second book gains the review
    review.book.set(book);
    // Then the count needs the new review's visibility dependencies
    expect(book.commentParentInfo.isLoaded).toBe(false);
  });

  it("loads nested dependencies again after a reference changes", async () => {
    // Given Ann has loaded her publisher's author names
    await insertPublisher({ name: "First" });
    await insertAuthor({ first_name: "Ann", publisher_id: 1 });
    const em = newEntityManager();
    const ann = await em.load(Author, "1");
    await ann.allPublisherAuthorNames.load();
    // And the entity manager hasn't loaded Bob, who writes for the second publisher
    await insertPublisher({ id: 2, name: "Second" });
    await insertAuthor({ first_name: "Bob", publisher_id: 2 });
    const publisher = await em.load(Publisher, "2");
    // When Ann switches publishers and asks for the names again
    ann.publisher.set(publisher);
    const names = await ann.allPublisherAuthorNames.load();
    // Then she sees Bob among her new publisher's authors
    expect(names?.split(",").sort()).toEqual(["Ann", "Bob"]);
  });

  it("propagates forceReload to a nested reactive property's dependencies", async () => {
    // Given Joist has loaded the author's books through the book count property
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ author_id: 1, title: "First" });
    const em = newEntityManager();
    const book = await em.load(Book, "1", { author: "numberOfBooks2" });
    // And another transaction adds a second book
    await insertBook({ author_id: 1, title: "Second" });
    // When Joist refreshes the count through the book's reactive hint
    const hint = convertToLoadHint<Book>(getMetadata(Book), { author: "numberOfBooks2" });
    await em.populate(book, { hint, forceReload: true });
    // Then the count includes both books
    expect(book.author.get.numberOfBooks2.get).toBe(2);
  });
});
