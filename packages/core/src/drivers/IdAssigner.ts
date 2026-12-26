import * as crypto from "crypto";

import { getDbId, getInstanceData } from "src/BaseEntity.ts";
import type { Entity } from "src/Entity.ts";
import type { Todo } from "src/flush/Todo.ts";
import { kq } from "src/queries/sql/keywords.ts";

export interface IdAssigner {
  /**
   * Assigns IDs only to inserts that have none; a previously assigned identity must never change.
   *
   * Assigners that query the database should use the `txn` connection when it is defined (see `QueryRunner`). The `txn`
   * is the `EntityManager`'s open transaction, or undefined when it has none.
   */
  assignNewIds(todos: Record<string, Todo>, txn: unknown): Promise<void>;
}

/**
 * Super-small/dumb wrapper around maybe-Knex/maybe-postgres.js/maybe-Bun-sql libraries.
 *
 * Runners should use the `txn` connection when it is defined. If they ask the pool for a second connection instead,
 * concurrent flushes can deadlock. I.e. in a pool of 10, ten flushes each hold a connection and wait for an eleventh.
 */
type QueryRunner = (sql: string, txn: unknown) => Promise<any[]>;

/**
 * Assigns all new entities an id directly from their corresponding sequence generator, instead of via INSERTs.
 *
 * This lets us avoid cyclic issues with some INSERTs having foreign keys to other rows that themselves
 * need to first be INSERTed.
 */
export class SequenceIdAssigner implements IdAssigner {
  #runner: QueryRunner;

  public constructor(runner: QueryRunner) {
    this.#runner = runner;
  }

  async assignNewIds(todos: Record<string, Todo>, txn: unknown): Promise<void> {
    const seqStatements: string[] = [];
    const pending: { todo: Todo; inserts: Entity[] }[] = [];
    for (const key in todos) {
      const todo = todos[key];
      const { inserts } = todo;
      if (inserts.length === 0) continue;

      // Reuse `todo.inserts` directly when no insert has a pre-assigned ID, and only copy on the rare mixed case.
      let needsIds: Entity[] | undefined;
      for (let i = 0; i < inserts.length; i++) {
        const entity = inserts[i];
        if (getDbId(entity) === undefined) {
          if (needsIds) needsIds.push(entity);
        } else if (!needsIds) {
          needsIds = inserts.slice(0, i);
        }
      }

      const toAssign = needsIds ?? inserts;
      if (toAssign.length > 0) {
        // Quote camel-cased names, because Postgres lower-cases an unquoted name, even inside `nextval('...')`.
        // I.e. `nextval('Publisher_id_seq')` looks for a `publisher_id_seq` sequence.
        const sequenceName = kq(`${todo.metadata.tableName}_id_seq`);
        seqStatements.push(`select nextval('${sequenceName}') from generate_series(1, ${toAssign.length})`);
        pending.push({ todo, inserts: toAssign });
      }
    }

    if (seqStatements.length > 0) {
      // There will be 1 per table; 1 single insert should be fine but we might need to batch for super-large schemas?
      const sql = seqStatements.join(" UNION ALL ");
      const result = await this.#runner(sql, txn);
      let i = 0;
      for (const { todo, inserts } of pending) {
        const isInt = todo.metadata.idDbType === "int";
        for (const insert of inserts) {
          // Postgres returns `nextval` as `int8` even for `int4` sequences, and drivers can return `int8` as a
          // string, number, or bigint. We convert each value to the column's canonical `DbId` (see `Driver.executeFind`).
          const nextVal = result[i++]["nextval"];
          getInstanceData(insert).data["id"] = isInt ? Number(nextVal) : String(nextVal);
        }
      }
    }
  }
}

/**
 * Creates random UUIDs for uuid-based keys in production environments.
 *
 * See {@link TestUuidAssigner} for creating stable-ish ids for tests
 */
export class RandomUuidAssigner implements IdAssigner {
  async assignNewIds(todos: Record<string, Todo>): Promise<void> {
    Object.values(todos).forEach((todo) => {
      for (const insert of todo.inserts) {
        if (getDbId(insert) !== undefined) continue;
        getInstanceData(insert).data["id"] = crypto.randomUUID();
      }
    });
  }
}

/**
 * Creates deterministic / stable-ish UUIDs for test suites.
 *
 * We use each entity's tag as the 3rd group of digits, and a per-entity incrementing integer as
 * the 4th group of digits.
 *
 * E.g. a test with two Authors (tag `a`) and three Books (tag `b`) will get these ids:
 *
 * ```
 * 00000000-0000-0000-000a-000000000000
 * 00000000-0000-0000-000a-000000000001
 * 00000000-0000-0000-000b-000000000000
 * 00000000-0000-0000-000b-000000000001
 * 00000000-0000-0000-000b-000000000002
 * ```
 */
export class TestUuidAssigner implements IdAssigner {
  private nextId: Record<string, number> = {};

  async assignNewIds(todos: Record<string, Todo>): Promise<void> {
    Object.entries(todos).forEach(([, todo]) => {
      if (todo.inserts.length > 0) {
        const tag = todo.metadata.tagName.substring(0, 4).padStart(4, "0");
        this.nextId[tag] ??= 0;
        for (const insert of todo.inserts) {
          if (getDbId(insert) !== undefined) continue;
          const id = String(this.nextId[tag]++);
          const uuid = `00000000-0000-0000-${tag}-${id.padStart(12, "0")}`;
          getInstanceData(insert).data["id"] = uuid;
        }
      }
    });
  }

  reset() {
    this.nextId = {};
  }
}
