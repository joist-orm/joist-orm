import { CacheTargets } from "src/CacheTargets.ts";
import { clientIdTag } from "src/clientIds.ts";
import { type Reactable, setAfterMetadataLocked, setBooted } from "src/config.ts";
import { AsyncDefault } from "src/defaults.ts";
import { type Entity, isEntity } from "src/Entity.ts";
import { type MaybeAbstractEntityConstructor, type TaggedId } from "src/EntityManager.ts";
import {
  type EntityMetadata,
  type EnumField,
  type ManyToOneField,
  type OneToManyField,
  type ReactablesByPhase,
  getBaseAndSelfMetas,
  getBaseMeta,
  getBaseSelfAndSubMetas,
  getMetadata,
} from "src/EntityMetadata.ts";
import { getProperties, resetProperties } from "src/getProperties.ts";
import { maybeResolveReferenceToId, setTaggedIdDelimiter, tagFromId } from "src/keys.ts";
import { EvaluationSlot } from "src/metrics/EntityMetrics.ts";
import { reverseReactiveHint } from "src/reactivity/reactiveHints.ts";
import { AsyncReactiveFieldImpl } from "src/relations/AsyncReactiveField.ts";
import { ReactivePropertyImpl } from "src/relations/hasProperty.ts";
import { ReactiveAsyncMethodImpl } from "src/relations/hasReactiveAsyncMethod.ts";
import { type ReactiveManyToManyImpl, type ReactiveReferenceImpl, type Reference } from "src/relations/index.ts";
import { type ReactiveFieldImpl } from "src/relations/ReactiveField.ts";
import { isDbIdReference } from "src/relations/Reference.ts";
import { isCannotBeUpdatedRule } from "src/rules.ts";
import { maybeGetRuntimeConfig } from "src/runtimeConfig.ts";
import { SimpleFieldSerde } from "src/serde/fieldSerde.ts";
import { buildFieldTransitions } from "src/transitions.ts";
import { defineLazyGetter, fail } from "src/utils.ts";

const tagToConstructorMap = new Map<string, MaybeAbstractEntityConstructor<any>>();
const tagToMetaMap = new Map<string, EntityMetadata>();
const tableToMetaMap = new Map<string, EntityMetadata>();
const typeToMetaMap = new Map<string, EntityMetadata>();
let nextRootTypeIndex = 0;

let previousBootError: any;

/** Performs our boot-time initialization, i.e. hooking up reactivity. */
export function configureMetadata(metas: EntityMetadata[]): void {
  // Add explicit "did we already fail" check b/c if a transformer like tsx gets a runtime error from
  // here, it can potentially suppress it, move on to another file, which will naively re-invoke
  // `configureMetadata` again, and fail with a very confusing "Duplicate tag" error
  if (previousBootError) {
    throw previousBootError;
  }
  try {
    populateConstructorMaps(metas);
    hookUpBaseTypeAndSubTypes(metas);
    installMetadataGetters(metas);
    sortMetasByBaseType(metas);
    setImmutableFields(metas);
    populatePolyComponentFields(metas);
    fireAfterMetadatas(metas);
    // Callers can make `config` calls during `afterMetadata` callbacks, but after that
    // we don't allow any more config changes.
    setBooted();
    // Do these after `fireAfterMetadatas`, in case afterMetadata callbacks added more defaults/rules
    copyAsyncDefaults(metas);
    reverseIndexReactivity(metas);
    installReactiveMetadataGetters(metas);
    copyRunBeforeBooksToBaseType(metas);
  } catch (e) {
    previousBootError = e;
    throw e;
  }
}

