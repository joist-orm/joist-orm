import {
  type Entity,
  type LoadedCollection,
  Plugin,
  assignId,
  getEmInternalApi,
  getField,
  getInstanceData,
  isFieldSet,
  isInTrustedContext,
  runInTrustedContext,
  runInUntrustedContext,
  toJSON,
} from "joist-orm";
import { PostgresDriver } from "joist-orm/pg";
import { Author, Book, BookReview, Image, ParentGroup, ParentItem, Tag, newAuthor, newParentGroup } from "src/entities";
import {
  insertAuthor,
  insertBook,
  insertBookReview,
  insertBookToTag,
  insertImage,
  insertParentGroup,
  insertTag,
  select,
  update,
} from "src/entities/inserts";
import { newEntityManager, pool } from "src/testEm";

describe("EntityManager.visibility", () => {
  it("omits hidden entities from the public identity-map list", async () => {
    // Given two cached authors, one hidden by the plugin
    await insertAuthor({ first_name: "visible" });
    await insertAuthor({ first_name: "hidden" });
    const em = newEntityManager();
    const [visible, hidden] = await em.loadAll(Author, ["a:1", "a:2"]);
    em.addPlugin(new VisibilityPlugin(hidden.id));
    // When the caller lists the identity map
    // Then only visible entities are returned
    expect(em.entities).toMatchEntity([visible]);
  });

  it("preserves complete identity-map membership for trusted code", async () => {
    // Given a cached author hidden from public callers
    await insertAuthor({ first_name: "hidden" });
    const em = newEntityManager();
    const hidden = await em.load(Author, "a:1");
    em.addPlugin(new VisibilityPlugin(hidden.id));
    // When trusted business logic lists entities
    // Then the plugin allows the complete view
    expect(runInTrustedContext(() => em.entities)).toMatchEntity([hidden]);
  });

  it("filters the type-specific identity-map list", async () => {
    // Given visible and hidden authors in the same identity map
    await insertAuthor({ first_name: "visible" });
    await insertAuthor({ first_name: "hidden" });
    const em = newEntityManager();
    const [visible, hidden] = await em.loadAll(Author, ["a:1", "a:2"]);
    em.addPlugin(new VisibilityPlugin(hidden.id));
    // When the caller lists authors
    // Then hidden authors are omitted
    expect(em.getEntities(Author)).toMatchEntity([visible]);
  });

  it("hides cached entities from getEntity", async () => {
    // Given a cached author whose visibility is denied
    await insertAuthor({ first_name: "hidden" });
    const em = newEntityManager();
    const hidden = await em.load(Author, "a:1");
    em.addPlugin(new VisibilityPlugin(hidden.id));
    // When the caller looks up the author without querying
    // Then the cached entity is not disclosed
    expect(em.getEntity(hidden.id)).toMatchEntity(undefined);
  });

  it("allows trusted getEntity without removing the hidden instance", async () => {
    // Given a cached author hidden from public callers
    await insertAuthor({ first_name: "hidden" });
    const em = newEntityManager();
    const hidden = await em.load(Author, "a:1");
    em.addPlugin(new VisibilityPlugin(hidden.id));
    // When trusted business logic retrieves the cached author
    // Then the canonical instance is still present
    expect(runInTrustedContext(() => em.getEntity(hidden.id))).toMatchEntity(hidden);
  });

  it("rejects hidden em.load identity-map hits", async () => {
    // Given a cached author hidden from public callers
    await insertAuthor({ first_name: "hidden" });
    const em = newEntityManager();
    const hidden = await em.load(Author, "a:1");
    em.addPlugin(new VisibilityPlugin(hidden.id));
    // When the caller loads the cached id
    // Then the cache hit has the same not-found behavior as an absent entity
    await expect(em.load(Author, hidden.id)).rejects.toThrow(`${hidden.id} was not found`);
  });

  it("checks visibility after a cache-miss load hydrates its entity", async () => {
    // Given a hidden author absent from the reader's identity map
    await insertAuthor({ first_name: "hidden" });
    const em = newEntityManager();
    em.addPlugin(new VisibilityPlugin("a:1"));
    // When the caller loads the author from the database
    // Then hydration does not bypass public visibility
    await expect(em.load(Author, "a:1")).rejects.toThrow("a:1 was not found");
  });

  it("retains a rejected load for subsequent trusted access", async () => {
    // Given a hidden author rejected at the public return boundary
    await insertAuthor({ first_name: "hidden" });
    const em = newEntityManager();
    em.addPlugin(new VisibilityPlugin("a:1"));
    await em.load(Author, "a:1").catch(() => undefined);
    // When trusted business logic loads that author
    const loaded = await runInTrustedContext(() => em.load(Author, "a:1"));
    // Then the canonical entity remains usable
    expect(loaded).toMatchEntity({ id: "a:1" });
  });

  it("rechecks visibility after trusted loads", async () => {
    // Given an author hydrated by trusted code
    await insertAuthor({ first_name: "hidden" });
    const em = newEntityManager();
    em.addPlugin(new VisibilityPlugin("a:1"));
    await runInTrustedContext(() => em.load(Author, "a:1"));
    // When an untrusted caller loads the same id
    // Then the trusted result is not reused as an authorization decision
    await expect(em.load(Author, "a:1")).rejects.toThrow("a:1 was not found");
  });

  it("rejects hidden members in loadAll cache hits", async () => {
    // Given two cached authors with different visibility
    await insertAuthor({ first_name: "visible" });
    await insertAuthor({ first_name: "hidden" });
    const em = newEntityManager();
    const [visible, hidden] = await em.loadAll(Author, ["a:1", "a:2"]);
    em.addPlugin(new VisibilityPlugin(hidden.id));
    // When the caller requires both authors
    // Then loadAll reports the invisible author as missing
    await expect(em.loadAll(Author, [visible.id, hidden.id])).rejects.toThrow(`${hidden.id} were not found`);
  });

  it("omits hidden members from loadAllIfExists", async () => {
    // Given two persisted authors with different visibility
    await insertAuthor({ first_name: "visible" });
    await insertAuthor({ first_name: "hidden" });
    const em = newEntityManager();
    em.addPlugin(new VisibilityPlugin("a:2"));
    // When the caller loads whichever authors are visible
    const loaded = await em.loadAllIfExists(Author, ["a:1", "a:2"]);
    // Then the hidden author is omitted
    expect(loaded).toMatchEntity([{ id: "a:1" }]);
  });

  it("filters find results even without query-filtering hooks", async () => {
    // Given two authors and an entity-visibility-only plugin
    await insertAuthor({ first_name: "visible" });
    await insertAuthor({ first_name: "hidden" });
    const em = newEntityManager();
    em.addPlugin(new VisibilityPlugin("a:2"));
    // When the caller finds all authors
    const found = await em.find(Author, {});
    // Then only visible entities cross the public boundary
    expect(found).toMatchEntity([{ id: "a:1" }]);
  });

  it("rechecks a cached find result after visibility changes", async () => {
    // Given an author returned before the plugin hides it
    await insertAuthor({ first_name: "author" });
    const em = newEntityManager();
    const plugin = new VisibilityPlugin();
    em.addPlugin(plugin);
    await em.find(Author, {});
    // When visibility changes without clearing the find cache
    plugin.hiddenId = "a:1";
    // Then the cached result is filtered using the current policy
    expect(await em.find(Author, {})).toMatchEntity([]);
  });

  it("allows synchronous reference ids without loading hidden targets", async () => {
    // Given a book loaded without its author in a visibility-aware EM
    await insertAuthor({ first_name: "author" });
    await insertBook({ title: "book", author_id: 1 });
    const em = newEntityManager();
    em.addPlugin(new VisibilityPlugin("a:1"));
    const loaded = await em.load(Book, "b:1");
    // When the caller reads an unloaded reference id
    // Then the stored FK is readable despite the target's visibility
    expect(loaded.author.id).toEqual("a:1");
  });

  it("allows reference ids once their visible target has been loaded", async () => {
    // Given a book whose visible author is not initially cached
    await insertAuthor({ first_name: "author" });
    await insertBook({ title: "book", author_id: 1 });
    const em = newEntityManager();
    em.addPlugin(new VisibilityPlugin());
    const loaded = await em.load(Book, "b:1");
    // When the caller loads the reference before reading its id
    await loaded.author.load();
    // Then loading the target does not change its readable id
    expect(loaded.author.id).toEqual("a:1");
  });

  it("keeps hidden children available for cascade deletion", async () => {
    // Given an author with a hidden book in a visibility-aware EM
    await insertAuthor({ first_name: "author" });
    await insertBook({ title: "book", author_id: 1 });
    const em = newEntityManager();
    em.addPlugin(new VisibilityPlugin("b:1"));
    const author = await em.load(Author, "a:1", "books");
    // When the author is deleted and flushed
    em.delete(author);
    await em.flush();
    // Then canonical cleanup still deletes the hidden book
    expect(await select("books")).toEqual([]);
  });

  it("omits hidden entities from pending changes", async () => {
    // Given a hidden author's pending name change
    await insertAuthor({ first_name: "author" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    em.addPlugin(new VisibilityPlugin(author.id));
    author.firstName = "changed";
    // When the caller inspects pending changes
    // Then the hidden entity is omitted from the public list
    expect(em.pendingChanges).toEqual([]);
  });

  it("filters flush results outside trusted execution", async () => {
    // Given a pending change to an entity hidden from the caller
    await insertAuthor({ first_name: "author" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    em.addPlugin(new VisibilityPlugin(author.id));
    author.firstName = "changed";
    // When flush persists the change using trusted bookkeeping
    const flushed = await em.flush();
    // Then its public result does not expose the hidden entity
    expect(flushed).toMatchEntity([]);
  });

  it("filters custom-row hydration without losing canonical state", async () => {
    // Given a persisted author and its actual database row
    await insertAuthor({ first_name: "author" });
    const rows = await select("authors");
    const em = newEntityManager();
    em.addPlugin(new VisibilityPlugin("a:1"));
    // When the caller hydrates that row using the public API
    const hydrated = em.hydrate(Author, rows);
    // Then the hidden entity is omitted from the result
    expect(hydrated).toMatchEntity([]);
  });

  it("keeps filtered custom-row hydration available to trusted code", async () => {
    // Given a hidden author hydrated through the public custom-row API
    await insertAuthor({ first_name: "author" });
    const rows = await select("authors");
    const em = newEntityManager();
    em.addPlugin(new VisibilityPlugin("a:1"));
    em.hydrate(Author, rows);
    // When trusted business logic accesses the identity map
    // Then the full row was retained despite filtering the public result
    expect(runInTrustedContext(() => em.getEntity("a:1"))).toMatchEntity({ id: "a:1" });
  });

  it("does not expose hidden matches from an existing identity-map index", async () => {
    // Given enough authors for an indexed lookup before plugin registration
    for (let i = 0; i < 500; i++) await insertAuthor({ first_name: "indexed" });
    const em = newEntityManager();
    const authors = await em.find(Author, {});
    em.filterEntities(Author, { firstName: "indexed" });
    // When a plugin hides one of the previously indexed authors
    class RestrictedAuthorPlugin extends Plugin {
      canViewEntity(entity: Entity): boolean {
        return entity !== authors[0];
      }
    }
    em.addPlugin(new RestrictedAuthorPlugin());
    // Then the public lookup cannot reuse the index's unfiltered membership
    expect(em.filterEntities(Author, { firstName: "indexed" })).toMatchEntity(authors.slice(1));
  });

  it("allows isSet for an unloaded hidden reference", async () => {
    // Given a book whose author is hidden from the reader
    await insertAuthor({ first_name: "author" });
    await insertBook({ title: "book", author_id: 1 });
    const em = newEntityManager();
    em.addPlugin(new VisibilityPlugin("a:1"));
    // When the book is loaded without its author
    const loaded = await em.load(Book, "b:1");
    // Then the relationship can reveal that its target exists
    expect(loaded.author.isSet).toEqual(true);
  });

  it("still authorizes the relationship field when reading an unloaded reference id", async () => {
    // Given a plugin that permits entities but denies the author field
    await insertAuthor({ first_name: "author" });
    await insertBook({ title: "book", author_id: 1 });
    const em = newEntityManager();
    class RestrictedFieldPlugin extends VisibilityPlugin {
      beforeGetField(_entity: Entity, field: string): void {
        if (field === "author") throw new Error("Cannot read author");
      }
    }
    em.addPlugin(new RestrictedFieldPlugin());
    // When the book is loaded without its author
    const loaded = await em.load(Book, "b:1");
    // Then reading the FK still requires field permission
    expect(() => loaded.author.id).toThrow("Cannot read author");
  });

  it("keeps trusted field approvals out of subsequent untrusted reads", async () => {
    // Given a reader that cannot read an author's name
    await insertAuthor({ first_name: "private" });
    const em = newEntityManager();
    em.addPlugin(new FieldVisibilityPlugin("firstName"));
    const loaded = await em.load(Author, "a:1");
    // When trusted code warms the generated getter
    runInTrustedContext(() => loaded.firstName);
    // Then the untrusted getter still requires permission
    expect(() => loaded.firstName).toThrow("Cannot read firstName");
  });

  it("lets a field hook reject a trusted read even with entity visibility enabled", async () => {
    // Given a field policy that denies names regardless of context
    await insertAuthor({ first_name: "private" });
    const em = newEntityManager();
    em.addPlugin(
      new (class extends VisibilityPlugin {
        beforeGetField(_entity: Entity, field: string): void {
          if (field === "firstName") throw new Error("Cannot read firstName");
        }
      })(),
    );
    const loaded = await em.load(Author, "a:1");
    // When trusted code reads the name
    // Then the field hook can still reject that read
    expect(() => runInTrustedContext(() => loaded.firstName)).toThrow("Cannot read firstName");
  });

  it("rechecks untrusted fields after the plugin invalidates a revoked permission", async () => {
    // Given a visibility-aware reader allowed to read names
    await insertAuthor({ first_name: "private" });
    const em = newEntityManager();
    const plugin = new FieldVisibilityPlugin("firstName");
    plugin.allowed = true;
    em.addPlugin(plugin);
    const loaded = await em.load(Author, "a:1");
    loaded.firstName;
    // When the permission is revoked after an approved read, and the plugin tells Joist
    plugin.allowed = false;
    getEmInternalApi(em).invalidateReadFields(loaded);
    // Then the getter cannot reuse the earlier approval
    expect(() => loaded.firstName).toThrow("Cannot read firstName");
  });

  it("keeps trusted extra-word fields out of untrusted direct reads", async () => {
    // Given an author with a protected field beyond the first read bitmap word
    await insertAuthor({ first_name: "author", ssn: "private" });
    const em = newEntityManager();
    em.addPlugin(new FieldVisibilityPlugin("ssn"));
    const loaded = await em.load(Author, "a:1");
    // When trusted code reads the field
    runInTrustedContext(() => loaded.ssn);
    // Then a direct untrusted read still checks permission
    expect(() => getField(loaded, "ssn")).toThrow("Cannot read ssn");
  });

  it("invalidates existing field approvals when visibility is enabled late", async () => {
    // Given an ordinary entity whose name getter has been warmed
    await insertAuthor({ first_name: "private" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    author.firstName;
    // When a visibility plugin is installed after entity construction
    em.addPlugin(new FieldVisibilityPlugin("firstName"));
    // Then the earlier approval cannot bypass the new policy
    expect(() => author.firstName).toThrow("Cannot read firstName");
  });

  it("isolates concurrent trusted and untrusted reads of the same entity", async () => {
    // Given a reader with access to the author but not the name
    await insertAuthor({ first_name: "private" });
    const em = newEntityManager();
    em.addPlugin(new FieldVisibilityPlugin("firstName"));
    const loaded = await em.load(Author, "a:1");
    // When asynchronous trusted work warms the getter alongside an untrusted read
    const trusted = runInTrustedContext(async () => {
      await Promise.resolve();
      return loaded.firstName;
    });
    const untrusted = Promise.resolve().then(() => loaded.firstName);
    // Then only the trusted task can read the field
    await expect(Promise.all([trusted, untrusted])).rejects.toThrow("Cannot read firstName");
  });

  it("does not extend trusted population into the caller's callback", async () => {
    // Given a visibility-aware reader populating an author's books
    await insertAuthor({ first_name: "author" });
    await insertBook({ title: "book", author_id: 1 });
    const em = newEntityManager();
    em.addPlugin(new VisibilityPlugin());
    const loaded = await em.load(Author, "a:1");
    // When population invokes the application callback
    const trusted = await em.populate(loaded, "books", () => isInTrustedContext());
    // Then the callback retains the caller's untrusted context
    expect(trusted).toEqual(false);
  });

  it("does not cache a reentrant field read made by an authorization hook", async () => {
    // Given a hook that reads the protected field while deciding permission
    await insertAuthor({ first_name: "private" });
    const em = newEntityManager();
    class ReentrantPlugin extends VisibilityPlugin {
      beforeGetField(entity: Entity, field: string): void {
        if (field !== "firstName") return;
        getField(entity, field);
        throw new Error("Cannot read firstName");
      }
    }
    em.addPlugin(new ReentrantPlugin());
    const loaded = await em.load(Author, "a:1");
    // When the hook reenters the getter before rejecting access
    // Then reentrancy terminates without authorizing the outer read
    expect(() => loaded.firstName).toThrow("Cannot read firstName");
  });

  it("checks intermediate relationship permissions for SQL lenses", async () => {
    // Given a book whose author relationship is protected
    await insertAuthor({ first_name: "author" });
    await insertBook({ title: "book", author_id: 1 });
    const em = newEntityManager();
    em.addPlugin(new FieldVisibilityPlugin("author"));
    const book = await em.load(Book, "b:1");
    // When a SQL lens traverses the protected relationship
    // Then the intermediate field permission is enforced
    await expect(book.load((b) => b.author.books, { sql: true })).rejects.toThrow("Cannot read author");
  });

  it("filters SQL lens results after a trusted traversal warmed the loader", async () => {
    // Given an author with one hidden book
    await insertAuthor({ first_name: "author" });
    await insertBook({ title: "visible", author_id: 1 });
    await insertBook({ title: "hidden", author_id: 1 });
    const em = newEntityManager();
    em.addPlugin(new VisibilityPlugin("b:2"));
    const book = await em.load(Book, "b:1");
    // And a trusted SQL traversal has loaded both books
    await runInTrustedContext(() => book.load((b) => b.author.books, { sql: true }));
    // When an untrusted caller repeats the traversal
    const books = await book.load((b) => b.author.books, { sql: true });
    // Then only the visible book is returned
    expect(books).toMatchEntity([{ id: "b:1" }]);
  });

  it("checks lazy-column permissions after trusted hydration", async () => {
    // Given a protected lazy column
    await insertParentGroup({ name: "group", bulk_data: { secret: true } });
    const em = newEntityManager();
    em.addPlugin(new FieldVisibilityPlugin("bulkData"));
    const group = await em.load(ParentGroup, "parentGroup:1");
    // And trusted code has loaded its value
    const loaded = await runInTrustedContext(() => em.populate(group, "bulkData"));
    // When an untrusted caller reads the cached column
    // Then the field remains protected
    expect(() => loaded.bulkData.get).toThrow("Cannot read bulkData");
  });

  it("checks each caller sharing a trusted lazy-column load", async () => {
    // Given a protected lazy column that has not been loaded
    await insertParentGroup({ name: "group", bulk_data: { secret: true } });
    const em = newEntityManager();
    em.addPlugin(new FieldVisibilityPlugin("bulkData"));
    const group = await em.load(ParentGroup, "parentGroup:1");
    // When trusted and untrusted callers share the pending hydration
    const trusted = runInTrustedContext(() => group.bulkData.load());
    const untrusted = group.bulkData.load();
    // Then the trusted caller cannot authorize the untrusted caller's result
    await expect(Promise.all([trusted, untrusted])).rejects.toThrow("Cannot read bulkData");
  });

  it("stops a reentrant read of a field beyond an entity's first 32 fields", async () => {
    // Given a hook that reads Author.ssn, the 34th Author field, while deciding permission
    await insertAuthor({ first_name: "a1", ssn: "private" });
    const em = newEntityManager();
    class ReentrantPlugin extends VisibilityPlugin {
      beforeGetField(entity: Entity, field: string): void {
        if (field !== "ssn") return;
        getField(entity, field);
        throw new Error("Cannot read ssn");
      }
    }
    em.addPlugin(new ReentrantPlugin());
    const loaded = await em.load(Author, "a:1");
    // When the hook reenters the getter before rejecting access
    // Then reentrancy terminates without authorizing the outer read
    expect(() => loaded.ssn).toThrow("Cannot read ssn");
  });

  it("checks an untrusted read of a field only once", async () => {
    // Given an Author whose name this user can read
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    const plugin = new FieldVisibilityPlugin("firstName");
    plugin.allowed = true;
    em.addPlugin(plugin);
    const author = await em.load(Author, "a:1");
    // When the user reads the name through the getter and directly
    void author.firstName;
    void author.firstName;
    getField(author, "firstName");
    // Then only the first read asks the plugin
    expect(plugin.checks).toBe(1);
  });

  it("checks every untrusted read of a new entity", async () => {
    // Given a new Author on a visibility-aware EM
    const em = newEntityManager();
    const plugin = new FieldVisibilityPlugin("firstName");
    plugin.allowed = true;
    em.addPlugin(plugin);
    const author = em.create(Author, { firstName: "a1" });
    // And the checks made while assigning the name are set aside
    plugin.checks = 0;
    // When the user reads the unsaved name twice
    void author.firstName;
    void author.firstName;
    // Then both reads ask the plugin, because its answer may differ once the Author is saved
    expect(plugin.checks).toBe(2);
  });

  describe("collection visibility", () => {
    it("reuses the filtered result across loads and getters, even after a trusted read", async () => {
      // Given an author with two books
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "visible", author_id: 1 });
      await insertBook({ title: "hidden", author_id: 1 });
      // And a reader who can see only the first book
      const em = newEntityManager();
      em.addPlugin(new VisibilityPlugin("b:2"));
      const author = await em.load(Author, "a:1", "books");
      // When a reader loads the author's books
      const books = await author.books.load();
      // Then the reader sees just the first book
      expect(books).toMatchEntity([{ id: "b:1" }]);
      // When the reader checks whether the list can change
      // Then the filtered list is frozen
      expect(Object.isFrozen(books)).toBe(true);
      // When trusted code reads the same collection
      const all = runInTrustedContext(() => author.books.get);
      // Then both books remain available
      expect(all).toHaveLength(2);
      // When the reader returns to the collection
      // Then Joist reuses the reader's list
      expect(author.books.get).toBe(books);
    });

    it("reuses a separate filtered result for loads that include deleted members", async () => {
      // Given a tag with one active book and one soft-deleted book
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "hidden", author_id: 1 });
      await insertBook({ title: "deleted", author_id: 1, deleted_at: new Date() });
      await insertTag({ name: "tag" });
      await insertBookToTag({ book_id: 1, tag_id: 1 });
      await insertBookToTag({ book_id: 2, tag_id: 1 });
      // And a reader who cannot see the active book
      const em = newEntityManager();
      em.addPlugin(new VisibilityPlugin("b:1"));
      const tag = await em.load(Tag, "t:1", "books");
      // When the reader includes deleted books
      const books = await tag.books.load({ withDeleted: true });
      // Then only the deleted book is visible
      expect(books).toMatchEntity([{ id: "b:2" }]);
      // When the reader switches to active books
      // Then neither book is visible
      expect(tag.books.get).toEqual([]);
      // When the reader includes deleted books again
      // Then Joist reuses the first list
      expect(tag.books.getWithDeleted).toBe(books);
    });

    it("skips repeat visibility checks when every member is visible", async () => {
      // Given an author with two books
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "first", author_id: 1 });
      await insertBook({ title: "second", author_id: 1 });
      // And a plugin that grants access to both books
      const em = newEntityManager();
      const plugin = new (class extends Plugin {
        checks = 0;
        canViewEntity(entity: Entity): boolean {
          if (entity instanceof Book) this.checks++;
          return true;
        }
      })();
      em.addPlugin(plugin);
      const author = await em.load(Author, "a:1", "books");
      // When the reader loads the books and reads them again
      await author.books.load();
      void author.books.get;
      // Then the plugin checks each book only once
      expect(plugin.checks).toBe(2);
    });

    it("checks field access even when the filtered result is cached", async () => {
      // Given an author with a book
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "first", author_id: 1 });
      // And a reader who has permission to see the books field
      const em = newEntityManager();
      const plugin = new FieldVisibilityPlugin("books");
      plugin.allowed = true;
      em.addPlugin(plugin);
      const author = await em.load(Author, "a:1", "books");
      // And the reader has already read the author's books
      void author.books.get;
      // When the reader loses permission to read the books field
      plugin.allowed = false;
      // Then the plugin can still deny access
      await expect(author.books.load()).rejects.toThrow("Cannot read books");
    });

    it("rechecks visibility if a member changes while a collection load is pending", async () => {
      // Given an author with a draft book
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "Draft", author_id: 1 });
      // And a reader who can see only books titled Public
      const em = newEntityManager();
      em.addPlugin(
        new (class extends Plugin {
          canViewEntity(entity: Entity): boolean {
            return !(entity instanceof Book) || entity.title === "Public";
          }
        })(),
      );
      const author = await em.load(Author, "a:1", "books");
      // And the author has already edited the title, so the next edit won't mark it dirty again
      const draft = runInTrustedContext(() => author.books.get[0]);
      draft.title = "Public";
      // And the reader has seen the book under its new title
      const [book] = author.books.get;
      // When the author changes the book's title before the reader's load returns
      const pending = author.books.load();
      book.title = "Private";
      // Then the reader no longer sees the book
      expect(await pending).toEqual([]);
    });

    it("rechecks visibility when a new member receives an ID before flush", async () => {
      // Given a reader who can see books only until Joist assigns their IDs
      const em = newEntityManager();
      em.addPlugin(
        new (class extends Plugin {
          canViewEntity(entity: Entity): boolean {
            return !(entity instanceof Book) || !entity.idMaybe;
          }
        })(),
      );
      const author = newAuthor(em, { books: [{}] });
      // And the reader has already seen the unsaved book
      void author.books.get;
      // When Joist assigns the book an ID
      await em.assignNewIds();
      // Then the reader can no longer see it
      expect(author.books.get).toEqual([]);
    });

    it("keeps the reactive calculation after an unrelated edit changes visibility", async () => {
      // Given an author with a five-star review
      await insertAuthor({ first_name: "Ann" });
      await insertBook({ title: "first", author_id: 1 });
      await insertBookReview({ book_id: 1, rating: 5 });
      // And a reader who can see the review only while the author's name is Ann
      const em = newEntityManager();
      em.addPlugin(
        new (class extends Plugin {
          canViewEntity(entity: Entity): boolean {
            return !(entity instanceof BookReview) || author.firstName === "Ann";
          }
        })(),
      );
      const author = await em.load(Author, "a:1");
      // When the reader requests the best reviews
      const reviews = await author.bestReviews.load({ forceReload: true });
      // Then the reader sees the qualifying review
      expect(reviews).toHaveLength(1);
      // When the author's name changes without a change to the rating
      author.firstName = "Anne";
      // Then the reader no longer sees the review
      expect(await author.bestReviews.load()).toEqual([]);
      // When the reader requests the best reviews again
      await author.bestReviews.load();
      // Then Joist has calculated the best reviews only once
      expect(author.transientFields.bestReviewsCalcInvoked).toBe(1);
    });

    it("rechecks visibility after flush saves a new member", async () => {
      // Given a reader who can see items only until Joist saves them
      const em = newEntityManager();
      em.addPlugin(
        new (class extends Plugin {
          canViewEntity(entity: Entity): boolean {
            return !(entity instanceof ParentItem) || entity.isNewEntity;
          }
        })(),
      );
      // And the reader has seen the new item in a group whose hooks leave the collection unchanged
      const group = newParentGroup(em, { parentItems: [{}] });
      void group.parentItems.get;
      // When Joist finishes saving the item
      await em.flush();
      // Then the reader can no longer see it
      expect(group.parentItems.get).toHaveLength(0);
    });

    it("applies a second visibility plugin to cached collections", async () => {
      // Given an author with a book
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "first", author_id: 1 });
      // And a reader who has already seen the book under the first policy
      const em = newEntityManager();
      em.addPlugin(new VisibilityPlugin());
      const author = await em.load(Author, "a:1", "books");
      void author.books.get;
      // When another plugin hides that book
      em.addPlugin(new VisibilityPlugin("b:1"));
      // Then the reader no longer sees the book
      expect(author.books.get).toEqual([]);
    });

    it("invalidates cached visibility in every entity manager sharing the plugin", async () => {
      // Given an author with a book
      await insertAuthor({ first_name: "a1" });
      await insertBook({ title: "first", author_id: 1 });
      // And two readers who have already seen the book under the same policy
      const plugin = new VisibilityPlugin();
      const authors = await Promise.all(
        [newEntityManager(), newEntityManager()].map(async (em) => {
          em.addPlugin(plugin);
          const author = await em.load(Author, "a:1", "books");
          void author.books.get;
          return author;
        }),
      );
      // When the plugin reports that both readers lost permission
      plugin.hiddenId = "b:1";
      plugin.invalidateVisibility();
      // Then both readers lose access to the book
      expect(authors.flatMap((author) => author.books.get)).toEqual([]);
    });

    it("checks visibility on every JSON serialization of a frozen list", async () => {
      // Given a reader who has already seen an author's name in JSON
      await insertAuthor({ first_name: "Ann" });
      const em = newEntityManager();
      const plugin = new VisibilityPlugin();
      em.addPlugin(plugin);
      const authors = Object.freeze([await em.load(Author, "a:1")]);
      await toJSON(authors, "firstName");
      // When the plugin hides the author without invalidating collections
      plugin.hiddenId = "a:1";
      // Then the same list no longer exposes the author in JSON
      expect(await toJSON(authors, "firstName")).toEqual([]);
    });

    it("rechecks visibility after a forced reload changes a lazy field", async () => {
      // Given a group whose bulk data grants access to its items
      const setup = newEntityManager();
      const saved = newParentGroup(setup, { bulkData: {}, parentItems: [{}] });
      await setup.flush();
      // And the reader has already seen the group's item
      const em = newEntityManager();
      em.addPlugin(
        new (class extends Plugin {
          canViewEntity(entity: Entity): boolean {
            return !(entity instanceof ParentItem) || group.bulkData.get !== undefined;
          }
        })(),
      );
      const group = await em.load(ParentGroup, saved.id, ["bulkData", "parentItems"]);
      expect(group.parentItems.get).toHaveLength(1);
      // When another writer clears the group's bulk data and we reload just that field
      await update("parent_groups", { id: 1, bulk_data: null });
      await group.bulkData.load({ forceReload: true });
      // Then the reader loses access to the item
      expect(group.parentItems.get).toHaveLength(0);
    });

    it("rechecks visibility when flush clears a change to an unloaded lazy field without writing", async () => {
      // Given a group whose items are visible only during unsaved edits
      const setup = newEntityManager();
      const saved = newParentGroup(setup, { bulkData: {}, parentItems: [{}] });
      await setup.flush();
      const em = newEntityManager();
      em.addPlugin(
        new (class extends Plugin {
          canViewEntity(entity: Entity): boolean {
            return !(entity instanceof ParentItem) || group.isDirtyEntity;
          }
        })(),
      );
      const group = await em.load(ParentGroup, saved.id, "parentItems");
      // And the reader sees the item after setting the group's bulk data without loading it
      group.bulkData.set({});
      expect(group.parentItems.get).toHaveLength(1);
      // When Joist finds the same bulk data in the database
      await em.flush();
      // Then the reader loses access to the item again
      expect(group.parentItems.get).toHaveLength(0);
    });

    it("rechecks ID-based visibility while the driver inserts a new member", async () => {
      // Given a reader who can see items only until Joist assigns their IDs
      const em = newEntityManager();
      let visibleDuringInsert: readonly ParentItem[] | undefined;
      em.addPlugin(
        new (class extends HideAssignedItems {
          afterValidate(): void {
            // The reader sees the item just before the driver assigns its ID.
            runInUntrustedContext(() => group.parentItems.get);
          }
        })(),
      );
      // And a new group with one item
      const group = newParentGroup(em, { parentItems: [{}] });
      // When the reader checks the group after ID assignment but before the insert finishes
      em.driver = new PostgresDriver(pool, {
        onQuery(sql) {
          if (/insert into/i.test(sql)) visibleDuringInsert = runInUntrustedContext(() => group.parentItems.get);
        },
      });
      await em.flush();
      // Then the item is already hidden
      expect(visibleDuringInsert).toHaveLength(0);
    });

    it("rechecks visibility before validation when a timestamp makes the entity dirty", async () => {
      // Given a reader who can see items only while their group has no unsaved changes
      const em = newEntityManager();
      let visibleDuringValidation: readonly ParentItem[] | undefined;
      em.addPlugin(
        new (class extends Plugin {
          canViewEntity(entity: Entity): boolean {
            return !(entity instanceof ParentItem) || !group.isDirtyEntity;
          }
          beforeValidate(): void {
            visibleDuringValidation = runInUntrustedContext(() => group.parentItems.get);
          }
        })(),
      );
      // And the reader has seen the saved group's item
      const group = runInTrustedContext(() => newParentGroup(em, { parentItems: [{}] }));
      await em.flush();
      expect(group.parentItems.get).toHaveLength(1);
      // When Joist updates the touched group's timestamp during flush
      em.touch(group);
      await em.flush();
      // Then the plugin sees that the reader has lost access before validation
      expect(visibleDuringValidation).toHaveLength(0);
    });

    it("rechecks visibility when a rejected write leaves an entity dirty", async () => {
      // Given a reader who can see items on a clean group but cannot edit its bulk data
      const em = newEntityManager();
      em.addPlugin(
        new (class extends Plugin {
          canViewEntity(entity: Entity): boolean {
            return !(entity instanceof ParentItem) || !group.isDirtyEntity;
          }
          beforeSetField(entity: Entity, field: string): void {
            if (entity instanceof ParentGroup && field === "bulkData") throw new Error("Cannot edit bulk data");
          }
        })(),
      );
      // And the reader has seen the saved group's item
      const group = runInTrustedContext(() => newParentGroup(em, { parentItems: [{}] }));
      await em.flush();
      expect(group.parentItems.get).toHaveLength(1);
      // When the plugin rejects an edit after Joist marks the group dirty
      expect(() => group.bulkData.set({})).toThrow("Cannot edit bulk data");
      // Then the reader loses access even though the bulk data did not change
      expect(group.parentItems.get).toHaveLength(0);
    });

    it("checks field access on both initial and cached custom collection reads", async () => {
      // Given a reader who cannot read an author's reviews
      await insertAuthor({ first_name: "Ann" });
      const em = newEntityManager();
      const plugin = new FieldVisibilityPlugin("reviews");
      em.addPlugin(plugin);
      const author = await em.load(Author, "a:1");
      // When the reader first loads the reviews
      // Then the policy denies access to the collection itself
      await expect(author.reviews.load()).rejects.toThrow("Cannot read reviews");
      // When the reader temporarily gains access and reads the reviews
      plugin.allowed = true;
      const loaded = await em.populate(author, "reviews");
      void loaded.reviews.get;
      plugin.allowed = false;
      // Then the reader cannot use the cached reviews after losing access
      expect(() => loaded.reviews.get).toThrow("Cannot read reviews");
    });

    it("rechecks visibility when a caller replaces pending members before loading", async () => {
      // Given a book whose tags have not loaded
      await insertAuthor({ first_name: "Ann" });
      await insertBook({ title: "Draft", author_id: 1 });
      await insertTag({ name: "Public" });
      // And a reader who can see the book while its pending tags include Public
      const em = newEntityManager();
      em.addPlugin(
        new (class extends Plugin {
          canViewEntity(entity: Entity): boolean {
            if (!(entity instanceof Book)) return true;
            // A pending set makes get available before Joist loads the previous tags.
            return (entity.tags as LoadedCollection<Book, Tag>).get.includes(tag);
          }
        })(),
      );
      const tag = await em.load(Tag, "t:1");
      const author = await em.load(Author, "a:1", "books");
      const book = runInTrustedContext(() => author.books.get[0]);
      // And the reader has seen the book with the pending tag
      runInTrustedContext(() => book.tags.set([tag]));
      expect(author.books.get).toHaveLength(1);
      // When the author clears the tags before Joist writes any join rows
      book.tags.set([]);
      // Then the reader no longer sees the book
      expect(author.books.get).toHaveLength(0);
    });

    it("rechecks visibility while the driver assigns IDs outside flush", async () => {
      // Given a reader who has seen an item without an ID
      const em = newEntityManager();
      em.addPlugin(new HideAssignedItems());
      const group = newParentGroup(em, { parentItems: [{}] });
      void group.parentItems.get;
      // When the reader checks the group after the driver assigns the IDs but before it returns
      let visibleDuringAssignment: readonly ParentItem[] | undefined;
      em.driver = new (class extends PostgresDriver {
        override async assignNewIds(...args: Parameters<PostgresDriver["assignNewIds"]>): Promise<void> {
          await super.assignNewIds(...args);
          visibleDuringAssignment = group.parentItems.get;
        }
      })(pool);
      await em.assignNewIds();
      // Then the item is already hidden
      expect(visibleDuringAssignment).toHaveLength(0);
    });

    it("rechecks visibility when setting the same reference changes hasBeenSet", async () => {
      // Given a reader who sees books until someone explicitly assigns their author
      await insertAuthor({ first_name: "Ann" });
      await insertBook({ title: "Draft", author_id: 1 });
      const em = newEntityManager();
      em.addPlugin(
        new (class extends Plugin {
          canViewEntity(entity: Entity): boolean {
            return !(entity instanceof Book) || !entity.author.hasBeenSet;
          }
        })(),
      );
      // And the reader has seen Ann's book
      const author = await em.load(Author, "a:1", "books");
      const [book] = author.books.get;
      // When we explicitly choose Ann as the book's author again
      book.author.set(author);
      // Then the reader loses access even though the author ID stays the same
      expect(author.books.get).toHaveLength(0);
    });

    it("rechecks visibility when adding an existing member marks a collection as changed", async () => {
      // Given a reader who sees reviews only while the author's list of books has no pending edits
      await insertAuthor({ first_name: "Ann" });
      await insertBook({ title: "Draft", author_id: 1 });
      await insertBookReview({ book_id: 1, rating: 5 });
      const em = newEntityManager();
      em.addPlugin(
        new (class extends Plugin {
          canViewEntity(entity: Entity): boolean {
            return !(entity instanceof BookReview) || !author.changes.books.hasChanged;
          }
        })(),
      );
      // And the book already has an explicitly assigned author
      const author = await em.load(Author, "a:1", { books: "reviews" });
      const [book] = author.books.get;
      book.author.set(author);
      // And the reader has seen the book's review
      expect(book.reviews.get).toHaveLength(1);
      // When the author adds the same book again
      author.books.add(book);
      // Then the pending addition hides the review
      expect(book.reviews.get).toHaveLength(0);
    });

    it("rechecks visibility when an explicit undefined changes isFieldSet", () => {
      // Given a reader who can see a book until its author decides whether to include acknowledgements
      const em = newEntityManager();
      em.addPlugin(
        new (class extends Plugin {
          canViewEntity(entity: Entity): boolean {
            return !(entity instanceof Book) || !isFieldSet(entity, "acknowledgements");
          }
        })(),
      );
      // And the reader has seen the book before the author made that decision
      const author = newAuthor(em, { books: [{}] });
      const [book] = author.books.get;
      // When the author explicitly omits acknowledgements
      book.acknowledgements = undefined;
      // Then the reader loses access even though the field's value stayed undefined
      expect(author.books.get).toHaveLength(0);
    });

    it.each(["add", "remove"] as const)(
      "uses pending edits for visibility when the inverse setter rejects %s",
      async (edit) => {
        // Given a book that has already moved from Ann to Ben without a flush
        await insertAuthor({ first_name: "Ann" });
        await insertAuthor({ first_name: "Ben" });
        await insertBook({ title: "Draft", author_id: 1 });
        await insertBookReview({ book_id: 1, rating: 5 });
        const em = newEntityManager();
        let reject = false;
        em.addPlugin(
          new (class extends Plugin {
            canViewEntity(entity: Entity): boolean {
              if (!(entity instanceof BookReview)) return true;
              return !ann.changes.books.added.includes(book) && !ben.changes.books.removed.includes(book);
            }
            beforeSetField(entity: Entity, field: string): void {
              if (reject && entity instanceof Book && field === "author") throw new Error("Cannot change author");
            }
          })(),
        );
        const ann = await em.load(Author, "a:1", "books");
        const ben = await em.load(Author, "a:2", "books");
        const book = await em.load(Book, "b:1", "reviews");
        book.author.set(ben);
        // And a reader who can see the review until Ann adds the book back or Ben removes it
        expect(book.reviews.get).toHaveLength(1);
        // When the plugin rejects the next author change
        reject = true;
        const books = edit === "add" ? ann.books : ben.books;
        expect(() => books[edit](book)).toThrow("Cannot change author");
        // Then the pending collection edit still hides the review
        expect(book.reviews.get).toHaveLength(0);
      },
    );

    it("rechecks visibility when the inverse setter rejects a one-to-one edit", async () => {
      // Given a reader who can see Ann's books only while she has no image
      await insertAuthor({ first_name: "Ann" });
      await insertAuthor({ first_name: "Ben" });
      await insertBook({ title: "Draft", author_id: 1 });
      await insertImage({ file_name: "portrait", type_id: 2, author_id: 2 });
      const em = newEntityManager();
      em.addPlugin(
        new (class extends Plugin {
          canViewEntity(entity: Entity): boolean {
            return !(entity instanceof Book) || !ann.image.isSet;
          }
          beforeSetField(entity: Entity, field: string, value: unknown): void {
            if (entity instanceof Image && field === "author" && value) throw new Error("Cannot assign image");
          }
        })(),
      );
      // And we have detached Ben's portrait without flushing the change
      const image = await em.load(Image, "i:1", "author");
      image.author.set(undefined);
      // And the reader has seen Ann's book after she explicitly cleared her image
      const ann = await em.load(Author, "a:1", ["image", "books"]);
      ann.image.set(undefined);
      expect(ann.books.get).toHaveLength(1);
      // When Ann selects the portrait but the plugin rejects the change to its author
      expect(() => ann.image.set(image)).toThrow("Cannot assign image");
      // Then Ann's image reference already points to the portrait, so the reader loses access
      expect(ann.books.get).toHaveLength(0);
    });

    it("rechecks visibility if a custom ID assigner fails after writing an ID", async () => {
      // Given a reader who can see items only until Joist assigns their IDs
      const em = newEntityManager();
      em.addPlugin(new HideAssignedItems());
      // And the reader has seen the new item
      const group = newParentGroup(em, { parentItems: [{}] });
      const [item] = group.parentItems.get;
      // And a custom assigner writes the item's ID directly before failing on the group
      em.driver = new PostgresDriver(pool, {
        idAssigner: {
          async assignNewIds() {
            getInstanceData(item).data.id = "pi:1";
            throw new Error("Failed to assign the group ID");
          },
        },
      });
      // When the batch finishes, loadMany returns the failure as a result and the item keeps its ID
      await em.assignNewIds();
      // Then the reader can no longer see the item
      expect(group.parentItems.get).toHaveLength(0);
    });

    it("rechecks visibility immediately when a custom assigner uses assignId", async () => {
      // Given a reader who can see items only until they have IDs
      const em = newEntityManager();
      em.addPlugin(new HideAssignedItems());
      // And the reader has already seen the group's new item
      const group = newParentGroup(em, { parentItems: [{}] });
      expect(group.parentItems.get).toHaveLength(1);
      // And the assigner reads the collection before returning to the EM
      let visible: readonly ParentItem[] | undefined;
      em.driver = new PostgresDriver(pool, {
        idAssigner: {
          async assignNewIds(todos) {
            for (const todo of Object.values(todos)) {
              for (const entity of todo.inserts) assignId(todo, entity, 1);
            }
            visible = group.parentItems.get;
          },
        },
      });
      // When Joist assigns IDs to the group and item
      await em.assignNewIds();
      // Then the item was already hidden inside the assigner
      expect(visible).toEqual([]);
    });
  });
});

/** Make ID assignment observable without changing collection membership. */
class HideAssignedItems extends Plugin {
  canViewEntity(entity: Entity): boolean {
    return !(entity instanceof ParentItem) || !entity.idMaybe;
  }
}

/** Models a plugin-maintained synchronous decision and later policy changes. */
class VisibilityPlugin extends Plugin {
  constructor(public hiddenId?: string) {
    super();
  }

  /** Reads only precomputed policy state, never issuing queries from a visibility check. */
  canViewEntity(entity: Entity): boolean {
    return entity.id !== this.hiddenId;
  }
}

/** Checks field permission without a plugin-owned trusted bypass. */
class FieldVisibilityPlugin extends VisibilityPlugin {
  allowed = false;
  /** How many untrusted reads of the field reached this plugin, so tests can see which reads reuse an approval. */
  checks = 0;

  constructor(private readonly field: string) {
    super();
  }

  beforeGetField(_entity: Entity, field: string): void {
    if (field !== this.field || isInTrustedContext()) return;
    this.checks++;
    if (!this.allowed) throw new Error(`Cannot read ${field}`);
  }
}
