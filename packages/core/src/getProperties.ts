import { BaseEntity } from "src/BaseEntity.ts";
import { type EntityMetadata } from "src/EntityMetadata.ts";
import { isEntityStateField } from "src/InstanceData.ts";
import { LazyRelation } from "src/newEntity.ts";
import { fail } from "src/utils.ts";

/**
 * Returns the relations in `meta`, both those defined in the codegen file + any user-defined `CustomReference`s.
 *
 * This is a little tricky because field assignments don't show up on the prototype, so we actually
 * instantiate a throw-away instance to observe the side-effect of what fields it has.
 *
 * The map values will be:
 *
 * - The `AbstractRelationImpl` or `AbstractPropertyImpl` for relations
 * - The primitive value like true/false/"foo" for getters that return primitive values
 * - A `UnknownProperty` for keys/getters that return `undefined` or throw errors
 * - Any other custom value that the user has defined
 *
 * Basically the values won't be `undefined`, to avoid throwing off `if getPropertyes(meta)[key]`
 * checks.
 */
export function getProperties(meta: EntityMetadata): Record<string, any> {
  const key = propertiesKey(meta);
  if (propertiesCache[key]) {
    return propertiesCache[key];
  }

  // Immediately populate key to avoid infinite loops when we later call `instance[key]` to probe
  // for properties, and we end up calling a getter than invokes a ReactiveField/anything else that
  // happens to ask for properties.
  // The caller will admittedly see incorrect (empty) properties, but we generally expect these "evaled
  // on fake instances" getters to throw nonsense errors anyway (which we suppress), so it should be fine.
  const cached = (propertiesCache[key] = {});

  const fakeEm = undefined as any;
  const instance = new (meta.cstr as any)(fakeEm, true);

  // Mostly for historical reasons, we don't treat known primitives/enums as properties,
  // i.e. properties were originally meant to be the wrapper objects like `hasOne`,
  // `hasMany`, `ReactiveField`, etc.
  //
  // That said, we've since start leaking other things like getters, regular async methods,
  // etc., into properties, so that `entityResolver` can pick them up as keys to put into
  // the GraphQL resolvers. So we should probably just remove this filter and let everything
  // get returned as properties.
  const knownPrimitives = Object.values(meta.allFields)
    .filter((f) => f.kind === "primaryKey" || f.kind === "primitive" || f.kind === "enum")
    .map((f) => f.fieldName);

  // We can look directly at the `instance` to find all relations (`has...` calls), and any other
  // instance-level fields (of which only the special `transientFields` is expected/allowed).
  // Skip the ORM's own state, i.e. `__values`. Every entity has these plain fields, and without this
  // filter we would reject them as invalid class fields.
  const relationFields: [string, LazyRelation<any>][] = [];
  let transientFieldsValue: Record<string, any> | undefined;
  const invalidFields: string[] = [];
  for (const [fieldName, value] of Object.entries(instance)) {
    if (isEntityStateField(fieldName)) continue;
    if (value instanceof LazyRelation) {
      relationFields.push([fieldName, value]);
    } else if (fieldName === "transientFields") {
      transientFieldsValue = value as Record<string, any>;
    } else {
      invalidFields.push(fieldName);
    }
  }
  if (invalidFields.length > 0) {
    throw new Error(`${meta.type} has invalid class fields, ${invalidFields.join(", ")} should go in transientFields`);
  }

  const properties = [
    // Include the instance-level relations that will be getter-ized by `newEntity`
    ...relationFields,
    // And then any prototype-level getters/methods like `isRed` by recursively looking for ownKeys
    // (this is the previously-mentioned nod to entityResolver to let it copy over getters/methods).
    ...getRecursivePrototypeKeys(instance)
      .filter((key) => !knownPrimitives.includes(key))
      .map((key) => {
        try {
          return [key, (instance as any)[key] ?? unknown];
        } catch {
          return [key, unknown];
        }
      }),
  ];

  // Keep the `LazyRelation`s, because `CacheTargets.install` stores target ids on them, like it does on each cached
  // `Field`. Later, `newEntity` installs them as prototype getters.
  lazyFields[key] = relationFields;
  transientFields[key] = transientFieldsValue;

  // But expose to everyone else the concrete/constructed relations
  Object.assign(
    cached,
    Object.fromEntries(
      properties.map(([fieldName, value]) => [
        fieldName,
        value instanceof LazyRelation ? value.create(instance, fieldName, meta.allFields[fieldName]) : value,
      ]),
    ),
  );

  // Since our fake instance is actually generating the callbacks for our lazy fields, it will be captured in any
  // lambdas created.  If any of them reference `this`, then they'll actually be referencing the fake instance.  So we
  // need to clear out any properties directly on the fake instance now that we're done with it and use a proxy to
  // intercept any attempts to access `this` from within the callbacks and fail.
  Object.setPrototypeOf(instance, afterGetPropertiesInstancePrototypeProxy);
  // `getOwnPropertyNames` skips symbol keys, so the instance keeps its `InstanceData`, and
  // `getMetadata(instance)` still works.
  for (const prop of Object.getOwnPropertyNames(instance)) delete instance[prop];

  return cached;
}

