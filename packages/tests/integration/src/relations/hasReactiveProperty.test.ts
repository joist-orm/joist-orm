import { convertToLoadHint, getMetadata, isLoaded } from "joist-orm";
import {
  Author,
  Book,
  BookReview,
  Publisher,
  newAuthor,
  newBook,
  newBookReview,
  newCritic,
  newPublisherGroup,
  newSmallPublisher,
  newSmallPublisherGroup,
  newTag,
} from "src/entities";
import {
  insertAuthor,
  insertAuthorToBestReview,
  insertBook,
  insertBookReview,
  insertComment,
  insertPublisher,
  update,
} from "src/entities/inserts";
import { AfterWritePlugin } from "src/relations/AfterWritePlugin";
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

  it("is no longer loaded after a collection gains a member with unloaded dependencies", async () => {
    // Given a book whose reviews are unloaded
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ author_id: 1, title: "First" });
    const em = newEntityManager();
    const book = await em.load(Book, "1");
    // And Joist has already checked that a second author can count their reviews
    const author = newAuthor(em);
    void author.numberOfReviews.isLoaded;
    // When the second author gains the book
    book.author.set(author);
    // Then the count needs that book's reviews, which are still unloaded
    expect(author.numberOfReviews.isLoaded).toBe(false);
  });

  it("reads a ReactiveField's stored value until em.flush recalculates it", async () => {
    // Given an author with a property that loaded their stored number of books, but not the books
    await insertAuthor({ first_name: "Ann", number_of_books: 1 });
    await insertBook({ author_id: 1, title: "First" });
    const em = newEntityManager();
    const author = await em.load(Author, "1", "commentParentInfo");
    // When the author gains a second book
    newBook(em, { author });
    // Then the property is still loaded
    expect(author.commentParentInfo.isLoaded).toBe(true);
    // And it reads the stored number
    expect(author.commentParentInfo.get).toBe("books=1");
    // And after we flush, it reads the new number
    await em.flush();
    expect(author.commentParentInfo.get).toBe("books=2");
  });

  it("reads a ReactiveReference's stored entity until em.flush recalculates it", async () => {
    // Given an author with a property that loaded their stored favorite book, but not their books collection
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ author_id: 1, title: "First" });
    await update("authors", { id: 1, favorite_book_id: 1 });
    const em = newEntityManager();
    const author = await em.load(Author, "1", "favoriteBookTitle");
    // When the author gains a second book with a better review
    newBook(em, { author, title: "Second", reviews: [{ rating: 5 }] });
    // Then the property is still loaded
    expect(author.favoriteBookTitle.isLoaded).toBe(true);
    // And it reads the stored favorite
    expect(author.favoriteBookTitle.get).toBe("First");
    // And after we flush, it reads the new favorite
    await em.flush();
    expect(author.favoriteBookTitle.get).toBe("Second");
  });

  it("reads a ReactiveManyToMany's stored members until em.flush recalculates them", async () => {
    // Given an author with a property that loaded their stored best reviews, but not their books
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ author_id: 1, title: "First" });
    await insertBookReview({ book_id: 1, rating: 5 });
    await insertAuthorToBestReview({ author_id: 1, book_review_id: 1 });
    const em = newEntityManager();
    const author = await em.load(Author, "1", "numberOfBestReviews");
    // When the author gains a second book with another five-star review
    newBook(em, { author, reviews: [{ rating: 5 }] });
    // Then the property is still loaded
    expect(author.numberOfBestReviews.isLoaded).toBe(true);
    // And it reads the stored reviews
    expect(author.numberOfBestReviews.get).toBe(1);
    // And after we flush, it reads both reviews
    await em.flush();
    expect(author.numberOfBestReviews.get).toBe(2);
  });

  it("is not loaded after a mutation when a ReactiveReference's stored entity is unloaded", async () => {
    // Given an author whose favorite book hasn't loaded
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ author_id: 1, title: "First" });
    await update("authors", { id: 1, favorite_book_id: 1 });
    const em = newEntityManager();
    const author = await em.load(Author, "1");
    // When the author gains a second book, which might change their favorite
    newBook(em, { author });
    // Then a property that reads the favorite book isn't loaded
    expect(author.favoriteBookTitle.isLoaded).toBe(false);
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

  it("caches .get across repeated reads and loads", async () => {
    // Given a review whose comment is loaded
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ author_id: 1, title: "First" });
    await insertBookReview({ book_id: 1, rating: 5 });
    const em = newEntityManager();
    const review = await em.load(BookReview, "1", "isPublic2");
    // When the caller reads and loads the visibility property repeatedly
    expect(review.isPublic2.get).toBe(true);
    expect(review.isPublic2.get).toBe(true);
    expect(await review.isPublic2.load()).toBe(true);
    // Then the review calculates its visibility once
    expect(review.transientFields.numberOfIsPublic2Calcs).toBe(1);
  });

  it("caches undefined values", () => {
    // Given an author with no publisher and no comments
    const em = newEntityManager();
    const author = newAuthor(em);
    const readComments = jest.spyOn(author.comments, "get", "get");
    // When the caller reads the latest comment twice
    expect(author.latestComment2.get).toBeUndefined();
    expect(author.latestComment2.get).toBeUndefined();
    // Then Joist reuses the cached undefined value without reading comments again
    expect(readComments).toHaveBeenCalledTimes(1);
  });

  it("keeps the cached .get value when an unrelated field changes", () => {
    // Given a review has cached its visibility
    const em = newEntityManager();
    const author = newAuthor(em, { firstName: "Ann" });
    const review = newBookReview(em, { book: { author }, comment: { text: "Great" } });
    expect(review.isPublic2.get).toBe(true);
    // When an unrelated field on the author changes
    author.firstName = "Anne";
    // Then Joist reuses the cached visibility result
    expect(review.isPublic2.get).toBe(true);
    expect(review.transientFields.numberOfIsPublic2Calcs).toBe(1);
  });

  it("recalculates .get when a watched field changes", async () => {
    // Given a review has cached its visibility as public
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ author_id: 1, title: "First" });
    await insertBookReview({ book_id: 1, rating: 5 });
    await insertComment({ text: "Great", parent_book_review_id: 1 });
    const em = newEntityManager();
    const review = await em.load(BookReview, "1", ["isPublic2", "comment"]);
    expect(review.isPublic2.get).toBe(true);
    // When the comment text changes to an ignored value
    review.comment.get!.text = "Ignore";
    // Then Joist recalculates the visibility as false
    expect(review.isPublic2.get).toBe(false);
    expect(review.transientFields.numberOfIsPublic2Calcs).toBe(2);
  });

  it("recalculates .get when the caller deletes a collection member", () => {
    // Given an author with one book has cached the book count
    const em = newEntityManager();
    const author = newAuthor(em);
    const book = newBook(em, { author });
    expect(author.numberOfBooks2.get).toBe(1);
    // When the caller deletes the book
    em.delete(book);
    // Then Joist recalculates the count as zero
    expect(author.numberOfBooks2.get).toBe(0);
  });

  it("recalculates .get when em.refresh reloads the entity", async () => {
    // Given an author has cached a book count of one
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ author_id: 1, title: "First" });
    const em = newEntityManager();
    const author = await em.load(Author, "1", "numberOfBooks2");
    expect(author.numberOfBooks2.get).toBe(1);
    // And another transaction adds a second book
    await insertBook({ author_id: 1, title: "Second" });
    // When Joist refreshes the author from the database
    await em.refresh(author);
    // Then Joist recalculates the count to include both books
    expect(author.numberOfBooks2.get).toBe(2);
  });

  it("recalculates when a collection in the reactive hint gains a member", () => {
    // Given an author without books has cached a book count of zero
    const em = newEntityManager();
    const author = newAuthor(em);
    expect(author.numberOfBooks2.get).toBe(0);
    // When the author writes a book
    newBook(em, { author });
    // Then the count includes the book
    expect(author.numberOfBooks2.get).toBe(1);
  });

  it("recalculates when a ReactiveField in the reactive hint changes", () => {
    // Given an author has cached a description that reads `numberOfBooks`, a ReactiveField
    const em = newEntityManager();
    const author = newAuthor(em);
    expect(author.commentParentInfo.get).toBe("books=0");
    // When the author writes a book
    newBook(em, { author });
    // Then the description has the new number of books
    expect(author.commentParentInfo.get).toBe("books=1");
  });

  it("recalculates when the caller soft-deletes a many-to-many member", () => {
    // Given a tag has counted its one book
    const em = newEntityManager();
    const book = newBook(em);
    const tag = newTag(em, { books: [book] });
    expect(tag.numberOfBooks.get).toBe(1);
    // When the caller soft-deletes the book
    book.deletedAt = new Date();
    // Then the count leaves out the book
    expect(tag.numberOfBooks.get).toBe(0);
  });

  it("recalculates when the caller soft-deletes a many-to-many member that is a subtype", () => {
    // Given a tag has counted its one publisher, a small publisher
    const em = newEntityManager();
    const publisher = newSmallPublisher(em);
    const tag = newTag(em, { publishers: [publisher] });
    expect(tag.numberOfPublishers.get).toBe(1);
    // When the caller soft-deletes the publisher
    publisher.deletedAt = new Date();
    // Then the count leaves out the publisher
    expect(tag.numberOfPublishers.get).toBe(0);
  });

  it("recalculates when the caller deletes a referenced entity", () => {
    // Given a critic has looked up their group
    const em = newEntityManager();
    const group = newPublisherGroup(em);
    const critic = newCritic(em, { group });
    expect(critic.filteredGroup.get).toBe(group);
    // When the caller deletes the group without flushing
    em.delete(group);
    // Then the critic has no group
    expect(critic.filteredGroup.get).toBe(undefined);
  });

  it("recalculates during flush after Joist sets updatedAt", async () => {
    // Given Ann has a book
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ author_id: 1, title: "First" });
    const em = newEntityManager();
    const ann = await em.load(Author, "1", ["books", "bookUpdateTimes"]);
    const [book] = ann.books.get;
    // And the caller has read when her books were last updated
    void ann.bookUpdateTimes.get;
    // And a plugin reads the times again after Joist writes the book
    let times: number[] = [];
    em.addPlugin(new AfterWritePlugin(() => (times = ann.bookUpdateTimes.get)));
    // When Joist saves the book with only a new `updatedAt`
    em.touch(book);
    await em.flush();
    // Then the plugin sees the book's new time
    expect(times).toEqual([book.updatedAt.getTime()]);
  });

  it("recalculates when the caller soft-deletes a one-to-many member that is a subtype", () => {
    // Given a small publisher group has cached a count of its one publisher
    const em = newEntityManager();
    const group = newSmallPublisherGroup(em);
    const publisher = newSmallPublisher(em, { group });
    expect(group.numberOfPublishers.get).toBe(1);
    // When the caller soft-deletes the publisher
    publisher.deletedAt = new Date();
    // Then the count leaves out the publisher
    expect(group.numberOfPublishers.get).toBe(0);
  });

  it("recalculates after Joist assigns ids to new entities", async () => {
    // Given an author has cached the ids of their books, and their one book has no id yet
    const em = newEntityManager();
    const author = newAuthor(em);
    const book = newBook(em, { author });
    expect(author.idsOfBooks.get).toEqual([undefined]);
    // When Joist assigns ids without flushing
    await em.assignNewIds();
    // Then the ids include the book's new id
    expect(author.idsOfBooks.get).toEqual([book.id]);
  });

  it("updates a higher-id reactive property before a lower-id onInvalidate callback runs", () => {
    // Given an author and a tag sharing a book (Author.numberOfBooks has a lower target id than Tag.numberOfBooks)
    const em = newEntityManager();
    const author = newAuthor(em);
    const tag = newTag(em, { name: "t1" });
    const book = newBook(em, { author, tags: [tag] });
    // And we already read both the author's and tag's book counts
    expect(author.numberOfBooks.get).toBe(1);
    expect(tag.numberOfBooks.get).toBe(1);
    // And the author's onInvalidate callback reads the tag's book count
    const readTagBooks = jest.spyOn(tag.books, "get", "get");
    let countInCallback: number | undefined;
    author.transientFields.onNumberOfBooksInvalidate = () => {
      countInCallback = tag.numberOfBooks.get;
    };
    // When we delete the book
    em.delete(book);
    // Then onInvalidate sees the updated count of 0 and leaves it cached for the next read
    expect(countInCallback).toBe(0);
    expect(tag.numberOfBooks.get).toBe(0);
    expect(readTagBooks).toHaveBeenCalledTimes(1);
  });
});