/** Installs lazy lookup getters for metadata-derived caches. */
function installMetadataGetters(metas: EntityMetadata[]): void {
  for (const meta of metas) {
    if (meta.fields.$clientId) throw new Error(`${meta.type}.$clientId is reserved for EM-local client identity`);
    defineLazyGetter(meta, "subTypesByType", function buildSubTypesByType() {
      return new Map(meta.subTypes.map((st) => [st.type, st]));
    });
    defineLazyGetter(meta, "subTypesByStiValue", function buildSubTypesByStiValue() {
      return new Map(meta.subTypes.map((st) => [st.stiDiscriminatorValue, st]));
    });
    defineLazyGetter(meta, "stiDiscriminatorColumnName", function buildStiDiscriminatorColumnName() {
      const field = meta.fields[meta.stiDiscriminatorField!];
      if (field === undefined) throw new Error(`${meta.type} does not have an STI discriminator field`);
      if (field.kind !== "enum") throw new Error("Discriminator field must be an enum");
      return (field as EnumField).serde.columns[0].columnName;
    });
    defineLazyGetter(meta, "lazyFieldNames", function buildLazyFieldNames() {
      return new Set(
        Object.values(meta.fields)
          .filter((f) => f.kind === "primitive" && f.lazy)
          .map((f) => f.fieldName),
      );
    });
    defineLazyGetter(meta, "hasLazyColumns", function buildHasLazyColumns() {
      return meta.lazyFieldNames!.size > 0;
    });
    defineLazyGetter(meta, "syncDerivedFields", function buildSyncDerivedFields() {
      return Object.values(meta.allFields)
        .filter((f) => (f.kind === "primitive" || f.kind === "enum") && f.derived === "sync")
        .map((f) => f.fieldName);
    });
    defineLazyGetter(meta, "collectionChangeFields", function buildCollectionChangeFields() {
      return Object.values(meta.allFields).filter((f) => f.kind === "m2m" || f.kind === "m2mEnum" || f.kind === "o2m");
    });
  }
}

/** Attaches dependencies to each field and installs lazy getters for the other reactivity lookups. */
function installReactiveMetadataGetters(metas: EntityMetadata[]): void {
  for (const meta of metas) {
    // Config-dependent getters are installed after afterMetadata callbacks finish adding config.
    defineLazyGetter(meta, "transitions", function buildTransitions() {
      return buildFieldTransitions(meta);
    });
    // Setters read field.downstream directly. Populate it during configuration so the first write
    // can queue reactions before anyone reads the lazy metadata getters.
    // Each subtype can add dependencies to an inherited field. Keep them on its own copy in allFields.
    const all = getBaseAndSelfMetas(meta).flatMap((m) => m.config.__data.reactables);
    const byField = indexReactablesByField(all);
    for (const [name, field] of Object.entries(meta.allFields)) {
      field.downstream = byField.get(name);
    }
    defineLazyGetter(meta, "reactablesByPhase", function buildReactablesByPhase() {
      return splitReactablesByPhase(all.filter((r) => r.reactivity === "update"));
    });
    defineLazyGetter(meta, "reactablesByPhaseIncludingReadOnly", function buildReactablesByPhaseIncludingReadOnly() {
      return splitReactablesByPhase(all);
    });
    defineLazyGetter(meta, "reactiveRules", function buildReactiveRules() {
      // We use "AndSub" because `reactiveRules` is called with `todo.metadata`, which is always
      // the root type, but ofc we don't want to skip subtype rules.
      //
      // We keep entries with `rr.fields.length === 0` because a rule watching only immutable or `_ro` fields
      // still runs when Joist creates an entity.
      return getBaseSelfAndSubMetas(meta).flatMap((m) => m.config.__data.reactiveRules);
    });
    defineLazyGetter(meta, "reactiveCommitRules", function buildReactiveCommitRules() {
      // Same "AndSub" reasoning as `reactiveRules`, just for the post-flush/pre-commit commit rules.
      return getBaseSelfAndSubMetas(meta).flatMap((m) => m.config.__data.reactiveCommitRules);
    });
    defineLazyGetter(meta, "syncDefaults", function buildSyncDefaults() {
      return Object.assign({}, ...getBaseAndSelfMetas(meta).map((m) => m.config.__data.syncDefaults));
    });
    // Base-type rule callbacks are shared, but each concrete type needs its own metric name.
    defineLazyGetter(meta, "simpleRules", function buildSimpleRules() {
      return getBaseAndSelfMetas(meta)
        .flatMap((m) => m.config.__data.rules)
        .filter((rule) => rule.hint === undefined)
        .map((rule) => ({ ...rule, evaluation: new EvaluationSlot(`${meta.type}.${rule.name}`) }));
    });
    defineLazyGetter(meta, "simpleCommitRules", function buildSimpleCommitRules() {
      return getBaseAndSelfMetas(meta)
        .flatMap((m) => m.config.__data.commitRules)
        .filter((rule) => rule.hint === undefined)
        .map((rule) => ({ ...rule, evaluation: new EvaluationSlot(`${meta.type}.${rule.name}`) }));
    });
    defineLazyGetter(meta, "hasBeforeCommitHooks", function buildHasBeforeCommitHooks() {
      return getBaseAndSelfMetas(meta).some((m) => m.config.__data.hooks.beforeCommit.length > 0);
    });
    defineLazyGetter(meta, "hasCommitRules", function buildHasCommitRules() {
      // True if flushing an entity of this type could trigger commit-rule work, so `em.flush` can
      // skip the whole commit-rule pass otherwise. We need *both* checks because hinted and
      // non-hinted commit rules are stored in different places:
      //
      // 1. Hinted commit rules are reverse-indexed onto their *trigger* entity's `reactiveCommitRules`,
      //    which is often a *different* entity than the one the rule is declared on. I.e. a rule
      //    `config.addCommitRule({ books: "title" }, fn)` declared on `Author` lands on
      //    `Book.reactiveCommitRules`, so flushing a Book must run it even though `Book`'s own
      //    `config.__data.commitRules` is empty — hence checking `reactiveCommitRules`, not `commitRules`.
      //
      // 2. Non-hinted commit rules are *not* reverse-indexed at all; they run on every insert/update of
      //    the entity they're declared on (via `validateSimpleRules`). I.e. `config.addCommitRule(fn)` on
      //    `Author` only ever shows up in `Author.config.__data.commitRules` with `hint === undefined`,
      //    so `reactiveCommitRules` would miss it. (We filter to `hint === undefined` because hinted
      //    rules are already covered by check #1.)
      return (
        meta.reactiveCommitRules!.length > 0 ||
        getBaseSelfAndSubMetas(meta).some((m) => m.config.__data.commitRules.some((r) => r.hint === undefined))
      );
    });
  }
}

