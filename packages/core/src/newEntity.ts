import { types } from "node:util";

import { BaseEntity } from "src/BaseEntity.ts";
import { type Entity } from "src/Entity.ts";
import { type EntityConstructor, type EntityManager } from "src/EntityManager.ts";
import { type EntityMetadata, type Field, getMetadata } from "src/EntityMetadata.ts";
import { getLazyFields, getTransientFields } from "src/getProperties.ts";
import { type RowData } from "src/RowData.ts";
import { fail, hasAnyKey } from "src/utils.ts";

// `getAllocator` caches each entity constructor's allocator under this key. A constructor with an
// allocator also has our relation getters installed.
const allocatorSymbol = Symbol("allocator");

/** Constructs one entity type's instances with lazy relations; see `newAllocator`. */
export interface Allocator<T extends Entity = Entity> {
  new (em: EntityManager, isNew: true): T;
  new (em: EntityManager, isNew: false, rowData: RowData, rowIndex: number): T;
}

/**
 * Returns the cached allocator class for `cstr`, installing lazy relation getters on first use.
 *
 * Batch hydration calls this once per query to avoid looking up the allocator on every row.
 */
export function getAllocator<T extends Entity>(cstr: EntityConstructor<T>): Allocator<T> {
  // Check for an own property, because a subtype like `SmallPublisher` inherits `Publisher`'s static
  // fields. Without this check, `SmallPublisher` would reuse `Publisher`'s allocator and get
  // `Publisher` instances.
  if (!Object.hasOwn(cstr, allocatorSymbol)) (cstr as any)[allocatorSymbol] = newAllocator(cstr);
  return (cstr as any)[allocatorSymbol] as Allocator<T>;
}

/**
 * Constructs an instance of `cstr` but with relations all made lazy.
 *
 * We call `new` on the type's allocator instead of `new cstr(...)`, so the instance-level fields
 * like `books = hasMany()` never run; see `newAllocator`.
 */
export function newEntity<T extends Entity>(em: EntityManager, cstr: EntityConstructor<T>, isNew: true): T;
export function newEntity<T extends Entity>(
  em: EntityManager,
  cstr: EntityConstructor<T>,
  isNew: false,
  rowData: RowData,
  rowIndex: number,
): T;
export function newEntity<T extends Entity>(
  em: EntityManager,
  cstr: EntityConstructor<T>,
  isNew: boolean,
  rowData?: RowData,
  rowIndex?: number,
): T {
  const allocator = getAllocator(cstr);
  return isNew ? new allocator(em, true) : new allocator(em, false, rowData!, rowIndex!);
}

/**
 * Returns a class that constructs instances of `cstr` with only the ORM's internal state.
 *
 * This side-steps the `Author` constructor that initializes instance-level fields like `books = hasMany()`,
 * which instead we've shoved up to be getters on the prototype. The returned class extends `BaseEntity`
 * directly, so `new` runs only the `BaseEntity` constructor, but its instances inherit from `Author.prototype`.
 *
 * Each entity type gets its own class because V8 decides how many field slots to allocate per constructor.
 * I.e. V8 sees that every `Author` ends up with the same fields, and allocates exactly that many slots in
 * each `Author`. When we tried one shared constructor with `Reflect.construct`, every entity carried
 * 17 to 49 unused slots.
 */
function newAllocator(cstr: EntityConstructor<any>): Allocator {
  const meta = getMetadata(cstr);
  if (meta.ctiAbstract) fail(`Cannot create an instance of abstract entity ${meta.type}`);
  moveRelationsToGetters(cstr);

  // We define an explicit constructor so V8 does not generate a default `constructor(...args) { super(...args); }`
  // wrapper. We also pass `meta` from the closure so `BaseEntity` skips looking up `this.constructor.metadata`.
  const allocator: any = class extends (BaseEntity as any) {
    constructor(em: EntityManager, isNew: boolean, rowData?: RowData, rowIndex?: number) {
      super(em, isNew, meta, rowData, rowIndex);
    }
  };
  // Delete the allocator's own `constructor` so that `author.constructor` resolves to `Author` through the prototype
  delete allocator.prototype.constructor;
  Object.setPrototypeOf(allocator.prototype, cstr.prototype);
  return allocator as Allocator;
}

