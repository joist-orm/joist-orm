import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

import {
  type Loaded,
  Plugin,
  getInstanceData,
  runInTrustedContext,
  setDefaultEntityLimit,
} from "joist-orm";

import { Author, AuthorSchedule, Book, BookAdvance, BookReview, Image } from "./src/entities";
import { newEntityManager, testDriver } from "./src/testEm";

type LoadedBook = Loaded<Book, "author">;
type Pojo = { title: string; author: { firstName: string } };
type Reader = (records: readonly any[], passes: number) => number;

interface Result {
  variant: string;
  size: number;
  order: string;
  /** Nanoseconds per book for the very first pass over fresh entities, after the JIT saw other entities. */
  firstNs: number;
  secondNs: number;
  /** Nanoseconds per book across the warm samples. */
  medianNs: number;
  minNs: number;
  maxNs: number;
  retainedBytes: number;
  /** Heap bytes per book for everything the variant built, including the hydrated entities every variant holds. */
  builtBytes: number;
  checksum: number;
}

/** The warm `book.title + book.author.get.firstName` traversal against real entities. */
const joistReaders: Record<string, Reader> = {
  joist: readJoist,
  "joist-title": readTitle,
  "joist-relation": readRelation,
  "joist-get": readGet,
  "joist-title-get": readTitleGet,
  "joist-data-title": readDataTitle,
};

/**
 * Splits the `book.title + book.author.get.firstName` gap into code cost and memory cost.
 *
 * Each variant runs in its own process, pinned to one CPU, so its loop only sees one object shape:
 *
 * - `joist*` variants read real hydrated entities, whole or one piece at a time.
 * - `pojo` reads `{ title, author: { firstName } }`, i.e. the application-level ideal.
 * - `mirror:<opts>` reads plain objects that copy Joist's object graph and object sizes, with no ORM
 *   code at all. The options change one thing at a time: `checks` adds the same reads and branches
 *   that Joist's getters do, `compact` puts the hot `InstanceData` fields on one cache line,
 *   `ownRel` stores the reference on the entity, `inline` stores primitives on the entity, and
 *   `entityFlags` keeps the deleted bit on the entity.
 *
 * `BENCH_ORDER=random` visits the books in a shuffled order, which defeats the hardware prefetcher.
 * `BENCH_PSTAT` names a `pstat` binary (see `pstat.c`) that counts cycles and cache misses per book.
 *
 * yarn tsdown && cd packages/tests/integration && \
 *   BENCH_VARIANTS=pojo,joist BENCH_SIZES=1000,100000 BENCH_RUNS=7 \
 *   ../../../run.sh node --expose-gc --import tsx -r tsconfig-paths/register benchmark-read-gap.ts
 */
async function main(): Promise<void> {
  if (process.env.BENCH_CHILD) {
    try {
      console.log(`@@RESULT ${JSON.stringify(measure())}`);
    } finally {
      await testDriver.destroy();
    }
    return;
  }

  const variants = (process.env.BENCH_VARIANTS ?? "pojo,joist").split(";").flatMap((v) => (v.includes(":") ? [v] : v.split(",")));
  const sizes = (process.env.BENCH_SIZES ?? "100000").split(",").map(Number);
  const orders = (process.env.BENCH_ORDERS ?? "seq").split(",");
  const runs = Number(process.env.BENCH_RUNS ?? 5);
  const pstat = process.env.BENCH_PSTAT;
  console.log(
    ["variant", "size", "order", "runs", "warm_ns", "warm_lo", "warm_hi", "first_ns", "second_ns", "retained_b", "built_b"]
      .concat(pstat ? ["cycles", "instr", "ipc", "l1_miss", "l2_miss", "l3_miss", "stall_l1", "stall_l2", "stall_l3", "br_miss"] : [])
      .join(","),
  );

  for (const size of sizes) {
    for (const order of orders) {
      // Interleave the variants across runs so that slow drift on the machine hits every variant equally
      const results = new Map<string, Result[]>(variants.map((variant) => [variant, []]));
      for (let run = 0; run < runs; run++) {
        for (const variant of variants) results.get(variant)!.push(runChild(variant, size, order, 0).result);
      }

      for (const variant of variants) {
        const all = results.get(variant)!;
        const warm = all.map((r) => r.medianNs).sort((a, b) => a - b);
        const columns: (string | number)[] = [
          variant.replace(/,/g, "+"),
          size,
          order,
          runs,
          median(warm),
          warm[0],
          warm[warm.length - 1],
          median(all.map((r) => r.firstNs)),
          median(all.map((r) => r.secondNs)),
          median(all.map((r) => r.retainedBytes)),
          median(all.map((r) => r.builtBytes)),
        ];
        if (pstat) columns.push(...countPerBook(variant, size, order));
        if (process.env.BENCH_VERBOSE) console.log(`# ${variant} warm medians: ${warm.map((ns) => ns.toFixed(1)).join(" ")}`);
        console.log(columns.map((value) => (typeof value === "number" ? Number(value.toFixed(2)) : value)).join(","));
      }
    }
  }
  await testDriver.destroy();
}

