import { type Entity } from "src/Entity.ts";
import { type IdOf, getEmInternalApi, hasVisibilityHook } from "src/EntityManager.ts";
import { type Collection, type LoadHint, ensureNotDeleted, fail, normalizeTaggedId } from "src/index.ts";
import { lazyField } from "src/newEntity.ts";
import { AbstractRelationImpl } from "src/relations/AbstractRelationImpl.ts";
import { RelationT, RelationU } from "src/relations/RelationSymbols.ts";
import { CollectionVisibility, filterVisible, replaceVisible } from "src/relations/relationVisibility.ts";
import { runInTrustedContext } from "src/trusted.ts";

export type CustomCollectionOpts<T extends Entity, U extends Entity> = {
  // `load` fetches dependencies. Joist calls `get` to compute membership from the loaded entity.
  load: (entity: T, opts: { forceReload?: boolean }) => Promise<any>;
  /** Returns the value of the custom collection; Joist caches this result until an ORM mutation or forced reload. */
  get: (entity: T) => readonly U[];
  set?: (entity: T, other: U[]) => void;
  find?: (entity: T, id: IdOf<U>) => U | undefined;
  add?: (entity: T, other: U) => void;
  remove?: (entity: T, other: U) => void;
  /** Whether the reference is loaded, even w/o an explicit `.load` call, i.e. for DeepNew test instances. */
  isLoaded: (entity: T) => boolean;
  /**
   * A load hint that can be used to speculatively traverse the dependencies of this collection.  Currently
   * only used by em.importEntity and can be omitted if the collection isn't used with it.
   */
  loadHint?: ((entity: T) => LoadHint<T>) | LoadHint<T>;
};

export function hasCustomCollection<T extends Entity, U extends Entity>(
  opts: CustomCollectionOpts<T, U>,
): CustomCollection<T, U> {
  return lazyField((entity: T, fieldName) => CustomCollection.create<T, U>(entity, opts, fieldName));
}

/**
 * Allows user-defined collections that will work in `populate` / preload hints.
 *
 * This works because Joist's `populate`/preloading is not based on creating giant SQL joins,
 * but instead by just walking "1 dataloader per level". Given this, we don't really care
 * what happens at each "level" of resolution, as long as: a) it's a promise, and b) the
 * caller uses dataloader to be batch friendly.
 *
 * This `CustomCollection` API is fairly low-level; users should more likely prefer higher-level
 * abstractions like `hasManyThrough`, which are built on `CustomCollection`.
 */
