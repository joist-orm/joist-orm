import { getInstanceData } from "src/BaseEntity.ts";
import type { Changes } from "src/changes.ts";
import { type Entity, isEntity } from "src/Entity.ts";
import {
  type EntityManagerInternalApi,
  type MaybeAbstractEntityConstructor,
  getEmInternalApi,
  isId,
} from "src/EntityManager.ts";
import {
  type EntityMetadata,
  type Field,
  type ManyToManyField,
  type ManyToOneField,
  type OneToManyField,
  type OneToOneField,
  type PolymorphicField,
  type PolymorphicFieldComponent,
  getBaseAndSelfMetas,
  getBaseMeta,
  getMetadata,
} from "src/EntityMetadata.ts";
import { isSoftDeleted } from "src/fields.ts";
import { getProperties } from "src/getProperties.ts";
import { isDeleted, stateOf } from "src/InstanceData.ts";
import { fieldExcludesSoftDeleted } from "src/loading/CompiledHintPlan.ts";
import {
  type LoadHint,
  type Loadable,
  type Loaded,
  isUnloadedM2o,
  m2oNotPeekable,
  peekUncreatedM2oField,
} from "src/loading/loadHints.ts";
import {
  type NormalizeHint,
  type SuffixSeperator,
  deepNormalizeHint,
  normalizeHint,
  suffixRe,
} from "src/normalizeHints.ts";
import { type AsyncMethod, AsyncMethodImpl, type LoadedMethod } from "src/relations/hasAsyncMethod.ts";
import { ReactiveAsyncMethodImpl } from "src/relations/hasReactiveAsyncMethod.ts";
import {
  BasePropertyImpl,
  type Collection,
  type EnumCollection,
  type LoadedCollection,
  type LoadedEnumCollection,
  type LoadedProperty,
  type LoadedReadOnlyCollection,
  type LoadedReference,
  type ManyToManyCollection,
  type OneToOneReference,
  type PolymorphicReference,
  type Property,
  PropertyImpl,
  type ReactiveGetter,
  ReactivePropertyImpl,
  type ReadOnlyCollection,
  type Reference,
} from "src/relations/index.ts";
import type { LoadedOneToOneReference } from "src/relations/OneToOneReference.ts";
import { ReactiveGetterImpl } from "src/relations/ReactiveGetter.ts";
import {
  RecursiveChildrenCollectionImpl,
  RecursiveM2mCollectionImpl,
  RecursiveParentsCollectionImpl,
} from "src/relations/RecursiveCollection.ts";
import { unloaded } from "src/relations/ReferenceSymbols.ts";
import type { FieldsOf, RelationsOf } from "src/typeMap.ts";
import { assertNever, fail, mergeNormalizedHints } from "src/utils.ts";

/** The keys in `T` that rules & hooks can react to. */
export type Reactable<T extends Entity> =
  // This will be primitives + enums + m2os
  FieldsOf<T> &
    // We include `Loadable` so that we include hasReactiveProperties,
    // which are reversable but won't be in any of our codegen types.
    Loadable<T> &
    Gettable<T> &
    SuffixedFieldsOf<T> &
    SuffixedLoadable<T> &
    SuffixedGettable<T>;

/** Finds `hasReactiveGetters` which are not "loadable" b/c they're always loaded. */
export type Gettable<T extends Entity> = {
  -readonly [K in keyof T as GettableValue<T[K]> extends never ? never : K]: GettableValue<T[K]>;
};

type GettableValue<V> = V extends ReactiveGetter<any, infer P> ? P : never;

/** The fields of `T` suffixed with `:ro` or `_ro`. */
type SuffixedFieldsOf<T extends Entity> = {
  [K in keyof FieldsOf<T> & string as `${K}${SuffixSeperator}ro`]: FieldsOf<T>[K];
};

type SuffixedLoadable<T extends Entity> = {
  [K in keyof Loadable<T> & string as `${K}${SuffixSeperator}ro`]: Loadable<T>[K];
};

type SuffixedGettable<T extends Entity> = {
  [K in keyof Gettable<T> & string as `${K}${SuffixSeperator}ro`]: Gettable<T>[K];
};

/**
 * A reactive hint of a single key, multiple keys, or nested keys and sub-hints.
 *
 * Reactive hints are different from load hints in that reactive hints include specific
 * fields to react against, while load hints contain only relations, collections, and async
 * properties to preload.
 */
export type ReactiveHint<T extends Entity> =
  | (keyof Reactable<T> & string)
  | ReadonlyArray<keyof Reactable<T> & string>
  | NestedReactiveHint<T>;

export type NestedReactiveHint<T extends Entity> = {
  [K in keyof Reactable<T>]?: Reactable<T>[K] extends infer U extends Entity ? ReactiveHint<U> : {};
};

/** Given an entity `T` that is being reacted with hint `H`, mark only the `H` attributes visible & populated. */
export type Reacted<T extends Entity, H> = Entity & {
  [K in keyof NormalizeHint<H> & keyof T]: T[K] extends OneToOneReference<any, infer U>
    ? LoadedOneToOneReference<T, Entity & Reacted<U, NormalizeHint<H>[K]>>
    : // Add an explicit check for PolymorphicReference because it can add `PolymorphicReference &` which gives access to `idIfSet`
      // ...although maybe LoadedReference should just have `idIfSet` in it as well? LoadedOneToOneReference does...
      T[K] extends PolymorphicReference<any, infer U, infer N>
      ? PolymorphicReference<T, U, N> & LoadedReference<T, Entity & Reacted<U, NormalizeHint<H>[K]>, N>
      : T[K] extends Reference<any, infer U, infer N>
        ? LoadedReference<T, Entity & Reacted<U, NormalizeHint<H>[K]>, N>
        : T[K] extends EnumCollection<any, infer E>
          ? LoadedEnumCollection<T, E>
          : T[K] extends Collection<any, infer U>
            ? LoadedCollection<T, Entity & Reacted<U, NormalizeHint<H>[K]>>
            : T[K] extends ReadOnlyCollection<any, infer U>
              ? LoadedReadOnlyCollection<T, Entity & Reacted<U, NormalizeHint<H>[K]>>
              : T[K] extends Property<any, infer V>
                ? LoadedProperty<any, V>
                : T[K] extends AsyncMethod<any, infer A, infer V>
                  ? T[K] & LoadedMethod<T, A, V>
                  : T[K];
} & {
  readonly idDb: T["idDb"];
  /**
   * Gives reactive rules & fields a way to get the full entity if they really need it.
   *
   * This should be used carefully b/c it will side-step the reactive system, and instead
   * reactive rules & fields should explicitly declare access to the fields they need, which
   * will then allow accessing the field via the `Reacted<Author, ...>` type.
   */
  fullNonReactiveAccess: Loaded<T, H>;
  /** Allow detecting if a reactive change is due to nuances like `hasUpdated` or `hasChanged`. */
  changes: Changes<T, keyof (FieldsOf<T> & RelationsOf<T>), keyof NormalizeHint<H>>;
} & MaybeTransientFields<T>;