/**
 * Returns the hardware counters for one warm book read.
 *
 * Counters cover the whole process, so we run it twice with a different number of extra passes
 * and divide the difference. That cancels startup, hydration, and JIT warmup.
 */
function countPerBook(variant: string, size: number, order: string): number[] {
  const extra = Math.ceil(40_000_000 / size);
  const low = runChild(variant, size, order, extra).counters!;
  const high = runChild(variant, size, order, extra * 3).counters!;
  const reads = extra * 2 * size;
  const per = (name: string) => (high[name] - low[name]) / reads;
  return [
    per("cycles"),
    per("instructions"),
    per("instructions") / per("cycles"),
    per("l1_miss"),
    per("l2_miss"),
    per("l3_miss"),
    per("stall_l1"),
    per("stall_l2"),
    per("stall_l3"),
    per("branch_miss"),
  ];
}

/** Launches one variant in a fresh V8, pinned to one CPU, optionally under the `pstat` counter wrapper. */
function runChild(
  variant: string,
  size: number,
  order: string,
  extraPasses: number,
): { result: Result; counters?: Record<string, number> } {
  const cpu = process.env.BENCH_CPU ?? "4";
  const pstat = extraPasses > 0 ? process.env.BENCH_PSTAT : undefined;
  const countersFile = `${process.env.TMPDIR ?? "/tmp"}/pstat-${process.pid}.json`;
  const flags = (process.env.BENCH_NODE_FLAGS ?? "").split(" ").filter(Boolean);
  const node = [process.execPath, "--max-old-space-size=8192", ...flags, ...process.execArgv, process.argv[1]];
  const command = ["taskset", "-c", cpu, ...(pstat ? [pstat, countersFile] : []), ...node];
  const child = spawnSync(command[0], command.slice(1), {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PLUGINS: "",
      DATABASE_URL: process.env.DATABASE_URL ?? "postgres://joist:local@localhost/joist_stock",
      BENCH_CHILD: variant,
      BENCH_SIZE: String(size),
      BENCH_ORDER: order,
      BENCH_EXTRA_PASSES: String(extraPasses),
    },
    encoding: "utf8",
    maxBuffer: 1 << 26,
  });
  if (child.error) throw child.error;
  const line = child.stdout.split("\n").find((l) => l.startsWith("@@RESULT "));
  if (child.status !== 0 || !line) throw new Error(`${variant}: ${child.stderr || child.stdout}`);
  const result = JSON.parse(line.slice(9)) as Result;
  return { result, counters: pstat ? JSON.parse(readFileSync(countersFile, "utf8")) : undefined };
}

