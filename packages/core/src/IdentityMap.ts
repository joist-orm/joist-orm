import { getDbId } from "src/BaseEntity.ts";
import { clientIdTag } from "src/clientIds.ts";
import { maybeGetMetadataFromTag } from "src/configure.ts";
import { type Entity } from "src/Entity.ts";
import { type EntityMetadata, getMetadata } from "src/EntityMetadata.ts";
import { type DbId, parseIntDbId, taggedKeyStart, taggedTagEnd } from "src/keys.ts";

/**
 * Stores an EntityManager's loaded entities by root type and `DbId`.
 *
 * Each root type gets its own `Map<DbId, E>` so hydration and internal callers can look up
 * entities directly by `DbId` (see `keys.ts`). That avoids allocating and hashing tagged strings.
 *
 * Client IDs (`a#1`) live in a separate string map because they have no database key.
 */
export class IdentityMap<E extends Entity> {
  /** Per-root-type maps indexed by `EntityMetadata.rootTypeIndex`. */
  readonly #byType: (Map<DbId, E> | undefined)[] = [];
  /** Client IDs (`a#1`), kept separate from database keys. */
  readonly #byClientId = new Map<string, E>();
  /** Caches the prefix, root metadata, and map from the last tagged lookup that found a map. */
  #lastPrefix = "";
  #lastMeta: EntityMetadata | undefined = undefined;
  #lastEntities: Map<DbId, E> | undefined = undefined;

  /** Returns the entity for a tagged database ID (`b:123`) or client ID (`b#1`). */
  get(id: string): E | undefined {
    // Client IDs contain `#`, which is reserved and cannot appear in a database tag or delimiter.
    if (id.includes(clientIdTag)) return this.#byClientId.get(id);

    const keyStart = taggedKeyStart(id);
    if (keyStart === -1) return undefined;

    let meta: EntityMetadata | undefined;
    let entities: Map<DbId, E> | undefined;
    // Tagged lookups arrive in runs of one type, i.e. polymorphic references or public `em.getEntity`.
    // Remember the last prefix so a run skips slicing the tag and looking up the metadata.
    if (keyStart === this.#lastPrefix.length && id.startsWith(this.#lastPrefix)) {
      meta = this.#lastMeta;
      entities = this.#lastEntities;
    } else {
      meta = maybeGetMetadataFromTag(id.slice(0, taggedTagEnd(id)));
      if (meta === undefined) return undefined;
      entities = this.#byType[meta.rootTypeIndex!];
      // Do not cache a miss because `setByDbId` or `ofType` may create this type's map later.
      if (entities !== undefined) {
        this.#lastPrefix = id.slice(0, keyStart);
        this.#lastMeta = meta;
        this.#lastEntities = entities;
      }
    }
    if (entities === undefined || meta === undefined) return undefined;

    // `int` keys live in the map as numbers; `bigint`, `uuid`, and `text` keys all stay strings.
    if (meta.idDbType === "int") {
      const key = parseIntDbId(id, keyStart);
      return key === undefined ? undefined : entities.get(key);
    }
    return entities.get(id.slice(keyStart));
  }

  /** Returns the entity for `meta`'s root type and `dbId`, or `undefined` if not loaded. */
  getByDbId(meta: EntityMetadata, dbId: DbId): E | undefined {
    return this.#byType[meta.rootTypeIndex!]?.get(dbId);
  }

  /** Adds `entity` under `meta`'s root type and `dbId`. */
  setByDbId(meta: EntityMetadata, dbId: DbId, entity: E): void {
    this.ofType(meta).set(dbId, entity);
  }

  /** Registers `entity` under its own root type and newly assigned `DbId`. */
  registerDbId(entity: E): void {
    this.setByDbId(getMetadata(entity), getDbId(entity)!, entity);
  }

  /** Returns the entity for a client ID (`a#1`). */
  getClientId(clientId: string): E | undefined {
    return this.#byClientId.get(clientId);
  }

  /** Adds `entity` under its client ID (`a#1`). */
  setClientId(clientId: string, entity: E): void {
    this.#byClientId.set(clientId, entity);
  }

  /**
   * Returns `meta`'s raw `Map<DbId, E>`, creating it if needed.
   *
   * Hydration calls this once per query so each row reads and writes the type's map directly.
   */
  ofType(meta: EntityMetadata): Map<DbId, E> {
    const index = meta.rootTypeIndex!;
    let entities = this.#byType[index];
    if (entities === undefined) {
      entities = new Map<DbId, E>();
      this.#byType[index] = entities;
    }
    return entities;
  }
}
