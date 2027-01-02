import fs from "node:fs";
import { performance } from "node:perf_hooks";
import v8 from "node:v8";

import { type LoadHint, setDefaultEntityLimit } from "joist-orm";
import { Author, Book, type EntityManager, Tag, newAuthor, newBook, newTag } from "src/entities";
import { newEntityManager, numberOfQueries, resetQueryCount, setApiCallMock, testDriver } from "src/testEm";

/**
 * This script checks that Joist stays within its CI budgets for allocations, retained heap, and SQL queries.
 *
 * Wall-clock timings swing 15-30% on noisy CI runners. Instead, this script measures V8 heap allocations,
 * retained heap after GC, and SQL queries, which stay repeatable across runs. It prints wall-clock `ms` for
 * reference, but never fails a run on timing.
 *
 * Run it locally with `yarn --cwd packages/tests/integration perf-check`. Pass `AUTHORS=5000` to run an
 * ad-hoc 65k-entity benchmark. When you set `AUTHORS`, the script skips the budget checks because `budgets`
 * only apply to the default fixture.
 */

type Budget = {
  readonly queries: number;
  readonly maxAllocMb: number;
  /**
   * Maximum retained heap in MB for the returned `EntityManager`.
   * Omit when a workload reuses an already-loaded `EntityManager` or discards multiple `EntityManager`s per pass,
   * because the retained-heap delta only measures the one returned instance.
   */
  readonly maxRetainedMb?: number;
  /** Set only on workloads that assert a cap on instantiated `__relations` bags. */
  readonly maxRelationBags?: number;
};

type Sample = {
  readonly queries: number;
  readonly allocMb: number;
  readonly retainedMb?: number;
  readonly relationBags?: number;
  readonly ms: number;
};

type Workload = {
  readonly name: string;
  readonly budget: Budget;
  readonly run: (budget: Budget) => Promise<Sample>;
};

type WorkloadResult = Sample & {
  readonly name: string;
  readonly budget: Budget;
  readonly queryCounts: readonly number[];
};

const defaultAuthors = 1000;
const numAuthors = Number(process.env.AUTHORS ?? defaultAuthors);
const enforceBudgets = process.env.AUTHORS === undefined;
const numPublishers = Math.max(20, Math.round(numAuthors / 50));
const numCritics = Math.max(20, Math.round(numAuthors / 50));
const booksPerAuthor = 4;
const reviewsPerBook = 2;
// `find-small-queries` runs one query per author up to 100; clamp to `numAuthors` for small ad-hoc `AUTHORS=...` runs.
const smallQueryCount = Math.min(100, numAuthors);
const warmupRuns = 2;
const measuredRuns = Number(process.env.RUNS ?? 5);

// `deepHint` populates a three-level graph (`Author -> books -> reviews -> [book, critic, comment]`) plus
// sibling relations on `Author` and `Book`.
const deepHint = {
  publisher: {},
  books: {
    author: {},
    comments: {},
    tags: {},
    advances: {},
    reviews: ["book", "critic", "comment"],
  },
} as const;

// `preloadHint` loads everything in `deepHint` except `reviews.comment`. `measurePopulateAfterPreload` preloads
// this hint first, so the follow-up `em.populate` walks the full graph and runs 1 SQL query for `comment`.
const preloadHint = {
  publisher: {},
  books: {
    author: {},
    comments: {},
    tags: {},
    advances: {},
    reviews: ["book", "critic"],
  },
} as const;

// These budgets target Node 26 on the default read fixture (1,000 authors, 13,040 entities), the
// 200-author write fixture, and the 5,000-author `transientFields` workload. We add headroom to
// `maxAllocMb` and `maxRetainedMb` because V8 allocates new space in ~2-3 MB chunks. The check still
// requires exact `queries` counts across every measured pass and zero `__relations` bags on
// `populate-full` and `populate-batched`.
const readWorkloads: readonly Workload[] = [
  {
    name: "populate-full",
    budget: { queries: 9, maxAllocMb: 17.0, maxRetainedMb: 4.8, maxRelationBags: 0 },
    run: (budget) => measurePopulateFull(false, budget),
  },
  {
    name: "populate-batched",
    budget: { queries: 9, maxAllocMb: 18.0, maxRetainedMb: 4.8, maxRelationBags: 0 },
    run: (budget) => measurePopulateFull(true, budget),
  },
  {
    name: "populate-already-loaded",
    budget: { queries: 0, maxAllocMb: 1.0 },
    run: (budget) => measurePopulateAfterPreload(deepHint, budget),
  },
  {
    name: "populate-traversal-1-leaf",
    budget: { queries: 1, maxAllocMb: 2.3 },
    run: (budget) => measurePopulateAfterPreload(preloadHint, budget),
  },
  {
    name: "find-and-read-fields",
    budget: { queries: 2, maxAllocMb: 9.0, maxRetainedMb: 3.8 },
    run: (budget) => measureFindAndReadFields(budget),
  },
  {
    name: "find-small-queries",
    budget: { queries: smallQueryCount, maxAllocMb: 7.5 },
    run: (budget) => measureFindSmallQueries(budget),
  },
];

