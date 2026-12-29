import { type Entity } from "src/Entity.ts";
import { type IdOf, type TaggedId } from "src/EntityManager.ts";
import { type EntityMetadata } from "src/EntityMetadata.ts";
import { BaseEntity, NoIdError, fail } from "src/index.ts";
import { isDeleted } from "src/InstanceData.ts";
import { type DbId } from "src/keys.ts";
import {
  CustomReference,
  ManyToOneReferenceImpl,
  OneToOneReferenceImpl,
  PolymorphicReferenceImpl,
  ReactiveReferenceImpl,
  type Relation,
} from "src/relations/index.ts";
import { ReferenceN } from "src/relations/ReferenceSymbols.ts";

export { ReferenceN };

/**
 * Hides a hard-deleted target unless the caller requests deleted entities.
 * Soft-deleted targets stay visible so a required reference like `book.author` still returns an author.
 */
export function filterDeleted<V extends Entity | undefined>(value: V, withDeleted: boolean): V {
  return !withDeleted && value !== undefined && isDeleted(value) ? (undefined as V) : value;
}

/** Explains why `.id` failed when `.idMaybe` returned `undefined`. */
export function failNoId(entity: Entity, fieldName: string, current: DbId | Entity | undefined): never {
  if (current === undefined) fail(`Reference ${entity}.${fieldName} is unset`);
  failIfNewEntity(entity, fieldName, current);
  fail(`Unreachable`);
}

/** `.idIfSet` accepts an unset reference but throws if the assigned entity still needs an ID. */
export function failIfNewEntity(entity: Entity, fieldName: string, current: DbId | Entity | undefined): undefined {
  // ReactionsManager retries the calculation after Joist assigns IDs to new entities.
  if (current instanceof BaseEntity) {
    throw new NoIdError(`Reference ${entity}.${fieldName} is assigned to a new entity`);
  }
  return undefined;
}

/**
 * A many-to-one / foreign key from `T` to `U`, i.e. book to author.
 *
 * The `N` generic is for whether the field is optional (i.e. the foreign key column is
 * nullable). If it is optional, `N` will be `undefined`, which makes the return types
 * `U | undefined`. If it is not optional, `N` will be `never`, making the return types
 * `U | never` which becomes just `U`.
 */
export interface Reference<T extends Entity, U extends Entity, N extends never | undefined> extends Relation<T, U> {
  [ReferenceN]: N;

  // ...would be great to use a type-guard, but we're a property
  readonly isLoaded: boolean;

  load(opts?: { withDeleted?: boolean; forceReload?: true }): Promise<U | N>;

  set(other: U | N): void;

  /** Returns the always-tagged id of the current value, or undefined if unset or new. */
  idTaggedMaybe: TaggedId | undefined;
}

/** Adds a known-safe `get` accessor. */
export interface LoadedReference<T extends Entity, U extends Entity, N extends never | undefined> extends Reference<
  T,
  U,
  N
> {
  // Since we've fetched the entity from the db, we're going to omit out the "| undefined" from Reference.id
  // which handles "this reference is set to a new entity" and just assume the id is there (or else N which
  // is for nullable references, which will just always be potentially `undefined`).
  //
  // Note that, similar to `.get`, this is _usually_ right, but if the user mutates the object graph after the
  // populate, i.e. they change some fields to have actually-new / not-included-in-the-`populate` call entities,
  // then these might turn into runtime errors. But the ergonomics are sufficiently better that it is worth it.
  id: IdOf<U> | N;

  get: U | N;

  getWithDeleted: U | N;

  // We keep isSet in LoadedReference, instead of Reference, b/c o2o extends and it cannot
  // implement isSet until it's loaded.
  isSet: boolean;
}

/** Type guard utility for determining if an entity field is a Reference. */
export function isReference(maybeReference: any): maybeReference is Reference<any, any, any> {
  return (
    maybeReference instanceof OneToOneReferenceImpl ||
    maybeReference instanceof ManyToOneReferenceImpl ||
    maybeReference instanceof ReactiveReferenceImpl ||
    maybeReference instanceof CustomReference ||
    maybeReference instanceof PolymorphicReferenceImpl
  );
}

/** Type guard utility for determining if an entity field is a loaded Reference. */
export function isLoadedReference(
  maybeReference: any,
): maybeReference is Reference<any, any, any> & LoadedReference<any, any, any> {
  return isReference(maybeReference) && maybeReference.isLoaded;
}

/** A single-target reference (`ManyToOneReferenceImpl` or `ReactiveReferenceImpl`) that stores a `DbId`. */
export interface DbIdReference {
  readonly idDbMaybe: DbId | undefined;
  readonly idTaggedMaybe: TaggedId | undefined;
  readonly otherMeta: EntityMetadata;
}

/** Returns true for non-polymorphic references that store a `DbId`. */
export function isDbIdReference(value: unknown): value is DbIdReference {
  return value instanceof ManyToOneReferenceImpl || value instanceof ReactiveReferenceImpl;
}
