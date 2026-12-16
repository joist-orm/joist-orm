---
title: Tagged Ids
description: Documentation for Tagged Ids
sidebar:
  order: 2
---

Joist automatically "tags" entity ids, by prefixing them with a per-entity identifier.

For example, assuming the `Author` entity is configured to use `a` as it's tag, then `a.id` returns `"a:1"` instead of `1`:

```typescript
const a = await em.findOneOrFail(Author, { firstName: "first" });
// Outputs `a:1`
console.log(a.id);
```

In the database, the `authors.id` column is still an auto-increment integer and has an int value of `1` for this row, Joist just handles automatically adding & removing the `a:` prefix while loading/saving to the database.

## Tag Assignment

For the tag names, when you add a new table, Joist guesses a tag name to use by abbreviating the table name, i.e. `book_reviews` is `br` or `foo_bar_zazzes` is `fbz`.

If there is a collision, i.e. the `br` abbreviation is already taken by an existing table in `joist-config.json`, then Joist will use the full entity name, i.e. `bookReview`.

The guessed tag name is then stored `joist-config.json`, where you can easily change it if Joist initially guesses wrong.

However, once you have a given tagged id deployed in production, you should probably never change it (i.e. change the `bookReview` tag to `bkr`), because even though Joist internally would immediately start using the new tag value (after the change is deployed), if any other external systems have copies of your ids (like you've stored `bookReview:1` in an external/3rd party system), those externally-stored ids will now be incorrect, and Joist will be unload to load them.

## Rationale

There are a few reasons for this feature:

- Avoiding "Wrong Id" Bugs
- Easier debugging
- Convenient GraphQL integration

### Avoiding "Wrong Id" Bugs

Knowing the entity type for each id eliminates a class of bugs where ids are passed incorrectly across entity types.

For example, a bug like:

```typescript
const id = someAuthor.id;
// ...lots of lines of code go by...
// Oops, I used an "author id" to find a book...
const book = em.load(Book, id);
```

Frustratingly, often these "wrong id" bugs will be missed during local testing, because every table only has a few rows of `id 1`, `id 2`, so it's easy to have `id 1` taken from the `authors` table and accidentally work when looking it up in the `books` table.

It's not until production when `books` `id 1,203,345` is accidentally used as an `author_id` and a "invalid foreign key" constraint fails that we realize we'd try to insert bad data (and may have already been inserting bad data in production up until this point).

Note that Joist's entities also use strongly-typed id types (i.e. `Author.id` returns an `AuthorId`) to help prevent this with static type checking, but typed ids only prevent "wrong id" bugs that happen internally in the backend code (so, technically within our above example, we should get a compile error that `id` needs to be a `BookId`, which is great).

However, tagged ids extends "typed ids"-style protection to API calls, i.e. if a client calls the API for "author `a:1`" and then makes a subsequent API call that accidentally uses `a:1` as a book id, Joist will throw a runtime error that it expected a `b:...` prefixed id.

### Easier Debugging

Seeing tagged ids in console output and error messages makes debugging easier because you immediately know which entity that was for, without having to manually annotate the ids in your logging statements, like with `authorId=${...}`, or when the `id` is in JSON payloads.

This seems minor, but in our experience once you've worked with tagged ids in log output, API calls, error messages, etc., you get really attached to the developer experience.

### Convenient GraphQL Integration

In GraphQL, there is a dedicated `ID` type for id fields, e.g. for modeling an `type Author { id: ID! }` field.

Granted, it is not required to use the `ID` type, i.e. you can just as well use `id: Integer!`, but the `ID` type is encouraged/more idiomatic because it is opaque, meaning it hides the `id`'s implementation details from the client.

I.e., to an external client, it shouldn't really matter if your internal id is "a number" or "a uuid" or "a string", and so having this `ID` type is how GraphQL represents that opaqueness.

That said, in practice the "opaque" `ID` type ends up being mapped to `string`s in actual languages like TypeScript or Go, since a string value can effectively encode/represent other types like a number, or a UUID (albeit with some overhead).

So while Joist is technically GraphQL-agnostic, if you are implementing a GraphQL system (which is what drove Joist's original development), the GraphQL layer already wants "the id is a string", so it is convenient if the `Author` entity's `id` is already a string, as then your resolver layer doesn't have to constantly map back/forth from integers to strings for output, and strings to `parseInt`-d integers for input.

Joist does all of that internally, i.e. "string/number mapping" between the API/entity domain layer and the database columns.

### But I'm Not Using GraphQL

Even if you're not using GraphQL, both benefits/rationale of:

- Id implementations should be opaque to external clients, and
- Tagged ids prevent "wrong id" bugs

Are applicable to any system, so ideally you could apply the "id is a string" approach to your REST or GRPC or other APIs.

That said, if you have an existing `number`-based API that you can't change, use `entity.idDb` for entities with integer keys. Use `tagId` to tag incoming numeric IDs.

(Also, see the section below for disabling tagged IDs if you'd prefer that.)

## Running SQL Queries

If you have an entity, use `book.idDb` to get its untagged database key. The type is `number` for a Postgres `int` key and `string` for `bigint`, UUID, or text, regardless of the configured `idType`. Like `book.id`, it throws if no ID has been assigned yet.

If you only have a tagged ID, use `deTagId` to get its untagged string:

```typescript
const query = someKnexQuery();
query.whereIn("books.id", deTagId(getMetadata(Book), bookId));
```

`deTagId` uses the `Book` metadata to check that any tag on `bookId` matches the expected `b:` prefix.

If you need to detag a value without knowing the entity type, you can use `unsafeDeTagIds`.

## Untagged Id Fallback

If you do happen to given Joist untagged ids, it will still work, for example:

```typescript
const id = "1";
// This will work, the `a:` prefix is not strictly required
const a = await em.load(Author, id);
```

## Slug Ids

For URL-friendly tagged ids without the `:` delimiter, set `tagDelimiter` to an empty string:

```json
{
  "idType": "tagged-string",
  "tagDelimiter": ""
}
```

An author whose database id is `1` will then have an id of `"a1"`. Tags must contain only letters and primary keys must be non-negative `int` or `bigint` values, making every slug unambiguously parseable as an alphabetic tag followed by digits. For example, `tagFromId("author123")` returns `"author"`.

Slug ids retain the same entity-tag validation as regular tagged ids. Metadata-free utilities such as `isTaggedId(id)`, `tagFromId(id)`, and `unsafeDeTagIds(ids)` use the configured delimiter.

You can also choose a custom delimiter. For example, `"tagDelimiter": "_"` produces ids such as `"a_1"`. Omitting `tagDelimiter` retains the default `:`. A custom delimiter cannot occur in or overlap the end of an entity tag, so every tagged id remains unambiguous.

### Migrating existing links to slugs

`tagDelimiter` controls what Joist writes. `legacyTagDelimiters` lists additional formats Joist accepts as input.
By default Joist accepts only the configured format and the usual untagged keys.

Roll out the change in two deployments. For each one, update `joist-config.json`, regenerate your entities, and deploy.

1. **Update readers first.** Keep writing `a:1`, but accept `a1` too:

   ```json
   { "tagDelimiter": ":", "legacyTagDelimiters": [""] }
   ```

   Update workers and clients that parse IDs or compare strings. Wait until all readers accept both formats.

2. **Switch writers to slugs.** Keep accepting `a:1` indefinitely for bookmarks, queued messages, and stored IDs:

   ```json
   { "tagDelimiter": "", "legacyTagDelimiters": [":"] }
   ```

   If you need to roll back, use the first configuration so links created after the switch still work.

```ts
const author = await em.load("a:1");
author.id; // "a1"
author === (await em.load(Author, "a1")); // true
normalizeTaggedId("a:1"); // "a1"
```

Joist keeps one entity per ID. Numeric primary and foreign keys need no backfill. Joist does not rewrite arbitrary
strings in JSON, text columns, or caches. Use `normalizeTaggedId` on decoded IDs before comparing them in your app.
For exact text lookups, query both spellings or backfill the stored keys. The helper preserves the digits and leaves
unrecognized inputs unchanged. Use `isTaggedId(id)` to check the format or `isTaggedId(Author.metadata, id)` to check the author tag too.

Both deployments require alphabetic tags and non-negative `int` or `bigint` keys. Whenever `legacyTagDelimiters` is nonempty, separators
must be empty or contain no letters, digits, or `#`. Client IDs such as `a#1` keep their original format.

## Disabling Tagged Ids

If you're migrating an existing system to Joist, or just don't want to use tagged ids (although you should try them and see!), you can disable them in the `joist-config.json` file by setting the `idType`:

```json
{
  "idType": "untagged-string"
}
```

This will change the return value of `Author.id` from `"a:1"` to just `"1"`.

Note the value is still a string; we've not added support for returning numbers yet, see [#368](https://github.com/joist-orm/joist-orm/issues/368).