const writeWorkloads: readonly Workload[] = [
  {
    name: "flush-create-and-update",
    budget: { queries: 18, maxAllocMb: 90.0, maxRetainedMb: 0.8 },
    run: (budget) => measureFlushCreateAndUpdate(budget),
  },
  {
    name: "create-transient-fields",
    budget: { queries: 0, maxAllocMb: 20.5, maxRetainedMb: 9.5 },
    run: (budget) => measureCreateTransientFields(budget),
  },
];

// Workloads add `em.entities.length` and field checksums here so V8 keeps entities alive during retained
// heap checks and does not optimize away field reads.
let blackhole = 0;

/** Resets the test database and seeds the read fixture for the read workloads. */
async function seedReadFixture(): Promise<void> {
  await testDriver.beforeEach();
  const knex = testDriver.knex;
  // Insert rows with raw SQL instead of Joist factories so we seed the fixture in ~100ms.
  await knex.raw(`
    INSERT INTO publishers (name, base_sync_default, base_async_default, rating)
    SELECT 'p' || g, 'sync', 'async', 5 FROM generate_series(1, ${numPublishers}) g;
    INSERT INTO large_publishers (id, country)
    SELECT g, 'US' FROM generate_series(1, ${numPublishers}) g;
    INSERT INTO critics (name)
    SELECT 'c' || g FROM generate_series(1, ${numCritics}) g;
    INSERT INTO authors (
      first_name, last_name, age, is_funny, nick_names, favorite_colors, favorite_shape,
      publisher_id, initials, number_of_books, tags_of_all_books, search
    )
    SELECT
      'a' || g, 'last' || g, 20 + (g % 50), (g % 2) = 0, ARRAY['n' || g, 'nick' || g], ARRAY[1, 2],
      CASE g % 3 WHEN 0 THEN 'circle'::favorite_shape WHEN 1 THEN 'square'::favorite_shape ELSE 'triangle'::favorite_shape END,
      ((g - 1) % ${numPublishers}) + 1, 'a', ${booksPerAuthor}, '', ''
    FROM generate_series(1, ${numAuthors}) g;
    INSERT INTO books (title, author_id, "order", notes)
    SELECT 'b' || ((a - 1) * ${booksPerAuthor} + b), a, b, ''
    FROM generate_series(1, ${numAuthors}) a, generate_series(1, ${booksPerAuthor}) b;
    INSERT INTO book_reviews (book_id, critic_id, rating, is_public, is_test, is_test_chain)
    SELECT bk, ((bk + r - 2) % ${numCritics}) + 1, r, true, false, false
    FROM generate_series(1, ${numAuthors * booksPerAuthor}) bk, generate_series(1, ${reviewsPerBook}) r;
  `);
}

/** Forces a full GC pass before reading V8 heap statistics. */
function gc(): void {
  const fn = (global as { gc?: () => void }).gc;
  if (typeof fn !== "function") {
    throw new Error("perf-regression.ts requires Node to run with --expose-gc");
  }
  fn();
}

/** Loads all fixture authors into a fresh `EntityManager`, failing loudly if the read fixture is missing. */
async function loadFixtureAuthors(): Promise<{ em: EntityManager; authors: Author[] }> {
  const em = newEntityManager();
  const authors = await em.find(Author, {});
  if (authors.length !== numAuthors) {
    throw new Error(`Expected ${numAuthors} fixture authors, found ${authors.length}`);
  }
  return { em, authors };
}

