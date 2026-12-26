import { BaseEntity, getDbId } from "src/BaseEntity.ts";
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

/** A raw database key: a number for Postgres `int`, or a string for `bigint`, `uuid`, and `text`. */
export type DbId = number | string;

// I'm not entirely sure this is still necessary, but use a small subset of EntityMetadata so
// that this file doesn't have to import the type and potentially create import cycles.
type HasTagName = {
  tagName: string;
  /** The database column type, i.e. used to do `::type` casts in Postgres. */
  idDbType: "bigint" | "int" | "uuid" | "text";
};

/**
 * Normalizes a value from the database driver into a canonical `DbId`.
 *
 * Postgres drivers return `int` columns as numbers, except `nextval()` and some hand-built rows
 * that return numeric strings. Coercing `int` to `number` and `bigint`/`uuid`/`text` to `string`
 * guarantees `===` and `Map` lookups agree across hydration, sequence assignment, and writes.
 */
export function normalizeDbId(meta: Pick<HasTagName, "idDbType">, dbValue: string | number): DbId;
export function normalizeDbId(meta: Pick<HasTagName, "idDbType">, dbValue: unknown): DbId | undefined;
export function normalizeDbId(meta: Pick<HasTagName, "idDbType">, dbValue: unknown): DbId | undefined {
  if (dbValue === undefined || dbValue === null) return undefined;
  if (meta.idDbType === "int") {
    return typeof dbValue === "number" ? dbValue : Number(dbValue);
  }
  return typeof dbValue === "string" ? dbValue : String(dbValue);
}

/**
 * Converts a public/external ID (tagged, untagged, slug, legacy, or numeric) into a canonical `DbId`.
 *
 * Validates the entity tag when one is present, and treats an empty string as undefined to match `toTaggedId`.
 */
export function toDbId(meta: HasTagName, id: IdType): DbId;
export function toDbId(meta: HasTagName, id: IdType | null | undefined): DbId | undefined;
export function toDbId(meta: HasTagName, id: IdType | null | undefined): DbId | undefined {
  if (id === undefined || id === null || id === "") return undefined;
  if (typeof id === "number") return meta.idDbType === "int" ? id : String(id);
  return parseStringDbId(meta, id);
}

/** Parses a string ID (tagged, untagged, slug, or legacy) into a canonical `DbId`, validating any tag prefix. */
function parseStringDbId(meta: HasTagName, id: string): DbId {
  if (legacyTagDelimiter !== undefined) {
    // Legacy delimiters can vary per ID, so let `parseNumericId` match and validate the tag.
    const match = parseNumericId(id, meta);
    if (match) return parseDbKeySlice(meta, id, match.keyStart);
  }
  if (tagDelimiter === undefined) {
    if (meta.idDbType === "int" || meta.idDbType === "bigint") {
      const match = parseNumericId(id, meta);
      return parseDbKeySlice(meta, id, match ? match.keyStart : 0);
    }
    // Non-numeric slug IDs (UUIDs and text keys, e.g. `brbr123`) strip a single leading tag prefix.
    return parseDbKeySlice(meta, id, id.startsWith(meta.tagName) ? meta.tagName.length : 0);
  }
  const delimiterIndex = id.indexOf(tagDelimiter!);
  if (delimiterIndex === -1) return parseDbKeySlice(meta, id, 0);
  if (delimiterIndex !== meta.tagName.length || !id.startsWith(meta.tagName)) {
    throw new Error(`Invalid tagged id, expected tag ${meta.tagName}, got ${id}`);
  }
  return parseDbKeySlice(meta, id, delimiterIndex + tagDelimiter!.length);
}

/**
 * Parses a signed integer key from `id[start..]` without allocating a substring, or returns undefined
 * for empty, non-digit, leading-zero, or unsafe-integer values.
 */
export function parseIntDbId(id: string, start: number): number | undefined {
  const length = id.length;
  if (start >= length) return undefined;
  // 45 is `-`; allow negative integer keys like `a:-5`, but reject `-0` and bare `-`.
  const negative = id.charCodeAt(start) === 45;
  const digitStart = negative ? start + 1 : start;
  const digits = length - digitStart;
  // 48 is `0`. Reject empty keys and keys over 15 digits, since 16-digit values can exceed `Number.MAX_SAFE_INTEGER`.
  // Also reject `-0` and leading zeros (a lone `0` is fine) so `b:007` won't match `b:7` in `IdentityMap`.
  if (digits === 0 || digits > 15 || (id.charCodeAt(digitStart) === 48 && (digits > 1 || negative))) return undefined;

  let value = 0;
  for (let i = digitStart; i < length; i++) {
    const digit = id.charCodeAt(i) - 48;
    if (digit < 0 || digit > 9) return undefined;
    value = value * 10 + digit;
  }
  return negative ? -value : value;
}

/** Converts the untagged key slice `id[keyStart..]` into a canonical `DbId`. */
function parseDbKeySlice(meta: HasTagName, id: string, keyStart: number): DbId {
  if (meta.idDbType === "int") {
    const parsed = parseIntDbId(id, keyStart);
    // Fall back to Number() for inputs like `a:001` or invalid strings so callers see the same behavior as `keyToNumber`.
    return parsed !== undefined ? parsed : Number(keyStart === 0 ? id : id.slice(keyStart));
  }
  return keyStart === 0 ? id : id.slice(keyStart);
}