// Sort metas in place by inheritance hierarchy so that the base type comes before subtypes
function sortMetasByBaseType(metas: EntityMetadata[]): void {
  metas.sort(compareMetasByBaseType);
}

// Compare metas by inheritance hierarchy so that the base type sorts before subtypes
function compareMetasByBaseType(a: EntityMetadata, b: EntityMetadata): number {
  if (a.baseTypes.length > 0 && b.baseTypes.length === 0) return 1;
  if (a.baseTypes.length === 0 && b.baseTypes.length > 0) return -1;
  if (a.baseTypes.some((baseType) => baseType === b)) return 1;
  if (b.baseTypes.some((baseType) => baseType === a)) return -1;
  return a.type.localeCompare(b.type);
}

function fireAfterMetadatas(metas: EntityMetadata[]): void {
  setAfterMetadataLocked();
  for (const meta of metas) {
    for (const fn of meta.config.__data.afterMetadataCallbacks) fn(meta);
  }
}

/** Clears the state from the last boot, so a project that hot-reloads its entities can boot again. */
export function resetConstructorMap(): void {
  tagToConstructorMap.clear();
  tagToMetaMap.clear();
  nextRootTypeIndex = 0;
  resetProperties();
  setTaggedIdDelimiter(":");
}

export function getConstructorFromTag(tag: string): MaybeAbstractEntityConstructor<any> {
  return tagToConstructorMap.get(tag) ?? fail(`Unknown tag: "${tag}" `);
}

/** Returns the root type's `EntityMetadata` for `tag`, or `undefined` if `tag` is unregistered. */
export function maybeGetMetadataFromTag(tag: string): EntityMetadata | undefined {
  return tagToMetaMap.get(tag);
}

export function getConstructorFromTaggedId(id: TaggedId): MaybeAbstractEntityConstructor<any> {
  return getConstructorFromTag(tagFromId(id));
}