/** Measures allocations, SQL queries, and optional retained heap and `__relations` bag counts for one pass. */
async function measureSample(budget: Budget, fn: () => Promise<EntityManager>): Promise<Sample> {
  gc();
  resetQueryCount();
  const before = v8.getHeapStatistics();
  const t0 = performance.now();
  const em = await fn();
  const ms = performance.now() - t0;
  const queries = numberOfQueries;
  const after = v8.getHeapStatistics();
  const allocMb = (after.total_allocated_bytes - before.total_allocated_bytes) / 1024 / 1024;
  if (!Number.isFinite(allocMb)) {
    throw new Error("v8.getHeapStatistics().total_allocated_bytes is unavailable on this runtime");
  }

  let retainedMb: number | undefined;
  if (budget.maxRetainedMb !== undefined) {
    gc();
    // Clamp at zero in case this GC pass frees slightly more unrelated heap than the baseline GC pass.
    retainedMb = Math.max(0, (v8.getHeapStatistics().used_heap_size - before.used_heap_size) / 1024 / 1024);
    blackhole += em.entities.length;
  }

  let relationBags: number | undefined;
  if (budget.maxRelationBags !== undefined) {
    // Count every entity in `em` that created a `__relations` bag; `em.populate` stores loaded relations in
    // `#loadedRelations` instead (see `populateBatchLoader.ts`). Read `em.entities` after measuring heap so
    // its shallow copy never perturbs `allocMb` or `retainedMb`.
    relationBags = 0;
    const entities = em.entities;
    for (let i = 0; i < entities.length; i++) {
      if ((entities[i] as unknown as { __relations?: unknown }).__relations !== undefined) relationBags++;
    }
  }

  return { queries, allocMb, retainedMb, relationBags, ms };
}

/** Measures `em.populate` on `deepHint` as one array call, or as one call per author when `batched` is true. */
async function measurePopulateFull(batched: boolean, budget: Budget): Promise<Sample> {
  const { em, authors } = await loadFixtureAuthors();
  return measureSample(budget, async () => {
    if (batched) {
      await Promise.all(authors.map((a) => em.populate(a, deepHint)));
    } else {
      await em.populate(authors, deepHint);
    }
    return em;
  });
}

/** Measures `em.populate` on `deepHint` after `em` has loaded `preload` (either `deepHint` or `preloadHint`). */
async function measurePopulateAfterPreload(preload: LoadHint<Author>, budget: Budget): Promise<Sample> {
  const { em, authors } = await loadFixtureAuthors();
  await em.populate(authors, preload);
  return measureSample(budget, async () => {
    await em.populate(authors, deepHint);
    return em;
  });
}

/**
 * Finds all fixture authors and books, then reads their scalar, enum, array, and timestamp fields twice.
 * This workload catches regressions in wire decoding, hydration, and cold field reads.
 */
async function measureFindAndReadFields(budget: Budget): Promise<Sample> {
  return measureSample(budget, async () => {
    const em = newEntityManager();
    const [authors, books] = await Promise.all([em.find(Author, {}), em.find(Book, {})]);
    let checksum = 0;
    // Run two passes so the first decodes cold fields from the wire and the second reads cached values.
    // The `Author` fields below span both `__readFields` and `__readFields1` (e.g. `firstName` and `updatedAt`).
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < authors.length; i++) {
        const a = authors[i];
        checksum +=
          a.firstName.length +
          (a.lastName?.length ?? 0) +
          (a.age ?? 0) +
          (a.isFunny ? 1 : 0) +
          a.initials.length +
          a.createdAt.getTime() +
          a.updatedAt.getTime() +
          (a.nickNames?.length ?? 0) +
          a.favoriteColors.length +
          (a.favoriteShape?.length ?? 0);
      }
      for (let i = 0; i < books.length; i++) {
        const b = books[i];
        checksum += b.title.length + b.order + b.notes.length + b.createdAt.getTime() + b.updatedAt.getTime();
      }
    }
    blackhole += checksum;
    return em;
  });
}

/**
 * Runs repeated small `em.find` queries in fresh `EntityManager`s. This workload catches regressions
 * when skipping `Describe` on prepared statements, caching `RowDescription` layouts, encoding messages
 * in `pg-protocol`, and allocating small `WireRowData` rows.
 */
