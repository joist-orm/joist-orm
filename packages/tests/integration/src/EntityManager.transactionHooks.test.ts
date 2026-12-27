import { Plugin, sql, table } from "joist-orm";
import { Author, EntityManager, Tag, newAuthor } from "src/entities";
import { insertAuthor, insertTag, select } from "src/entities/inserts";
import { knex, newEntityManager, queries, testDriver } from "src/testEm";

describe("EntityManager.transactionHooks", () => {
  it("skips transactions and ordinary hooks on a write-less flush", async () => {
    // Given an EntityManager with ordinary transaction hooks and no entity changes
    const em = newEntityManager();
    const lifecycle: string[] = [];
    em.beforeBegin(() => lifecycle.push("beforeBegin"));
    em.afterBeginAsync(() => lifecycle.push("afterBeginAsync"));
    em.beforeCommit(() => lifecycle.push("beforeCommit"));
    em.afterCommit(() => lifecycle.push("afterCommit"));
    // And explicitly unforced hooks of each kind
    for (const hook of ["beforeBegin", "afterBeginAsync", "beforeCommit", "afterCommit"] as const) {
      em[hook](() => lifecycle.push(`explicitly unforced ${hook}`), { forceTransaction: false });
    }

    // When flushing without entity writes
    await em.flush();

    // Then neither a transaction nor its hooks ran
    expect(queries).toEqual([]);
    expect(lifecycle).toEqual([]);
  });

  it("commits SQL from a forced hook on a write-less flush", async () => {
    // Given no entity changes and a forced hook that inserts a tag through SQL
    const em = newEntityManager();
    const lifecycle: string[] = [];
    const hookTransactions: unknown[] = [];
    em.beforeBegin(() => lifecycle.push("beforeBegin"));
    em.afterBeginAsync(() => lifecycle.push("afterBeginAsync"));
    em.beforeCommit(
      async (hookEm, txn) => {
        lifecycle.push("beforeCommit");
        hookTransactions.push(txn);
        await hookEm.execute({ insert: table(Tag), values: [{ name: "queued job" }] });
      },
      { forceTransaction: true },
    );
    // And an ordinary hook is registered after the forced hook
    em.beforeCommit(() => lifecycle.push("ordinary beforeCommit"), { forceTransaction: false });
    em.afterCommit(() => lifecycle.push("afterCommit"));

    // When flushing without entity writes
    const flushed = await em.flush();

    // Then the full transaction lifecycle committed the hook's SQL without flushing any entities
    expect(lifecycle).toEqual([
      "beforeBegin",
      "afterBeginAsync",
      "beforeCommit",
      "ordinary beforeCommit",
      "afterCommit",
    ]);
    expect(hookTransactions[0]).toBeDefined();
    expect(flushed).toEqual([]);
    expect(await select("tags")).toMatchObject([{ name: "queued job" }]);
    expect(em.txn).toBeUndefined();
  });

  it("rolls back SQL and propagates a forced hook's error", async () => {
    // Given a forced hook that writes SQL and then fails
    const em = newEntityManager();
    const failure = new Error("job enqueue failed");
    const committed: boolean[] = [];
    em.beforeCommit(
      async (hookEm) => {
        await hookEm.execute({ insert: table(Tag), values: [{ name: "rolled back job" }] });
        throw failure;
      },
      { forceTransaction: true },
    );
    // And a hook that must not run after the failed commit
    em.afterCommit(() => committed.push(true));

    // When flushing without entity writes
    // Then the original failure propagates and the SQL was rolled back
    await expect(em.flush()).rejects.toBe(failure);
    expect(await select("tags")).toEqual([]);
    expect(committed).toEqual([]);
    expect(em.txn).toBeUndefined();
  });

  it("validates entity writes before opening the forced transaction", async () => {
    // Given an author whose normal hooks and rules must run before the transaction
    const em = newEntityManager();
    const author = newAuthor(em);
    const validationInTransaction: boolean[] = [];
    class ObserveValidation extends Plugin {
      /** Records whether regular validation finished before the transaction opened. */
      afterValidate(): void {
        validationInTransaction.push(em.txn !== undefined);
      }
    }
    em.addPlugin(new ObserveValidation());
    // And both forced and ordinary commit hooks
    const lifecycle: string[] = [];
    em.beforeBegin(() => lifecycle.push("beforeBegin"));
    em.beforeCommit(
      async (hookEm) => {
        lifecycle.push("forced beforeCommit");
        await hookEm.execute({ insert: table(Tag), values: [{ name: "author job" }] });
      },
      { forceTransaction: true },
    );
    em.beforeCommit(() => lifecycle.push("ordinary beforeCommit"));
    em.afterCommit(() => lifecycle.push("afterCommit"));

    // When flushing the new author
    await em.flush();

    // Then validation stayed outside the transaction and both kinds of commit hooks ran normally
    // Reactive-query fields can trigger another validation pass after writing, inside the transaction.
    expect(validationInTransaction[0]).toBe(false);
    expect(author.transientFields.afterValidationRan).toBe(true);
    expect(author.transientFields.beforeCommitRan).toBe(true);
    expect(lifecycle).toEqual(["beforeBegin", "forced beforeCommit", "ordinary beforeCommit", "afterCommit"]);
    expect(await select("authors")).toMatchObject([{ first_name: author.firstName }]);
    expect(await select("tags")).toMatchObject([{ name: "author job" }]);
  });

  it("reuses an existing transaction and runs commit hooks only once", async () => {
    // Given a forced hook inside an explicitly managed transaction
    const em = newEntityManager();
    const hookTransactions: unknown[] = [];
    let existingTransaction: unknown;
    em.beforeCommit(
      async (hookEm, txn) => {
        hookTransactions.push(txn);
        await hookEm.execute({ insert: table(Tag), values: [{ name: "existing transaction job" }] });
      },
      { forceTransaction: true },
    );

    // When flushing multiple times in that transaction without entity writes
    await em.transaction(async (txn) => {
      existingTransaction = txn;
      await em.flush();
      await em.flush();
    });

    // Then the hook ran once on the existing transaction and its SQL committed
    expect(hookTransactions).toEqual([existingTransaction]);
    expect(await select("tags")).toMatchObject([{ name: "existing transaction job" }]);
    expect(queries.filter((query) => query === "BEGIN;")).toEqual(["BEGIN;"]);
  });

  it("preserves forced hooks when cloning an EntityManager", async () => {
    // Given an EntityManager with a forced hook that uses its callback's EntityManager
    const em = newEntityManager();
    const hookManagers: unknown[] = [];
    em.beforeCommit(
      async (hookEm) => {
        hookManagers.push(hookEm);
        await hookEm.execute({ insert: table(Tag), values: [{ name: "cloned job" }] });
      },
      { forceTransaction: true },
    );
    // And an EntityManager cloned through the constructor
    const clone = new EntityManager(em.ctx, { em });

    // When flushing the clone without entity writes
    await clone.flush();

    // Then the clone ran the copied hook and committed its SQL
    expect(hookManagers).toEqual([clone]);
    expect(await select("tags")).toMatchObject([{ name: "cloned job" }]);
  });

  it("preserves forced registrations across forked write-less flushes", async () => {
    // Given a fork of an EntityManager with a forced hook
    const em = newEntityManager();
    em.beforeCommit(
      async (hookEm) => {
        await hookEm.execute({ insert: table(Tag), values: [{ name: "forked job" }] });
      },
      { forceTransaction: true },
    );
    // And a fork that inherits the forced registration
    const fork = em.fork();

    // When the fork flushes twice without entity writes
    await fork.flush();
    await fork.flush();

    // Then the copied registration remains forced on both flushes
    expect(await select("tags")).toMatchObject([{ name: "forked job" }, { name: "forked job" }]);
  });

  it("does not force the original EntityManager when a fork opts in", async () => {
    // Given an EntityManager with an ordinary hook
    const em = newEntityManager();
    const hookManagers: unknown[] = [];
    em.beforeCommit((hookEm) => hookManagers.push(hookEm));
    // And a fork with its own forced hook
    const fork = em.fork();
    fork.beforeCommit(() => {}, { forceTransaction: true });

    // When flushing both managers without entity writes
    await fork.flush();
    await em.flush();

    // Then only the fork ran the ordinary hook
    expect(hookManagers).toEqual([fork]);
  });

  it.each(["beforeBegin", "afterBeginAsync", "beforeCommit", "afterCommit"] as const)(
    "preserves the full write-less transaction lifecycle when %s forces a transaction on a fork",
    async (hook) => {
      // Given an EntityManager whose selected hook requires a transaction
      const em = newEntityManager();
      const lifecycle: string[] = [];
      em[hook](() => {}, { forceTransaction: true });
      // And ordinary hooks that observe the full transaction lifecycle
      em.beforeBegin(() => lifecycle.push("beforeBegin"));
      em.afterBeginAsync(() => lifecycle.push("afterBeginAsync"));
      em.beforeCommit(() => lifecycle.push("beforeCommit"));
      em.afterCommit(() => lifecycle.push("afterCommit"));
      // And a fork that inherits the selected hook's opt-in
      const fork = em.fork();

      // When flushing the fork without entity writes
      await fork.flush();

      // Then the full transaction lifecycle ran once
      expect(lifecycle).toEqual(["beforeBegin", "afterBeginAsync", "beforeCommit", "afterCommit"]);
      expect(queries).toEqual(["BEGIN;", "COMMIT;"]);
    },
  );

  it("runs afterBeginSql before the flush's writes", async () => {
    // Given an author whose SSN is unique
    await insertAuthor({ first_name: "a1", ssn: "123" });
    // And a new author with the same SSN, so we have to delete the first author before we insert this one
    const em = newEntityManager();
    newAuthor(em, { firstName: "a2", ssn: "123" });
    // And SQL that deletes the first author when the transaction begins
    const ssn = "123";
    em.afterBeginSql(() => [sql`delete from authors where ssn = ${ssn}`]);
    // When we flush
    await em.flush();
    // Then only the new author is left
    expect(await select("authors")).toMatchObject([{ first_name: "a2", ssn: "123" }]);
  });

  it("finishes an afterBeginAsync hook before the flush's writes", async () => {
    // Given an author whose SSN is unique
    await insertAuthor({ first_name: "a1", ssn: "123" });
    // And a new author with the same SSN, so we have to delete the first author before we insert this one
    const em = newEntityManager();
    newAuthor(em, { firstName: "a2", ssn: "123" });
    // And a hook that queries for the first author before it deletes them
    em.afterBeginAsync(async (hookEm) => {
      const a = table(Author);
      const [{ id }] = await hookEm.query({ from: a, select: { id: a.id }, where: a.ssn.eq("123") });
      await hookEm.execute({ delete: a, where: a.id.eq(id) });
    });
    // When we flush
    await em.flush();
    // Then only the new author is left
    expect(await select("authors")).toMatchObject([{ first_name: "a2", ssn: "123" }]);
  });

  it("runs afterBeginSql before the em.transaction callback", async () => {
    // Given SQL that inserts a tag when the transaction begins
    const em = newEntityManager();
    em.afterBeginSql(() => [sql`insert into tags (name, created_at, updated_at) values ('t1', now(), now())`]);
    // When we find tags in a transaction
    const tags = await em.transaction(() => em.find(Tag, {}));
    // Then we found the new tag
    expect(tags).toMatchObject([{ name: "t1" }]);
  });

  it("saves nothing and throws the original error when afterBeginSql fails", async () => {
    // Given a new tag
    const em = newEntityManager();
    em.create(Tag, { name: "t1" });
    // And SQL that fails when the transaction begins
    em.afterBeginSql(() => [sql`select 1 / 0`]);
    // When we flush, then we get the SQL's own error
    await expect(em.flush()).rejects.toThrow("division by zero");
    // And the tag isn't saved
    expect(await select("tags")).toEqual([]);
  });

  it("doesn't run afterWrite plugins when afterBeginSql fails on a write-less flush", async () => {
    // Given a plugin that has a side effect after each write
    const em = newEntityManager();
    let afterWrites = 0;
    class CountAfterWrites extends Plugin {
      afterWrite(): void {
        afterWrites++;
      }
    }
    em.addPlugin(new CountAfterWrites());
    // And SQL that fails when the transaction begins, even without entity changes
    em.afterBeginSql(() => [sql`select 1 / 0`], { forceTransaction: true });
    // When we flush
    await expect(em.flush()).rejects.toThrow("division by zero");
    // Then the plugin didn't run
    expect(afterWrites).toBe(0);
  });

  it("runs afterBeginSql statements that depend on earlier ones", async () => {
    // Given SQL that creates a table, and then inserts into it
    const em = newEntityManager();
    em.afterBeginSql(() => [
      sql`create temp table hook_rows (name text) on commit drop`,
      sql`insert into hook_rows values ('t1')`,
      sql`insert into tags (name, created_at, updated_at) select name, now(), now() from hook_rows`,
    ]);
    em.create(Tag, { name: "t2" });
    // When we flush
    await em.flush();
    // Then both the SQL's tag and the new tag are saved
    expect(await select("tags")).toMatchObject([{ name: "t1" }, { name: "t2" }]);
  });

  it("updates a table that is only on the search_path that afterBeginSql sets", async () => {
    // Given a tag that we've renamed
    await insertTag({ name: "t1" });
    const em = newEntityManager();
    const tag = await em.load(Tag, "t:1");
    tag.name = "t1 renamed";
    // And the table is in a tenant's schema, which only our SQL adds to the search_path
    await knex.raw("create schema tenant; alter table tags set schema tenant");
    em.afterBeginSql(() => [sql`select set_config('search_path', 'tenant, public', true)`]);
    // When we flush
    try {
      await em.flush();
    } finally {
      await knex.raw("alter table tenant.tags set schema public; drop schema tenant");
    }
    // Then the tag is renamed
    expect(await select("tags")).toMatchObject([{ name: "t1 renamed" }]);
  });

  it("saves nothing when onQuery throws for an afterBeginSql statement", async () => {
    // Given SQL that inserts a tag, and then runs another statement
    const em = newEntityManager();
    em.afterBeginSql(
      () => [sql`insert into tags (name, created_at, updated_at) values ('t1', now(), now())`, sql`select 'second'`],
      { forceTransaction: true },
    );
    // And `onQuery` throws for the second statement
    const onQuery = jest.spyOn(testDriver.driver as any, "onQuery").mockImplementation((query) => {
      if (query === "select 'second'") throw new Error("onQuery failed");
    });
    // When we flush
    await expect(em.flush()).rejects.toThrow("onQuery failed");
    onQuery.mockRestore();
    // And another flush uses the same connection
    const em2 = newEntityManager();
    em2.create(Tag, { name: "t2" });
    await em2.flush();
    // Then only the second flush's tag is saved
    expect(await select("tags")).toMatchObject([{ name: "t2" }]);
  });

  it("fails the flush when a beforeCommit hook catches a SQL error", async () => {
    // Given a new tag
    const em = newEntityManager();
    em.create(Tag, { name: "t1" });
    // And a hook that catches its own SQL error. Postgres still rolls back the transaction.
    em.beforeCommit((em) => em.driver.executeQuery(em, "select 1 / 0", []).catch(() => {}));
    let afterCommits = 0;
    em.afterCommit(() => afterCommits++);
    // When we flush
    await expect(em.flush()).rejects.toThrow("Postgres rolled back the transaction");
    // Then the tag isn't saved, and the afterCommit hook didn't run
    expect(afterCommits).toBe(0);
    expect(await select("tags")).toEqual([]);
  });

  it("fails a flush that has nothing to write when an afterBeginAsync hook catches a SQL error", async () => {
    // Given an author and a new tag
    await insertAuthor({ first_name: "a1" });
    const em = newEntityManager();
    const author = await em.load(Author, "a:1");
    const tag = em.create(Tag, { name: "t1" });
    // And we've added the tag, and then removed and deleted it, so there's nothing left to save
    author.tags.add(tag);
    author.tags.remove(tag);
    em.delete(tag);
    // And a hook that catches its own SQL error. Postgres still rolls back the transaction.
    em.afterBeginAsync((em) => em.driver.executeQuery(em, "select 1 / 0", []).catch(() => {}));
    let afterCommits = 0;
    em.afterCommit(() => afterCommits++);
    // When we flush
    await expect(em.flush()).rejects.toThrow("Postgres rolled back the transaction");
    // Then the afterCommit hook didn't run
    expect(afterCommits).toBe(0);
  });

  it("throws the original error when the connection closes before the ROLLBACK", async () => {
    // Given a transaction
    const em = newEntityManager();
    const result = em.transaction(async () => {
      // And Postgres closes its connection, so that the ROLLBACK will fail
      await em.driver.executeQuery(em, "select pg_terminate_backend(pg_backend_pid())", []).catch(() => {});
      // When the callback fails
      throw new Error("callback failed");
    });
    // Then we get the callback's error, and not the ROLLBACK's
    await expect(result).rejects.toThrow("callback failed");
    // And the next flush gets a working connection
    em.create(Tag, { name: "t1" });
    await em.flush();
    expect(await select("tags")).toMatchObject([{ name: "t1" }]);
  });

  it("throws the hook error that happened first", async () => {
    // Given a hook that runs SQL after a delay
    const em = newEntityManager();
    em.create(Tag, { name: "t1" });
    em.beforeCommit(async (em) => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      await em.driver.executeQuery(em, "select 1", []);
    });
    // And a later hook whose SQL fails right away, so Postgres rejects the first hook's SQL too
    em.beforeCommit((em) => em.driver.executeQuery(em, "select 1 / 0", []));
    // When we flush, then we get the error that has the actual cause
    await expect(em.flush()).rejects.toThrow("division by zero");
  });

  it("rolls back the SQL from every afterBeginAsync hook when one of them fails", async () => {
    // Given a hook that inserts a tag after a delay
    const em = newEntityManager();
    let finished: Promise<unknown> | undefined;
    async function insertLater(): Promise<void> {
      await new Promise((resolve) => setTimeout(resolve, 50));
      await em.driver.executeQuery(
        em,
        "insert into tags (name, created_at, updated_at) values ('t1', now(), now())",
        [],
      );
    }
    em.afterBeginAsync(() => (finished = insertLater()), { forceTransaction: true });
    // And another hook that fails right away
    em.afterBeginAsync(() => Promise.reject(new Error("hook failed")));
    // When we flush
    await expect(em.flush()).rejects.toThrow("hook failed");
    // And the slow hook has finished, so that we'd see its tag if Postgres saved it
    await finished;
    // Then the slow hook's tag isn't saved
    expect(await select("tags")).toEqual([]);
  });

  it("runs a forced afterBeginSql on a fork's write-less flush", async () => {
    // Given an EntityManager with SQL that needs a transaction even without entity changes
    const em = newEntityManager();
    em.afterBeginSql(() => [sql`insert into tags (name, created_at, updated_at) values ('t1', now(), now())`], {
      forceTransaction: true,
    });
    // When we flush a fork without entity changes
    await em.fork().flush();
    // Then the SQL was committed
    expect(await select("tags")).toMatchObject([{ name: "t1" }]);
  });
});