/** Measures the first, second, and warm passes of one variant. */
function measure(): Result {
  const variant = process.env.BENCH_CHILD!;
  const size = Number(process.env.BENCH_SIZE);
  const order = process.env.BENCH_ORDER ?? "seq";
  const extraPasses = Number(process.env.BENCH_EXTRA_PASSES ?? 0);
  // Each warm sample reads about four million books, so small sizes still run long enough to time
  const passes = Math.max(1, Math.round(4_000_000 / size));
  const samples = Number(process.env.BENCH_SAMPLES ?? 15);
  setDefaultEntityLimit(Math.max(size, 5_000) * 3);
  const read = pickReader(variant);

  // Collecting here, rather than after the warmup, keeps the warmed-up code from being flushed
  global.gc?.();
  const beforeBuild = process.memoryUsage().heapUsed;

  if (process.env.BENCH_POLLUTE === "1") pollute();

  // Let the JIT see the cold and warm paths on other entities first, like a server that has
  // already handled requests. Otherwise the first pass mostly measures the interpreter.
  if (variant.startsWith("joist")) {
    for (let round = 0; round < 12; round++) {
      const records = makeRecords(variant, 5_000, "seq");
      read(records, 1);
      read(records, 20);
    }
    heldEntities.length = 0;
  }

  const records = makeRecords(variant, size, order);
  global.gc?.();
  const before = process.memoryUsage().heapUsed;
  const builtBytes = (before - beforeBuild) / size;
  let start = performance.now();
  const checksum = read(records, 1);
  const firstNs = ((performance.now() - start) * 1e6) / size;
  start = performance.now();
  assert.equal(read(records, 1), checksum);
  const secondNs = ((performance.now() - start) * 1e6) / size;
  global.gc?.();
  const retainedBytes = (process.memoryUsage().heapUsed - before) / size;

  // Old-space placement only settles after a couple of full collections
  global.gc?.();
  for (let i = 0; i < 4; i++) read(records, passes);
  const wall: number[] = [];
  for (let i = 0; i < samples; i++) {
    start = performance.now();
    const n = read(records, passes);
    wall.push(((performance.now() - start) * 1e6) / (size * passes));
    assert.equal(n, checksum * passes);
  }
  if (extraPasses > 0) assert.equal(read(records, extraPasses), checksum * extraPasses);
  wall.sort((a, b) => a - b);

  return {
    variant,
    size,
    order,
    firstNs,
    secondNs,
    medianNs: median(wall),
    minNs: wall[0],
    maxNs: wall[wall.length - 1],
    retainedBytes,
    builtBytes,
    checksum,
  };
}

/** Returns the loop for `variant`; mirrors get a loop generated for their layout options. */
function pickReader(variant: string): Reader {
  if (variant === "pojo") return readPojo;
  if (variant === "joist-first-name") return readFirstName;
  if (variant === "joist-trusted") return (records, passes) => runInTrustedContext(() => readJoist(records, passes));
  if (variant.startsWith("mirror")) return makeMirrorReader(parseMirrorOptions(variant));
  return joistReaders[variant] ?? assert.fail(`Unknown variant ${variant}`);
}

/** Builds the records that `variant` reads: entities, POJOs, or mirrors, in the requested order. */
function makeRecords(variant: string, size: number, order: string): any[] {
  const em = newEntityManager();
  if (process.env.BENCH_PLUGIN === "1") em.addPlugin(new NoopVisibility());
  const authors = em.hydrate(Author, makeAuthorRows(size));
  const books = em.hydrate(Book, makeBookRows(size)) as LoadedBook[];
  heldEntities.push(authors, books);

  let records: any[] = books;
  if (variant === "joist-first-name") records = authors;
  // The data bag only holds a field after its first read through the getter
  if (variant === "joist-data-title") for (const book of books) void book.title;
  if (variant === "pojo") {
    records = books.map((book): Pojo => ({ title: book.title, author: { firstName: book.author.get.firstName } }));
  }
  if (variant.startsWith("mirror")) {
    const titles = books.map((book) => book.title);
    const firstNames = authors.map((author) => author.firstName);
    records = makeMirrors(parseMirrorOptions(variant), titles, firstNames);
  }
  if (order === "random") shuffle(records);
  return records;
}

// Keeps every hydrated entity reachable, so each variant's heap holds the same entities
const heldEntities: unknown[] = [];

function readJoist(books: readonly LoadedBook[], passes: number): number {
  let n = 0;
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < books.length; i++) {
      const book = books[i];
      n += book.title.length + book.author.get.firstName.length;
    }
  }
  return n;
}

function readPojo(books: readonly Pojo[], passes: number): number {
  let n = 0;
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < books.length; i++) {
      const book = books[i];
      n += book.title.length + book.author.firstName.length;
    }
  }
  return n;
}

/** Only the generated primitive getter. */
function readTitle(books: readonly LoadedBook[], passes: number): number {
  let n = 0;
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < books.length; i++) n += books[i].title.length;
  }
  return n;
}

/** The same field without the getter or its first-read bit test. */
function readDataTitle(books: readonly LoadedBook[], passes: number): number {
  let n = 0;
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < books.length; i++) n += getInstanceData(books[i]).data.title.length;
  }
  return n;
}

/** Only the relation object, i.e. the prototype getter and the relations bag. */
function readRelation(books: readonly LoadedBook[], passes: number): number {
  let n = 0;
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < books.length; i++) n += books[i].author === undefined ? 0 : 1;
  }
  return n;
}

/** The relation object plus `.get`, which checks both entities for deletion. */
function readGet(books: readonly LoadedBook[], passes: number): number {
  let n = 0;
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < books.length; i++) n += books[i].author.get === undefined ? 0 : 1;
  }
  return n;
}