/** Allow returning reacted entities from `hasReactiveReference`. */
export type MaybeReactedEntity<V> = V extends Entity ? { fullNonReactiveAccess: V } : V;

/**
 * Allow returning reacted entities from `hasReactiveProperty`.
 *
 * The `MaybeReactedEntity` is used by `hasReactiveReference` which already has `undefined | never`
 * broken out as a separate generic; `hasReactiveProperty` does not, and so this type conditionally
 * pulls `undefined` out first, and then defers to `MaybeReactedEntity`.
 */
export type MaybeReactedPropertyEntity<V> = V extends (infer V1 extends Entity) | undefined
  ? MaybeReactedEntity<V1> | undefined
  : MaybeReactedEntity<V>;

/**
 * A reactive hint that only allows fields immediately on the entity, i.e. no nested hints.
 *
 * This is used by `ReactiveGetter`s to guarantee that their lambda functions will
 * always be `.get`-able and hence not need loading.
 */
export type ShallowReactiveHint<T extends Entity> =
  | (keyof FieldsOf<T> & string)
  | ReadonlyArray<keyof FieldsOf<T> & string>;

/** If the domain model has transient fields, allow reactive behavior to see it, i.e. don't run validation rules for special operations. */
export type MaybeTransientFields<T> = "transientFields" extends keyof T
  ? { transientFields: T["transientFields"] }
  : {};

/**
 * Takes a reactive hint and returns the `ReactiveTarget`s that, should they change, need to
 * walk back to this watching reactable.
 *
 * @param rootType The original type that contained the reactive rule/field, used for helpful error messages
 * @param entityType The current entity of the step we're walking
 * @param hint The current hint we're walking
 * @param reactForOtherSide the name of our FK column, if the previous collection needs to react to our FK changing
 * @param isFirst
 */
export function reverseReactiveHint<T extends Entity>(
  rootType: MaybeAbstractEntityConstructor<T>,
  entityType: MaybeAbstractEntityConstructor<T>,
  hint: ReactiveHint<T>,
  reactForOtherSide?: string,
  reactForOtherSideIsReadOnly?: "field-read-only" | "hint-read-only" | false,
  isFirst: boolean = true,
): ReactiveTarget[] {
  const meta = getMetadata(entityType);
  // We group this `entityType`'s fields by how Joist reacts when they change (see `ReactiveTarget.kind`).
  // I.e. on `BookReview`, `rating` goes in `fields`, `book` goes in `immutableFields`, and `rating_ro` puts
  // `rating` in `readOnlyFields`.
  const fields: string[] = [];
  const immutableFields: string[] = [];
  const readOnlyFields: string[] = [];
  const maybeRecursive: ReactiveTarget[] = [];

  // If the hint before us was a collection, i.e. { books: ["title"] }, besides just reacting
  // to our `title` changing, `reactForOtherSide` tells us to react to our `author` field as well.
  if (reactForOtherSide) {
    const [fk, deletedAt] = membershipFields(meta, reactForOtherSide);
    const fkFields =
      reactForOtherSideIsReadOnly === "hint-read-only"
        ? readOnlyFields
        : reactForOtherSideIsReadOnly === "field-read-only"
          ? immutableFields
          : fields;
    fkFields.push(fk);
    // Only the FK has `cannotBeUpdated`. Callers can still soft-delete an existing child to remove it from the
    // collection, so `deletedAt` stays in `fields` unless the hint itself used `_ro`.
    if (deletedAt) (reactForOtherSideIsReadOnly === "hint-read-only" ? readOnlyFields : fields).push(deletedAt);
  }

  // Look through the hint for our own fields, i.e. `["firstName", "lastName]`, and nested hints like `{ books: "title" }`.
  const subHintTargets: ReactiveTarget[] = Object.entries(normalizeHint(hint)).flatMap(([keyMaybeSuffix, subHint]) => {
    return reverseSubHint(
      rootType,
      entityType,
      hint,
      meta,
      // We pass all three lists so `reverseSubHint` can append each field on this entity to the matching list.
      fields,
      immutableFields,
      readOnlyFields,
      maybeRecursive,
      keyMaybeSuffix, // maybeSuffix = might end with `_ro` like `name_ro`
      subHint,
    );
  });

  const myTargets: ReactiveTarget[] = [];
  // If any of our primitives (or m2o fields) change, establish a reactive path from "here" (entityType)
  // that is initially empty (path: []) but will have paths layered on by upstream callers
  if (fields.length > 0 || isFirst || reactForOtherSideIsReadOnly === "field-read-only") {
    myTargets.push({ kind: "update", entity: entityType, fields, path: [] });
  }
  // We keep immutable fields separate from `_ro` fields so `ReactionsManager` still reacts when a hook sets
  // them on a new entity (see `#shouldReact`).
  if (immutableFields.length > 0) {
    myTargets.push({ kind: "immutable", entity: entityType, fields: immutableFields, path: [] });
  }
  // Read-only fields do not trigger async reactions, but `CacheManager` needs them
  // to clear cached values when those fields change in the same EM.
  if (readOnlyFields.length > 0) {
    myTargets.push({ kind: "read-only", entity: entityType, fields: readOnlyFields, path: [] });
  }

  return [...myTargets, ...maybeRecursive, ...subHintTargets];
}

