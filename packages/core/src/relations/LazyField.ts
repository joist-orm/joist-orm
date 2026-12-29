import { getDbId, getInstanceData } from "src/BaseEntity.ts";
import { type BatchLoader } from "src/batchloaders/BatchLoader.ts";
import { type Entity } from "src/Entity.ts";
import { type EntityManager, getEmInternalApi } from "src/EntityManager.ts";
import { type EntityMetadata, type PrimitiveField, getMetadata } from "src/EntityMetadata.ts";
import { getField, resolveOriginalValue, setField } from "src/fields.ts";
import { type DbId } from "src/keys.ts";
import { lazyField } from "src/newEntity.ts";
import type { ParsedFindQuery } from "src/queries/find/QueryParser.ts";
import { kqDot } from "src/queries/sql/keywords.ts";
import { AbstractPropertyImpl } from "src/relations/AbstractPropertyImpl.ts";
import { type LoadedProperty, type Property } from "src/relations/hasProperty.ts";
import type { PropertyT } from "src/relations/PropertySymbols.ts";
import { PojoRowData } from "src/RowData.ts";
import { abbreviation } from "src/utils.ts";

export const lazyColumnLoadOperation = "lazy-column-load";

/**
 * The "original value" of an unloaded lazy column: unknown, and never equal to any set value.
 *
 * Seeded into `__orm.data` by `LazyFieldImpl.set` so that setting an unloaded column (even to
 * `undefined`) always registers as a change, i.e. instead of comparing equal to the `undefined`
 * that the excluded column would otherwise read as.
 */
export const notLoadedValue = Symbol("notLoadedValue");

/**
 * A single-column primitive (i.e. a large `jsonb`/`text`) that is deliberately excluded from the
 * entity's default SELECT and only fetched from the database on demand.
 *
 * I.e. `await author.someBigColumn.load()`, or synchronously via `.get` after `em.populate`.
 */
export interface LazyField<T extends Entity, V> extends Property<T, V> {
  load(opts?: { forceReload?: boolean }): Promise<V>;
  /** Sets the value in memory (dirtied for the next flush), i.e. without loading the current db value first. */
  set(value: V): void;
}

/** Creates a `LazyField` for a column that codegen has marked `lazy: true`. */
export function hasLazyField<T extends Entity, V>(): LazyField<T, V> {
  return lazyField((entity: T, fieldName: string) => new LazyFieldImpl<T, V>(entity, fieldName));
}

export class LazyFieldImpl<T extends Entity, V> extends AbstractPropertyImpl<T> implements LazyField<T, V> {
  readonly #fieldName: string;
  #loaded = false;
  #loadPromise: Promise<void> | undefined;

  constructor(entity: T, fieldName: string) {
    super(entity);
    this.#fieldName = fieldName;
  }