export class CustomCollection<T extends Entity, U extends Entity>
  extends AbstractRelationImpl<T, readonly U[]>
  implements Collection<T, U>
{
  /** Selects public interception once for custom, derived, and through collections. */
  static create<T extends Entity, U extends Entity>(
    entity: T,
    opts: CustomCollectionOpts<T, U>,
    fieldName?: string,
  ): CustomCollection<T, U> {
    const Relation = hasVisibilityHook(entity) ? PluginCustomCollection : CustomCollection;
    return new Relation<T, U>(entity, opts, fieldName);
  }

  private loadPromise: Promise<void> | undefined;
  #hasBeenSet = false;
  #isLoaded = false;
  #get: readonly U[] | undefined;
  #getWithDeleted: readonly U[] | undefined;
  #loadHint: LoadHint<T> | undefined;

  constructor(
    entity: T,
    private opts: CustomCollectionOpts<T, U>,
    private readonly lazyFieldName?: string,
  ) {
    super(entity);
  }

  get get(): readonly U[] {
    return this.doGet(false);
  }

  get getWithDeleted(): readonly U[] {
    return this.doGet(true);
  }

  get isLoaded(): boolean {
    if (this.#isLoaded) return true;
    // Only cache true. Loading books and their reviews can make author.reviews available
    // without anyone loading author.reviews directly or changing a field.
    if (!this.opts.isLoaded(this.entity)) return false;
    getEmInternalApi(this.entity.em).isLoadedCache.addNaive(this);
    this.#isLoaded = true;
    return true;
  }

  resetIsLoaded(): void {
    this.#isLoaded = false;
    this.#get = undefined;
    this.#getWithDeleted = undefined;
  }

  get loadHint(): LoadHint<T> | undefined {
    if (this.#loadHint === undefined && this.opts.loadHint !== undefined) {
      const { loadHint } = this.opts;
      this.#loadHint = typeof loadHint === "function" ? loadHint(this.entity) : loadHint;
    }
    return this.#loadHint;
  }

  async load(opts: { withDeleted?: boolean; forceReload?: boolean } = {}): Promise<readonly U[]> {
    ensureNotDeleted(this.entity, "pending");
    if (!this.isLoaded || opts.forceReload) {
      await (this.loadPromise ??= this.opts
        .load(this.entity, opts)
        .then(() => {
          // Other custom collections can read this one, including when its data comes from outside Joist.
          if (opts.forceReload) getEmInternalApi(this.entity.em).isLoadedCache.resetOnForceReload(this);
          this.resetIsLoaded();
          this.#isLoaded = true;
        })
        .finally(() => {
          this.loadPromise = undefined;
        }));
    }
    return this.doGet(opts.withDeleted === true);
  }

  get isPreloaded(): boolean {
    return false;
  }

  preload(): void {
    throw new Error("Not implemented");
  }

  set(values: U[]): void {
    this.ensureNewOrLoaded();
    const { set, add, remove } = this.opts;
    if (set !== undefined) {
      set(this.entity, values);
    } else if (add !== undefined && remove !== undefined) {
      const current = this.get;
      current.filter((value) => !values.includes(value)).forEach((value) => this.remove(value));
      values.filter((value) => !current.includes(value)).forEach((value) => this.add(value));
    } else {
      fail(`'set' not implemented and not inferrable from 'add'/'remove' on ${this}`);
    }
    // A custom setter can change other collections. An inferred setter already resets caches on add/remove.
    // Its first call also changes hasBeenSet, even when membership stays the same.
    if (set !== undefined || !this.#hasBeenSet) this.resetAfterMutation();
    this.#hasBeenSet = true;
  }

  setFromOpts(values: U[]): void {
    this.set(values);
  }

  async find(id: IdOf<U>): Promise<U | undefined> {
    id = normalizeTaggedId(id) as IdOf<U>;
    if (!this.isLoaded) {
      await this.load();
    }
    const { find } = this.opts;
    if (find === undefined) {
      return this.doGet(false).find((other) => other.id === id);
    } else {
      return find(this.entity, id);
    }
  }

  async includes(other: U): Promise<boolean> {
    throw new Error("Not implemented");
  }

  add(other: U): void {
    this.ensureNewOrLoaded();
    const { add } = this.opts;
    if (add === undefined) {
      fail(`'add' not implemented on ${this}`);
    }
    add(this.entity, other);
    this.resetAfterMutation();
  }

  remove(other: U): void {
    this.ensureNewOrLoaded();
    const { remove } = this.opts;
    if (remove === undefined) {
      fail(`'add' not implemented on ${this}`);
    }
    remove(this.entity, other);
    this.resetAfterMutation();
  }

  /** Invalidates dependent collections because callbacks can change membership without writing a Joist field. */
  private resetAfterMutation(): void {
    getEmInternalApi(this.entity.em).isLoadedCache.resetOnUntrackedChange();
  }

  // these callbacks should be no-ops as they ought to be handled by the underlying relations
  async cleanupOnEntityDeleted(): Promise<void> {}
  maybeCascadeDelete(): void {}

  /** Returns the collection's field name for permission checks and error messages. */
  get fieldName(): string {
    // Joist stores lazy collections in the relation map and supplies their field names at creation.
    if (this.lazyFieldName !== undefined) return this.lazyFieldName;
    // Object.entries finds collections assigned directly to the entity.
    // A standalone collection has no field name, so the lookup returns undefined.
    return Object.entries(this.entity).filter((e) => e[1] === this)[0]?.[0];
  }

  get hasBeenSet() {
    return this.#hasBeenSet;
  }

  toString(): string {
    return `CustomCollection(entity: ${this.entity}, fieldName: ${this.fieldName})`;
  }

  private doGet(withDeleted: boolean): readonly U[] {
    ensureNotDeleted(this.entity, "pending");
    if (!this.#getWithDeleted) {
      this.ensureNewOrLoaded();
      // The callback owns its array. Take one snapshot for both getters, even if it returns a mutable list.
      this.#getWithDeleted = Object.freeze([...this.opts.get(this.entity)]);
      getEmInternalApi(this.entity.em).isLoadedCache.addNaive(this);
    }
    if (withDeleted) return this.#getWithDeleted;
    // Custom getters decide which soft-deleted entities belong in their result.
    return (this.#get ??= Object.freeze(this.#getWithDeleted.filter((entity) => !entity.isDeletedEntity)));
  }

  private ensureNewOrLoaded() {
    // This should only be callable in the type system if we've already resolved this to an instance
    if (this.isLoaded) {
      return;
    }
    fail(`${this.entity}.${this.fieldName} was not loaded`);
  }

  [RelationT]: T = null!;
  [RelationU]: U = null!;
}

/** Intercepts the custom relation result after its business callbacks have run. */
class PluginCustomCollection<T extends Entity, U extends Entity> extends CustomCollection<T, U> {
  readonly #visibility = new CollectionVisibility<U>(this.entity);

  override get isLoaded(): boolean {
    return runInTrustedContext(() => super.isLoaded);
  }

  override get get(): readonly U[] {
    // Custom business logic needs complete dependencies. Check visibility back in the caller's context.
    const members = runInTrustedContext(() => super.get);
    return this.#visibility.read(members, false, this.fieldName);
  }

  override get getWithDeleted(): readonly U[] {
    const members = runInTrustedContext(() => super.getWithDeleted);
    return this.#visibility.read(members, true, this.fieldName);
  }

  override async load(opts: { withDeleted?: boolean; forceReload?: boolean } = {}): Promise<readonly U[]> {
    const members = await runInTrustedContext(() => super.load(opts));
    return this.#visibility.read(members, opts.withDeleted, this.fieldName);
  }

  override async find(id: IdOf<U>): Promise<U | undefined> {
    const value = await runInTrustedContext(() => super.find(id));
    return filterVisible(this.entity, this.fieldName, value);
  }

  override set(values: U[]): void {
    const complete = replaceVisible(this.entity, this.fieldName, values, () => runInTrustedContext(() => this.get));
    runInTrustedContext(() => super.set([...complete]));
  }
}