function reverseSubHint(
  rootType: MaybeAbstractEntityConstructor<any>,
  entityType: MaybeAbstractEntityConstructor<any>,
  hint: any,
  meta: EntityMetadata,
  fields: string[],
  immutableFields: string[],
  readOnlyFields: string[],
  maybeRecursive: ReactiveTarget[],
  keyMaybeSuffix: string,
  subHint: any,
): ReactiveTarget[] {
  const key = keyMaybeSuffix.replace(suffixRe, "");
  const field = meta.allFields[key];
  const hasReadOnlySuffix = !!keyMaybeSuffix.match(suffixRe);
  // If the hint puts `_ro` on an immutable field, we treat it as read-only because the caller asked us not to react.
  const _fields = hasReadOnlySuffix ? readOnlyFields : field?.immutable ? immutableFields : fields;
  if (field) {
    switch (field.kind) {
      case "m2o": {
        // If this is a ReactiveReference, maybe we do something different?
        _fields.push(field.fieldName);
        const otherMeta = field.otherMetadata();
        // If this is a ReactiveReference, it won't have an "other" side, which is fine if:
        // - we're only reacting to the RR value itself (and have no sub-hints), or
        // - all of our sub-hints are read-only
        const otherField = otherMeta.allFields[field.otherFieldName];
        if (!otherField && !isAllReadOnly(subHint)) {
          throw new Error(
            `Invalid hint in ${rootType.name}.ts, we don't currently support reacting through ReactiveReferences, ${JSON.stringify(hint)}`,
          );
        }
        return reverseReactiveHint(rootType, otherMeta.cstr, subHint, undefined, false, false).map(
          appendPath(maybeAddTypeFilterSuffix(meta, field)),
        );
      }
      case "poly": {
        _fields.push(field.fieldName);
        // A poly is basically multiple m2os glued together, so copy/paste the `case m2o` code
        // above but do it for each component FK, and glue them together.
        return field.components.flatMap((comp) => {
          return reverseReactiveHint(rootType, comp.otherMetadata().cstr, subHint, undefined, false, false).map(
            appendPath(maybeAddTypeFilterSuffix(meta, comp)),
          );
        });
      }
      case "m2m": {
        // While o2m and o2o can watch for just FK changes by passing `reactForOtherSide` (the FK lives in the other
        // table), for m2m reactivity we push the collection name into the reactive hint, because it's effectively
        // "the other/reverse side", and JoinRows will trigger `queueDownstreamReactables` explicitly, instead of
        // `setField` which handles regular/non-m2m mutations.
        _fields.push(field.fieldName);
        const otherMeta = field.otherMetadata();
        const otherFieldName = maybeAddTypeFilterSuffix(meta, field);
        // For m2m, don't watch the opposite m2m collection (that causes over-reactivity), but still watch
        // `deletedAt` when this m2m hides soft-deleted members so membership stays accurate on soft-delete.
        const deletedAt =
          field.softDeletes !== "include" || field.derived
            ? getBaseMeta(otherMeta).timestampFields?.deletedAt
            : undefined;
        return reverseReactiveHint(
          rootType,
          otherMeta.cstr,
          subHint,
          deletedAt,
          hasReadOnlySuffix ? "hint-read-only" : false,
          false,
        ).map(appendPath(otherFieldName));
      }
      case "o2m":
      case "o2o": {
        const isOtherReadOnly = field.otherMetadata().allFields[field.otherFieldName].immutable;
        const otherFieldName = maybeAddTypeFilterSuffix(meta, field);
        // This is not a field, but we want our reverse side to be reactive, so pass reactForOtherSide.
        // Note we intentionally don't implicitly watch `o2m.orderBy`: most rules/RFs (e.g. counts/sums) don't
        // depend on sort order, so order-sensitive hints should list the sort field explicitly.
        return reverseReactiveHint(
          rootType,
          field.otherMetadata().cstr,
          subHint,
          // `CacheManager` watches `otherFieldName` to clear caches when that owning field changes.
          // So we always emit a target that includes `otherFieldName`.
          field.otherFieldName,
          // We can have three outcomes:
          // - kind=update fields=[otherFieldName] (normal behavior)
          // - kind=update fields=[] + kind=immutable fields=[otherFieldName] (isOtherReadOnly)
          // - kind=read-only fields=[otherFieldName] (hint has `_ro`)
          hasReadOnlySuffix ? "hint-read-only" : isOtherReadOnly ? "field-read-only" : false,
          false,
        ).map(appendPath(otherFieldName));
      }
      case "primaryKey":
      case "primitive":
      case "enum":
        if (!_fields.includes(key)) _fields.push(key);
        return [];
      case "m2mEnum":
        // An enum m2m is a leaf of enum codes (no "other side" entity to recurse into); like a m2m,
        // `JoinRows` calls `queueDownstreamReactables` explicitly when its membership changes.
        _fields.push(key);
        return [];
      default:
        throw new Error(`Invalid hint in ${rootType.name}.ts hint ${JSON.stringify(hint)}`);
    }
  } else {
    // We only need to look for ReactiveProperties here, because ReactiveFields & ReactiveReferences
    // have underlying primitive fields that, when/if they change, will be handled in the ^ code.
    //
    // I.e. we specifically don't need to handle RFs & RRs ^, because the EntityManager.flush loop will
    // notice their primitive values changing, and kicking off any downstream reactive fields as necessary.
    const p = getProperties(meta)[key];
    if (p instanceof AsyncMethodImpl || p instanceof ReactiveAsyncMethodImpl) {
      if (hasReadOnlySuffix) return [];
      if (p instanceof AsyncMethodImpl) {
        throw new Error(
          `Method ${key} cannot be used in reactive hints in ${rootType.name}.ts; use hasReactiveAsyncMethod instead`,
        );
      }
      return reverseReactiveHint(rootType, meta.cstr, p.reactiveHint, undefined, false, false);
    } else if (p instanceof PropertyImpl || p instanceof ReactivePropertyImpl) {
      // When a hint marks a property read-only with `_ro`, skip its whole hint.
      // Callers can then reference a non-reactive `hasProperty` with `_ro` without triggering the error below.
      if (hasReadOnlySuffix) return [];
      if (p instanceof PropertyImpl) {
        throw new Error(
          `Property ${key} cannot be used in reactive hints in ${rootType.name}.ts hint ${JSON.stringify(
            hint,
          )}, please use hasReactiveProperty instead`,
        );
      }
      return reverseReactiveHint(rootType, meta.cstr, p.reactiveHint, undefined, false, false);
    } else if (p instanceof ReactiveGetterImpl) {
      // If the field is marked as readonly, then we can assume that applies to its entire hint as well and can
      // simply omit it.
      if (hasReadOnlySuffix) return [];
      return reverseReactiveHint(rootType, meta.cstr, p.reactiveHint, undefined, false, false);
    } else if (p instanceof RecursiveParentsCollectionImpl) {
      // I.e. if this is `Author.mentorsRecursive`:
      // - fieldName=mentorsRecursive (being watched by the caller)
      // - otherFieldName=menteesRecursive (our reversal for walking down)
      // - m2oFieldName = mentor
      //
      // Note that "reversing parents" is generally easier, b/c when the tree changes, any given node can
      // still "walk down" to find its children w/the "current value" childrenRecursive; and any just-now
      // orphaned parents will themselves trigger their own childrenRecursive changes (i.e. we do not need
      // any "old reference value" / "new reference value" handling).
      //
      // I.e. given a tree of `A is mentor of B is mentor of C`, when B changes mentors, and we need to
      // "walk to all affected/children mentees, so they can observe their new mentorsRecursive", merely
      // walking down from (b itself & it's mentees) will find all affected mentees.
      const { otherFieldName, m2oFieldName } = p;
      // When a mentor.firstName/etc field changes, walk to its transitive children (through otherFieldName)
      // via the `return reverseReactiveHint` line below.
      //
      // But if the `author.mentor` field itself changes, we ourselves are also "a new mentee" of the mentor, so
      // do `fields.push(m2oFieldName)` to notify our direct reactable (a new mentee), and then our transitive
      // children/mentees. This avoids going "up to the mentor, and walking down all of his mentees", which would go
      // through our siblings, which would not have changed/need reactivity.
      _fields.push(m2oFieldName);
      maybeRecursive.push({
        kind: hasReadOnlySuffix ? "read-only" : "update",
        entity: entityType,
        fields: membershipFields(meta, m2oFieldName),
        path: [otherFieldName],
      });
      // Any reactables who were watching `parentsRecursive`, we'll back down to by going through `childrenRecursive`
      return reverseReactiveHint(rootType, entityType, subHint, undefined, false).map(appendPath(otherFieldName));
    } else if (p instanceof RecursiveChildrenCollectionImpl) {
      const { otherFieldName, o2mFieldName } = p;
      // I.e. this is `Author.menteesRecursive`
      // - fieldName=menteesRecursive` (being watched by the caller)
      // - otherFieldName=mentorsRecursive` (our reversal for walking up)
      // - The o2m's otherFieldName gives us the FK field (e.g., "mentor") on the child entity.
      //
      // Note that "reversing children" is trickier than reversing parents, b/c when the tree changes,
      // we need to consider both "old reference value" and "new reference value" scenarios.
      const o2mField = meta.allFields[o2mFieldName] as OneToManyField | OneToOneField;
      const m2oFieldName = o2mField.otherFieldName;
      _fields.push(m2oFieldName);
      maybeRecursive.push({
        kind: hasReadOnlySuffix ? "read-only" : "update",
        entity: entityType,
        fields: membershipFields(meta, m2oFieldName), // i.e. parent
        path: [otherFieldName], // i.e. parentsRecursive to tell them "observe your new childrenRecursive"
      });
      // Any reactables who were watching `childrenRecursive`, we'll up to by going through `parentsRecursive`
      return reverseReactiveHint(rootType, entityType, subHint, undefined, false).map(appendPath(otherFieldName));
    } else if (p instanceof RecursiveM2mCollectionImpl) {
      // I.e. if this is `User.parentsRecursive`:
      // - fieldName=parentsRecursive (being watched by the caller)
      // - otherFieldName=childrenRecursive (our reversal for walking down)
      // - m2mFieldName=parents (the underlying m2m collection)
      //
      // For m2m recursive, the "change signal" is when join rows are added/removed, so we push
      // the m2m collection name into fields (like regular m2m handling). To find affected entities
      // that are watching `parentsRecursive`, we walk through `childrenRecursive` (the reverse direction).
      const { otherFieldName, m2mFieldName } = p;
      // When a join row changes (e.g. parents collection is mutated), notify both this entity
      // and its transitive children/parents via otherFieldName
      _fields.push(m2mFieldName);
      maybeRecursive.push({
        kind: hasReadOnlySuffix ? "read-only" : "update",
        entity: entityType,
        fields: membershipFields(meta, m2mFieldName),
        path: [otherFieldName],
      });
      // Any reactables who were watching this recursive collection, we'll reach via the other direction
      return reverseReactiveHint(rootType, entityType, subHint, undefined, false).map(appendPath(otherFieldName));
    } else {
      throw new Error(`Invalid hint in ${rootType.name}.ts ${JSON.stringify(hint)}`);
    }
  }
}