function moveRelationsToGetters(cstr: EntityConstructor<any>): void {
  const meta = getMetadata(cstr);
  for (const [fieldName, value] of getLazyFields(meta)) {
    // Look up the field here, once per entity type. The `has...` callbacks used to look it up
    // themselves, and the getter runs a callback each time an entity first reads the relation.
    const field = meta.allFields[fieldName];
    Object.defineProperty(cstr.prototype, fieldName, {
      get(this: any) {
        return ((this.__relations ??= {})[fieldName] ??= value.create(this, fieldName, field));
      },
    });
  }
  const transientFieldsValue = getTransientFields(meta);
  // Most entities have no transientFields, so skip cloning for the empty default.
  const needsClone = hasAnyKey(transientFieldsValue);
  // Prefer a compiled JS cloner over C++ `structuredClone` when the template only uses supported types.
  const cloneTransientFields = needsClone
    ? (createTransientFieldsCloner(transientFieldsValue!) ?? (() => structuredClone(transientFieldsValue)))
    : () => ({});
  Object.defineProperty(cstr.prototype, "transientFields", {
    get(this: any) {
      // This prototype-level `get` will only ever be called once per instance, b/c when we're
      // called for the first/only time, we set an instance-level `this.transientFields` that, for
      // all future calls, will resolve to the instance's own copy of the fields.
      //
      // This has the pleasant upshot of making the instance-level `transientFields` lazy, and
      // they will not be created on an instance until they're actually asked for.
      const copy = cloneTransientFields();
      Object.defineProperty(this, "transientFields", { value: copy });
      return copy;
    },
  });
}

/**
 * A function for `has...` methods to integrate with the `newEntity` lazy field system.
 *
 * We need TypeScript to still see `books = hasMany(...)` as being typed as `Many<Book>`,
 * so this method's return type is `R` i.e. the `Many<Book>` relation type.
 *
 * But at runtime we actually want this to be a `LazyRelation` that can be rewritten
 * into a getter, and only invoked when the relation is actually accessed.
 *
 * The callback also receives the `field` for `fieldName` from `allFields` and the `LazyRelation`
 * itself. Callers narrow `F` to their own field kind, i.e. `hasOne` declares `field: ManyToOneField`.
 * We do not check `F`. Relations and properties that aren't in `allFields`, i.e. `hasOneThrough` or
 * `hasProperty`, receive `undefined` for `field`.
 *
 * Joist runs each `has...` call once per entity type, and again for each subtype that inherits the field
 * (see `getProperties`). `fn` can therefore build one opts object and share it across that type's instances.
 * Sharing saves memory because each relation stores one pointer instead of its own copy of every setting.
 *
 * Keep entity and EntityManager state out of that opts object, because every instance shares it. I.e. choose the
 * plugin subclass on each call. `getProperties` makes the first call with a fake instance that has no
 * EntityManager, so that call always picks the class without plugin checks. If `fn` stored that first choice,
 * later reads would skip the plugins' permission checks.
 */
export function lazyField<T extends Entity, R, F = Field | undefined>(
  fn: (entity: T, fieldName: string, field: F, lazy: LazyRelation<T>) => R,
): R {
  return new LazyRelation(fn) as R;
}

/**
 * Easily resolves `otherMetadata` fields for lazy relations.
 *
 * When `lazyRelation`s are initialized for their first/only time, i.e. the `books = hasBooks(authorMetadata)`
 * call that `getFakeInstance` does, it's when the class bodies are still being evaled, which is before the
 * `metadata.ts` file has run.
 *
 * This means that any `authorMetadata` consts would still be undefined.
 *
 * So instead we just do not bother passing metadata consts to `has...` methods, and instead let the methods
 * one-time resolve `otherMetadata` on their first invocation, which will be after the `metadata.ts` file has
 * finished importing, and the consts are all defined.
 */
export function resolveOtherMeta(entity: Entity, fieldName: string): EntityMetadata {
  const meta = getMetadata(entity);
  const field: any = meta.allFields[fieldName] ?? fail(`Could not find field ${meta.type}.${fieldName}`);
  return field.otherMetadata();
}

