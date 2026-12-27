import { type JoinTable, type ParsedFindQuery, parseAlias } from "src/queries/find/QueryParser.ts";
import { type ParsedExpressionCondition, deepFindConditions } from "src/queries/parsedConditions.ts";
import { assertNever } from "src/utils.ts";

const emptyCteSet: ReadonlySet<string> = new Set();

/**
 * Removes unused joins and their optional conditions from the query in place.
 *
 * First replaces eligible many-to-many otherTable-id conditions with join-table FK conditions,
 * including inside EXISTS and lateral subqueries. I.e. `t.id = 1` becomes `att.tag_id = 1`,
 * allowing the `tags t` join to be removed when nothing else reads it. This uses the final
 * table names, join columns, and alias usages after plugins and collection rewriting.
 *
 * @param parsed The query to mutate.
 * @param keepAliases Aliases to retain even when the query has no explicit reference to them.
 * @param opts Optional precomputed context: `inheritedCtes` are CTE names visible from enclosing
 * queries (combined with local CTEs so FK substitution cannot bypass a CTE shadowing `otherTable`),
 * and `selectAliases` is a set from `collectSelectAliases` when the caller already scanned
 * `parsed.selects` without changing it afterward.
 */
export function pruneUnusedJoins(
  parsed: ParsedFindQuery,
  keepAliases: string[],
  opts: { inheritedCtes?: ReadonlySet<string>; selectAliases?: ReadonlySet<string> } = {},
): void {
  // Most finds have nothing to prune, i.e. `em.find(Author, { firstName: "a1" })`, so skip scanning them
  if (hasOnlyPrimaryTableFilters(parsed)) return;

  const { inheritedCtes, selectAliases = collectSelectAliases(parsed) } = opts;
  const visibleCtes =
    inheritedCtes?.size || parsed.ctes?.length
      ? new Set([...(inheritedCtes ?? emptyCteSet), ...(parsed.ctes ?? []).map((cte) => cte.alias)])
      : emptyCteSet;
  pruneIdOnlyJoins(parsed, keepAliases, visibleCtes, selectAliases);
  const dt = new DependencyTracker();

  // First setup the alias -> alias dependencies. Wait to mark any alias as required, because `markRequired`
  // follows the dependencies we've added so far, and doesn't revisit an alias it has already marked.
  const requiredTables: string[] = [];
  const todo = [...parsed.tables];
  while (todo.length > 0) {
    const t = todo.pop()!;
    if (t.join === "lateral") {
      dt.addAlias(t.alias, [t.fromAlias]);
      // Recurse into lateral joins...
      todo.push(...t.query.tables);
    } else if (t.join === "cross" || t.join === "primary") {
      requiredTables.push(t.alias);
    } else if (parsed.ctes?.some((cte) => cte.alias === t.table)) {
      dt.addAlias(t.alias, joinDependencies(t));
      requiredTables.push(t.alias);
    } else {
      dt.addAlias(t.alias, joinDependencies(t));
    }
  }

  // Mark all terminal usages
  for (const alias of requiredTables) dt.markRequired(alias);
  for (const alias of selectAliases) dt.markRequired(alias);
  parsed.orderBys.forEach((o) => dt.markRequired(o.alias));
  if (parsed.groupBys?.length) {
    for (const alias of collectGroupByAliases(parsed)) dt.markRequired(alias);
  }
  keepAliases.forEach((a) => dt.markRequired(a));
  // Look recursively into CTE & lateral join conditions
  const todo2 = [{ query: parsed, filterPruneable: true }];
  while (todo2.length > 0) {
    const { query, filterPruneable } = todo2.pop()!;
    deepFindConditions(query.condition, filterPruneable).forEach((c) => {
      if (c.kind === "column") {
        dt.markRequired(c.alias);
      } else if (c.kind === "raw") {
        for (const alias of c.aliases) dt.markRequired(alias);
      } else if (c.kind === "exists") {
        for (const alias of c.outerAliases) dt.markRequired(alias);
      } else {
        assertNever(c);
      }
    });
    todo2.push(
      ...query.tables.filter((t) => t.join === "lateral").map((t) => ({ query: t.query, filterPruneable: false })),
    );
  }

  // Now remove any unused joins
  parsed.tables = parsed.tables.filter((t) => dt.required.has(t.alias));

  // And then remove any inline soft-delete conditions we don't need anymore
  if (parsed.condition && parsed.condition.op === "and") {
    parsed.condition.conditions = parsed.condition.conditions.filter((c) => {
      if (c.kind === "column") {
        const prune = c.pruneable && !dt.required.has(c.alias);
        // if (prune) console.log(`DROPPING`, c);
        return !prune;
      } else {
        return c;
      }
    });
  }

  // Remove any `{ and: [...] }`s that are empty; we should probably do this deeply?
  if (parsed.condition && parsed.condition.conditions.length === 0) {
    parsed.condition = undefined;
  }
}