function maybeAddTypeFilterSuffix(
  meta: EntityMetadata,
  field: ManyToOneField | OneToManyField | ManyToManyField | OneToOneField | PolymorphicFieldComponent,
): string {
  const otherField = field.otherMetadata().allFields[field.otherFieldName];
  if (!otherField) {
    // This is usually an error, unless if its ReactiveReference which we don't create o2m-s for
    const isReactiveReference = "kind" in field && field.kind === "m2o" && field.derived === "async";
    if (!isReactiveReference) fail(`No field ${field.otherMetadata().type}.${field.otherFieldName}`);
    return field.otherFieldName;
  }
  // If we're Foo, and the other field (which we'll traverse back from at runtime) is actually
  // a poly FK pointing back to multiple `owner=Foo | Bar | Zaz`, add a suffix of `@Foo` so
  // that any runtime traversal that hit `owner` and see a `Bar | Zaz` will stop.
  const nextFieldIsPoly = otherField.kind === "poly";
  // If we're a SubType, and the other field points to our base type, assume there might be
  // SubType-specific fields in the path so far, so tell the other side to only walk back through
  // us if its value is actually a SubType.
  const nextFieldPointsToBaseType =
    !!meta.baseType && otherField.kind !== "poly" && (otherField as any).otherMetadata().cstr !== meta.cstr;
  return nextFieldIsPoly || nextFieldPointsToBaseType ? `${field.otherFieldName}@${meta.type}` : field.otherFieldName;
}

