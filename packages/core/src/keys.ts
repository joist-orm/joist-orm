import { BaseEntity } from "src/BaseEntity.ts";
import { clientIdTag } from "src/clientIds.ts";
import { type Entity, type IdType, isEntity } from "src/Entity.ts";
import { type EntityConstructor, type IdOf, type TaggedId } from "src/EntityManager.ts";
import { type EntityMetadata, getMetadata } from "src/EntityMetadata.ts";
import { type Reference } from "src/relations/index.ts";
import { assertNever, fail } from "src/utils.ts";

let tagDelimiter: string | undefined = ":";
let legacyTagDelimiter: string | undefined;

/** Sets the process-wide tagged-id format during metadata boot. */
export function setTaggedIdDelimiter(delimiter: string | undefined, legacy?: string): void {
  if (delimiter?.includes(clientIdTag) || legacy?.includes(clientIdTag))
    throw new Error(`${clientIdTag} is reserved for client IDs and cannot be a database ID delimiter`);
  tagDelimiter = delimiter;
  legacyTagDelimiter = legacy;
}

/** An empty legacy delimiter enables slug reads while writers still use a separator. */
export function hasLegacyIds(): boolean {
  return legacyTagDelimiter !== undefined;
}

/**
 * Converts an accepted ID to the format Joist currently writes, without looking up its entity type.
 *
 * Only the delimiter changes. I.e. `book:001` becomes `book001`. Raw keys, client IDs and unknown formats pass through.
 */
export function normalizeTaggedId(id: string): string;
export function normalizeTaggedId(id: IdType): IdType;
export function normalizeTaggedId(id: IdType): IdType {
  if (legacyTagDelimiter === undefined || typeof id !== "string") return id;
  const match = parseNumericId(id);
  return match ? formatNumericId(id, match) : id;
}

// I'm not entirely sure this is still necessary, but use a small subset of EntityMetadata so
// that this file doesn't have to import the type and potentially create import cycles.
type HasTagName = {
  tagName: string;
  /** The database column type, i.e. used to do `::type` casts in Postgres. */
  idDbType: "bigint" | "int" | "uuid" | "text";
};

/** Converts our internal/always-tagged `id` to the domain entity's `id` type (could be a number or uuid). */
export function toIdOf<T extends Entity>(meta: EntityMetadata<T>, id: TaggedId | undefined): IdOf<T> | undefined {
  if (!id) return undefined;
  switch (meta.idType) {
    case "number":
      return Number(deTagId(meta, id)) as IdOf<T>;
    case "tagged-string":
      return id as IdOf<T>;
    case "untagged-string":
      return deTagId(meta, id) as IdOf<T>;
    default:
      return assertNever(meta.idType);
  }
}

// Before a referred-to object is saved, we keep its instance in our data
// map, and then assume it will be persisted before we're asked to persist
export function maybeResolveReferenceToId(
  value: Entity | Reference<any, any, any> | string | undefined,
): TaggedId | undefined {
  return typeof value === "string" ? value : value?.idTaggedMaybe;
}

/** Converts `value` to a number, i.e. for string ids, unless its undefined. */
export function keyToNumber(meta: HasTagName, value: string | number): number;
export function keyToNumber(meta: HasTagName, value: string | number | undefined): number | undefined;
export function keyToNumber(meta: HasTagName, value: any): number | undefined {
  if (value === undefined || value === null) {
    return undefined;
  } else if (typeof value === "number") {
    return value;
  } else if (typeof value === "string") {
    if (legacyTagDelimiter !== undefined) {
      const match = parseNumericId(value, meta);
      if (match) return maybeNumberUnlessUuid(meta, value.slice(match.keyStart));
    }
    if (tagDelimiter === undefined) {
      const id = value.startsWith(meta.tagName) ? value.slice(meta.tagName.length) : value;
      return maybeNumberUnlessUuid(meta, id);
    }
    const delimiterIndex = value.indexOf(tagDelimiter);
    if (delimiterIndex === -1) {
      return maybeNumberUnlessUuid(meta, value);
    }
    const tag = value.slice(0, delimiterIndex);
    if (tag !== meta.tagName) {
      throw new Error(`Invalid tagged id, expected tag ${meta.tagName}, got ${value}`);
    }
    return maybeNumberUnlessUuid(meta, value.slice(delimiterIndex + tagDelimiter.length));
  } else {
    throw new Error(`Invalid key ${value}`);
  }
}

