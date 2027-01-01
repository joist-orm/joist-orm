import { Plugin } from "joist-orm";
import { Author, Book, BookReview, Critic, Tag, TaskItem } from "src/entities";
import {
  insertAuthor,
  insertBook,
  insertBookReview,
  insertBookToTag,
  insertComment,
  insertCritic,
  insertLargePublisher,
  insertPublisher,
  insertPublisherGroup,
  insertTag,
  insertTask,
  insertTaskItem,
  update,
} from "src/entities/inserts";
import { knex, newEntityManager, queries, resetQueryCount } from "src/testEm";

describe("sqlJoin", () => {
  describe("reverse FK roots", () => {
    it("starts loading reviews before the books query returns", async () => {
      // Given Ann has a reviewed book
      await insertAuthor({ first_name: "Ann" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertBookReview({ book_id: 1, rating: 5 });
      const em = newEntityManager();
      const ann = await em.load(Author, "a:1");
      // And an observer records which queries have started when the books arrive
      let queriesAtBookLoad: string[] = [];
      em.addPlugin(
        new (class extends Plugin {
          afterFind(meta: { tableName: string }): void {
            if (meta.tableName === "books") queriesAtBookLoad = [...queries];
          }
        })(),
      );
      resetQueryCount();
      // When the caller requests Ann's books and reviews
      await em.populate(ann, { books: "reviews" });
      // Then the reviews query had already started when the books arrived
      expect(queriesAtBookLoad).toMatchInlineSnapshot(`
       [
         "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
         "SELECT "br".* FROM book_reviews AS br JOIN books AS _sj0 ON br.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY br.id ASC LIMIT $2",
       ]
      `);
    });

    it("loads nested relations without creating wrappers on the root entity", async () => {
      // Given an author with a publisher, a book, a review, a critic, and a review comment
      await insertPublisher({ name: "p1" });
      await insertAuthor({ first_name: "Ann", publisher_id: 1 });
      await insertBook({ title: "b1", author_id: 1 });
      await insertCritic({ name: "c1" });
      await insertBookReview({ book_id: 1, rating: 5, critic_id: 1 });
      await insertComment({ text: "great", parent_book_review_id: 1 });
      const em = newEntityManager();
      const ann = await em.load(Author, "a:1");
      resetQueryCount();
      // When the caller populates the multi-hop graph in one call
      const loaded = await em.populate(ann, {
        publisher: {},
        books: {
          author: {},
          comments: {},
          tags: {},
          advances: {},
          reviews: ["book", "critic", "comment"],
        },
      });
      // Then Joist runs two root queries and seven nested queries without creating wrappers on Ann
      expect(queries).toMatchInlineSnapshot(`
            [
              "SELECT "p".*, p_s0.*, p_s1.*, p.id as id, COALESCE(p_s0.shared_column, p_s1.shared_column) as shared_column, CASE WHEN p_s0.id IS NOT NULL THEN 'LargePublisher' WHEN p_s1.id IS NOT NULL THEN 'SmallPublisher' ELSE '_' END as __class FROM publishers AS p LEFT OUTER JOIN large_publishers AS p_s0 ON p.id = p_s0.id LEFT OUTER JOIN small_publishers AS p_s1 ON p.id = p_s1.id WHERE p.id = ANY($1) ORDER BY p.id ASC LIMIT $2",
              "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
              "SELECT "c".* FROM comments AS c JOIN books AS _sj0 ON c.parent_book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY c.id ASC LIMIT $2",
              "SELECT "btt".* FROM books_to_tags AS btt JOIN books AS _sj0 ON btt.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY btt.id ASC",
              "SELECT "t".* FROM tags AS t WHERE EXISTS (SELECT 1 FROM books_to_tags AS _sj0 JOIN books AS _sj1 ON _sj0.book_id = _sj1.id WHERE _sj0.tag_id = t.id AND _sj1.author_id = ANY($1)) ORDER BY t.id ASC LIMIT $2",
              "SELECT "ba".* FROM book_advances AS ba JOIN books AS _sj0 ON ba.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY ba.id ASC LIMIT $2",
              "SELECT "br".* FROM book_reviews AS br JOIN books AS _sj0 ON br.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY br.id ASC LIMIT $2",
              "SELECT "c".* FROM critics AS c WHERE EXISTS (SELECT 1 FROM book_reviews AS _sj0 JOIN books AS _sj1 ON _sj0.book_id = _sj1.id WHERE _sj0.critic_id = c.id AND _sj1.author_id = ANY($1)) ORDER BY c.id ASC LIMIT $2",
              "SELECT "c".* FROM comments AS c JOIN book_reviews AS _sj0 ON c.parent_book_review_id = _sj0.id JOIN books AS _sj1 ON _sj0.book_id = _sj1.id WHERE _sj1.author_id = ANY($1) LIMIT $2",
            ]
          `);
      expect((ann as any).__relations).toBeUndefined();
      expect(loaded.publisher.get?.name).toEqual("p1");
      const book = loaded.books.get[0];
      expect(book.title).toEqual("b1");
      expect(book.author.get).toBe(ann);
      expect(book.comments.get).toEqual([]);
      expect(book.tags.get).toEqual([]);
      expect(book.advances.get).toEqual([]);
      const review = book.reviews.get[0];
      expect(review.book.get).toBe(book);
      expect(review.critic.get?.name).toEqual("c1");
      expect(review.comment.get?.text).toEqual("great");
    });

    it("pre-hydrates m2m targets in the SQL-join batch and populates their nested hints", async () => {
      // Given Ann and Bob both have books sharing the same tag
      await insertAuthor({ first_name: "Ann" });
      await insertAuthor({ first_name: "Bob" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertBook({ title: "b2", author_id: 2 });
      await insertTag({ name: "t1" });
      await insertBookToTag({ book_id: 1, tag_id: 1 });
      await insertBookToTag({ book_id: 2, tag_id: 1 });
      const em = newEntityManager();
      const ann = await em.load(Author, "a:1");
      resetQueryCount();
      // When the caller populates Ann's books through tags and back to each tag's books
      const loaded = await em.populate(ann, { books: { tags: "books" } });
      // Then the SQL-join batch pre-hydrates the tag with EXISTS and the follow-up pass loads both books
      expect(queries).toMatchInlineSnapshot(`
            [
              "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
              "SELECT "btt".* FROM books_to_tags AS btt JOIN books AS _sj0 ON btt.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY btt.id ASC",
              "SELECT "t".* FROM tags AS t WHERE EXISTS (SELECT 1 FROM books_to_tags AS _sj0 JOIN books AS _sj1 ON _sj0.book_id = _sj1.id WHERE _sj0.tag_id = t.id AND _sj1.author_id = ANY($1)) ORDER BY t.id ASC LIMIT $2",
              "SELECT "btt".* FROM books_to_tags AS btt WHERE btt.tag_id = ANY($1) ORDER BY btt.id ASC",
              "SELECT "b".* FROM books AS b WHERE b.id = ANY($1) ORDER BY b.id ASC LIMIT $2",
            ]
          `);
      expect((ann as any).__relations).toBeUndefined();
      expect(loaded.books.get[0].tags.get[0].name).toEqual("t1");
      expect(loaded.books.get[0].tags.get[0].books.get.map((b) => b.title)).toEqual(["b1", "b2"]);
    });

    it("loads derived properties and deeper hints after a SQL-join batch", async () => {
      // Given Ann has a book with a review whose critic has a favorite large publisher
      await insertLargePublisher({ name: "lp1" });
      await insertAuthor({ first_name: "Ann" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertCritic({ name: "c1", favorite_large_publisher_id: 1 });
      await insertBookReview({ book_id: 1, rating: 5, critic_id: 1 });
      const em = newEntityManager();
      const ann = await em.load(Author, "a:1");
      resetQueryCount();
      // When the caller requests commentParentInfo and each critic's favorite large publisher
      const loaded = await em.populate(ann, {
        books: {
          commentParentInfo: {},
          reviews: { critic: "favoriteLargePublisher" },
        },
      });
      // Then the SQL-join batch loads books, reviews, and critics, and a follow-up query loads favoriteLargePublisher.
      // `commentParentInfo` is derived from `reviews`, so it reuses the loaded rows with zero extra queries.
      expect(queries).toMatchInlineSnapshot(`
       [
         "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
         "SELECT "br".* FROM book_reviews AS br JOIN books AS _sj0 ON br.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY br.id ASC LIMIT $2",
         "SELECT "c".* FROM critics AS c WHERE EXISTS (SELECT 1 FROM book_reviews AS _sj0 JOIN books AS _sj1 ON _sj0.book_id = _sj1.id WHERE _sj0.critic_id = c.id AND _sj1.author_id = ANY($1)) ORDER BY c.id ASC LIMIT $2",
         "SELECT "lp".*, lp_b0.*, lp.id as id FROM large_publishers AS lp LEFT OUTER JOIN publishers AS lp_b0 ON lp.id = lp_b0.id WHERE lp.id = ANY($1) ORDER BY lp.id ASC LIMIT $2",
       ]
      `);
      expect(loaded.books.get[0].commentParentInfo.get).toEqual("reviews=1");
      expect(loaded.books.get[0].reviews.get[0].critic.get?.favoriteLargePublisher.get?.name).toEqual("lp1");
    });
  });

  describe("many-to-one roots", () => {
    it("starts nested relation queries before the root many-to-one query returns", async () => {
      // Given Ann has publisher p1 and a reviewed book
      await insertPublisher({ name: "p1" });
      await insertAuthor({ first_name: "Ann", publisher_id: 1 });
      await insertBook({ title: "b1", author_id: 1 });
      await insertBookReview({ book_id: 1, rating: 5 });
      const em = newEntityManager();
      const b1 = await em.load(Book, "b:1");
      // And a plugin records the queries that have started when the authors query returns
      let queriesAtAuthorLoad: string[] = [];
      em.addPlugin(
        new (class extends Plugin {
          afterFind(meta: { tableName: string }): void {
            if (meta.tableName === "authors") queriesAtAuthorLoad = [...queries];
          }
        })(),
      );
      resetQueryCount();
      // When the caller populates b1's unloaded author along with Ann's publisher, books, and reviews
      await em.populate(b1, { author: { publisher: {}, books: "reviews" } });
      // Then the queries for publisher, books, and reviews had all started before the authors query returned
      expect(queriesAtAuthorLoad).toMatchInlineSnapshot(`
       [
         "SELECT "a".* FROM authors AS a WHERE a.id = ANY($1) ORDER BY a.id ASC LIMIT $2",
         "SELECT "p".*, p_s0.*, p_s1.*, p.id as id, COALESCE(p_s0.shared_column, p_s1.shared_column) as shared_column, CASE WHEN p_s0.id IS NOT NULL THEN 'LargePublisher' WHEN p_s1.id IS NOT NULL THEN 'SmallPublisher' ELSE '_' END as __class FROM publishers AS p LEFT OUTER JOIN large_publishers AS p_s0 ON p.id = p_s0.id LEFT OUTER JOIN small_publishers AS p_s1 ON p.id = p_s1.id WHERE EXISTS (SELECT 1 FROM authors AS _sj0 WHERE _sj0.publisher_id = p.id AND _sj0.id = ANY($1)) ORDER BY p.id ASC LIMIT $2",
         "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
         "SELECT "br".* FROM book_reviews AS br JOIN books AS _sj0 ON br.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY br.id ASC LIMIT $2",
       ]
      `);
    });

    it("loads nested relations in parallel from a root m2o step without instantiating wrappers", async () => {
      // Given Ann has publisher p1 and books b1 and b2, and critic c1 wrote a review for b2
      await insertPublisher({ name: "p1" });
      await insertAuthor({ first_name: "Ann", publisher_id: 1 });
      await insertBook({ title: "b1", author_id: 1 });
      await insertBook({ title: "b2", author_id: 1 });
      await insertCritic({ name: "c1" });
      await insertBookReview({ book_id: 2, rating: 5, critic_id: 1 });
      const em = newEntityManager();
      const b1 = await em.load(Book, "b:1");
      resetQueryCount();
      // When the caller populates from b1 through its unloaded author to publisher, books, reviews, and critic
      const loaded = await em.populate(b1, { author: { publisher: {}, books: { reviews: "critic" } } });
      // Then populate loads author, books, reviews, publisher, and critic in parallel, instantiating no wrappers on b1
      expect(queries).toMatchInlineSnapshot(`
            [
              "SELECT "a".* FROM authors AS a WHERE a.id = ANY($1) ORDER BY a.id ASC LIMIT $2",
              "SELECT "p".*, p_s0.*, p_s1.*, p.id as id, COALESCE(p_s0.shared_column, p_s1.shared_column) as shared_column, CASE WHEN p_s0.id IS NOT NULL THEN 'LargePublisher' WHEN p_s1.id IS NOT NULL THEN 'SmallPublisher' ELSE '_' END as __class FROM publishers AS p LEFT OUTER JOIN large_publishers AS p_s0 ON p.id = p_s0.id LEFT OUTER JOIN small_publishers AS p_s1 ON p.id = p_s1.id WHERE EXISTS (SELECT 1 FROM authors AS _sj0 WHERE _sj0.publisher_id = p.id AND _sj0.id = ANY($1)) ORDER BY p.id ASC LIMIT $2",
              "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
              "SELECT "br".* FROM book_reviews AS br JOIN books AS _sj0 ON br.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY br.id ASC LIMIT $2",
              "SELECT "c".* FROM critics AS c WHERE EXISTS (SELECT 1 FROM book_reviews AS _sj0 JOIN books AS _sj1 ON _sj0.book_id = _sj1.id WHERE _sj0.critic_id = c.id AND _sj1.author_id = ANY($1)) ORDER BY c.id ASC LIMIT $2",
            ]
          `);
      expect((b1 as any).__relations).toBeUndefined();
      expect(loaded.author.get.publisher.get?.name).toEqual("p1");
      expect(loaded.author.get.books.get.map((b) => b.title)).toEqual(["b1", "b2"]);
      expect(loaded.author.get.books.get[1].reviews.get[0].critic.get?.name).toEqual("c1");
    });

    it("pre-hydrates non-leaf m2m targets in parallel from a root m2o step", async () => {
      // Given a review whose book shares a tag with another book
      await insertAuthor({ first_name: "Ann" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertBook({ title: "b2", author_id: 1 });
      await insertBookReview({ book_id: 1, rating: 5 });
      await insertTag({ name: "t1" });
      await insertBookToTag({ book_id: 1, tag_id: 1 });
      await insertBookToTag({ book_id: 2, tag_id: 1 });
      const em = newEntityManager();
      const review = await em.load(BookReview, "br:1");
      resetQueryCount();
      // When the caller populates from review through its unloaded book and tag to all books on that tag
      const loaded = await em.populate(review, { book: { tags: "books" } });
      // Then populate queries books, books_to_tags, and tags with EXISTS in parallel by book_id before loading tag.books
      expect(queries).toMatchInlineSnapshot(`
            [
              "SELECT "b".* FROM books AS b WHERE b.id = ANY($1) ORDER BY b.id ASC LIMIT $2",
              "SELECT "btt".* FROM books_to_tags AS btt WHERE btt.book_id = ANY($1) ORDER BY btt.id ASC",
              "SELECT "t".* FROM tags AS t WHERE EXISTS (SELECT 1 FROM books_to_tags AS _sj0 WHERE _sj0.tag_id = t.id AND _sj0.book_id = ANY($1)) ORDER BY t.id ASC LIMIT $2",
              "SELECT "btt".* FROM books_to_tags AS btt WHERE btt.tag_id = ANY($1) ORDER BY btt.id ASC",
              "SELECT "b".* FROM books AS b WHERE b.id = ANY($1) ORDER BY b.id ASC LIMIT $2",
            ]
          `);
      expect(loaded.book.get.tags.get[0].name).toEqual("t1");
      expect(loaded.book.get.tags.get[0].books.get.map((b) => b.title)).toEqual(["b1", "b2"]);
    });

    it("runs SQL joins for unloaded targets from a root m2o step when another target is already in memory", async () => {
      // Given Ann is in memory (with books unloaded), Bob is unloaded, and both of their books are in memory
      await insertAuthor({ first_name: "Ann" });
      await insertAuthor({ first_name: "Bob" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertBook({ title: "b2", author_id: 2 });
      await insertBookReview({ book_id: 1, rating: 4 });
      await insertBookReview({ book_id: 2, rating: 5 });
      const em = newEntityManager();
      await em.load(Author, "a:1");
      const [b1, b2] = await em.loadAll(Book, ["b:1", "b:2"]);
      resetQueryCount();
      // When the caller populates both books through their authors to books and reviews
      const [loadedB1, loadedB2] = await em.populate([b1, b2], { author: { books: "reviews" } });
      // Then populate loads Bob, his books, and his reviews in parallel via SQL joins, then loads Ann's books and reviews
      expect(queries).toMatchInlineSnapshot(`
       [
         "SELECT "a".* FROM authors AS a WHERE a.id = ANY($1) ORDER BY a.id ASC LIMIT $2",
         "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
         "SELECT "br".* FROM book_reviews AS br JOIN books AS _sj0 ON br.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY br.id ASC LIMIT $2",
         "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
         "SELECT "br".* FROM book_reviews AS br JOIN books AS _sj0 ON br.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY br.id ASC LIMIT $2",
       ]
      `);
      expect(loadedB1.author.get.books.get[0].reviews.get.map((r) => r.rating)).toEqual([4]);
      expect(loadedB2.author.get.books.get[0].reviews.get.map((r) => r.rating)).toEqual([5]);
    });
  });

  describe("overlapping hints", () => {
    it("preserves cached tags when concurrent populate calls share a query", async () => {
      // Given Ann and Bob each have a book
      await insertAuthor({ first_name: "Ann" });
      await insertAuthor({ first_name: "Bob" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertBook({ title: "b2", author_id: 2 });
      const em = newEntityManager();
      const [ann, bob] = await em.find(Author, {});
      // And only Ann's book has its empty tags loaded
      const b1 = await em.load(Book, "b:1", "tags");
      // And another transaction tags both books
      await insertTag({ name: "red" });
      await insertBookToTag({ book_id: 1, tag_id: 1 });
      await insertBookToTag({ book_id: 2, tag_id: 1 });
      resetQueryCount();
      // When two different hints share the books_to_tags query
      const [, loadedBob] = await Promise.all([
        em.populate(ann, { books: "tags" }),
        em.populate(bob, { books: ["tags", "reviews"] }),
      ]);
      // Then Ann's book keeps its cached empty tags, and Joist records the red tag only for Bob's book in JoinRows
      expect(queries).toMatchInlineSnapshot(`
       [
         "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
         "SELECT "btt".* FROM books_to_tags AS btt JOIN books AS _sj0 ON btt.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY btt.id ASC",
         "SELECT "t".* FROM tags AS t WHERE EXISTS (SELECT 1 FROM books_to_tags AS _sj0 JOIN books AS _sj1 ON _sj0.book_id = _sj1.id WHERE _sj0.tag_id = t.id AND _sj1.author_id = ANY($1)) ORDER BY t.id ASC LIMIT $2",
         "SELECT "br".* FROM book_reviews AS br JOIN books AS _sj0 ON br.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY br.id ASC LIMIT $2",
       ]
      `);
      expect(b1.tags.get).toEqual([]);
      expect(loadedBob.books.get[0].tags.get.map((t) => t.name)).toEqual(["red"]);
      expect((em as any).__api.joinRows({ joinTableName: "books_to_tags" }).size).toEqual(1);
    });

    it("reuses joined reviews when a cached sibling appears first in the hint", async () => {
      // Given Ann has a current draft book already in memory (with reviews unloaded) and a review in Postgres
      await insertAuthor({ first_name: "Ann" });
      await insertBook({ title: "Draft", author_id: 1 });
      await update("authors", { id: 1, current_draft_book_id: 1 });
      await insertBookReview({ book_id: 1, rating: 5 });
      const em = newEntityManager();
      const ann = await em.load(Author, "a:1");
      await em.load(Book, "b:1");
      resetQueryCount();
      // When the caller populates currentDraftBook before books, both requesting reviews
      const loaded = await em.populate(ann, { currentDraftBook: "reviews", books: "reviews" });
      // Then populate queries book_reviews only once via books' SQL join instead of re-querying for currentDraftBook
      expect(queries).toMatchInlineSnapshot(`
       [
         "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
         "SELECT "br".* FROM book_reviews AS br JOIN books AS _sj0 ON br.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY br.id ASC LIMIT $2",
       ]
      `);
      expect(loaded.currentDraftBook.get?.reviews.get.map((r) => r.rating)).toEqual([5]);
      expect(loaded.books.get[0].reviews.get.map((r) => r.rating)).toEqual([5]);
    });
  });

  describe("partially loaded graphs", () => {
    it("delivers SQL-join results into an existing unloaded collection on an intermediate entity", async () => {
      // Given Ann has a book with a review by critic c1
      await insertAuthor({ first_name: "Ann" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertCritic({ name: "c1" });
      await insertBookReview({ book_id: 1, rating: 5, critic_id: 1 });
      const em = newEntityManager();
      const ann = await em.load(Author, "a:1");
      // And book b:1 is already in memory with an unloaded reviews wrapper
      const book = await em.load(Book, "b:1");
      const reviewsRel = book.reviews;
      expect(reviewsRel.isLoaded).toBe(false);
      resetQueryCount();
      // When the caller populates Ann through books and review critics
      await em.populate(ann, { books: { reviews: "critic" } });
      // Then populate runs the SQL-join batch, delivers into the existing wrapper, and loads its critic
      expect(queries).toMatchInlineSnapshot(`
       [
         "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
         "SELECT "br".* FROM book_reviews AS br JOIN books AS _sj0 ON br.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY br.id ASC LIMIT $2",
         "SELECT "c".* FROM critics AS c WHERE EXISTS (SELECT 1 FROM book_reviews AS _sj0 JOIN books AS _sj1 ON _sj0.book_id = _sj1.id WHERE _sj0.critic_id = c.id AND _sj1.author_id = ANY($1)) ORDER BY c.id ASC LIMIT $2",
       ]
      `);
      expect(reviewsRel.isLoaded).toBe(true);
      expect((reviewsRel as any).get[0].critic.get?.name).toEqual("c1");
    });

    it("skips importing external join rows for an already-loaded m2m parent during a SQL-join batch", async () => {
      // Given Ann has untagged b1 and b2 tagged with blue (and a red tag exists)
      await insertAuthor({ first_name: "Ann" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertBook({ title: "b2", author_id: 1 });
      await insertTag({ name: "red" });
      await insertTag({ name: "blue" });
      await insertBookToTag({ book_id: 2, tag_id: 2 });
      const em = newEntityManager();
      const ann = await em.load(Author, "a:1");
      // And b1.tags is already loaded empty in memory
      const b1 = await em.load(Book, "b:1", "tags");
      expect(b1.tags.get).toEqual([]);
      // And another transaction tags b1 with red in Postgres
      await insertBookToTag({ book_id: 1, tag_id: 1 });
      resetQueryCount();
      // When the caller populates Ann's books and their tags
      const loaded = await em.populate(ann, { books: "tags" });
      // Then the SQL-join batch runs, b1 keeps its cached empty tags, b2 loads blue, and JoinRows holds only b2's row
      expect(queries).toMatchInlineSnapshot(`
       [
         "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
         "SELECT "btt".* FROM books_to_tags AS btt JOIN books AS _sj0 ON btt.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY btt.id ASC",
         "SELECT "t".* FROM tags AS t WHERE EXISTS (SELECT 1 FROM books_to_tags AS _sj0 JOIN books AS _sj1 ON _sj0.book_id = _sj1.id WHERE _sj0.tag_id = t.id AND _sj1.author_id = ANY($1)) ORDER BY t.id ASC LIMIT $2",
       ]
      `);
      expect(b1.tags.get).toEqual([]);
      const b2 = loaded.books.get.find((b) => b.title === "b2")!;
      expect(b2.tags.get.map((t) => t.name)).toEqual(["blue"]);
      expect((em as any).__api.joinRows({ joinTableName: "books_to_tags" }).size).toEqual(1);
    });

    it("runs SQL joins for unloaded roots when another root already loaded the first-hop relation", async () => {
      // Given Ann and Bob each have a book with a review
      await insertAuthor({ first_name: "Ann" });
      await insertAuthor({ first_name: "Bob" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertBook({ title: "b2", author_id: 2 });
      await insertBookReview({ book_id: 1, rating: 4 });
      await insertBookReview({ book_id: 2, rating: 5 });
      const em = newEntityManager();
      // And Ann already has her books loaded (with reviews unloaded) while Bob's books are unloaded
      const ann = await em.load(Author, "a:1", "books");
      const bob = await em.load(Author, "a:2");
      resetQueryCount();
      // When the caller populates both authors through books and reviews
      const [loadedAnn, loadedBob] = await em.populate([ann, bob], { books: "reviews" });
      // Then Bob loads books and reviews via SQL join in parallel, while Ann's cached book loads reviews per hop
      expect(queries).toMatchInlineSnapshot(`
       [
         "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
         "SELECT "br".* FROM book_reviews AS br JOIN books AS _sj0 ON br.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY br.id ASC LIMIT $2",
         "SELECT "br".* FROM book_reviews AS br WHERE br.book_id = ANY($1) ORDER BY br.id ASC LIMIT $2",
       ]
      `);
      expect(loadedAnn.books.get[0].reviews.get.map((r) => r.rating)).toEqual([4]);
      expect(loadedBob.books.get[0].reviews.get.map((r) => r.rating)).toEqual([5]);
    });
  });

  describe("external changes", () => {
    it("uses the cached foreign key when another transaction changes the target", async () => {
      // Given Ann has a book with a review by critic c1 (and another critic c2 exists)
      await insertAuthor({ first_name: "Ann" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertCritic({ name: "c1" });
      await insertCritic({ name: "c2" });
      await insertBookReview({ book_id: 1, rating: 5, critic_id: 1 });
      const em = newEntityManager();
      const ann = await em.load(Author, "a:1");
      // And br:1 is already in memory pointing to c1 while neither critic is loaded
      await em.load(BookReview, "br:1");
      // And another transaction changes the review's critic in Postgres to c2
      await update("book_reviews", { id: 1, critic_id: 2 });
      resetQueryCount();
      // When the caller populates Ann's books, reviews, and critics
      const loaded = await em.populate(ann, { books: { reviews: "critic" } });
      // Then Joist uses the review's cached critic_id to load c1 even though the join found c2
      expect(queries).toMatchInlineSnapshot(`
       [
         "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
         "SELECT "br".* FROM book_reviews AS br JOIN books AS _sj0 ON br.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY br.id ASC LIMIT $2",
         "SELECT "c".* FROM critics AS c WHERE EXISTS (SELECT 1 FROM book_reviews AS _sj0 JOIN books AS _sj1 ON _sj0.book_id = _sj1.id WHERE _sj0.critic_id = c.id AND _sj1.author_id = ANY($1)) ORDER BY c.id ASC LIMIT $2",
         "SELECT "c".* FROM critics AS c WHERE c.id = ANY($1) ORDER BY c.id ASC LIMIT $2",
       ]
      `);
      expect(loaded.books.get[0].reviews.get[0].critic.get?.name).toEqual("c1");
    });

    it("loads nested relations when another transaction moves an already-loaded child in Postgres", async () => {
      // Given Ann has b1 with review r1 (which has a comment), and Bob has b2
      await insertAuthor({ first_name: "Ann" });
      await insertAuthor({ first_name: "Bob" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertBook({ title: "b2", author_id: 2 });
      await insertBookReview({ book_id: 1, rating: 5 });
      await insertComment({ text: "kept", parent_book_review_id: 1 });
      const em = newEntityManager();
      const ann = await em.load(Author, "a:1");
      // And b:1 already has its reviews loaded in memory
      await em.load(Book, "b:1", "reviews");
      // And another transaction moves r1 to Bob's book b2
      await update("book_reviews", { id: 1, book_id: 2 });
      resetQueryCount();
      // When the caller populates Ann through books, reviews, and review comments
      const loaded = await em.populate(ann, { books: { reviews: "comment" } });
      // Then populate runs the SQL-join batch and falls back to a direct lookup for r1's comment instead of marking it empty
      expect(queries).toMatchInlineSnapshot(`
       [
         "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
         "SELECT "br".* FROM book_reviews AS br JOIN books AS _sj0 ON br.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY br.id ASC LIMIT $2",
         "SELECT "c".* FROM comments AS c JOIN book_reviews AS _sj0 ON c.parent_book_review_id = _sj0.id JOIN books AS _sj1 ON _sj0.book_id = _sj1.id WHERE _sj1.author_id = ANY($1) LIMIT $2",
         "SELECT "c".* FROM comments AS c WHERE c.parent_book_review_id = ANY($1) LIMIT $2",
       ]
      `);
      expect(loaded.books.get[0].reviews.get[0].comment.get?.text).toEqual("kept");
    });

    it("reconciles removed join rows when the opposite side of an m2m loaded before a SQL-join batch", async () => {
      // Given Ann's book b1 is tagged with red (and a blue tag exists)
      await insertAuthor({ first_name: "Ann" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertTag({ name: "red" });
      await insertTag({ name: "blue" });
      await insertBookToTag({ book_id: 1, tag_id: 1 });
      const em = newEntityManager();
      const ann = await em.load(Author, "a:1");
      // And red.books is already loaded in this EntityManager
      await em.load(Tag, "t:1", "books");
      // And another transaction replaces b1's red tag with blue in Postgres
      await knex("books_to_tags").where({ book_id: 1, tag_id: 1 }).delete();
      await insertBookToTag({ book_id: 1, tag_id: 2 });
      resetQueryCount();
      // When the caller populates Ann's books and their tags
      const loaded = await em.populate(ann, { books: "tags" });
      // Then the SQL-join batch runs and b1.tags reflects only blue instead of keeping the removed red join row
      expect(queries).toMatchInlineSnapshot(`
       [
         "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
         "SELECT "btt".* FROM books_to_tags AS btt JOIN books AS _sj0 ON btt.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY btt.id ASC",
         "SELECT "t".* FROM tags AS t WHERE EXISTS (SELECT 1 FROM books_to_tags AS _sj0 JOIN books AS _sj1 ON _sj0.book_id = _sj1.id WHERE _sj0.tag_id = t.id AND _sj1.author_id = ANY($1)) ORDER BY t.id ASC LIMIT $2",
       ]
      `);
      expect(loaded.books.get[0].tags.get.map((t) => t.name)).toEqual(["blue"]);
    });
  });

  describe("per-hop fallback", () => {
    it("falls back to per-hop queries when the EntityManager has a beforeFind plugin", async () => {
      // Given an author with a reviewed book
      await insertAuthor({ first_name: "Ann" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertBookReview({ book_id: 1, rating: 5 });
      // And an EntityManager with a beforeFind plugin
      const seenTables: string[] = [];
      class RecordTablesPlugin extends Plugin {
        beforeFind(meta: { tableName: string }): void {
          seenTables.push(meta.tableName);
        }
      }
      const em = newEntityManager();
      em.addPlugin(new RecordTablesPlugin());
      const ann = await em.load(Author, "a:1");
      seenTables.length = 0;
      resetQueryCount();
      // When the caller populates Ann's books and their reviews
      const loaded = await em.populate(ann, { books: "reviews" });
      // Then populate runs separate per-hop queries without SQL-join tables so beforeFind sees each table
      expect(queries).toMatchInlineSnapshot(`
            [
              "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
              "SELECT "br".* FROM book_reviews AS br WHERE br.book_id = ANY($1) ORDER BY br.id ASC LIMIT $2",
            ]
          `);
      expect(seenTables).toEqual(["books", "book_reviews"]);
      expect(loaded.books.get[0].reviews.get[0].rating).toEqual(5);
    });

    it("falls back to per-hop loading when a caller mutates a relation while a SQL-join batch is in flight", async () => {
      // Given Ann has b1 and Bob has b2 with a review
      await insertAuthor({ first_name: "Ann" });
      await insertAuthor({ first_name: "Bob" });
      await insertBook({ title: "b1", author_id: 1 });
      await insertBook({ title: "b2", author_id: 2 });
      await insertBookReview({ book_id: 2, rating: 4 });
      const em = newEntityManager();
      const ann = await em.load(Author, "a:1");
      const b2 = await em.load(Book, "b:2");
      resetQueryCount();
      // When the caller starts populating Ann's books and reviews and moves b2 to Ann while the SQL-join batch is in flight
      const pending = em.populate(ann, { books: "reviews" });
      await new Promise((resolve) => process.nextTick(resolve));
      b2.author.set(ann);
      const loaded = await pending;
      // Then populate runs the SQL-join batch and falls back to load b2's persisted review instead of marking it empty
      expect(queries).toMatchInlineSnapshot(`
       [
         "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
         "SELECT "br".* FROM book_reviews AS br JOIN books AS _sj0 ON br.book_id = _sj0.id WHERE _sj0.author_id = ANY($1) ORDER BY br.id ASC LIMIT $2",
         "SELECT "br".* FROM book_reviews AS br WHERE br.book_id = ANY($1) ORDER BY br.id ASC LIMIT $2",
       ]
      `);
      const loadedB2 = loaded.books.get.find((b) => b.title === "b2")!;
      expect(loadedB2.reviews.get.map((r) => r.rating)).toEqual([4]);
    });

    it("falls back to per-hop queries when a hint exceeds three intermediate joins", async () => {
      // Given a five-author mentor chain where the fifth author has a book
      await insertAuthor({ first_name: "a1" });
      await insertAuthor({ first_name: "a2", mentor_id: 1 });
      await insertAuthor({ first_name: "a3", mentor_id: 2 });
      await insertAuthor({ first_name: "a4", mentor_id: 3 });
      await insertAuthor({ first_name: "a5", mentor_id: 4 });
      await insertBook({ title: "b1", author_id: 5 });
      const em = newEntityManager();
      const a1 = await em.load(Author, "a:1");
      resetQueryCount();
      // When the caller populates four mentee hops and then the fifth author's books
      const loaded = await em.populate(a1, { mentees: { mentees: { mentees: { mentees: "books" } } } });
      // Then the SQL-join batch loads the four mentee hops, reaching the three-join limit.
      // Populate then loads the fifth author's books in a separate per-hop query.
      expect(queries).toMatchInlineSnapshot(`
       [
         "SELECT "a".* FROM authors AS a WHERE a.mentor_id = ANY($1) ORDER BY a.id ASC LIMIT $2",
         "SELECT "a".* FROM authors AS a JOIN authors AS _sj0 ON a.mentor_id = _sj0.id WHERE _sj0.mentor_id = ANY($1) ORDER BY a.id ASC LIMIT $2",
         "SELECT "a".* FROM authors AS a JOIN authors AS _sj0 ON a.mentor_id = _sj0.id JOIN authors AS _sj1 ON _sj0.mentor_id = _sj1.id WHERE _sj1.mentor_id = ANY($1) ORDER BY a.id ASC LIMIT $2",
         "SELECT "a".* FROM authors AS a JOIN authors AS _sj0 ON a.mentor_id = _sj0.id JOIN authors AS _sj1 ON _sj0.mentor_id = _sj1.id JOIN authors AS _sj2 ON _sj1.mentor_id = _sj2.id WHERE _sj2.mentor_id = ANY($1) ORDER BY a.id ASC LIMIT $2",
         "SELECT "b".* FROM books AS b WHERE b.author_id = ANY($1) ORDER BY b.id ASC LIMIT $2",
       ]
      `);
      expect(loaded.mentees.get[0].mentees.get[0].mentees.get[0].mentees.get[0].books.get[0].title).toEqual("b1");
    });

    it("falls back to per-hop queries when the root relation targets an STI subtype", async () => {
      // Given Ann owns a TaskNew (an STI subtype) and a TaskItem points to it
      await insertAuthor({ first_name: "Ann" });
      await insertTask({ type: "NEW", author_id: 1 });
      await insertTaskItem({ new_task_id: 1 });
      const em = newEntityManager();
      const ti = await em.load(TaskItem, "ti:1");
      resetQueryCount();
      // When the caller populates the TaskItem's STI newTask and that task's author
      const loaded = await em.populate(ti, { newTask: "author" });
      // Then populate loads newTask and its author in separate per-hop queries without a SQL-join EXISTS query
      expect(queries).toMatchInlineSnapshot(`
       [
         "SELECT "t".* FROM tasks AS t WHERE t.id = ANY($1) ORDER BY t.id ASC LIMIT $2",
         "SELECT "a".* FROM authors AS a WHERE a.id = ANY($1) ORDER BY a.id ASC LIMIT $2",
       ]
      `);
      expect(loaded.newTask.get?.author.get.firstName).toEqual("Ann");
    });

    it("falls back to per-hop queries when a CTI base table holds the foreign key", async () => {
      // Given Critic c1 has favoriteLargePublisher lp1, which belongs to PublisherGroup pg1 via publishers.group_id
      await insertPublisherGroup({ name: "pg1" });
      await insertLargePublisher({ name: "lp1", group_id: 1 });
      await insertCritic({ name: "c1", favorite_large_publisher_id: 1 });
      const em = newEntityManager();
      const critic = await em.load(Critic, "c:1");
      resetQueryCount();
      // When the caller populates c1's favoriteLargePublisher and its inherited group
      const loaded = await em.populate(critic, { favoriteLargePublisher: "group" });
      // Then populate skips the SQL join on the base-table FK and loads publisher_groups per hop
      expect(queries).toMatchInlineSnapshot(`
       [
         "SELECT "lp".*, lp_b0.*, lp.id as id FROM large_publishers AS lp LEFT OUTER JOIN publishers AS lp_b0 ON lp.id = lp_b0.id WHERE lp.id = ANY($1) ORDER BY lp.id ASC LIMIT $2",
         "SELECT "pg".*, pg_s0.*, pg.id as id, CASE WHEN pg_s0.id IS NOT NULL THEN 'SmallPublisherGroup' ELSE '_' END as __class FROM publisher_groups AS pg LEFT OUTER JOIN small_publisher_groups AS pg_s0 ON pg.id = pg_s0.id WHERE pg.id = ANY($1) ORDER BY pg.id ASC LIMIT $2",
       ]
      `);
      expect(loaded.favoriteLargePublisher.get?.group.get?.name).toEqual("pg1");
    });
  });
});
