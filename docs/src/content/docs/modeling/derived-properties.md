---
title: Derived Properties
description: Documentation for Derived Properties
sidebar:
  order: 6
---

In Joist, Derived Properties are values that can be calculated/derived from other data within your domain model, for example:

* Deriving an Author's `fullName` from their `firstName` and `lastName`
* Deriving an Author's `numberOfBooks` from their `books` collection

Derived Properties **are not stored in the database**, but are calculated on-the-fly when accessed. Joist also supports [Reactive Fields](./reactive-fields), which are similar to Derived Properties but **are stored in the database**.

## Application-cached Async Methods

`hasReactiveAsyncMethod` is a flavor of `hasAsyncMethod` that takes a reactive hint instead of a load hint, and allows applications to pass an `onInvalidate` callback. Joist invokes `onInvalidate` lazily on the next read or call after an upstream dependency changes, rather than mid-mutation.

This allows the method's implementation to cache expensive operations, typically on the entity's `transientFields`, and reset that cache before recomputing when an in-progress mutation has changed the data.

For example, suppose an author has an expensive book-search method that ranks book titles for a query using each book's title and tags. Caching is particularly useful if `rankedBookTitles` is called many times in a loop by other business logic. The application caches the ranked titles by query:

```ts
class Author extends AuthorCodegen {
  readonly transientFields = {
    rankedBookTitles: new Map<string, string[]>(),
  };

  readonly rankedBookTitles: AsyncMethod<Author, [string], string[]> = hasReactiveAsyncMethod(
    { books: { title: {}, tags: "name" } },
    (author, query) => {
      const cache = author.transientFields.rankedBookTitles;
      if (!cache.has(query)) {
        cache.set(query, rankBookTitles(author.books.get, query));
      }
      return cache.get(query)!;
    },
    {
      onInvalidate: (author) => author.transientFields.rankedBookTitles.clear(),
    },
  );
}
```

Here, `rankBookTitles` is the application's ranking function. Adding or removing a book, editing a title, changing a book's tags, or renaming a tag (i.e. changing any data in the reactive hint) marks the method stale so the next `call` or `load` runs `onInvalidate` and clears the cached results before recomputing.

`hasReactiveField` accepts the same optional third argument for application-owned intermediate caches, and likewise runs `onInvalidate` lazily on the next read or recalculation after a watched dependency changes:

```ts
readonly searchIndex = hasReactiveField(
  { books: "title" },
  (author) => buildSearchIndex(author.books.get, author.transientFields.searchTokens),
  { onInvalidate: (author) => author.transientFields.searchTokens.clear() },
);
```

## Sync Properties

Synchronous properties calculate their value from other values immediately available on the same entity; because of this, they can always be accessed, and are just getters:

```ts
class Author {
  get fullName(): string {
    return this.firstName + (this.lastName ? ` ${this.lastName}` : "");
  }
}
```

## Async Properties

Asynchronous Properties calculate their value from the entity and other related child/parent entities.

For example, to implement an `Author`'s `numberOfBooks` property that requires counting the Author's `books` collection, use `hasProperty` with a populate hint stating it depends on the `books` collection:

```typescript
export class Author {
  readonly numberOfBooks: Property<Author, number> = hasProperty(
    // Declare the relations to load
    "books",
    // Only `a.books` will be marked as loaded
    (a) => a.books.get.length
  );
}
```

Because this calculation fundamentally requires having the `books` loaded, it is marked as `async` and requires loading with a populate hint to access:

```typescript
// Load an author without any populate hints
const a1 = await em.load(Author, "a:1");
// `.get` is not available, so `numberOfBooks` requires an await
const num1 = await a1.numberOfBooks.load();

// Load the author with `numberOfBooks` populated
const a2 = await em.load(Author, "a:1", "numberOfBooks");
// `.get` is now available and can be called immediately
const num2 = a2.numberOfBooks.get;
```

Like populate hints, `hasProperty`s can used nested hints:

```typescript
export class Author {
  readonly latestComments: Property<Author, Comment[]> = hasProperty(
    // Pass a nested load hint
    { publisher: "comments", comments: {} },
    // `a` will have the deep relations loaded
    (a) => [...(a.publisher.get?.comments.get ?? []), ...a.comments.get],
  );
}
```

## Reactive Getters

If you want to access derived properties, like the `fullName` getter in the first example, from [Reactive Fields](./reactive-fields), Joist needs to know which specific fields `fullName` depends.

You can do this by using `hasReactiveGetter`, which declares the business logic's dependencies:

```typescript
class Author {
  readonly fullName: ReactiveGetter<Author, string> = hasReactiveGetter(
    "fullName",
    // Declare the other fields we depend on
    ["firstName", "lastName"],
    // `a` will be limited to using only `firstName` and `lastName`
    a => a.firstName + (a.lastName ? ` ${a.lastName}` : ""),
  );
}
```

Now, even though `Author.fullName` itself is not stored in the database, if any __other__ reactive values want to depend on `Author.fullName`, Joist will know when the `fullName` value becomes dirty, and those downstream values should be recalculated.

`ReactiveGetter`s are limited to depending on fields directly on the entity itself, which means they can be accessed at any time, without being loaded:

```typescript
// Load the author, without any populate hint
const a = await em.load(Author, "a:1");
// We can still call the fullName logic
console.log(a.fullName.get);
```

## Reactive Async Properties

Similar to Reactive Getters, if you have a [Reactive Field](./reactive-fields) that wants to depend on an Async Property, you need to declare the property's **field-level** dependencies by using `hasReactiveProperty`:

```typescript
export class Author {
  readonly numberOfBooks: Property<Author, number> =
   hasReactiveProperty(
     // Now this is a field-level reactive hint
     { books: "title" },
     // `a` can only access fields declared by the hint
     (a) => a.books.get.filter((b) => b.title !== undefined).length,
   );
}
```

This is similar to regular `hasProperty`s, except that the hint declares the specific fields that the lambda uses, and the lambda will be restricted from using any field not declared in the hint. 