/**
 * Walks `reverseHint` for every entity in `entities`.
 *
 * I.e. given `[book1, book2]` and `["author", 'publisher"]`, will return all the books' authors' publishers.
 *
 * Note that for references (and only references), we walk both through "the current value"
 * and prior values remembered in `referenceHistory`. This is fundamentally because references are the true "owner"
 * of the relation, while collections are derived.
 *
 * For example, with reversals walking through collections:
 *
 * - Given a hint `book: { author: firstName }`
 * - Which reverses to `author[firstName] -> books`
 * - When we walk through `a1.books`, we use only the current value, which might have only `[b2]` in it.
 * - We don't need to worry about "the old a1.books" value, which might have previously had `[b1]` in it,
 *   because the `b1.author` changing authors (from `a1` to `a2`) will trigger its own reactivity.
 *
 * Contrast with reversals walking through references:
 *
 * - Given a hint `author: { books: "title" }`
 * - Which reverses to `book[title] -> author`
 * - When we traverse through `b1.author`, we use both the current value and remembered values, so that both
 *   "our prior authors" and "our new author" see their latest `author.books` collection values.
 *
 * Delete cleanup runs before reverse hints are walked, so the current relation value may already be unset by the
 * time we get here. For persisted entities, `cleanupOnEntityDeleted` clears the owning FK via `setField`, which
 * remembers the prior FK in `referenceHistory`; this lets us still find the old owner. For collection reversals
 * this is enough because collections are derived from the owning FK: removing `b1` from `a1.books` is represented
 * by `b1.author` changing, not by an independent "old books" snapshot.
 *
 * References can also have transient values during a unit of work, i.e. a ReactiveField might observe `b1.author=a2`
 * before the final flush changes it to `a3`. `setField` remembers both original and transient reference values
 * separately from `originalData`, and we walk them in addition to the current value.
 */
export function followReverseHint(
  entities: Iterable<Entity>,
  reverseHint: string[],
  startIndex = 0,
): Set<Entity> | Promise<Set<Entity>> {
  // Reuse a caller-supplied Set directly because each hop builds a new `next` Set and never mutates `current`.
  let current = entities instanceof Set ? entities : new Set(entities);
  // Intentionally a plain function instead of an `async function`: even without hitting `await`, an `async function`
  // still allocates a Promise and forces callers through `Promise.all` and a microtask tick. Returning `Set` directly
  // when every hop resolves in memory lets callers skip those allocations.
  for (let p = startIndex; p < reverseHint.length; p++) {
    if (current.size === 0) return current;
    const next = stepReverseHint(current, reverseHint[p]);
    if (next instanceof Promise) {
      return next.then((resolved) => followReverseHint(resolved, reverseHint, p + 1));
    }
    current = next;
  }
  return current;
}

/**
 * Walks one hop of a reverse hint across `current`, returning a `Set` synchronously when every entity
 * resolves in memory.
 */