/** Converts a `DbId` to the domain entity's public `id` type (`IdOf<T>`), or returns `undefined`. */
export function dbIdToIdOf<T extends Entity>(
  meta: Pick<EntityMetadata<T>, "idType" | "idDbType" | "tagName">,
  id: DbId | undefined,
): IdOf<T> | undefined {
  if (id === undefined) return undefined;
  switch (meta.idType) {
    case "number":
      return (typeof id === "number" ? id : Number(id)) as IdOf<T>;
    case "tagged-string":
      return keyToTaggedId(meta, id) as IdOf<T>;
    case "untagged-string":
      return (typeof id === "string" ? id : String(id)) as IdOf<T>;
    default:
      return assertNever(meta.idType);
  }
}

/** Converts a tagged `id` to the domain entity's `id` type (could be a number or uuid). */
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

/** Resolves a stored m2o value (`DbId | Entity | undefined`) to its `DbId`, or `undefined` if unset or unsaved. */
export function maybeResolveToDbId(value: Entity | DbId | undefined): DbId | undefined {
  if (value === undefined) return undefined;
  return isEntity(value) ? getDbId(value) : value;
}

/**
 * Returns whether two values from the same single-target relation identify the same target,
 * treating `null` and `undefined` as equal.
 *
 * Callers must ensure both values belong to the same entity type, because `DbId`s carry no tag.
 * Distinct entity instances never match, even if both are unsaved and have no `DbId`.
 */
export function sameEntityOrDbId(a: Entity | DbId | null | undefined, b: Entity | DbId | null | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a === null || b === null) {
    return (a === undefined || a === null) && (b === undefined || b === null);
  }
  const aIsEntity = isEntity(a);
  const bIsEntity = isEntity(b);
  // `a === b` already handled the same instance; two distinct entities in one EM can't share identity.
  if (aIsEntity && bIsEntity) return false;
  const aId = aIsEntity ? getDbId(a) : a;
  const bId = bIsEntity ? getDbId(b) : b;
  return aId !== undefined && aId === bId;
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
    // UUIDs, text, and bigints are strings at the database boundary, so lie to the type system and pretend they're numbers.
    return parseStringDbId(meta, value) as number;
  } else {
    throw new Error(`Invalid key ${value}`);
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

/** Fails if any key in `keys` is untagged. */
export function assertIdsAreTagged(keys: readonly string[]): void {
  for (const key of keys) {
    if (taggedKeyStart(key) === -1) throw new Error(`Key ${key} is missing a tag`);
  }
}

// Anchored, so that one stray character anywhere in the key fails the check
const uuidIshId = /^[0-9a-z-]+$/i;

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
    return taggedKeyStart(metaOrId) !== -1;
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

/**
 * Removes the tag prefixes so we can use the keys for SQL operations.
 *
 * This is unsafe because it does not check each tag against an entity's metadata, like `deTagIds` does.
 * An id without a tag becomes `undefined`.
 */
export function unsafeDeTagIds(keys: readonly string[]): readonly string[] {
  const deTagged = Array(keys.length);
  for (let i = 0; i < keys.length; i++) {
    const keyStart = taggedKeyStart(keys[i]);
    deTagged[i] = keyStart === -1 ? undefined : keys[i].slice(keyStart);
  }
  return deTagged;
}

/** Given a tagged id, returns its tag. */
export function tagFromId(id: string): string {
  // Client IDs use # regardless of the configured database-ID delimiter.
  const hash = id.indexOf(clientIdTag);
  if (hash !== -1) return id.slice(0, hash);
  if (taggedKeyStart(id) === -1) fail(`Unknown tagged id format: "${id}"`);
  return id.slice(0, taggedTagEnd(id));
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
 * Returns -1 if `id` is not a tagged id in the current or legacy format, i.e. for a client id, or
 * for `:123` or `b:`, which lack a tag or a key.
 *
 * This function only checks that the key is not empty, i.e. `b:xyz` returns 2. The one exception is
 * when slugs or a legacy delimiter are configured: then the key must be all digits, or this returns -1.
 */
export function taggedKeyStart(id: string): number {
  if (tagDelimiter === undefined || legacyTagDelimiter !== undefined) return slugKeyStart(id, lettersEnd(id));
  const delimiterIndex = id.indexOf(tagDelimiter);
  const keyStart = delimiterIndex + tagDelimiter.length;
  return delimiterIndex <= 0 || keyStart >= id.length ? -1 : keyStart;
}

/** Returns where the tag of a tagged id ends, i.e. 1 for `b:123`. Only call this if `taggedKeyStart(id)` is not -1. */
export function taggedTagEnd(id: string): number {
  // With slugs or a legacy delimiter, we cannot tell which delimiter this id uses, but its tag is
  // always letters, so count those instead
  return tagDelimiter === undefined || legacyTagDelimiter !== undefined ? lettersEnd(id) : id.indexOf(tagDelimiter);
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
  const keyStart = taggedKeyStart(id);
  if (keyStart === -1) return false;
  if (taggedTagEnd(id) !== meta.tagName.length || !id.startsWith(meta.tagName)) return false;

  // A slug or legacy id's key is always digits, which passes every check below
  const untaggedId = id.slice(keyStart);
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
