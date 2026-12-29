import type { Entity } from "src/Entity.ts";
import { isSoftDeleted } from "src/fields.ts";
import { EMPTY_FROZEN } from "src/utils.ts";

/**
 * Selects `src`'s members for a `.get` or `.getWithDeleted` view without copying arrays when every member stays.
 *
 * Returns `EMPTY_FROZEN` when empty, `src` directly when it is an array with no hidden/deleted members,
 * or a fresh exact-sized array otherwise. Callers must freeze `src` or copy it before mutating it.
 */
export function selectCollectionView<U extends Entity>(
  src: readonly U[] | Set<U>,
  withDeleted: boolean,
  includeSoftDeleted: boolean,
): readonly U[] {
  if (src instanceof Set) {
    if (src.size === 0) return EMPTY_FROZEN;
    return withDeleted ? [...src] : filterDeletedSet(src, includeSoftDeleted);
  }
  if (src.length === 0) return EMPTY_FROZEN;
  if (withDeleted) return src;
  return filterDeletedArray(src, includeSoftDeleted);
}

/**
 * Returns `src` directly when every member stays, `EMPTY_FROZEN` when `isHidden` hides every member,
 * or a fresh exact-sized array of kept members.
 */
function filterDeletedArray<U extends Entity>(src: readonly U[], includeSoftDeleted: boolean): readonly U[] {
  const len = src.length;
  for (let i = 0; i < len; i++) {
    if (isHidden(src[i], includeSoftDeleted)) {
      // Every member before `i` stays. I.e. for `[b1, b2, deletedB3, b4]`, `i = 2` so `kept` starts at 2.
      // Count remaining kept members first so we allocate an exact-sized array instead of a V8 `.push()` buffer.
      let kept = i;
      for (let j = i + 1; j < len; j++) {
        if (!isHidden(src[j], includeSoftDeleted)) kept++;
      }
      if (kept === 0) return EMPTY_FROZEN;
      const result = new Array<U>(kept);
      for (let j = 0; j < i; j++) result[j] = src[j];
      let out = i;
      for (let j = i + 1; j < len; j++) {
        if (!isHidden(src[j], includeSoftDeleted)) result[out++] = src[j];
      }
      return result;
    }
  }
  return src;
}

/** Copies kept members from `src` into a fresh array, or returns `EMPTY_FROZEN` when `isHidden` hides every member. */
function filterDeletedSet<U extends Entity>(src: ReadonlySet<U>, includeSoftDeleted: boolean): readonly U[] {
  let kept = 0;
  for (const e of src) {
    if (!isHidden(e, includeSoftDeleted)) kept++;
  }
  if (kept === 0) return EMPTY_FROZEN;
  if (kept === src.size) return [...src];
  const result = new Array<U>(kept);
  let i = 0;
  for (const e of src) {
    if (!isHidden(e, includeSoftDeleted)) result[i++] = e;
  }
  return result;
}

/** Returns whether a `.get` view omits `entity`. */
function isHidden(entity: Entity, includeSoftDeleted: boolean): boolean {
  return entity.isDeletedEntity || (!includeSoftDeleted && isSoftDeleted(entity));
}

/** Maps an array or `Set` of entities with `findEntity` into a fresh array, or returns `EMPTY_FROZEN` when empty. */
export function mapEntities<U extends Entity>(entities: readonly U[] | Set<U>, findEntity: (e: U) => U): readonly U[] {
  if (entities instanceof Set) {
    if (entities.size === 0) return EMPTY_FROZEN;
    const result = new Array<U>(entities.size);
    let i = 0;
    for (const e of entities) result[i++] = findEntity(e);
    return result;
  }
  if (entities.length === 0) return EMPTY_FROZEN;
  const result = new Array<U>(entities.length);
  for (let i = 0; i < entities.length; i++) result[i] = findEntity(entities[i]);
  return result;
}