function stepReverseHint(current: Set<Entity>, hop: string): Set<Entity> | Promise<Set<Entity>> {
  // Use `indexOf` instead of `hop.split("@")` to avoid allocating an array when a hop omits a `@Type` suffix.
  const at = hop.indexOf("@");
  const fieldName = at === -1 ? hop : hop.slice(0, at);
  const viaType = at === -1 ? undefined : hop.slice(at + 1);
  const next = new HopResults(viaType);

  // Cache field metadata across consecutive entities of the same type; most hops visit one concrete type.
  let api: EntityManagerInternalApi | undefined;
  let lastMeta: EntityMetadata | undefined;
  let lastField: Field | undefined;
  let lastM2oColumnName: string | undefined;
  let lastM2oOtherMeta: EntityMetadata | undefined;

  try {
    // Each hop can cross a reference or a collection.
    for (const c of current) {
      const data = getInstanceData(c);
      const meta = data.metadata;
      if (meta !== lastMeta) {
        lastMeta = meta;
        lastField = meta.allFields[fieldName];
        if (lastField?.kind === "m2o" && !lastField.derived && !lastField.assertUnchanged) {
          lastM2oColumnName = lastField.serde.columns[0].columnName;
          lastM2oOtherMeta = lastField.otherMetadata();
        } else {
          lastM2oColumnName = undefined;
          lastM2oOtherMeta = undefined;
        }
      }
      const field = lastField;
      api ??= getEmInternalApi(data.em);
      let handledCurrent = false;
      let relation: any;

      if (field !== undefined) {
        switch (field.kind) {
          case "m2o": {
            // Peek non-derived m2os from the FK and identity map so we avoid allocating a reference object and a promise.
            const peeked = peekUncreatedM2oField(c, data, fieldName, field, lastM2oColumnName, lastM2oOtherMeta, api);
            if (peeked !== m2oNotPeekable && !isUnloadedM2o(peeked)) {
              // Match `ManyToOneReference.load()`, which skips hard-deleted targets and keeps soft-deleted ones.
              if (peeked !== undefined && !isDeleted(peeked)) next.add(peeked);
              handledCurrent = true;
            }
            break;
          }
          case "o2m":
          case "m2m": {
            if (field.kind === "o2m" || !field.derived) {
              // Read `loadedMembers` or `#loadedRelations` directly so we neither allocate wrappers nor build `.get` views.
              const members = api.loadedRelations.getMembers(c, field);
              if (members !== undefined) {
                next.addMembers(members, fieldExcludesSoftDeleted(field));
                handledCurrent = true;
              }
            }
            break;
          }
          case "o2o": {
            const target = api.loadedRelations.getOne(c, field, false);
            if (target !== unloaded) {
              if (target !== undefined) next.add(target);
              handledCurrent = true;
            }
            break;
          }
          case "poly":
          case "lo2m":
          case "primaryKey":
          case "primitive":
          case "enum":
          case "m2mEnum":
            // Handled by the fallback below (poly sync/async load, lo2m, etc.).
            break;
          default:
            assertNever(field);
        }
      }

      if (!handledCurrent) {
        relation = (c as any)[fieldName];
        // If `!relation`, I'd really like to `fail`, but atm we're knowingly creating invalid reversals for when
        // a ReactiveField depends on a ReactiveReference; b/c RRs lack an "other side", we cannot walk them in
        // reverse, and so for awhile we "supported" the RF -> RR pattern by relying on a totally-read-only reactive
        // hint -> dropped during reversal.
        //
        // However, we still emit read-only targets so `CacheManager` can clear these RFs when mutations
        // happen before the first flush. `CacheManager` invalidates by changed field without walking
        // reverse paths, so a missing RR reversal does not break it.
        if (!relation) continue;
        // fail(`Attempting to react for ${reactionName} for ${c.toString()}, but there is no "reverse walkable" field ${c.constructor.name}.${fieldName}`,);

        // Read loaded `poly` and non-derived `m2o` (when unpeekable) synchronously to avoid queueing a promise.
        // Derived (`ReactiveReference`, `ReactiveManyToMany`) and custom/recursive relations can report `isLoaded`
        // while stale and must still go through `.load()`. `o2m`, `o2o`, and non-derived `m2m` already handled
        // their loaded cases via `loadedRelations` above.
        if ((field?.kind === "poly" || (field?.kind === "m2o" && !field.derived)) && relation.isLoaded) {
          next.add(relation.get);
        } else {
          next.addPromise(relation.load());
        }
      }

      // If we're going from Book.author back to Author to re-validate the Author.books collection,
      // see if Book.author has changed, so we can re-validate both the old author's books and the
      // new author's books.
      // See the `followReverseHint` JSDoc for why we only need reference history for references.
      if (field && (field.kind === "m2o" || field.kind === "poly")) {
        const history = data.getReferenceHistory(fieldName);
        for (let i = 0; i < history.length; i++) {
          const resolved = resolveReferenceHistoryValue(c, field, history[i]);
          if (resolved === undefined) continue;
          if (isEntity(resolved)) next.add(resolved);
          else next.addPromise(resolved);
        }
      } else if (field?.kind === "m2m") {
        const m2m = (relation ?? stateOf(c).__relations?.[fieldName]) as ManyToManyCollection<any, any> | undefined;
        if (m2m !== undefined) {
          const joinRows = api.joinRows(m2m);
          // Include targets from removed join rows so the other side still reacts when a caller unlinks them.
          // When a caller unlinks a non-derived m2m, Joist creates relation wrappers on both sides.
          // So an uninstantiated m2m has no removed join rows, and we can skip this when `m2m` is `undefined`.
          next.add(joinRows.removedFor(m2m, c) as Entity[]);
        }
      } else if (relation instanceof RecursiveParentsCollectionImpl) {
        // Walk up the old parents.
        const { m2oFieldName } = relation;
        const m2oField = meta.allFields[m2oFieldName] as ManyToOneField;
        const history = data.getReferenceHistory(m2oFieldName);
        for (let i = 0; i < history.length; i++) {
          const oldParent = resolveReferenceHistoryValue(c, m2oField, history[i]);
          if (oldParent === undefined) continue;
          const promise = isEntity(oldParent)
            ? loadOldParentWithAncestors(oldParent, fieldName)
            : oldParent.then((resolved) => (resolved ? loadOldParentWithAncestors(resolved, fieldName) : undefined));
          next.addPromise(promise);
        }
      }
    }
  } catch (err) {
    // I.e. `book1.author` is still loading when a plugin denies `book2.author`. We never reach `finish()`,
    // so a later failure to load `book1.author` would be an unhandled rejection.
    next.ignorePending();
    throw err;
  }

  return next.finish();
}

