import { type Entity } from "src/Entity.ts";
import { type EntityMetadata, getBaseMeta, getMetadata } from "src/EntityMetadata.ts";
import { keyToTaggedId, taggedIdPrefix, taggedKeyStart } from "src/keys.ts";

/**
 * An EntityManager's loaded entities, by id.
 *
 * The map keeps entities with `int` or `bigint` ids in one `Map<number, Entity>` per tagged-id
 * prefix. Hydration then looks up and adds each row's entity by the number in the row. A string key
 * costs several times more, because V8 must hash every freshly built `b:123` string before it can
 * use it as a key.
 *
 * Every other key stays in one string-keyed map: `uuid` and `text` ids, client ids, and the
 * numeric ids that do not parse as a key, i.e. a negative id (see `parseNumericKey`).
 */
export class IdentityMap<E extends Entity> {
  readonly #byString = new Map<string, E>();
  /**
   * The entities with numeric ids, by tagged-id prefix and then by id, i.e. `b:` and then `123`.
   *
   * We key by the prefix `b:` instead of the tag `b` because `get` has only the id string, and
   * `taggedKeyStart` gives it the prefix directly, as `id.slice(0, keyStart)`. To find where the tag
   * ends, `get` would have to scan the id a second time when slugs or a legacy delimiter are
   * configured, because it cannot tell which delimiter this id uses.
   */
  readonly #byPrefix = new Map<string, Map<number, E>>();
  /** Caches the prefix and numeric map from the last lookup that found a map; see `#numericIdsMapOf`. */
  #lastPrefix = "";
  #lastEntities: Map<number, E> | undefined = undefined;

  /** Returns the entity for a tagged id or client id, i.e. `b:123` or `b#1`. */
  get(id: string): E | undefined {
    const keyStart = taggedKeyStart(id);
    const key = keyStart === -1 ? -1 : parseNumericKey(id, keyStart);
    if (key !== -1) {
      // A prefix has no map if its type has `uuid` or `text` ids, or if we have not loaded any of
      // its entities yet. Either way, the string map has the right answer.
      const entities = this.#numericIdsMapOf(id, keyStart);
      if (entities !== undefined) return entities.get(key);
    }
    return this.#byString.get(id);
  }

  /** Adds `entity` under a tagged id or client id. */
  set(id: string, entity: E): void {
    // `get` and `set` must choose the same map, or `get` misses a loaded entity and hydration creates
    // a second instance. Both use the numeric map only when the key parses as a number and the type
    // has `int` or `bigint` ids. `set` reads the type from the entity, and `get` has only the id, so
    // it checks whether the prefix has a map.
    const keyStart = taggedKeyStart(id);
    const key = keyStart === -1 ? -1 : parseNumericKey(id, keyStart);
    if (key !== -1 && hasNumericIds(getBaseMeta(getMetadata(entity)))) {
      // Take the prefix from the id, as `get` does, so that an id in the legacy format finds its entity
      const entities = this.#numericIdsMapOf(id, keyStart) ?? this.#addPrefix(id.slice(0, keyStart));
      entities.set(key, entity);
    } else {
      this.#byString.set(id, entity);
    }
  }

  /**
   * Returns `meta`'s loaded entities, to look up and add by the id in a database row.
   *
   * Hydration calls this once per query, so that it finds the type's numeric map once instead of
   * parsing the tagged id of each row.
   */
  ofType(meta: EntityMetadata): EntitiesOfType<E> {
    const baseMeta = getBaseMeta(meta);
    if (!hasNumericIds(baseMeta)) return new EntitiesOfType(baseMeta, this.#byString);
    const prefix = taggedIdPrefix(baseMeta);
    const byNumber = this.#byPrefix.get(prefix) ?? this.#addPrefix(prefix);
    return new NumericEntitiesOfType(baseMeta, byNumber, this.#byString);
  }

  /**
   * Returns the numeric map for the prefix of `id`, or undefined if that prefix has no map.
   *
   * The prefix is the first `keyStart` characters of `id`, i.e. `b:` for `b:123` with `keyStart` 2.
   */
  #numericIdsMapOf(id: string, keyStart: number): Map<number, E> | undefined {
    // Lookups arrive in runs of one type, i.e. `book.author` for each of many books. Remember the
    // last prefix, so that a run does not slice and hash the same prefix for every id.
    // The initial `""` never matches, because a key never starts at 0.
    if (keyStart === this.#lastPrefix.length && id.startsWith(this.#lastPrefix)) return this.#lastEntities;

    const prefix = id.slice(0, keyStart);
    const entities = this.#byPrefix.get(prefix);
    // Do not remember a miss, because `set` or `ofType` may create this prefix's map later
    if (entities !== undefined) {
      this.#lastPrefix = prefix;
      this.#lastEntities = entities;
    }
    return entities;
  }

  /** Creates the numeric map for `prefix`, i.e. `b:`. */
  #addPrefix(prefix: string): Map<number, E> {
    const entities = new Map<number, E>();
    this.#byPrefix.set(prefix, entities);
    return entities;
  }
}

/**
 * One type's entities in an `IdentityMap`, by the id in a database row; see `IdentityMap.ofType`.
 *
 * `get` and `set` take the row's id as the driver returned it. This class is for types with `uuid`
 * or `text` ids, so it builds the tagged id, i.e. `a:<uuid>`, and uses that as the key.
 */
export class EntitiesOfType<E extends Entity> {
  readonly #baseMeta: EntityMetadata;
  readonly #byString: Map<string, E>;
  /** The last row id that we built a tagged id for, and that tagged id; see `#taggedIdOf`. */
  #lastDbId: unknown = undefined;
  #lastTaggedId = "";