/** Everything except the final `firstName` read on the author. */
function readTitleGet(books: readonly LoadedBook[], passes: number): number {
  let n = 0;
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < books.length; i++) {
      const book = books[i];
      n += book.title.length + (book.author.get === undefined ? 0 : 1);
    }
  }
  return n;
}

/** Only the author's primitive getter, reached without going through a book. */
function readFirstName(authors: readonly Author[], passes: number): number {
  let n = 0;
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < authors.length; i++) n += authors[i].firstName.length;
  }
  return n;
}

interface MirrorOptions {
  /** Do the same reads and branches as Joist's getters: read bits, deletion flags, and the unloaded sentinel. */
  checks: boolean;
  /** Put `data`, `relations`, and `flags` next to each other at the start of the instance data. */
  compact: boolean;
  /** Store the reference on the entity instead of in the instance data's relations bag. */
  ownRel: boolean;
  /** Store primitives on the entity instead of in the instance data's data bag. */
  inline: boolean;
  /** Keep the deleted bit in the entity's read word, so `.get` never visits the instance data. */
  entityFlags: boolean;
  /** Keep the data bag, but let the entity point at it directly, i.e. `book.__values.title`. */
  dataPtr: boolean;
  /** Keep the relations bag, but let the entity point at it directly, i.e. `book.__relations.author`. */
  relPtr: boolean;
  /** Fold all eighteen `InstanceData` fields into the entity, so there is no separate instance data. */
  merged: boolean;
  /** Fold only the nine fields that most entities use into the entity; the rest would move to a lazy side object. */
  lean: boolean;
}

function parseMirrorOptions(variant: string): MirrorOptions {
  const names = variant.split(":")[1]?.split(",").filter(Boolean) ?? [];
  const known = ["checks", "compact", "ownRel", "inline", "entityFlags", "dataPtr", "relPtr", "merged", "lean"];
  for (const name of names) assert(known.includes(name), `Unknown mirror option ${name}`);
  const has = (name: string) => names.includes(name);
  return {
    checks: has("checks"),
    compact: has("compact"),
    ownRel: has("ownRel"),
    inline: has("inline"),
    entityFlags: has("entityFlags"),
    dataPtr: has("dataPtr"),
    relPtr: has("relPtr"),
    merged: has("merged"),
    lean: has("lean"),
  };
}

/** Has the same eighteen fields, in the same order, as `InstanceData`, so it is also 168 bytes. */
class MirrorData {
  entity: unknown;
  em: unknown = undefined;
  metadata: unknown = undefined;
  relations: any = undefined;
  rowData: unknown = undefined;
  rowIndex = 0;
  data: any = {};
  trustedReadFields = 0;
  trustedReadFieldsExtra: unknown = undefined;
  activeReadFields = 0;
  activeReadFieldsExtra: unknown = undefined;
  idCache: unknown = undefined;
  originalData: unknown = undefined;
  referenceHistory: unknown = undefined;
  flushedData: unknown = undefined;
  flags = 0;
  clientId: unknown = undefined;
  entityIndex = -1;

  constructor(entity: unknown) {
    this.entity = entity;
  }
}

/** The same eighteen fields, but with the three that warm reads use at the start of the object. */
class CompactMirrorData {
  data: any = {};
  relations: any = undefined;
  flags = 0;
  entity: unknown;
  em: unknown = undefined;
  metadata: unknown = undefined;
  rowData: unknown = undefined;
  rowIndex = 0;
  trustedReadFields = 0;
  trustedReadFieldsExtra: unknown = undefined;
  activeReadFields = 0;
  activeReadFieldsExtra: unknown = undefined;
  idCache: unknown = undefined;
  originalData: unknown = undefined;
  referenceHistory: unknown = undefined;
  flushedData: unknown = undefined;
  clientId: unknown = undefined;
  entityIndex = -1;

  constructor(entity: unknown) {
    this.entity = entity;
  }
}

/** Has the same six fields as `ManyToOneReferenceImpl`, so it is also 72 bytes. */
class MirrorReference {
  entity: unknown;
  brand: unknown = undefined;
  field: unknown = undefined;
  value: unknown;
  loadPromise: unknown = undefined;
  hasBeenSet = false;

  constructor(entity: unknown, value: unknown) {
    this.entity = entity;
    this.value = value;
  }
}

const mirrorPrototype = {};
const unloaded = Symbol("unloaded");