/** Converts a normalized reactive `hint` into a load hint. */
export function convertToLoadHint<T extends Entity>(
  meta: EntityMetadata,
  hint: ReactiveHint<T>,
  allowCustomKeys = false,
): LoadHint<T> {
  const loadHint = {};
  // Process the hints individually instead of just calling Object.fromEntries so that
  // we can handle inlined reactive hints that overlap.
  for (const [keyMaybeSuffix, subHint] of Object.entries(normalizeHint(hint))) {
    let key = keyMaybeSuffix.replace(suffixRe, "");
    let field = meta.allFields[key];

    // If `allowCustomKeys` is enabled, we're probably doing `toJSON`,
    // so look for `companyId` & `companyIds` to turn into `company`
    if (!field && allowCustomKeys) {
      const realField = Object.values(meta.allFields).find((f) => f.fieldIdName === key);
      if (realField) {
        field = realField;
        key = realField.fieldName;
      }
    }

    if (field) {
      switch (field.kind) {
        case "m2m":
        case "m2o":
        case "o2m":
        case "o2o":
          mergeNormalizedHints(loadHint, { [key]: convertToLoadHint(field.otherMetadata(), subHint, allowCustomKeys) });
          break;
        case "poly": {
          // Start with `{ parent: { child@Type: hint } }` as load hints for each component
          const targets = field.components.map((comp) => {
            const meta = comp.otherMetadata();
            return { type: meta.type, hint: convertToLoadHint(meta, subHint, allowCustomKeys) };
          });
          // But if each poly's target is really the same value, i.e. when we're a reactive
          // property that doesn't expand it's load hint like `commentParentInfo: {}`, then
          // just use that singular load hint as-is.
          if (new Set(targets.map((t) => JSON.stringify(t.hint))).size === 1) {
            mergeNormalizedHints(loadHint, { [key]: targets[0].hint });
          } else {
            const qualified: Record<string, unknown> = {};
            for (const { type, hint } of targets) {
              for (const [name, nested] of Object.entries(hint)) qualified[`${name}@${type}`] = nested;
            }
            mergeNormalizedHints(loadHint, { [key]: qualified });
          }
          break;
        }
        case "primitive":
        case "enum":
          // Lazy primitives are excluded from the default SELECT, so rules need them loaded before using `.get`.
          if (field.derived === "async" || (field.kind === "primitive" && field.lazy)) {
            mergeNormalizedHints(loadHint, { [key]: {} });
          }
          continue;
        case "m2mEnum":
          // The enum codes are a leaf, but the collection itself must be loaded for the reaction to read it.
          mergeNormalizedHints(loadHint, { [key]: {} });
          break;
        case "primaryKey":
          continue;
        default:
          throw new Error(`Invalid reactive hint ${meta.tableName} ${JSON.stringify(hint)}`);
      }
    } else {
      const p = getProperties(meta)[key];
      if (p instanceof RecursiveParentsCollectionImpl) {
        mergeNormalizedHints(loadHint, { [p.fieldName]: convertToLoadHint(meta, subHint, allowCustomKeys) });
      } else if (p instanceof RecursiveChildrenCollectionImpl) {
        mergeNormalizedHints(loadHint, { [p.fieldName]: convertToLoadHint(meta, subHint, allowCustomKeys) });
      } else if (p instanceof RecursiveM2mCollectionImpl) {
        mergeNormalizedHints(loadHint, { [p.fieldName]: convertToLoadHint(meta, subHint, allowCustomKeys) });
      } else if (p instanceof ReactiveAsyncMethodImpl || p instanceof BasePropertyImpl) {
        // Keep the property or method so siblings share their parent's cached `isLoaded` check.
        // I.e. expanding { author: "numberOfBooks2" } makes Joist scan the author's books once per book.
        mergeNormalizedHints(loadHint, { [key]: {} });
      } else if (p && p.reactiveHint) {
        mergeNormalizedHints(loadHint, convertToLoadHint(meta, p.reactiveHint, allowCustomKeys));
      } else if (!allowCustomKeys) {
        fail(`Invalid reactive hint on ${meta.tableName} ${JSON.stringify(hint)}`);
      }
    }
  }
  return loadHint as any;
}

/**
 * Merges the `loadHint` and `reactiveHint` of an async derived field or reference.
 *
 * Joist reruns `fn` when a field in either hint changes, but only loads the data in `loadHint`.
 */
export function mergeReactiveHints<T extends Entity>(
  loadHint: ReactiveHint<T>,
  reactiveHint: ReactiveHint<T>,
): ReactiveHint<T> {
  const hint = deepNormalizeHint(loadHint);
  mergeNormalizedHints(hint, deepNormalizeHint(reactiveHint));
  return hint as ReactiveHint<T>;
}

/** Connects `fields` on `entity` to the rule, reaction, or field at `path`; `kind` says when Joist reacts. */
export interface ReactiveTarget {
  /**
   * Says when Joist reruns a reaction or reactive field after `fields` change:
   *
   * - `update`: every time `fields` change. Validation rules use only this kind.
   * - `immutable`: only while the entity is new, i.e. in `em.create`, a `beforeCreate` hook, or an async
   *   default. A `cannotBeUpdated` rule stops callers from changing existing entities.
   * - `read-only`: never, because the hint used a `_ro` or `:ro` suffix.
   *
   * `em.merge` reacts to all three kinds, and `CacheManager` clears cached values for all three.
   */
  kind: "read-only" | "immutable" | "update";
  /** The entity that contains a field our reactive rule/field accesses. */
  entity: MaybeAbstractEntityConstructor<any>;
  /** The field(s) that our reactive rule/field accesses, plus any implicit fields like FKs. */
  fields: string[];
  /** The path from this `entity` back to the source reactive rule/field. */
  path: string[];
}

/**
 * Collects one reverse-hint hop's entities while preserving input order when sync and async results mix.
 *
 * Sync results enter `#entities` directly until an async load arrives. After that, later sync results queue
 * behind the load so they do not leapfrog it.
 */
class HopResults {
  readonly #entities = new Set<Entity>();
  // Optional entity type from a polymorphic hop like `parent@Author`; `#addToEntities` drops entities of other types
  // so only matching targets (and their subtypes) enter `#entities`.
  readonly #viaType: string | undefined;
  #pending: (Entity | Entity[] | undefined | Promise<Entity | Entity[] | undefined>)[] | undefined;

  constructor(viaType: string | undefined) {
    this.#viaType = viaType;
  }

  /** Adds a synchronously resolved entity or list, queueing it behind any in-flight async loads. */
  add(value: Entity | Entity[] | undefined): void {
    if (value === undefined || (Array.isArray(value) && value.length === 0)) return;
    if (this.#pending !== undefined) {
      this.#pending.push(value);
    } else {
      this.#addToEntities(value);
    }
  }

  /**
   * Adds unfiltered entities from `#loadedRelations` or `loadedMembers`, queueing them behind any
   * in-flight async loads.
   *
   * Skips hard-deleted entities, and skips soft-deleted entities when `excludeSoftDeleted` is `true`,
   * to match `.get` and `.load()`.
   */
  addMembers(members: readonly Entity[] | ReadonlySet<Entity>, excludeSoftDeleted: boolean): void {
    const isArray = Array.isArray(members);
    if (isArray ? members.length === 0 : (members as ReadonlySet<Entity>).size === 0) return;
    // Filter `members` into a fresh array now because `#finishAsync` adds queued entries without delete filters
    // (and filtering detaches from a mutable backing `Set`). Push `filtered` onto `#pending` so `finish()` adds
    // these entities after earlier async loads.
    const filtered = this.#pending !== undefined ? ([] as Entity[]) : undefined;
    if (isArray) {
      for (let i = 0; i < members.length; i++) {
        this.#addMember(members[i], excludeSoftDeleted, filtered);
      }
    } else {
      for (const e of members) {
        this.#addMember(e, excludeSoftDeleted, filtered);
      }
    }
    if (filtered !== undefined && filtered.length > 0) this.#pending!.push(filtered);
  }