export function getMetadataForTable(tableName: string): EntityMetadata {
  return tableToMetaMap.get(tableName) ?? fail(`Unknown table ${tableName}`);
}

export function getMetadataForType(typeName: string): EntityMetadata {
  return typeToMetaMap.get(typeName) ?? fail(`Unknown type ${typeName}`);
}

/** Returns metadata for `typeName`, if `configureMetadata` has populated the type map. */
export function maybeGetMetadataForType<T extends Entity = Entity>(typeName: string): EntityMetadata<T> | undefined {
  return typeToMetaMap.get(typeName) as EntityMetadata<T> | undefined;
}

/** Resolves the base entity constructor for an entity, reference, or tagged ID without formatting a tagged ID. */
export function maybeGetConstructorFromReference(
  value: string | Entity | Reference<any, any, any> | undefined,
): MaybeAbstractEntityConstructor<any> | undefined {
  if (value === undefined) return undefined;
  if (isEntity(value)) return getBaseMeta(getMetadata(value)).cstr;
  if (isDbIdReference(value)) return getBaseMeta(value.otherMeta).cstr;
  const id = maybeResolveReferenceToId(value);
  return id ? getConstructorFromTaggedId(id) : undefined;
}

/** Resolves the base entity constructor for an entity, reference, or tagged ID, throwing on invalid tags. */
export function getConstructorFromValue(value: unknown): MaybeAbstractEntityConstructor<any> {
  return maybeGetConstructorFromReference(value as any) ?? getConstructorFromTaggedId(value as string);
}

function populateConstructorMaps(metas: EntityMetadata[]): void {
  const runtimeConfig = maybeGetRuntimeConfig();
  const tagDelimiter = runtimeConfig && Object.hasOwn(runtimeConfig, "tagDelimiter") ? runtimeConfig.tagDelimiter : ":";
  setTaggedIdDelimiter(tagDelimiter, runtimeConfig?.legacyTagDelimiter);

  for (const meta of metas) {
    if (meta.tagName.includes(clientIdTag))
      throw new Error(`${clientIdTag} is reserved for client IDs and cannot be part of ${meta.type}'s tag`);
    // Add each (root) constructor into our tag -> constructor map for future lookups
    if (!meta.baseType) {
      const existing = tagToConstructorMap.get(meta.tagName);
      if (existing) throw new Error(`Duplicate tag '${meta.tagName}' for ${meta.type} and ${existing.name}`);
      tagToConstructorMap.set(meta.tagName, meta.cstr);
      tagToMetaMap.set(meta.tagName, meta);
      meta.rootTypeIndex = nextRootTypeIndex++;
    }
    // Same for tables, but include subclass tables
    tableToMetaMap.set(meta.tableName, meta);
    typeToMetaMap.set(meta.type, meta);
  }
}

// Do a first pass to flag immutable fields (which we'll use in reverseReactiveHint)
function setImmutableFields(metas: EntityMetadata[]): void {
  for (const meta of metas) {
    // Scan rules for cannotBeUpdated so that we can set `field.immutable`
    for (const rule of meta.config.__data.rules) {
      if (isCannotBeUpdatedRule(rule.fn) && rule.fn.immutable) {
        // Usually the field will exist directly in meta.fields
        const selfField = meta.fields[rule.fn.field];
        // Or it might have come in from a base type in meta.allFields
        const baseField = meta.allFields[rule.fn.field];
        // Either way, at least one should exist
        if (!selfField && !baseField) {
          throw new Error(`Missing field '${meta.type}.${rule.fn.field}' for cannotBeUpdated at ${rule.name}`);
        }
        if (selfField) selfField.immutable = true;
        if (baseField) baseField.immutable = true;
      }
    }
  }
}