const afterGetPropertiesInstancePrototypeProxy = new Proxy(
  {},
  { get: () => fail("Cannot use 'this' in a property callback") },
);

/** Returns the `LazyRelation` for each `has...` call in this entity type. */
export function getLazyFields(meta: EntityMetadata): [string, LazyRelation<any>][] {
  getProperties(meta); // We populate the lazyFields during getProperties
  return lazyFields[propertiesKey(meta)];
}

/** Returns the default `transientFields` object for this entity type, if defined. */
export function getTransientFields(meta: EntityMetadata): Record<string, any> | undefined {
  getProperties(meta);
  return transientFields[propertiesKey(meta)];
}

/** Clears the cached properties of every entity type, so the next boot reads them from the current classes. */
export function resetProperties(): void {
  // These caches use table names as keys. After a hot reload, the new `Author` class would otherwise get the old
  // class's relations, and their old `Field`s hold the previous boot's cache target ids.
  for (const cache of [propertiesCache, lazyFields, transientFields]) {
    for (const key of Object.keys(cache)) delete cache[key];
  }
}

export class UnknownProperty {}
const unknown = new UnknownProperty();

const propertiesCache: Record<string, any> = {};
const lazyFields: Record<string, [string, LazyRelation<any>][]> = {};
const transientFields: Record<string, Record<string, any> | undefined> = {};

function propertiesKey(meta: EntityMetadata): string {
  // If meta is an STI subtype, give it a different key
  return meta.stiDiscriminatorValue ? `${meta.tableName}:${meta.stiDiscriminatorValue}` : meta.tableName;
}

// These are keys we codegen into `AuthorCodegen` files to get the best typing
// experience, but really should be treated as BaseEntity keys that we don't
// need to expose from `getProperties`.
const ignoredKeys = new Set([
  "constructor",
  "id",
  "idMaybe",
  "idTagged",
  "idTaggedMaybe",
  "idDbMaybe",
  "set",
  "setPartial",
  "setDeepPartial",
  "changes",
  "isSoftDeletedEntity",
  "softDelete",
  "load",
  "populate",
  "isLoaded",
  "toJSON",
]);

function getRecursivePrototypeKeys(instance: any): string[] {
  const keys: string[] = [];
  for (
    let curr = Object.getPrototypeOf(instance);
    curr && curr !== BaseEntity.prototype;
    curr = Object.getPrototypeOf(curr)
  ) {
    for (const name of Object.getOwnPropertyNames(curr)) {
      if (name === "$clientId") throw new Error("$clientId is reserved for EM-local client identity");
      if (!ignoredKeys.has(name)) {
        keys.push(name);
      }
    }
  }
  return keys;
}