/**
 * Builds plain objects with Joist's graph, in Joist's allocation order.
 *
 * Hydration allocates each entity with its instance data and an empty data bag, authors first.
 * The first read then fills the data bags and allocates each book's relations bag and reference.
 */
function makeMirrors(options: MirrorOptions, titles: readonly string[], firstNames: readonly string[]): any[] {
  if (options.merged || options.lean) return makeMergedMirrors(options, titles, firstNames);
  const Data = options.compact ? CompactMirrorData : MirrorData;
  const authors = firstNames.map(newMirrorEntity);
  const books = titles.map(newMirrorEntity);

  for (let i = 0; i < books.length; i++) {
    const book = books[i];
    const author = authors[i];
    book.__readFields = 4098;
    author.__readFields = 2050;
    if (options.inline) {
      book.title = titles[i];
      author.firstName = firstNames[i];
    } else {
      book.__data.data.id = `b:${i + 1}`;
      book.__data.data.title = titles[i];
      book.__data.data.author = `a:${i + 1}`;
      author.__data.data.id = `a:${i + 1}`;
      author.__data.data.firstName = firstNames[i];
    }
    const reference = new MirrorReference(book, author);
    if (options.ownRel) {
      book.author = reference;
    } else {
      const relations: any = {};
      relations.author = reference;
      book.__data.relations = relations;
      if (options.relPtr) book.__relations = relations;
    }
  }
  return books;

  function newMirrorEntity(): any {
    const entity = Object.create(mirrorPrototype);
    entity.__data = new Data(entity);
    entity.__readFields = 0;
    if (options.dataPtr) entity.__values = entity.__data.data;
    if (options.relPtr) entity.__relations = undefined;
    return entity;
  }
}

const fatFields = [
  "em", "metadata", "relations", "rowData", "rowIndex", "data", "trustedReadFields", "trustedReadFieldsExtra",
  "activeReadFields", "activeReadFieldsExtra", "idCache", "originalData", "referenceHistory", "flushedData",
  "flags", "clientId", "entityIndex",
];
const leanFields = ["flags", "em", "rowData", "rowIndex", "data", "relations", "cold", "entityIndex"];

/**
 * Builds entities that hold their own ORM state, i.e. with no separate `InstanceData`.
 *
 * Every field is assigned in the constructor so that V8 stores them all in the object itself.
 * `inline` adds four column slots, like a four-column table, and drops the data bag.
 * `ownRel` adds one reference slot and drops the relations bag.
 */
function makeMergedMirrors(options: MirrorOptions, titles: readonly string[], firstNames: readonly string[]): any[] {
  const fields = ["__readFields", ...(options.merged ? fatFields : leanFields)];
  if (options.inline) fields.push("c0", "c1", "c2", "c3");
  if (options.ownRel) fields.push("r0");
  const body = fields.map((field) => `this.${field} = ${field === "data" && !options.inline ? "{}" : "undefined"};`);
  const Entity = new Function(`return class MergedEntity { constructor() { ${body.join(" ")} } }`)() as new () => any;

  const authors = firstNames.map(() => new Entity());
  const books = titles.map(() => new Entity());
  for (let i = 0; i < books.length; i++) {
    const book = books[i];
    const author = authors[i];
    book.__readFields = 4098;
    author.__readFields = 2050;
    book.flags = author.flags = 0;
    if (options.inline) {
      book.c0 = `b:${i + 1}`;
      book.c1 = titles[i];
      book.c2 = `a:${i + 1}`;
      author.c0 = `a:${i + 1}`;
      author.c1 = firstNames[i];
    } else {
      book.data.id = `b:${i + 1}`;
      book.data.title = titles[i];
      book.data.author = `a:${i + 1}`;
      author.data.id = `a:${i + 1}`;
      author.data.firstName = firstNames[i];
    }
    const reference = new MirrorReference(book, author);
    if (options.ownRel) {
      book.r0 = reference;
    } else {
      const relations: any = {};
      relations.author = reference;
      book.relations = relations;
    }
  }
  return books;
}