// Setup subTypes/baseTypes
function hookUpBaseTypeAndSubTypes(metas: EntityMetadata[]): void {
  const metaByName = metas.reduce(
    (acc, m) => {
      acc[m.type] = m;
      return acc;
    },
    {} as Record<string, EntityMetadata>,
  );
  for (const m of metas) {
    // This is basically m.fields.mapValues to assign the primary alias
    m.allFields = Object.fromEntries(
      Object.entries(m.fields).map(([name, field]) => [name, { ...field, aliasSuffix: "" }]),
    );
    // Only supporting one level of inheritance for now, ideally would loop `while current !== null`
    if (m.baseType) {
      const b = metaByName[m.baseType];
      if (m.inheritanceType === "sti") {
        m.columns = b.columns;
      }
      m.baseTypes.push(b);
      b.subTypes.push(m);
      m.rootTypeIndex = b.rootTypeIndex;
      // Add all the base's fields to our allFields, with the base's aliasSuffix, so that in
      // `WHERE` clauses for `small_publishers`, we'll have joined in `publishers` with an
      // alias + this alias suffix, so can `WHERE` on `${alias}_b0.name = 'foo'` and get
      // to the correct table.
      //
      // Note that we don't need to do this for subtypes, because `em.find` queries aren't
      // allowed to `WHERE` against columns in their subtypes. Maybe someday we can support
      // that like the GraphQL `...on SmallPublisher` syntax, like conditional/subtype-specific
      // clauses.
      Object.entries(b.fields).forEach(([name, field]) => {
        // We use `b0` because that is what addTablePerClassJoinsAndClassTag uses to join in the base table
        const aliasSuffix = b.inheritanceType === "cti" ? "_b0" : "";
        if (name in m.allFields && name !== "id") {
          // If the base field (i.e. group) is already in `m.allFields`, it's from a CTI subtype specializing
          // a base field (i.e. `SmallPublisher.group`), in which case we don't really want it inserted/updated
          // in the `small_publishers` table itself, so we'll delete it from `m.fields`, *but* leave it in
          // m.allFields, with appropriate/overridden `otherEntity: SmallPublisherGroup` config so that it
          // can be used to reverse validation rules/RFs.
          delete m.fields[name];
          m.allFields[name].aliasSuffix = aliasSuffix;
          m.allFields[name].specialized = true;
        } else {
          m.allFields[name] = { ...field, aliasSuffix };
        }
      });
    }
  }
  // Now that base/sub links are complete, cache the hot-path meta arrays that
  // `getBaseAndSelfMetas`/`getBaseSelfAndSubMetas` would otherwise re-allocate per call.
  for (const m of metas) {
    m.baseSelfMetas = [...m.baseTypes, m];
    m.baseSelfAndSubMetas = [...m.baseTypes, m, ...m.subTypes];

    // Index `allFields` after inheritance so each type uses its own serde and read-lock policy.
    // The family shares indexes, but only SmallPublisher has `city`. Publisher and LargePublisher
    // both have undefined at that index.
    const fields = [];
    for (const [name, index] of Object.entries(m.fieldReadIndexes)) {
      const field = m.allFields[name];
      if (field) field.readIndex = index;
      fields[index] = field;
    }
    m.fieldsByIndex = fields;
  }
  // Assign a zero-based `relationStoreIndex` per field name across each base type and its subtypes.
  // Subtypes share one `rootTypeIndex`, so they share one slot per relation name in `EntityRelationStore`.
  for (const m of metas) {
    if (m.baseType) continue;
    const indexes = new Map<string, number>();
    const family = m.baseSelfAndSubMetas!;
    for (const member of family) {
      for (const [name, field] of Object.entries(member.allFields)) {
        if (field.kind !== "o2m" && field.kind !== "o2o" && field.kind !== "m2m") continue;
        let idx = indexes.get(name);
        if (idx === undefined) {
          idx = indexes.size;
          indexes.set(name, idx);
        }
        field.relationStoreIndex = idx;
        if (member.fields[name]) member.fields[name].relationStoreIndex = idx;
      }
    }
  }
}