/** Wraps `has...` relation constructors in an easily-identifiable container. */
export class LazyRelation<T extends Entity> {
  #fn: (entity: T, fieldName: string, field: any, lazy: LazyRelation<T>) => any;
  /**
   * This target's id in `CacheManager`, set by `CacheTargets.install` at boot.
   *
   * Only reactive properties and methods read this id, because `allFields` has no `Field` for them. Reactive fields
   * and collections read `Field.cacheTargetId` instead. The id stays `undefined` for relations and properties
   * without their own target id, i.e. `hasOneThrough` or `hasProperty`.
   *
   * Reactive properties and methods keep this `LazyRelation` in their opts instead of copying the id.
   * `getProperties` builds those opts objects before `install` sets the id, so a copy would be `undefined`.
   */
  cacheTargetId?: number;
  constructor(fn: (entity: T, fieldName: string, field: any, lazy: LazyRelation<T>) => any) {
    this.#fn = fn;
  }

  /**
   * Creates a relation for `entity`. Prototype getters call this when the entity first reads the relation.
   *
   * `field` is the entry for `fieldName` in `allFields`; see `lazyField`.
   */
  create(entity: T, fieldName: string, field: Field | undefined) {
    return this.#fn(entity, fieldName, field, this);
  }
}

/**
 * Compiles a JS cloner for `value` so callers can avoid `structuredClone`.
 *
 * Supports primitives, plain objects, and empty arrays, `Map`s, and `Set`s. Returns `undefined` when `value` needs
 * `structuredClone` semantics.
 */
function createTransientFieldsCloner(value: object, seen = new Set<object>()): (() => any) | undefined {
  // Bail out on proxies, circular references, or shared references so we don't loop forever and `structuredClone`
  // keeps them aliased or throws `DataCloneError`.
  if (types.isProxy(value) || seen.has(value)) return undefined;
  seen.add(value);
  const proto = Object.getPrototypeOf(value);
  if (Array.isArray(value)) {
    // Only clone empty plain arrays with no extra own keys; delegate populated or customized arrays to `structuredClone`.
    if (
      proto === Array.prototype &&
      value.length === 0 &&
      Object.getOwnPropertySymbols(value).length === 0 &&
      Object.getOwnPropertyNames(value).length === 1
    ) {
      return () => [];
    }
    return undefined;
  }
  if (proto === Map.prototype) return (value as Map<unknown, unknown>).size === 0 ? () => new Map() : undefined;
  if (proto === Set.prototype) return (value as Set<unknown>).size === 0 ? () => new Set() : undefined;
  if (proto !== Object.prototype) return undefined;
  if (Object.getOwnPropertySymbols(value).length > 0) return undefined;
  // Build a clone plan once per entity class: `{ ...template }` copies primitive fields, and `nested` lists the
  // object, array, `Map`, or `Set` keys that need a fresh instance on each clone (i.e. `taggedBooks` on `Author`).
  const nested: Array<{ key: string; clone: () => any }> = [];
  for (const key of Object.getOwnPropertyNames(value)) {
    const desc = Object.getOwnPropertyDescriptor(value, key)!;
    // Bail out on accessors, non-enumerable properties, functions, or symbols so `structuredClone` preserves getter
    // semantics and still throws `DataCloneError` for unclonable values.
    if (!desc.enumerable || desc.get !== undefined || desc.set !== undefined) return undefined;
    const prop = desc.value;
    if (prop !== null && typeof prop === "object") {
      const clone = createTransientFieldsCloner(prop, seen);
      if (clone === undefined) return undefined;
      nested.push({ key, clone });
    } else if (typeof prop === "function" || typeof prop === "symbol") {
      return undefined;
    }
  }
  // Snapshot the plain object now so later mutations to `value` cannot leak shared references across entity instances.
  const template: Record<string, any> = { ...value };
  if (nested.length === 0) return () => ({ ...template });
  return () => {
    const copy: Record<string, any> = { ...template };
    for (let i = 0; i < nested.length; i++) {
      const entry = nested[i];
      copy[entry.key] = entry.clone();
    }
    return copy;
  };
}