async function measureFindSmallQueries(budget: Budget): Promise<Sample> {
  const authorIds = Array.from({ length: smallQueryCount }, (_, i) => `a:${i + 1}` as const);
  return measureSample(budget, async () => {
    let lastEm!: EntityManager;
    let checksum = 0;
    for (let i = 0; i < authorIds.length; i++) {
      lastEm = newEntityManager();
      const books = await lastEm.find(Book, { author: authorIds[i] });
      for (let j = 0; j < books.length; j++) checksum += books[j].title.length;
    }
    blackhole += checksum;
    return lastEm;
  });
}

/**
 * Measures creating 5,000 `Author`s and reading `transientFields` to catch regressions in the compiled
 * `transientFields` cloner and entity construction.
 */
async function measureCreateTransientFields(budget: Budget): Promise<Sample> {
  return measureSample(budget, async () => {
    const em = newEntityManager();
    let checksum = 0;
    for (let i = 0; i < 5000; i++) {
      const a = em.create(Author, { firstName: "a" });
      if (!a.transientFields.beforeFlushRan) checksum += a.transientFields.reactions.direct + 1;
    }
    blackhole += checksum;
    return em;
  });
}

/**
 * Resets the database and measures creating, flushing, updating, and re-flushing entities with reactive
 * fields and m2m join rows.
 */
async function measureFlushCreateAndUpdate(budget: Budget): Promise<Sample> {
  await testDriver.beforeEach();
  const em = newEntityManager();
  return measureSample(budget, async () => {
    const tags: Tag[] = [];
    for (let i = 0; i < 20; i++) tags.push(newTag(em, { name: `t${i}` }));
    const books: Book[] = [];
    for (let i = 0; i < 200; i++) {
      const author = newAuthor(em, { firstName: `a${i}` });
      for (let j = 0; j < 3; j++) {
        const book = newBook(em, { title: `b${i}-${j}`, author });
        book.tags.add(tags[(i + j) % tags.length]);
        book.tags.add(tags[(i + j + 1) % tags.length]);
        books.push(book);
      }
    }
    await em.flush();

    for (let i = 0; i < 200; i++) {
      const book = books[i];
      book.title = `updated-${i}`;
      if (i < 100) {
        book.tags.set([tags[(i + 5) % tags.length], tags[(i + 6) % tags.length]]);
      }
    }
    await em.flush();
    return em;
  });
}

/**
 * Warms up `workload` for `warmupRuns` passes, then aggregates `measuredRuns` passes: minimum `allocMb`
 * (to filter concurrent V8 JIT allocations), median `retainedMb` and `ms`, and worst-case exact invariants
 * (`queryCounts`, `relationBags`).
 */
async function runWorkload(workload: Workload): Promise<WorkloadResult> {
  for (let i = 0; i < warmupRuns; i++) await workload.run(workload.budget);
  const samples: Sample[] = [];
  for (let i = 0; i < measuredRuns; i++) samples.push(await workload.run(workload.budget));

  const queryCounts = samples.map((s) => s.queries);
  const retainedValues = samples.flatMap((s) => (s.retainedMb !== undefined ? [s.retainedMb] : []));
  const relationBagValues = samples.flatMap((s) => (s.relationBags !== undefined ? [s.relationBags] : []));

  // Use `Math.min` for `allocMb` because concurrent V8 TurboFan compilation can add transient allocations
  // to individual passes, whereas a real allocation regression raises every pass's floor.
  return {
    name: workload.name,
    budget: workload.budget,
    queries: queryCounts[0],
    queryCounts,
    allocMb: round1(Math.min(...samples.map((s) => s.allocMb))),
    retainedMb: retainedValues.length > 0 ? round1(median(retainedValues)) : undefined,
    relationBags: relationBagValues.length > 0 ? Math.max(...relationBagValues) : undefined,
    ms: round1(median(samples.map((s) => s.ms))),
  };
}