/** Copy/pastes base AsyncDefaults onto subtypes, so that subtypes can have their own default dependencies. */
function copyAsyncDefaults(metas: EntityMetadata[]): void {
  for (const m of metas) {
    for (const b of m.baseTypes) {
      // Clone in the base asyncDefaults, unless we override our own
      for (const [fieldName, df] of Object.entries(b.config.__data.asyncDefaults)) {
        if (!m.config.__data.asyncDefaults[fieldName]) {
          // Given our subtype its own instance, because we might have different default dependencies.
          // I.e. from a sample domain model, something like:
          // - The base `PlanVersion.type` default depends on `{ identity: "type" }`
          // - The base `Plan.type` has no default itself
          // - The sub `SpecialPlanVersion` inherits type, and specializes `SPV.identity: SP`
          // - The sub `SpecialPlan.type` does have a default
          //
          // So we need to eval `PlanVersion.type` separately from `SpecialPlanVersion.type`, even
          // though they come from the same `config.setDefault` call/lambda in `PlanVersion.ts`.
          m.config.__data.asyncDefaults[fieldName] = new AsyncDefault(df.fieldName, df.fieldHint, df.fn);
        }
      }
    }
  }
}

// Now hook up our reactivity
function reverseIndexReactivity(metas: EntityMetadata[]): void {
  const targets = new CacheTargets();
  targets.indexCollections(metas);
  for (const meta of metas) {
    // Look for reactive validation rules to reverse
    for (const { name, hint, fn } of meta.config.__data.rules) {
      if (hint) {
        const reversals = reverseReactiveHint(meta.cstr, meta.cstr, hint);
        // For each reversal, tell its config about the reverse hint to force-re-validate
        // the original rule's instance any time it changes.
        for (const { kind, entity, path, fields } of reversals) {
          if (kind === "update") {
            getMetadata(entity).config.__data.reactiveRules.push({
              source: entity,
              cstr: meta.cstr,
              name,
              fields,
              path,
              fn,
            });
          }
        }
      }
    }

    // Same reverse-indexing as `rules` above, but for `commitRules` -> `reactiveCommitRules`.
    for (const { name, hint, fn } of meta.config.__data.commitRules) {
      if (hint) {
        const reversals = reverseReactiveHint(meta.cstr, meta.cstr, hint);
        for (const { kind, entity, path, fields } of reversals) {
          if (kind === "update") {
            getMetadata(entity).config.__data.reactiveCommitRules.push({
              source: entity,
              cstr: meta.cstr,
              name,
              fields,
              path,
              fn,
            });
          }
        }
      }
    }

    // Look for reactions to reverse
    for (const { name, hint, fn, runOnce } of meta.config.__data.reactions) {
      const reversals = reverseReactiveHint(meta.cstr, meta.cstr, hint);
      // For each reversal, tell its config about the reverse hint to force-rerun
      // the original reaction's instance any time it changes.
      for (const { kind, entity, path, fields } of reversals) {
        getMetadata(entity).config.__data.reactables.push({
          kind: "reaction",
          source: entity,
          cstr: meta.cstr,
          reactivity: kind,
          name,
          fields,
          path,
          fn,
          runOnce,
        });
      }
    }

    // Methods and properties need synchronous invalidation but have no work to queue at flush.
    for (const [name, prop] of Object.entries(getProperties(meta))) {
      if (!(prop instanceof ReactiveAsyncMethodImpl || prop instanceof ReactivePropertyImpl)) continue;
      targets.indexReactiveHint(meta, name, reverseReactiveHint(meta.cstr, meta.cstr, prop.reactiveHint));
    }

    // Look for ReactiveFields, ReactiveReferences, & ReactiveManyToManys to reverse
    const reactiveRelations = Object.values(meta.allFields).filter(
      (f) =>
        f.kind === "primitive" ||
        (f.kind === "m2o" && f.derived === "async") ||
        (f.kind === "enum" && f.derived === "async") ||
        (f.kind === "m2m" && f.derived === "async"),
    );
    for (const field of reactiveRelations) {
      const ap = (getProperties(meta) as any)[field.fieldName] as
        | ReactiveFieldImpl<any, any, any>
        | AsyncReactiveFieldImpl<any, any, any>
        | ReactiveReferenceImpl<any, any, any, any>
        | ReactiveManyToManyImpl<any, any, any>
        | undefined;
      // We might have an async property configured in joist-config.json that has not yet
      // been made a `hasReactiveField` in the entity file, so avoid continuing
      // if we don't actually have a property/loadHint available.
      if (ap?.reactiveHint) {
        const reversals = reverseReactiveHint(meta.cstr, meta.cstr, ap.reactiveHint);
        targets.indexReactiveHint(meta, field.fieldName, reversals);
        for (const { kind, entity, path, fields } of reversals) {
          getMetadata(entity).config.__data.reactables.push({
            kind: ap instanceof AsyncReactiveFieldImpl ? "query" : "populate",
            cstr: meta.cstr,
            reactivity: kind,
            name: field.fieldName,
            path,
            fields,
            runOnce: false,
          });
        }
      }
    }
  }
  targets.install(metas);
}