/**
 * Replaces conditions on a many-to-many otherTable's id with its join-table FK when no other columns are used.
 *
 * Run after collection rewriting: a standalone `otherTable.id IS NULL` branch becomes NOT EXISTS
 * on the join table, with no otherTable join left to optimize. Positive branches can still contain
 * otherTable joins; this pass replaces their id conditions and makes those joins removable.
 *
 * If a collection remains a LEFT JOIN, replace its id conditions the same way: for
 * `authors a LEFT JOIN authors_to_tags att ... LEFT JOIN tags t ON att.tag_id = t.id`,
 * replace `t.id = 1` with `att.tag_id = 1` and let pruning remove `tags t`.
 * When an author has no join-table row, both `t.id` and `att.tag_id` are NULL,
 * so the replacement also preserves conditions that accept missing memberships.
 */
function pruneIdOnlyJoins(
  query: ParsedFindQuery,
  keepAliases: string[],
  visibleCtes: ReadonlySet<string>,
  selectAliases: ReadonlySet<string>,
): void {
  const conditions = deepFindConditions(query.condition, false);
  // Each subquery needs the full pruning pass: substituting `t.id` with `att.tag_id` alone
  // leaves the unused `tags t` join in its FROM list. The enclosing query's dependency tracker
  // cannot remove joins from a subquery, so recurse through pruneUnusedJoins, not just this helper.
  for (const condition of conditions) {
    if (condition.kind === "exists") pruneUnusedJoins(condition.subquery, [], { inheritedCtes: visibleCtes });
  }
  for (const table of query.tables) {
    if (table.join === "lateral") pruneUnusedJoins(table.query, [], { inheritedCtes: visibleCtes });
    // A join's ON condition can hold its own EXISTS subqueries.
    if ((table.join === "inner" || table.join === "outer") && table.condition) {
      for (const condition of deepFindConditions(table.condition, false)) {
        if (condition.kind === "exists") pruneUnusedJoins(condition.subquery, [], { inheritedCtes: visibleCtes });
      }
    }
  }
  for (const otherTable of query.tables) {
    // Primary, cross, and lateral tables are not otherTable joins eligible for FK substitution.
    if (otherTable.join !== "inner" && otherTable.join !== "outer") {
      continue;
    }

    // I.e. otherTable is `tags t`; its marker is on the m2m table `authors_to_tags att`.
    const joinTable = query.tables.find((t) => "idJoin" in t && t.idJoin?.alias === otherTable.alias);
    const idJoin = joinTable && "idJoin" in joinTable ? joinTable.idJoin : undefined;

    // A visible `WITH tags AS (...)` changes what `JOIN tags` reads, including inside nested EXISTS.
    // Keep this join to apply the CTE's restrictions; unrelated CTEs do not affect the FK guarantee.
    if (visibleCtes.has(otherTable.table)) {
      continue;
    }

    // The parser did not mark this join as eligible, or a plugin changed otherTable/the ON clause.
    // Keep the join because reading its id may now filter rows differently from reading the join-table FK.
    if (
      !joinTable ||
      !idJoin ||
      otherTable.table !== idJoin.table ||
      otherTable.col1 !== idJoin.col1 ||
      otherTable.col2 !== idJoin.col2 ||
      otherTable.condition
    ) {
      continue;
    }

    const alias = otherTable.alias;
    // The caller explicitly needs this alias even if no visible expression reads it.
    if (keepAliases.includes(alias)) {
      continue;
    }

    // A projection reads the otherTable row; rewriting only its conditions would not remove the lookup.
    if (selectAliases.has(alias)) {
      continue;
    }

    // Ordering by otherTable still needs the join. Grouped queries are conservatively excluded because
    // this pass does not establish whether substitution preserves their grouping semantics.
    if (query.orderBys.some((o) => o.alias === alias) || query.groupBys?.length) {
      continue;
    }

    // Another join depends on this alias, or a lateral query may reference it in its own scope.
    // Keep otherTable rather than leaving a dangling reference; lateral usages are not analyzed here.
    if (
      query.tables.some(
        (t) =>
          t !== otherTable &&
          (t.join === "lateral" || ((t.join === "inner" || t.join === "outer") && joinDependencies(t).includes(alias))),
      )
    ) {
      continue;
    }

    // A condition reads another otherTable column, raw SQL references the alias, or EXISTS correlates
    // through it. Those usages cannot be satisfied by replacing otherTable-id column conditions alone.
    if (
      conditions.some((c) =>
        c.kind === "column"
          ? c.alias === alias && c.column !== "id"
          : c.kind === "raw"
            ? c.aliases.includes(alias)
            : c.outerAliases.includes(alias),
      )
    ) {
      continue;
    }

    // Now redirect all conditions on otherTable.id to joinTable's FK, keeping their operators and bindings.
    // I.e. `t.id IN (...)` becomes `att.tag_id IN (...)`. Nothing else reads otherTable after the checks
    // above, so pruneUnusedJoins can remove its now-unused join after this helper returns.
    for (const condition of conditions) {
      if (condition.kind === "column" && condition.alias === alias) {
        condition.alias = joinTable.alias;
        condition.column = idJoin.fkColumn;
      }
    }
  }
}