  /** Queues an async load so `finish()` adds its result in input order. */
  addPromise(promise: Promise<Entity | Entity[] | undefined>): void {
    (this.#pending ??= []).push(promise);
  }

  /**
   * Attaches no-op rejection handlers to queued loads so they don't trigger unhandled rejections
   * when a later entity in the hop throws synchronously before `finish()` runs.
   */
  ignorePending(): void {
    for (const value of this.#pending ?? []) {
      if (value instanceof Promise) value.catch(() => {});
    }
  }

  /** Returns the next hop's deduplicated entities synchronously when no async loads are queued. */
  finish(): Set<Entity> | Promise<Set<Entity>> {
    if (this.#pending === undefined) return this.#entities;
    return this.#finishAsync(this.#pending);
  }

  async #finishAsync(
    pending: (Entity | Entity[] | undefined | Promise<Entity | Entity[] | undefined>)[],
  ): Promise<Set<Entity>> {
    for (const value of await Promise.all(pending)) {
      this.#addToEntities(value);
    }
    return this.#entities;
  }

  #addToEntities(value: Entity | Entity[] | undefined): void {
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) this.#addEntity(value[i]);
    } else if (value !== undefined) {
      this.#addEntity(value);
    }
  }

  #addMember(entity: Entity, excludeSoftDeleted: boolean, filtered: Entity[] | undefined): void {
    if (isDeleted(entity) || (excludeSoftDeleted && isSoftDeleted(entity))) return;
    if (filtered !== undefined) filtered.push(entity);
    else this.#addEntity(entity);
  }

  #addEntity(entity: Entity): void {
    if (this.#viaType === undefined || isTypeOrSubType(entity, this.#viaType)) {
      this.#entities.add(entity);
    }
  }
}

/** Resolves a remembered reference value from memory when possible, or loads it from the database. */
function resolveReferenceHistoryValue(
  entity: Entity,
  field: ManyToOneField | PolymorphicField,
  value: any,
): Entity | undefined | Promise<Entity | undefined> {
  if (value === undefined || isEntity(value)) return value;
  const api = getEmInternalApi(entity.em);
  // Polymorphic references store tagged IDs in history so one slot carries the target entity type.
  if (field.kind === "poly") {
    if (!isId(value)) return undefined;
    return api.getEntity(value) ?? (entity.em.load(value) as Promise<Entity>);
  }
  const otherMeta = field.otherMetadata();
  return api.getEntityByDbId(otherMeta, value) ?? api.loadByDbId(otherMeta.cstr, value);
}

/** Loads the recursive ancestors of `oldParent` and returns `[oldParent, ...ancestors]`. */
function loadOldParentWithAncestors(oldParent: Entity, fieldName: string): Promise<Entity[]> {
  const oldParentRecursiveParents = (oldParent as any)[fieldName];
  return oldParentRecursiveParents.load().then((parents: Entity[]) => [oldParent, ...parents]);
}

/** Returns true if `entity` is exactly `typeName` or a subtype of `typeName`.
 *
 * Used to honor poly/type filters like `@Publisher` during reverse-hint walks:
 * a `SmallPublisher` entity should pass an `@Publisher` filter because it is
 * a Publisher via inheritance.
 */
export function isTypeOrSubType(entity: Entity, typeName: string): boolean {
  const meta = getMetadata(entity);
  return meta.type === typeName || meta.baseTypes.some((b) => b.type === typeName);
}

export function isPolyHint(key: string): boolean {
  return key.includes("@");
}

export function splitPolyHintToKeyAndType(key: string): [string, string] {
  const [k, type] = key.split("@");
  return [k, type];
}

/** If this hint is a poly like `author@Book`, return the type, otherwise return undefined. */
export function getRelationFromMaybePolyKey(entity: Entity, key: string): any {
  if (isPolyHint(key)) {
    const [realKey, typeName] = splitPolyHintToKeyAndType(key);
    // Even though `entity[realKey]` might exist, if it's from a different poly type, we don't want it
    const isApplicable = getBaseAndSelfMetas(getMetadata(entity)).some((meta) => meta.type === typeName);
    if (!isApplicable) return undefined;
    return (entity as any)[realKey];
  } else {
    return (entity as any)[key];
  }
}

/**
 * For an `author -> books -> bookReviews` hint, appends `BookReview.book`, `Book.author`,
 * i.e. the "other side" relation, to the reversed path on the way "out" from a mutated BookReview
 * to the target `Author` RF/RR/rule.
 */
function appendPath(reverseField: string): (rt: ReactiveTarget) => ReactiveTarget {
  return (rt) => {
    // We can mutate this array b/c it's only owned by a single/continually-updated `ReactiveTarget`
    rt.path = [...rt.path, reverseField];
    return rt;
  };
}

/**
 * Returns the fields on `meta` that can change a collection's members.
 *
 * I.e. setting `Book.author` moves a book between authors. Setting `Book.deletedAt` hides the book from
 * `author.books.get`, even though `Book.author` stays the same.
 */
function membershipFields(meta: EntityMetadata, fieldName: string): string[] {
  // Only the base type has `timestampFields`, i.e. `SmallPublisher` inherits `Publisher.deletedAt`
  const deletedAt = getBaseMeta(meta).timestampFields?.deletedAt;
  return deletedAt && deletedAt !== fieldName ? [fieldName, deletedAt] : [fieldName];
}

function isAllReadOnly(hint: any): boolean {
  for (const [key, subHint] of Object.entries(normalizeHint(hint))) {
    const okay = (key.endsWith("_ro") || key.endsWith(":ro")) && isAllReadOnly(subHint);
    if (!okay) return false;
  }
  return true;
}
