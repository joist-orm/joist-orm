import { BaseEntity } from "src/BaseEntity.ts";
import { type Entity } from "src/Entity.ts";
import { type EntityConstructor, type EntityManager } from "src/EntityManager.ts";
import { type EntityMetadata, type Field, getMetadata } from "src/EntityMetadata.ts";
import { getLazyFields, getTransientFields } from "src/getProperties.ts";
import { fail, hasAnyKey } from "src/utils.ts";

// `newEntity` caches each entity constructor's allocator under this key. A constructor with an
// allocator also has our relation getters installed.
const allocatorSymbol = Symbol("allocator");

/** `newEntity` constructs one entity type's instances with this class; see `newAllocator`. */
type Allocator = new (em: EntityManager, isNew: boolean) => Entity;

/**
 * Constructs an instance of `cstr` but with relations all made lazy.
 *
 * We call `new` on the type's allocator instead of `new cstr(...)`, so the instance-level fields
 * like `books = hasMany()` never run; see `newAllocator`.
 */
export function newEntity<T extends Entity>(em: EntityManager, cstr: EntityConstructor<T>, isNew: boolean): T {
  // Check for an own property, because a subtype like `SmallPublisher` inherits `Publisher`'s static
  // fields. Without this check, `SmallPublisher` would reuse `Publisher`'s allocator and get
  // `Publisher` instances.
  if (!Object.hasOwn(cstr, allocatorSymbol)) (cstr as any)[allocatorSymbol] = newAllocator(cstr);
  return new (cstr as any)[allocatorSymbol](em, isNew) as T;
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

  const allocator: any = class extends (BaseEntity as any) {};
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
  // Most entities have no transientFields, so skip the structuredClone for the empty default
  const needsClone = hasAnyKey(transientFieldsValue);
  Object.defineProperty(cstr.prototype, "transientFields", {
    get(this: any) {
      // This prototype-level `get` will only ever be called once per instance, b/c when we're
      // called for the first/only time, we set an instance-level `this.transientFields` that, for
      // all future calls, will resolve to the instance's own copy of the fields.
      //
      // This has the pleasant upshot of making the instance-level `transientFields` lazy, and
      // they will not be created on an instance until they're actually asked for.
      const copy = needsClone ? structuredClone(transientFieldsValue) : {};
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