// UUIDs, text, and bigints are strings at the database boundary, so lie to the type system and pretend they're numbers.
function maybeNumberUnlessUuid(meta: HasTagName, key: string): number {
  switch (meta.idDbType) {
    case "bigint":
    case "uuid":
    case "text":
      return key as any;
    case "int":
      return Number(key);
    default:
      assertNever(meta.idDbType);
  }
}

/** Converts `dbValue` (big int, int, uuid) to a tagged string, unless its undefined. */
export function keyToTaggedId(meta: HasTagName, dbValue: string | number): TaggedId | undefined {
  if (dbValue === undefined || dbValue === null) return undefined;
  return `${taggedIdPrefix(meta)}${dbValue}`;
}

/** Returns the entity tag followed by the configured ID delimiter. */
export function taggedIdPrefix(meta: Pick<HasTagName, "tagName">): string {
  return `${meta.tagName}${tagDelimiter ?? ""}`;
}

/** Fails if any keys are untagged; internal batch-loader keys must always be tagged. */
export function assertIdsAreTagged(keys: readonly string[]): void {
  for (const key of keys) {
    const isTagged =
      legacyTagDelimiter !== undefined || tagDelimiter === undefined
        ? isTaggedId(key)
        : key.indexOf(tagDelimiter) !== -1;
    if (!isTagged) throw new Error(`Key ${key} is missing a tag`);
  }
}

// For a slug-only yes/no check, test is faster than extracting the tag and key.
const validSlugId = /^[a-z]+\d+$/i;
const uuidIshId = /[0-9a-z-]+/i;

/** Returns whether `id` is tagged and a probably-correct value. */
export function isTaggedId(id: string | number): boolean;
/** Returns whether `id` is tagged and the tag matches `meta`'s tag. */
export function isTaggedId(meta: EntityMetadata, id: string): boolean;
export function isTaggedId(metaOrId: string | number | HasTagName, id?: string): boolean {
  if (typeof metaOrId === "number") {
    // number overload
    return false;
  } else if (typeof metaOrId === "string") {
    // string overload
    if (legacyTagDelimiter !== undefined) return !!parseNumericId(metaOrId);
    return tagDelimiter === undefined ? validSlugId.test(metaOrId) : hasTagDelimiter(metaOrId);
  } else {
    // meta + string overload
    return isTaggedIdForMeta(metaOrId, id!);
  }
}

export function assertIdIsTagged(id: string): void {
  if (!isTaggedId(id)) {
    throw new Error(`Key is not tagged ${id}`);
  }
}

/** Tags a relation ID, treating an empty string as an unset reference. */
export function toTaggedId(meta: HasTagName, id: IdType): TaggedId;
export function toTaggedId(meta: HasTagName, id: IdType | undefined): TaggedId | undefined;
export function toTaggedId(meta: HasTagName, id: IdType | undefined): TaggedId | undefined {
  // This seems odd, but is covered by a unit test, so I guess we need it?
  return id === "" ? undefined : tagId(meta, id);
}

/** Similar to `toTaggedId`, but we accept an entity for handling relations to not-yet-saved entities. */
export function ensureTagged<T extends Entity>(
  meta: HasTagName,
  value: T | string | number | undefined,
): T | TaggedId | undefined {
  return isEntity(value) ? value : toTaggedId(meta, value);
}

/** Tags a potentially untagged id, while our API inputs still accept either tagged or untagged ids. */
export function tagId(meta: HasTagName, id: string | number): string;
export function tagId(cstr: EntityConstructor<any>, id: string | number): string;
export function tagId(meta: HasTagName, id: string | number | null | undefined): string | undefined;
export function tagId(cstr: EntityConstructor<any>, id: string | number | null | undefined): string | undefined;
export function tagId(
  metaOrCstr: HasTagName | EntityConstructor<any>,
  id: string | number | null | undefined,
): string | undefined {
  const meta = metadata(metaOrCstr);
  const tag = meta.tagName;
  if (typeof id === "number") {
    return `${tag}${tagDelimiter ?? ""}${id}`;
  }
  if (id === null || id === undefined) {
    return undefined;
  }
  if (tagDelimiter === undefined || legacyTagDelimiter !== undefined) {
    const match = parseNumericId(id, meta);
    if (match) return formatNumericId(id, match);
  }
  if (tagDelimiter === undefined) return `${tag}${id}`;
  // Avoid using includes/split, for a faster indexOf + length + startsWith
  const delimiterIndex = id.indexOf(tagDelimiter);
  if (delimiterIndex !== -1) {
    if (delimiterIndex !== tag.length || !id.startsWith(tag)) {
      throw new Error(`Invalid tagged id, expected tag ${tag}, got ${id}`);
    }
    return id;
  }
  return `${tag}${tagDelimiter}${id}`;
}