/** Returns the aliases needed to evaluate a join's ON clause, excluding the joined alias itself. */
export function joinDependencies(t: JoinTable): string[] {
  const aliases = [parseAlias(t.col1), parseAlias(t.col2)];
  if (t.condition) {
    for (const c of deepFindConditions(t.condition, false)) {
      if (c.kind === "column") aliases.push(c.alias);
      else if (c.kind === "raw") aliases.push(...c.aliases);
      else aliases.push(...c.outerAliases);
    }
  }
  return aliases.filter((alias) => alias !== t.alias);
}

/**
 * Returns every table alias from `query.selects`, including aliases inside CTI expressions
 * and raw plugin selects.
 *
 * Includes explicit `select.aliases` metadata and also scans the SQL text. String selects
 * (such as `COALESCE(p_s0.col, p_s1.col)`) have no metadata, and plugin selects may leave
 * `aliases` empty.
 */
export function collectSelectAliases(query: ParsedFindQuery): Set<string> {
  const sqlExpressions: string[] = [];
  const found = new Set<string>();
  for (const select of query.selects) {
    if (typeof select === "string") {
      sqlExpressions.push(select);
    } else {
      for (const alias of select.aliases) found.add(alias);
      sqlExpressions.push(select.sql);
    }
  }
  return collectSqlAliases(sqlExpressions, query.tables, found);
}

/**
 * Returns every table alias from `query.groupBys`, combining column group-bys with
 * aliases scanned out of raw `groupBy.expression` strings.
 */
export function collectGroupByAliases(query: ParsedFindQuery, found: Set<string> = new Set()): Set<string> {
  if (!query.groupBys?.length) return found;
  const expressions: string[] = [];
  for (const groupBy of query.groupBys) {
    if ("expression" in groupBy) {
      expressions.push(groupBy.expression);
    } else {
      found.add(groupBy.alias);
    }
  }
  return collectSqlAliases(expressions, query.tables, found);
}

/**
 * Scans `sqlExpressions` and adds each matching alias from `tables` into `found`.
 *
 * Matches `alias.col`, `"alias".col`, and whole-row `alias` or `"alias"` (such as
 * `row_to_json("ap")`) without running a full SQL parser.
 */
