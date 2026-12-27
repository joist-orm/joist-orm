import { collectSqlAliases, pruneUnusedJoins } from "src/queries/find/QueryParser.pruning.ts";
import type { ParsedFindQuery } from "src/queries/find/QueryParser.ts";

describe("QueryParser.pruning", () => {
  describe("pruneUnusedJoins", () => {
    it("keeps intermediate aliases required by a dependent join's col1", () => {
      const query: ParsedFindQuery = {
        selects: ["a.*"],
        tables: [
          { join: "primary", alias: "a", table: "authors" },
          { join: "inner", alias: "b", table: "books", col1: "a.id", col2: "b.author_id" },
          { join: "inner", alias: "c", table: "comments", col1: "b.id", col2: "c.parent_book_id" },
        ],
        condition: {
          kind: "exp",
          op: "and",
          conditions: [{ kind: "raw", aliases: ["c"], condition: "c.id IS NOT NULL", bindings: [], pruneable: false }],
        },
        orderBys: [],
      };

      pruneUnusedJoins(query, []);

      expect(query.tables.map((table) => table.alias)).toEqual(["a", "b", "c"]);
    });

    it("keeps intermediate aliases required by a required CTE join", () => {
      const query: ParsedFindQuery = {
        selects: ["a.*"],
        tables: [
          { join: "primary", alias: "a", table: "authors" },
          { join: "inner", alias: "b", table: "books", col1: "a.id", col2: "b.author_id" },
          { join: "inner", alias: "c", table: "_comments", col1: "b.id", col2: "c.parent_book_id" },
        ],
        condition: undefined,
        orderBys: [],
        ctes: [
          {
            alias: "_comments",
            columns: [
              { columnName: "parent_book_id", dbType: "int" },
              { columnName: "id", dbType: "int" },
            ],
            query: { kind: "raw", sql: "SELECT parent_book_id, id FROM comments", bindings: [] },
          },
        ],
      };

      pruneUnusedJoins(query, []);

      expect(query.tables.map((table) => table.alias)).toEqual(["a", "b", "c"]);
    });

    it("keeps every join between the primary table and a CTE join", () => {
      // Given a CTE join that reaches the primary table through two other joins, i.e. `_ratings r -> br -> b -> a`
      const query: ParsedFindQuery = {
        selects: ["a.*"],
        tables: [
          { join: "primary", alias: "a", table: "authors" },
          { join: "outer", alias: "b", table: "books", col1: "a.id", col2: "b.author_id" },
          { join: "outer", alias: "br", table: "book_reviews", col1: "b.id", col2: "br.book_id" },
          { join: "outer", alias: "r", table: "_ratings", col1: "br.id", col2: "r.book_review_id" },
        ],
        condition: undefined,
        orderBys: [],
        ctes: [
          {
            alias: "_ratings",
            columns: [{ columnName: "book_review_id", dbType: "int" }],
            query: { kind: "raw", sql: "SELECT id AS book_review_id FROM book_reviews", bindings: [] },
          },
        ],
      };
      // When we prune the unused joins
      pruneUnusedJoins(query, []);
      // Then we keep them all, because the CTE join needs `br`, and `br` needs `b`
      expect(query.tables.map((table) => table.alias)).toEqual(["a", "b", "br", "r"]);
    });

    it("keeps aliases referenced by raw select SQL when alias metadata is empty", () => {
      const query: ParsedFindQuery = {
        selects: ["a.*", { sql: "array_agg(br.rating::text) as review_ratings", bindings: [], aliases: [] }],
        tables: [
          { join: "primary", alias: "a", table: "authors" },
          { join: "outer", alias: "b", table: "books", col1: "a.id", col2: "b.author_id" },
          { join: "outer", alias: "br", table: "book_reviews", col1: "b.id", col2: "br.book_id" },
        ],
        condition: undefined,
        orderBys: [],
      };

      pruneUnusedJoins(query, []);

      // I.e. raw aggregate selects can reference joined aliases even when the parsed `aliases` metadata is empty.
      expect(query.tables.map((table) => table.alias)).toEqual(["a", "b", "br"]);
    });

    it("keeps aliases referenced as whole rows by raw select SQL when alias metadata is empty", () => {
      const query: ParsedFindQuery = {
        selects: ["a.*", { sql: 'array_agg(row_to_json("ap")) as _permissions', bindings: [], aliases: [] }],
        tables: [
          { join: "primary", alias: "a", table: "authors" },
          { join: "outer", alias: "ap", table: "auth_permissions", col1: "a.id", col2: "ap.author_id" },
        ],
        condition: undefined,
        orderBys: [],
      };

      pruneUnusedJoins(query, []);

      expect(query.tables.map((table) => table.alias)).toEqual(["a", "ap"]);
    });
  });

  describe("collectSqlAliases", () => {
    function hasAlias(sql: string, alias: string): boolean {
      return collectSqlAliases([sql], [{ alias }]).has(alias);
    }

    it("finds simple select references", () => {
      expect(hasAlias("a.*", "a")).toBe(true);
      expect(hasAlias("a.id as id", "a")).toBe(true);
    });

    it("finds quoted select references", () => {
      expect(hasAlias('"a".*', "a")).toBe(true);
      expect(hasAlias('"book".id as __source_id', "book")).toBe(true);
    });

    it("finds whole-row select references", () => {
      expect(hasAlias("ap", "ap")).toBe(true);
      expect(hasAlias('array_agg(row_to_json("ap")) as _permissions', "ap")).toBe(true);
      expect(hasAlias("array_agg(row_to_json(ap)) as _permissions", "ap")).toBe(true);
    });

    it("finds aliases inside generated CTI expressions", () => {
      expect(hasAlias("COALESCE(p_s0.shared_column, p_s1.shared_column) as shared_column", "p_s0")).toBe(true);
      expect(hasAlias("CASE WHEN p_s0.id IS NOT NULL THEN 'LargePublisher' ELSE '_' END as __class", "p_s0")).toBe(
        true,
      );
    });

    it("does not match alias prefixes", () => {
      expect(hasAlias("p_s0.*", "p")).toBe(false);
      expect(hasAlias("book_m2m.id", "book")).toBe(false);
    });

    it("does not match aliases inside longer identifiers or unclosed quotes", () => {
      expect(hasAlias("foo.a.id", "a")).toBe(false);
      expect(hasAlias('foo_"a".id', "a")).toBe(false);
      expect(hasAlias("book_m2m", "book")).toBe(false);
      expect(hasAlias('"a', "a")).toBe(false);
    });
  });
});