/** Adds the tag prefixes. */
export function tagIds(meta: HasTagName, keys: readonly (string | number)[]): readonly string[];
export function tagIds(cstr: EntityConstructor<any>, keys: readonly (string | number)[]): readonly string[];
export function tagIds(
  metaOrCstr: HasTagName | EntityConstructor<any>,
  keys: readonly (string | number)[],
): readonly string[] {
  return keys.map((k) => tagId(metaOrCstr as any, k));
}

export function deTagId(meta: HasTagName, id: string | number): string;
export function deTagId(meta: HasTagName, id: string | number | undefined): string | undefined;
export function deTagId(entity: Entity): string;
export function deTagId(entityOrMeta: Entity | HasTagName, id?: string | number): string | undefined {
  const meta = entityOrMeta instanceof BaseEntity ? getMetadata(entityOrMeta) : (entityOrMeta as HasTagName);
  id = id ?? (entityOrMeta as Entity).id;
  return id === undefined ? undefined : keyToNumber(meta, id).toString();
}

/** Removes the tag prefixes so we can use the keys for SQL operations. */
export function deTagIds(meta: HasTagName, keys: readonly string[]): readonly string[] {
  const deTagged = Array(keys.length);
  for (let i = 0; i < keys.length; i++) deTagged[i] = deTagId(meta, keys[i]);
  return deTagged;
}

/** Removes the tag prefixes so we can use the keys for SQL operations. */
export function unsafeDeTagIds(keys: readonly string[]): readonly string[] {
  const deTagged = Array(keys.length);
  for (let i = 0; i < keys.length; i++) {
    if (tagDelimiter === undefined || legacyTagDelimiter !== undefined) {
      const match = parseNumericId(keys[i]);
      deTagged[i] = match ? keys[i].slice(match.keyStart) : undefined;
    } else {
      const delimiterIndex = keys[i].indexOf(tagDelimiter);
      deTagged[i] = delimiterIndex === -1 ? undefined : keys[i].slice(delimiterIndex + tagDelimiter.length);
    }
  }
  return deTagged;
}

/** Given a tagged id, returns its tag. */
export function tagFromId(id: string): string {
  // Client IDs use # regardless of the configured database-ID delimiter.
  const hash = id.indexOf(clientIdTag);
  if (hash !== -1) return id.slice(0, hash);
  if (tagDelimiter === undefined || legacyTagDelimiter !== undefined) {
    return parseNumericId(id)?.tag ?? fail(`Unknown tagged id format: "${id}"`);
  }
  const delimiterIndex = id.indexOf(tagDelimiter);
  return delimiterIndex > 0 && delimiterIndex + tagDelimiter.length < id.length
    ? id.slice(0, delimiterIndex)
    : fail(`Unknown tagged id format: "${id}"`);
}

/** Returns the metadata needed to format an id. */
function metadata(metaOrCstr: HasTagName | EntityConstructor<any>): HasTagName {
  return typeof metaOrCstr === "function" ? getMetadata(metaOrCstr) : metaOrCstr;
}

type NumericId = { tag: string; delimiter: string; keyStart: number };

/**
 * Parses slug IDs and IDs from either deployment during a migration.
 *
 * Returns undefined for raw keys and unknown formats. Throws if the tag belongs to a different entity than `meta` expects.
 */
function parseNumericId(id: string, meta?: HasTagName): NumericId | undefined {
  const tagEnd = lettersEnd(id);
  const keyStart = slugKeyStart(id, tagEnd);
  if (keyStart === -1) return undefined;
  const tag = id.slice(0, tagEnd);
  if (meta && tag !== meta.tagName) {
    throw new Error(`Invalid tagged id, expected tag ${meta.tagName}, got ${id}`);
  }
  return { tag, delimiter: id.slice(tagEnd, keyStart), keyStart };
}