/** Returns the middle element of `values` after sorting (the upper-middle element for even lengths). */
function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/** Rounds `n` to one decimal place so budget checks and table output use the same precision. */
function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** Formats all workload results as a markdown table under 120 characters wide. */
function formatTable(results: readonly WorkloadResult[]): string {
  const lines = [
    "| Workload | Queries | Alloc MB (Budget) | Retained MB (Budget) | Wall ms |",
    "|---|---:|---:|---:|---:|",
  ];
  for (const r of results) {
    const q = enforceBudgets ? `${r.queries} (=${r.budget.queries})` : `${r.queries}`;
    const alloc = enforceBudgets
      ? `${r.allocMb.toFixed(1)} (<=${r.budget.maxAllocMb.toFixed(1)})`
      : r.allocMb.toFixed(1);
    const ret =
      r.retainedMb === undefined
        ? "-"
        : enforceBudgets && r.budget.maxRetainedMb !== undefined
          ? `${r.retainedMb.toFixed(1)} (<=${r.budget.maxRetainedMb.toFixed(1)})`
          : r.retainedMb.toFixed(1);
    lines.push(`| ${r.name} | ${q} | ${alloc} | ${ret} | ${r.ms.toFixed(1)} |`);
  }
  return lines.join("\n");
}

/** Collects every budget failure across `results`. */
function checkBudgets(results: readonly WorkloadResult[]): string[] {
  const failures: string[] = [];
  for (const r of results) {
    const { budget } = r;
    if (r.queryCounts.some((q) => q !== budget.queries)) {
      failures.push(`${r.name}: queries [${r.queryCounts.join(", ")}] !== expected ${budget.queries}`);
    }
    if (r.allocMb > budget.maxAllocMb) {
      failures.push(`${r.name}: alloc ${r.allocMb} MB > budget ${budget.maxAllocMb} MB`);
    }
    if (budget.maxRetainedMb !== undefined) {
      if (r.retainedMb === undefined) {
        failures.push(`${r.name}: retained budget ${budget.maxRetainedMb} MB set but not measured`);
      } else if (r.retainedMb > budget.maxRetainedMb) {
        failures.push(`${r.name}: retained ${r.retainedMb} MB > budget ${budget.maxRetainedMb} MB`);
      }
    }
    if (budget.maxRelationBags !== undefined) {
      if (r.relationBags === undefined) {
        failures.push(`${r.name}: __relations bag budget ${budget.maxRelationBags} set but not measured`);
      } else if (r.relationBags > budget.maxRelationBags) {
        failures.push(`${r.name}: instantiated __relations bags ${r.relationBags} > budget ${budget.maxRelationBags}`);
      }
    }
  }
  return failures;
}

async function main(): Promise<void> {
  if (!Number.isInteger(numAuthors) || numAuthors < 1) {
    throw new Error(`AUTHORS must be a positive integer, got ${process.env.AUTHORS}`);
  }
  if (!Number.isInteger(measuredRuns) || measuredRuns < 1) {
    throw new Error(`RUNS must be a positive integer, got ${process.env.RUNS}`);
  }

  const totalEntities = numPublishers + numCritics + numAuthors + numAuthors * booksPerAuthor * (1 + reviewsPerBook);
  // Scale the entity limit with `totalEntities` so large ad-hoc runs (e.g. `AUTHORS=5000`, 65k entities) do not
  // exceed Joist's 50k default.
  setDefaultEntityLimit(totalEntities + 5000);
  // Stub `ctx.makeApiCall` because `Author`'s `beforeFlush` hook calls it and Jest's setup does not run here.
  setApiCallMock(() => Promise.resolve());

  try {
    await seedReadFixture();
    const results: WorkloadResult[] = [];
    for (const workload of readWorkloads) results.push(await runWorkload(workload));
    // Run write workloads after read workloads because `flush-create-and-update` resets the database and
    // wipes the read fixture.
    for (const workload of writeWorkloads) results.push(await runWorkload(workload));

    const table = formatTable(results);
    console.log(`\nJoist Perf Check (${totalEntities.toLocaleString()} read entities, Node ${process.version}):\n`);
    console.log(table);

    if (process.env.GITHUB_STEP_SUMMARY) {
      fs.appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `\n### Joist Perf Check (${totalEntities.toLocaleString()} read entities, Node ${process.version})\n\n${table}\n`,
      );
    }

    if (enforceBudgets) {
      const failures = checkBudgets(results);
      if (failures.length > 0) {
        console.error("\nPerformance budget failures:");
        for (const msg of failures) console.error(`  - ${msg}`);
        process.exitCode = 1;
      }
    }
  } finally {
    // Clean the shared test database so later test runs start from an empty state.
    await testDriver.beforeEach();
    await testDriver.destroy();
  }

  // Read `blackhole` so V8 cannot eliminate the `blackhole += ...` writes as dead code.
  if (blackhole === Number.MIN_SAFE_INTEGER) console.log(blackhole);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