/**
 * In addition to the canonical `meta.allFields`, we populate a `meta.polyComponentFields` to
 * disaggregates the poly's components into individual fields so that `em.find` / `parseFindQuery`
 * can support component-specific find queries.
 */
function populatePolyComponentFields(metas: EntityMetadata[]): void {
  for (const meta of metas) {
    for (const [key, field] of Object.entries(meta.allFields)) {
      if (field.kind === "poly") {
        meta.polyComponentFields ??= {};
        for (const comp of field.components) {
          const fieldName = `${key}${comp.otherMetadata().type}`;
          // Synthesize a m2o component that won't be used for any actual read/write serde,
          // but just to help `parseFindQuery` build `WHERE` clauses.
          meta.polyComponentFields[fieldName] = {
            kind: "m2o",
            fieldName,
            fieldIdName: `${fieldName}Id`,
            required: false,
            immutable: false,
            derived: false,
            serde: new SimpleFieldSerde(fieldName, comp.column),
            otherMetadata: comp.otherMetadata,
            otherFieldName: comp.otherFieldName,
            aliasSuffix: field.aliasSuffix,
          } satisfies ManyToOneField & { aliasSuffix: string };
        }
      } else if (field.kind === "m2o") {
        field.otherMetadata().subTypes.forEach((st) => {
          const fieldName = `${key}${st.type}`;
          meta.polyComponentFields ??= {};
          meta.polyComponentFields[fieldName] = {
            ...field,
            // a subtype specific sub-field (i.e. `publisherLargePublishers`) cannot be required (which turns into
            // an `inner join`), even if its parent is, since it won't always be present (i.e. the pointed-at publisher
            // might be a small publisher).
            required: false,
            fieldName,
            fieldIdName: `${fieldName}Id`,
            otherMetadata: () => st,
          } satisfies ManyToOneField & { aliasSuffix: string };
        });
      } else if (field.kind === "o2m") {
        field.otherMetadata().subTypes.forEach((st) => {
          const fieldName = `${key}${st.type}`;
          meta.polyComponentFields ??= {};
          meta.polyComponentFields[fieldName] = {
            ...field,
            fieldName,
            fieldIdName: `${fieldName}Id`,
            otherMetadata: () => st,
          } satisfies OneToManyField & { aliasSuffix: string };
        });
      }
    }
  }
}

function copyRunBeforeBooksToBaseType(meta: EntityMetadata[]): void {
  for (const m of meta) {
    for (const b of m.baseTypes) {
      b.config.__data.runHooksBefore.push(...m.config.__data.runHooksBefore);
    }
  }
}

/** Splits reactables into flush-phase buckets (see `ReactablesByPhase`). */
function splitReactablesByPhase(reactables: readonly Reactable[]): ReactablesByPhase {
  const nonQueries: Reactable[] = [];
  const queries: Reactable[] = [];
  for (const r of reactables) {
    if (r.kind === "query") queries.push(r);
    else nonQueries.push(r);
  }
  return { all: reactables, reactables: nonQueries, reactiveQueries: queries };
}

/** Groups reactables by source field so setters can find dependencies without scanning every reactable. */
function indexReactablesByField(reactables: readonly Reactable[]): Map<string, Reactable[]> {
  const byField = new Map<string, Reactable[]>();
  for (const reactable of reactables) {
    for (const field of reactable.fields) {
      let fields = byField.get(field);
      if (fields === undefined) {
        fields = [];
        byField.set(field, fields);
      }
      if (!fields.includes(reactable)) fields.push(reactable);
    }
  }
  return byField;
}