export function collectSqlAliases(
  sqlExpressions: readonly string[],
  tables: readonly { alias: string }[],
  found: Set<string> = new Set(),
): Set<string> {
  if (sqlExpressions.length === 0 || tables.length === 0) return found;

  // Skip aliases already in `found` (such as explicit `select.aliases` metadata) and remove each alias
  // as it matches so the loops stop as soon as every alias has been seen.
  const unfound = new Set<string>();
  for (let i = 0; i < tables.length; i++) {
    const alias = tables[i].alias;
    if (alias.length > 0 && !found.has(alias)) unfound.add(alias);
  }

  for (let s = 0; s < sqlExpressions.length && unfound.size > 0; s++) {
    const sql = sqlExpressions[s];
    const len = sql.length;
    let i = 0;
    while (i < len && unfound.size > 0) {
      const ch = sql.charCodeAt(i);
      let token: string | undefined;
      if (ch === 34) {
        // Handle a quoted identifier (`34` is `"`, `46` is `.`), i.e. `"alias"` or `"alias".col`.
        // Reject `"a"` after `.` or next to an identifier char so `foo."a".id`, `foo_"a".id`,
        // and `"a"_foo` do not match `a`. Require a closing quote (`end < len`).
        const prev = i > 0 ? sql.charCodeAt(i - 1) : 0;
        const start = i + 1;
        let end = start;
        while (end < len && sql.charCodeAt(end) !== 34) end++;
        if (end < len && end > start && prev !== 46 && !isSqlIdentifierCharCode(prev)) {
          const next = end + 1 < len ? sql.charCodeAt(end + 1) : 0;
          if (!isSqlIdentifierCharCode(next)) token = sql.slice(start, end);
        }
        i = end + 1;
      } else if (isSqlIdentifierCharCode(ch)) {
        // Handle an unquoted identifier, i.e. `alias.col` or whole-row `alias`.
        // Reject column names after `.` (such as `foo.a`) and tokens next to `"` (such as `a"foo"` or `"foo"a`).
        const prev = i > 0 ? sql.charCodeAt(i - 1) : 0;
        const start = i;
        i++;
        while (i < len && isSqlIdentifierCharCode(sql.charCodeAt(i))) i++;
        if (prev !== 46 && prev !== 34) {
          const next = i < len ? sql.charCodeAt(i) : 0;
          if (next !== 34) token = sql.slice(start, i);
        }
      } else {
        i++;
      }
      if (token !== undefined && unfound.delete(token)) {
        found.add(token);
      }
    }
  }
  return found;
}

/** Returns true for ASCII character codes that can appear in an unquoted SQL identifier (`[A-Za-z0-9_]`). */
function isSqlIdentifierCharCode(ch: number): boolean {
  return (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122) || (ch >= 48 && ch <= 57) || ch === 95;
}

/** Track join dependencies for `pruneUnusedJoins`. */
class DependencyTracker {
  private nodes: Map<string, string[]> = new Map();
  required: Set<string> = new Set();

  addAlias(alias: string, dependencies: string[] = []): void {
    this.nodes.set(alias, dependencies);
  }

  markRequired(alias: string): void {
    if (this.required.has(alias)) return;
    const todo = [alias];
    while (todo.length > 0) {
      const current = todo.pop()!;
      if (!this.required.has(current)) {
        this.required.add(current);
        const deps = this.nodes.get(current);
        if (deps) {
          for (let i = 0; i < deps.length; i++) {
            if (!this.required.has(deps[i])) todo.push(deps[i]);
          }
        }
      }
    }
  }
}

/** Returns whether `query` reads one table, and only filters that table's columns. */
function hasOnlyPrimaryTableFilters(query: ParsedFindQuery): boolean {
  const [primary] = query.tables;
  if (query.tables.length !== 1 || primary.join !== "primary") return false;
  return query.condition === undefined || filtersOnlyTable(query.condition, primary.alias);
}

/** Returns whether `condition` only filters columns of the `alias` table. */
function filtersOnlyTable(condition: ParsedExpressionCondition, alias: string): boolean {
  if (condition.kind === "exp") {
    // Pruning sets a query's condition to undefined if it's an empty `AND []`
    if (condition.conditions.length === 0) return false;
    return condition.conditions.every((child) => filtersOnlyTable(child, alias));
  }
  // Return false for conditions that pruning may change:
  // - An EXISTS, because pruning also removes unused joins from its subquery.
  // - Another table's column. I.e. a plugin removed the `books b` join but left `b.deleted_at IS NULL`, and pruning
  //   removes that condition.
  // Pruning never changes raw SQL, but it's rare enough to not check for it.
  return condition.kind === "column" && condition.alias === alias;
}