/**
 * Returns where the key of a tagged id starts, i.e. 2 for `b:123` and 4 for the slug `book123`.
 *
 * Returns -1 if `id` is not a tagged id in the current or legacy format, i.e. for a client id.
 * This function does not validate the key, i.e. `b:` returns 2. The one exception is when slugs or
 * a legacy delimiter are configured: then the key must be all digits, or this returns -1.
 */
export function taggedKeyStart(id: string): number {
  if (tagDelimiter === undefined || legacyTagDelimiter !== undefined) return slugKeyStart(id, lettersEnd(id));
  const delimiterIndex = id.indexOf(tagDelimiter);
  return delimiterIndex <= 0 ? -1 : delimiterIndex + tagDelimiter.length;
}

/** Returns the length of the leading ASCII letters of `id`, which is where a slug's tag ends. */
function lettersEnd(id: string): number {
  // Count leading ASCII letters: A–Z (65–90) and a–z (97–122).
  let tagEnd = 0;
  while (tagEnd < id.length) {
    const code = id.charCodeAt(tagEnd);
    const isLetter = (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
    if (!isLetter) break;
    tagEnd++;
  }
  return tagEnd;
}

/**
 * Returns where the key of `id` starts. Returns -1 unless `id` is a tag, followed by the current
 * or legacy delimiter, followed by one or more digits. `tagEnd` is `lettersEnd(id)`.
 *
 * I.e. `book:001` and `book001` both have tagEnd = 4. Their keys start at 5 and 4, respectively.
 */
function slugKeyStart(id: string, tagEnd: number): number {
  if (tagEnd === 0) return -1;

  // The key must contain at least one ASCII digit (48–57).
  let keyStart = id.length;
  while (keyStart > tagEnd) {
    const code = id.charCodeAt(keyStart - 1);
    if (code < 48 || code > 57) break;
    keyStart--;
  }
  if (keyStart === id.length) return -1;

  // Scanning from both ends isolates the exact delimiter, even if one delimiter is a prefix of the other.
  // I.e. for `book:001`, the delimiter is `:`, and it must equal the current or the legacy delimiter exactly.
  const delimiterLength = keyStart - tagEnd;
  const delimiter = tagDelimiter ?? "";
  const isCurrent = delimiterLength === delimiter.length && id.startsWith(delimiter, tagEnd);
  const isLegacy =
    legacyTagDelimiter !== undefined &&
    delimiterLength === legacyTagDelimiter.length &&
    id.startsWith(legacyTagDelimiter, tagEnd);
  return isCurrent || isLegacy ? keyStart : -1;
}

/** Reuses current IDs and copies legacy keys as text to preserve leading zeros and bigint precision. */
function formatNumericId(id: string, match: NumericId): string {
  const delimiter = tagDelimiter ?? "";
  return match.delimiter === delimiter ? id : `${match.tag}${delimiter}${id.slice(match.keyStart)}`;
}

/** Returns whether `id` has the tag and database id shape required by `meta`. */
function isTaggedIdForMeta(meta: HasTagName, id: string): boolean {
  if (tagDelimiter === undefined || legacyTagDelimiter !== undefined) {
    return parseNumericId(id)?.tag === meta.tagName;
  }
  const delimiterIndex = id.indexOf(tagDelimiter);
  if (delimiterIndex === -1) return false;
  const tag = id.slice(0, delimiterIndex);
  const untaggedId = id.slice(delimiterIndex + tagDelimiter.length);
  if (meta.tagName !== tag) return false;
  switch (meta.idDbType) {
    case "int":
    case "bigint":
      return !Number.isNaN(Number(untaggedId));
    case "uuid":
      return uuidIshId.test(untaggedId);
    case "text":
      return true;
    default:
      return assertNever(meta.idDbType);
  }
}

/** Returns whether `id` has a non-empty tag and value separated by the configured delimiter. */
function hasTagDelimiter(id: string): boolean {
  if (tagDelimiter === undefined) return false;
  const delimiterIndex = id.indexOf(tagDelimiter);
  return delimiterIndex > 0 && delimiterIndex + tagDelimiter.length < id.length;
}
