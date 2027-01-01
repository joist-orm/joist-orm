import {
  type Entity,
  NotFoundError,
  Plugin,
  getEmInternalApi,
  getField,
  isInTrustedContext,
  runInTrustedContext,
  runInUntrustedContext,
} from "joist-orm";
import { Author, Book, ParentGroup } from "src/entities";
import {
  insertAuthor,
  insertBook,
  insertParentGroup,
  insertSmallPublisher,
  select,
  update,
} from "src/entities/inserts";
import { newEntityManager } from "src/testEm";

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

  it("recalculates a hidden author's reactive fields when the caller recalculates a visible book", async () => {
    // Given an author hidden from the caller, with a visible book
    await insertAuthor({ first_name: "a1", search: "a:1 a1 b1" });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    em.addPlugin(new VisibilityPlugin("a:1"));
    const book = await em.load(Book, "b:1");
    // And the caller has renamed the book
    book.title = "b2";
    // When the caller recalculates the book
    await em.recalc(book);
    await em.flush();
    // Then the hidden author's search text has the new title
    expect(await select("authors")).toMatchObject([{ search: "a:1 a1 b2" }]);
  });

  it("recalculates a hidden publisher after a named reaction when the author's publisher is unloaded", async () => {
    // Given a publisher hidden from the caller, with a visible author
    await insertSmallPublisher({ name: "p1" });
    await insertAuthor({ first_name: "a1", publisher_id: 1 });
    const em = newEntityManager();
    em.addPlugin(new VisibilityPlugin("p:1"));
    const author = await em.load(Author, "a:1");
    // And the caller has renamed the author
    author.firstName = "a2";
    // When the caller runs one of the author's reactions by name
    await em.recalc(author, "direct");
    await em.flush();
    // Then the hidden publisher's author names include the new name
    expect(await select("small_publishers")).toMatchObject([{ all_author_names: "a2" }]);
  });

  it("recalculates a hidden publisher after a named reaction when the author's publisher is loaded", async () => {
    // Given a publisher hidden from the caller, with a visible author
    await insertSmallPublisher({ name: "p1" });
    await insertAuthor({ first_name: "a1", publisher_id: 1 });
    const em = newEntityManager();
    em.addPlugin(new VisibilityPlugin("p:1"));
    const author = await em.load(Author, "a:1");
    // And trusted code has already loaded the author's publisher
    await runInTrustedContext(() => author.publisher.load());
    // And the caller has renamed the author
    author.firstName = "a2";
    // When the caller runs one of the author's reactions by name
    await em.recalc(author, "direct");
    await em.flush();
    // Then the hidden publisher's author names include the new name
    expect(await select("small_publishers")).toMatchObject([{ all_author_names: "a2" }]);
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
    plugin.invalidatePermissions();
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

  it("returns the same filtered array on repeated collection reads", async () => {
    // Given an author with a visible book and a hidden book
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 1 });
    const em = newEntityManager();
    em.addPlugin(new VisibilityPlugin("b:2"));
    const author = await em.load(Author, "a:1", "books");
    // When the caller reads the author's books twice
    const first = author.books.get;
    const second = author.books.get;
    // Then the second read reuses the first read's filtered array
    expect(second).toBe(first);
  });

  it("reuses the filtered book list when an edit does not invalidate permissions", async () => {
    // Given an author with one visible book and one hidden book
    await insertAuthor({ first_name: "Ann" });
    await insertBook({ title: "Public", author_id: 1 });
    await insertBook({ title: "secret", author_id: 1 });
    const em = newEntityManager();
    em.addPlugin(new SecretTitlePlugin());
    const author = await em.load(Author, "a:1", "books");
    const visible = author.books.get;
    // When the author changes her name
    author.firstName = "Anne";
    // Then Joist returns the same filtered list
    expect(author.books.get).toBe(visible);
  });

  it("hides a newly restricted book even when a later hook reads the list before the edit", async () => {
    // Given a plugin that hides books titled "secret"
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    em.addPlugin(new SecretTitlePlugin());
    const author = await em.load(Author, "a:1", "books");
    // And the caller has already seen the book
    expect(author.books.get).toMatchEntity([{ title: "b1" }]);
    // And another plugin reads the visible books before Joist assigns the new title
    em.addPlugin(
      new (class extends Plugin {
        beforeSetField(): void {
          void author.books.get;
        }
      })(),
    );
    // When the caller changes the title to "secret" and the visibility plugin invalidates permissions
    author.books.get[0].title = "secret";
    // Then the book disappears from the author's books
    expect(author.books.get).toMatchEntity([]);
  });

  it("rechecks field access when a hook reads a protected field before a policy change takes effect", async () => {
    // Given an author whose first name is public until she changes her last name
    await insertAuthor({ first_name: "Ann" });
    const em = newEntityManager();
    em.addPlugin(
      new (class extends Plugin {
        beforeGetField(entity: Entity, field: string): void {
          if (entity instanceof Author && field === "firstName" && entity.lastName === "Smith") {
            throw new Error("Cannot read firstName");
          }
        }

        beforeSetField(entity: Entity, field: string): void {
          if (!(entity instanceof Author) || field !== "lastName") return;
          this.invalidatePermissions();
          // The hook can still read the first name under the old policy.
          void entity.firstName;
        }
      })(),
    );
    const author = await em.load(Author, "a:1");
    // When the author changes her last name
    author.lastName = "Smith";
    // Then the caller cannot reuse the hook's approval
    expect(() => author.firstName).toThrow("Cannot read firstName");
  });

  it("hides a collection member after a second plugin denies it", async () => {
    // Given an author with two books
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await insertBook({ title: "b2", author_id: 1 });
    const em = newEntityManager();
    // And a plugin that allows every book
    em.addPlugin(new VisibilityPlugin());
    const author = await em.load(Author, "a:1", "books");
    // And the caller has already seen both books
    expect(author.books.get).toMatchEntity([{ id: "b:1" }, { id: "b:2" }]);
    // When a second plugin hides the second book
    em.addPlugin(new VisibilityPlugin("b:2"));
    // Then the author's books omit the second book
    expect(author.books.get).toMatchEntity([{ id: "b:1" }]);
  });

  it("rechecks a new collection member's visibility after a flush saves it", async () => {
    // Given a plugin that hides book b:1, while the author has no books yet
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    em.addPlugin(new VisibilityPlugin("b:1"));
    const author = await em.load(Author, "a:1", "books");
    // And the caller has already seen a new, unsaved book
    em.create(Book, { title: "b1", author });
    expect(author.books.get).toMatchEntity([{ title: "b1" }]);
    // When the flush saves the book as b:1
    await em.flush();
    // Then the author's books omit the saved book
    expect(author.books.get).toMatchEntity([]);
  });

  it("rechecks a new collection member's visibility after assignNewIds gives it an id", async () => {
    // Given a plugin that hides book b:1, while the author has no books yet
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    em.addPlugin(new VisibilityPlugin("b:1"));
    const author = await em.load(Author, "a:1", "books");
    // And the caller has already seen a new, unsaved book
    em.create(Book, { title: "b1", author });
    expect(author.books.get).toMatchEntity([{ title: "b1" }]);
    // When Joist assigns the book id b:1 without flushing
    await em.assignNewIds();
    // Then the author's books omit the book
    expect(author.books.get).toMatchEntity([]);
  });

  it("checks access to a collection field once until its members change", async () => {
    // Given a user who can read an author's books
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const plugin = new FieldVisibilityPlugin("books");
    plugin.allowed = true;
    em.addPlugin(plugin);
    const author = await em.load(Author, "a:1", "books");
    // When the user reads the books twice
    void author.books.get;
    void author.books.get;
    // Then only the first read asks the plugin
    expect(plugin.checks).toBe(1);
  });

  it("denies a cached collection read after the plugin invalidates a revoked field permission", async () => {
    // Given a user who can read an author's books
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    const em = newEntityManager();
    const plugin = new FieldVisibilityPlugin("books");
    plugin.allowed = true;
    em.addPlugin(plugin);
    const author = await em.load(Author, "a:1", "books");
    // And the user has already read the books
    void author.books.get;
    // When the plugin revokes access to the field and invalidates its earlier approvals
    plugin.allowed = false;
    plugin.invalidatePermissions();
    // Then the plugin denies the next read
    expect(() => author.books.get).toThrow("Cannot read books");
  });

  it("enforces visibility on changes.originalEntity when loading an m2o by DbId", async () => {
    // Given two authors and a book assigned to the first author
    await insertAuthor({ first_name: "a1" });
    await insertAuthor({ first_name: "a2" });
    await insertBook({ title: "b1", author_id: 1 });
    let hideFirstAuthor = false;
    class HideFirstAuthorPlugin extends Plugin {
      canViewEntity(entity: any): boolean {
        return !(hideFirstAuthor && entity instanceof Author && entity.firstName === "a1");
      }
    }
    const em = newEntityManager();
    em.addPlugin(new HideFirstAuthorPlugin());
    const book = await em.load(Book, "b:1");
    // When we reassign the book's author and the visibility plugin hides the original author
    const a2 = await em.load(Author, "a:2");
    book.author.set(a2);
    hideFirstAuthor = true;
    // Then changes.author.originalEntity still enforces the visibility check
    await expect(book.changes.author.originalEntity).rejects.toThrow(NotFoundError);
  });

  it("rechecks field access during flush even when a reactive field already cached its value", async () => {
    // Given an author under a plugin that initially allows reading nickNamesUpper
    await insertAuthor({ first_name: "a1", nick_names: ["n1"] });
    let allowNickNamesUpper = true;
    class StrictReactiveFieldPlugin extends VisibilityPlugin {
      beforeGetField(_entity: Entity, field: string): void {
        if (field === "nickNamesUpper" && !allowNickNamesUpper) {
          throw new Error("Cannot read nickNamesUpper");
        }
      }
    }
    const em = newEntityManager();
    const plugin = new StrictReactiveFieldPlugin();
    em.addPlugin(plugin);
    const author = await em.load(Author, "a:1");
    // And we update nickNames and read nickNamesUpper.get so the field caches its calculated value
    author.nickNames = ["n2"];
    expect(author.nickNamesUpper.get).toEqual(["N2"]);
    // When the plugin revokes nickNamesUpper access and we flush
    allowNickNamesUpper = false;
    plugin.invalidatePermissions();
    // Then flush still checks the plugin hook instead of reusing the cached value
    await expect(em.flush()).rejects.toThrow("Cannot read nickNamesUpper");
  });

  it("recalculates a loaded reactive field during flush while blocking reads of its source", async () => {
    // Given an author under a plugin that denies untrusted reads of nickNames
    await insertAuthor({ first_name: "a1", nick_names: ["n1"] });
    const em = newEntityManager();
    em.addPlugin(new FieldVisibilityPlugin("nickNames"));
    const author = await em.load(Author, "a:1");
    // When trusted code updates nickNames and we flush
    runInTrustedContext(() => {
      author.nickNames = ["n2"];
    });
    await em.flush();
    // Then flush recalculates nickNamesUpper in trusted context and the plugin denies untrusted reads of nickNames
    expect(author.nickNamesUpper.get).toEqual(["N2"]);
    expect(() => author.nickNames).toThrow("Cannot read nickNames");
  });

  it("applies a plugin's field permissions only in that plugin's EntityManager", async () => {
    // Given a caller without plugins has already calculated a1's nickNamesUpper
    await insertAuthor({ first_name: "a1", nick_names: ["n1"] });
    const openEm = newEntityManager();
    const openAuthor = await openEm.load(Author, "a:1");
    openAuthor.nickNames = ["n2"];
    expect(openAuthor.nickNamesUpper.get).toEqual(["N2"]);
    // And a second EntityManager has a plugin that denies untrusted reads of nickNames
    const guardedEm = newEntityManager();
    guardedEm.addPlugin(new FieldVisibilityPlugin("nickNames"));
    const guardedAuthor = await guardedEm.load(Author, "a:1");
    // And trusted code changes the guarded author's nickNames
    runInTrustedContext(() => {
      guardedAuthor.nickNames = ["n3"];
    });
    // When the guarded caller reads nickNamesUpper
    const guardedNames = guardedAuthor.nickNamesUpper.get;
    // Then the calculation can read nickNames, but the guarded caller can't
    expect(guardedNames).toEqual(["N3"]);
    expect(() => guardedAuthor.nickNames).toThrow("Cannot read nickNames");
    // When another caller without plugins changes the same author's nickNames
    const laterAuthor = await newEntityManager().load(Author, "a:1");
    laterAuthor.nickNames = ["n4"];
    // Then that caller can read both nickNamesUpper and nickNames
    expect(laterAuthor.nickNamesUpper.get).toEqual(["N4"]);
    expect(laterAuthor.nickNames).toEqual(["n4"]);
  });

  it("rejects reads of a reactive reference's hidden target only in the EntityManager with the plugin", async () => {
    // Given a1's stored favorite book is loaded in an EntityManager without plugins
    await insertAuthor({ first_name: "a1" });
    await insertBook({ title: "b1", author_id: 1 });
    await update("authors", { id: 1, favorite_book_id: 1 });
    const openEm = newEntityManager();
    const openAuthor = await openEm.load(Author, "a:1", "favoriteBook");
    // And a second EntityManager loads the same author and book before a plugin hides the book
    const guardedEm = newEntityManager();
    const plugin = new VisibilityPlugin();
    guardedEm.addPlugin(plugin);
    const guardedAuthor = await guardedEm.load(Author, "a:1", "favoriteBook");
    plugin.hiddenId = "b:1";
    plugin.invalidatePermissions();
    // When the caller without plugins reads the favorite book
    const openBook = openAuthor.favoriteBook.get;
    // Then that caller gets the book, but the guarded caller's read fails
    expect(openBook).toMatchEntity({ title: "b1" });
    expect(() => guardedAuthor.favoriteBook.get).toThrow("No read permission for Author.favoriteBook target");
  });

  it("preserves trusted state across nested trusted and untrusted scopes", () => {
    // Given an untrusted caller
    expect(isInTrustedContext()).toBe(false);
    // When we nest untrusted, trusted, and inner untrusted scopes
    const observed: boolean[] = [];
    runInUntrustedContext(() => {
      observed.push(isInTrustedContext());
      runInTrustedContext(() => {
        observed.push(isInTrustedContext());
        runInTrustedContext(() => {
          observed.push(isInTrustedContext());
        });
        runInUntrustedContext(() => {
          observed.push(isInTrustedContext());
          runInUntrustedContext(() => {
            observed.push(isInTrustedContext());
          });
        });
        observed.push(isInTrustedContext());
      });
      observed.push(isInTrustedContext());
    });
    // Then each scope observes its own trusted state and restores the outer scope on exit
    expect(observed).toEqual([false, true, true, false, false, true, false]);
    expect(isInTrustedContext()).toBe(false);
  });
});

/** Models a plugin-maintained synchronous decision and later policy changes. */
class VisibilityPlugin extends Plugin {
  constructor(public hiddenId?: string) {
    super();
  }

  /** Reads only precomputed policy state, never issuing queries from a visibility check. */
  canViewEntity(entity: Entity): boolean {
    return entity.idMaybe !== this.hiddenId;
  }
}

/** Hides books by their title, so a field edit can change what the caller sees. */
class SecretTitlePlugin extends Plugin {
  beforeSetField(entity: Entity, field: string): void {
    if (entity instanceof Book && field === "title") this.invalidatePermissions();
  }

  canViewEntity(entity: Entity): boolean {
    return !(entity instanceof Book) || entity.title !== "secret";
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