/** Generates the mirror's loop as source, so each layout gets straight-line code with literal keys. */
function makeMirrorReader(options: MirrorOptions): Reader {
  const isMerged = options.merged || options.lean;
  const bag = isMerged ? "data" : options.dataPtr ? "__values" : "__data.data";
  const title = options.inline ? (isMerged ? "book.c1" : "book.title") : `book.${bag}.title`;
  const firstName = options.inline ? (isMerged ? "author.c1" : "author.firstName") : `author.${bag}.firstName`;
  const relations = isMerged ? "relations" : options.relPtr ? "__relations" : "__data.relations";
  const reference = options.ownRel ? (isMerged ? "book.r0" : "book.author") : `book.${relations}.author`;
  // Bit 30 of the read word stands in for the deleted flag when it lives on the entity
  const deleted = (entity: string) =>
    isMerged
      ? `(${entity}.flags & 12) !== 0`
      : options.entityFlags
        ? `(${entity}.__readFields & 1073741824) !== 0`
        : `(${entity}.__data.flags & 12) !== 0`;
  const check = (condition: string) => (options.checks ? `if (${condition}) fail();` : "");
  const source = `
    return function readMirror(books, passes) {
      let n = 0;
      for (let pass = 0; pass < passes; pass++) {
        for (let i = 0; i < books.length; i++) {
          const book = books[i];
          ${check("(book.__readFields & 4096) === 0")}
          n += ${title}.length;
          const reference = ${reference};
          ${check(deleted("book"))}
          const author = reference.value;
          ${check("author === unloaded || author === undefined")}
          ${check(deleted("author"))}
          ${check("(author.__readFields & 2048) === 0")}
          n += ${firstName}.length;
        }
      }
      return n;
    }`;
  return new Function("fail", "unloaded", source)(() => assert.fail("check failed"), unloaded) as Reader;
}

/**
 * Runs the ORM's shared read code against six entity types, like an application with many entity types.
 *
 * V8 specializes each property access on the object shapes it has seen, and gives up past four. With only
 * books and authors, shared code like `ManyToOneReference.get` would be specialized in a way that no real
 * application gets, which would flatter any design that reads ORM state straight off the entity.
 */
function pollute(): void {
  const size = 2_000;
  for (let round = 0; round < 10; round++) {
    const em = newEntityManager();
    if (process.env.BENCH_PLUGIN === "1") em.addPlugin(new NoopVisibility());
    em.hydrate(Author, makeAuthorRows(size));
    em.hydrate(Book, makeBookRows(size));
    const children = [
      ...em.hydrate(BookReview, makeChildRows(size, "book_id")),
      ...em.hydrate(BookAdvance, makeChildRows(size, "book_id")),
      ...em.hydrate(Image, makeChildRows(size, "book_id")),
      ...em.hydrate(AuthorSchedule, makeChildRows(size, "author_id")),
    ] as any[];

    // Walk child -> parent -> grandparent through one loop, so every step sees several entity types
    let n = 0;
    for (let pass = 0; pass < 3; pass++) {
      for (const child of children) {
        const parent = (child.book ?? child.author).get;
        n += child.idTagged.length + parent.idTagged.length + (child.isDeletedEntity ? 1 : 0);
        if (parent instanceof Book) n += parent.author.get.idTagged.length;
      }
    }
    assert(n > 0);
  }
}

function makeChildRows(size: number, parentColumn: string): Record<string, unknown>[] {
  return Array.from({ length: size }, (_, i) => ({
    id: i + 1,
    [parentColumn]: i + 1,
    created_at: new Date("2020-01-01T00:00:00.000Z"),
    updated_at: new Date("2020-01-02T00:00:00.000Z"),
  }));
}

/** A visibility plugin that allows everything, so we only measure the hook overhead. */
class NoopVisibility extends Plugin {
  override beforeGetField(): void {}

  override canViewEntity(): boolean {
    return true;
  }
}

function makeAuthorRows(size: number): Record<string, unknown>[] {
  return Array.from({ length: size }, (_, i) => ({
    id: i + 1,
    first_name: `a${i}`,
    created_at: new Date("2020-01-01T00:00:00.000Z"),
    updated_at: new Date("2020-01-02T00:00:00.000Z"),
  }));
}

function makeBookRows(size: number): Record<string, unknown>[] {
  return Array.from({ length: size }, (_, i) => ({
    id: i + 1,
    title: `b${i}`,
    author_id: i + 1,
    created_at: new Date("2020-01-01T00:00:00.000Z"),
    updated_at: new Date("2020-01-02T00:00:00.000Z"),
  }));
}

/** Shuffles in place with a fixed seed, so every process visits the same order. */
function shuffle(records: unknown[]): void {
  let seed = 12345;
  for (let i = records.length - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = seed % (i + 1);
    [records[i], records[j]] = [records[j], records[i]];
  }
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