  constructor(baseMeta: EntityMetadata, byString: Map<string, E>) {
    this.#baseMeta = baseMeta;
    this.#byString = byString;
  }

  /** Returns the entity for a row's id. */
  get(dbId: unknown): E | undefined {
    return this.#byString.get(this.#taggedIdOf(dbId));
  }

  /**
   * Adds `entity` under a row's id.
   *
   * Returns the tagged id if we built it as the key, i.e. for a `uuid` id, and undefined if we used the number.
   */
  set(dbId: unknown, entity: E): string | undefined {
    const taggedId = this.#taggedIdOf(dbId);
    this.#byString.set(taggedId, entity);
    return taggedId;
  }

  /** Returns the tagged id for a row's id, i.e. `a:<uuid>`. */
  #taggedIdOf(dbId: unknown): string {
    // Hydration calls `get` and then `set` for each new row. Reuse the string that `get` built, so
    // that `set` neither builds nor hashes it again.
    if (dbId !== this.#lastDbId) {
      this.#lastDbId = dbId;
      this.#lastTaggedId = keyToTaggedId(this.#baseMeta, dbId as string | number)!;
    }
    return this.#lastTaggedId;
  }
}

/**
 * The entities of a type with `int` or `bigint` ids.
 *
 * `get` and `set` use the number in the row when they can. They fall back to the tagged id under the
 * same rule as `IdentityMap.get`, i.e. for a negative id, so a later lookup by tagged id finds the entity.
 */
class NumericEntitiesOfType<E extends Entity> extends EntitiesOfType<E> {
  readonly #byNumber: Map<number, E>;

  constructor(baseMeta: EntityMetadata, byNumber: Map<number, E>, byString: Map<string, E>) {
    super(baseMeta, byString);
    this.#byNumber = byNumber;
  }

  override get(dbId: unknown): E | undefined {
    const key = maybeNumericKey(dbId);
    return key !== -1 ? this.#byNumber.get(key) : super.get(dbId);
  }

  override set(dbId: unknown, entity: E): string | undefined {
    const key = maybeNumericKey(dbId);
    if (key === -1) return super.set(dbId, entity);
    this.#byNumber.set(key, entity);
    return undefined;
  }
}

/** Returns whether `baseMeta`'s id column is an `int` or `bigint`, which we can key by number. */
function hasNumericIds(baseMeta: EntityMetadata): boolean {
  return baseMeta.idDbType === "int" || baseMeta.idDbType === "bigint";
}

/**
 * Returns the numeric key for an id as the driver returned it, or -1 if we should key it by its
 * tagged string instead.
 *
 * The driver returns an `int` id as a number, and a `bigint` id as a string of digits.
 */
function maybeNumericKey(dbId: unknown): number {
  if (typeof dbId === "string") return parseNumericKey(dbId, 0);
  // `get` parses the tagged id with `parseNumericKey`, which fails for `a:-5` or a 16-digit id.
  // Reject the same numbers here. Otherwise hydration would store an author under -5, and
  // `get("a:-5")` would look in the string map and miss it.
  return typeof dbId === "number" && Number.isInteger(dbId) && dbId >= 0 && dbId < maxNumericKey ? dbId : -1;
}

/**
 * Parses the digits of `id`, from `start` to its end, into a number, or returns -1 if the caller
 * should use the string `id` as the key instead.
 *
 * I.e. `parseNumericKey("b:123", 2)` is 123. We return -1 for:
 *
 * - An empty key or any non-digit, i.e. `b:`, `b:-5`, or a `uuid`.
 * - Leading zeros, i.e. `b:007`. It would parse to 7, and then share an entry with `b:7`.
 * - More than 15 digits. Some 16-digit ids exceed `Number.MAX_SAFE_INTEGER`, and two of those
 *   `bigint` ids could round to the same number.
 */
function parseNumericKey(id: string, start: number): number {
  const length = id.length;
  const digits = length - start;
  // 48 is the char code of `0`. Reject an empty key, more than 15 digits, or a leading zero (a lone `0` is fine).
  if (digits === 0 || digits > 15 || (digits > 1 && id.charCodeAt(start) === 48)) return -1;

  let value = 0;
  for (let i = start; i < length; i++) {
    const digit = id.charCodeAt(i) - 48;
    if (digit < 0 || digit > 9) return -1;
    value = value * 10 + digit;
  }
  return value;
}

/** One more than the largest number with 15 digits; see `parseNumericKey`. */
const maxNumericKey = 1e15;