  /** Fetches this column from the database (batched across peers) and caches it on the entity. */
  load(opts?: { forceReload?: boolean }): Promise<V> {
    const { entity } = this;
    if (opts?.forceReload) {
      this.#loaded = false;
      this.#loadPromise = undefined;
    }
    if (this.isLoaded) return Promise.resolve(this._value);
    const meta = getMetadata(entity);
    const loading = (this.#loadPromise ??= lazyColumnBatchLoader(entity.em, meta, this.#fieldName)
      .load(entity)
      .then(() => {
        // Ignore a superseded load so an earlier batch can't flip `#loaded` after `forceReload`.
        if (this.#loadPromise === loading) {
          this.#loaded = true;
          getEmInternalApi(entity.em).cacheManager.onAnyLoad();
        }
      })
      .finally(() => {
        // Clear `#loadPromise` when it settles unless `forceReload` replaced it (see `AsyncPropertyImpl.load`).
        if (this.#loadPromise === loading) this.#loadPromise = undefined;
      }));
    // Share hydration, but authorize the returned value in each caller's context.
    return loading.then(() => this._value);
  }

  get get(): V {
    if (!this.isLoaded) {
      throw new Error(`${this.#fieldName} has not been loaded yet, use '.load()' or an 'em.populate' hint`);
    }
    return this._value;
  }

  /** Sets the value in memory; the column is dirtied and written on the next `em.flush`. */
  set(value: V): void {
    if (this.isLoaded) {
      setField(this.entity, this.#fieldName, value);
    } else {
      // Seed `notLoadedValue` as the current value so the set always registers as a change against
      // the unknown db value: an unloaded column otherwise reads as `undefined`, which would make
      // `set(undefined)` a silent no-op, and a later `set(undefined)` falsely revert to clean.
      const { data } = getInstanceData(this.entity);
      data[this.#fieldName] = notLoadedValue;
      // Mark loaded before `setField` so `onInvalidate` callbacks see `isLoaded === true` instead of caching `false`.
      this.#loaded = true;
      try {
        setField(this.entity, this.#fieldName, value);
      } catch (e) {
        // Don't leak the marker or loaded state, i.e. if setting on a deleted entity throws
        this.#loaded = false;
        delete data[this.#fieldName];
        throw e;
      }
      // Ask `em.flush` to load the db value before reacting, in case the set didn't really change it
      getEmInternalApi(this.entity.em).pendingLazyFields.add(this);
    }
  }

  get isLoaded(): boolean {
    // New entities keep their value in-memory, so there's nothing to lazy-load.
    if (getInstanceData(this.entity).isOrWasNew) return true;
    return this.#loaded;
  }

  // Internal API

  get fieldName(): string {
    return this.#fieldName;
  }

  /**
   * Marks this field loaded, using its value in entity data or reading it from the entity's row.
   *
   * The caller must know the value is present in entity data or the row; default SELECTs omit lazy columns.
   */
  preload(): void {
    const { data, rowData, rowIndex } = getInstanceData(this.entity);
    if (!(this.#fieldName in data)) {
      const field = getMetadata(this.entity).allFields[this.#fieldName];
      data[this.#fieldName] = field.serde!.fromRow(rowData, rowIndex);
    }

    this.#loaded = true;
    this.#loadPromise = undefined;
    getEmInternalApi(this.entity.em).cacheManager.onAnyLoad();
  }

  /**
   * Loads the db value of a field that was set before it was loaded, to see if the set changed it.
   *
   * `em.flush` calls this before running reactions, so a set that didn't really change the
   * column, i.e. `set({ key: "value" })` when the db already has that value, is un-dirtied
   * and doesn't run reactions, rules, or hooks, or issue an UPDATE.
   */
  resolveSetBeforeLoad(): Promise<void> {
    const { entity } = this;
    // Skip deleted entities, and fields that a load (i.e. `forceReload`) already resolved
    if (entity.isDeletedEntity || getInstanceData(entity).originalData[this.#fieldName] !== notLoadedValue) {
      return Promise.resolve();
    }
    return lazyColumnBatchLoader(entity.em, getMetadata(entity), this.#fieldName).load(entity);
  }

  /** The domain value, which `load`/`set` keep in the entity's `__orm.data` like any other column. */
  private get _value(): V {
    return getField(this.entity, this.#fieldName) as V;
  }

  declare [PropertyT]: T;
}

/** Type guard utility for determining if an entity field is a LazyField. */
export function isLazyField(maybe: any): maybe is LazyField<any, any> {
  return maybe instanceof LazyFieldImpl;
}

/** Type guard utility for determining if an entity field is a loaded LazyField. */
export function isLoadedLazyField(maybe: any): maybe is LazyField<any, any> & LoadedProperty<any, any> {
  return isLazyField(maybe) && maybe.isLoaded;
}

/** Batches `LazyField.load`s for the same column into a single `SELECT id, <column> ... WHERE id IN (...)`. */
function lazyColumnBatchLoader(em: EntityManager, meta: EntityMetadata, fieldName: string): BatchLoader<Entity> {
  return em.getBatchLoader(lazyColumnLoadOperation, `${meta.tableName}-${fieldName}`, async (entities) => {
    const field = meta.allFields[fieldName] as PrimitiveField;
    const column = field.serde.columns[0];
    const alias = abbreviation(meta.tableName);
    const keys = entities.map((e) => getDbId(e)!);
    const query: ParsedFindQuery = {
      selects: [`${kqDot(alias, "id")} as id`, kqDot(alias, column.columnName)],
      tables: [{ alias, join: "primary", table: meta.tableName }],
      condition: {
        kind: "exp",
        op: "and",
        conditions: [{ kind: "column", alias, column: "id", dbType: meta.idDbType, cond: { kind: "in", value: keys } }],
      },
      orderBys: [],
    };
    const api = getEmInternalApi(em);
    const rows = await api.executeFind(meta, lazyColumnLoadOperation, query, {});
    const rowData = new PojoRowData(rows);
    for (let i = 0; i < rows.length; i++) {
      const entity = api.getEntityByDbId(meta, rows[i].id as DbId);
      if (!entity) continue;
      const instanceData = getInstanceData(entity);
      const value = field.serde.fromRow(rowData, i);
      // If the field was set before it was loaded, keep the set value, and record the db value as its original
      if (instanceData.originalData[fieldName] === notLoadedValue) {
        // Subtypes in this batch can share a column but have different reactions.
        // Use each entity's field so resolveOriginalValue checks the right reactions.
        const concrete = instanceData.metadata === meta ? field : instanceData.metadata.allFields[fieldName];
        resolveOriginalValue(entity, concrete, value);
      } else {
        instanceData.data[fieldName] = value;
      }
    }
  });
}
