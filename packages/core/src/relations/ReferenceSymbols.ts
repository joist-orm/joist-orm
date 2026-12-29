// Exported and used in sub-interfaces/types per https://stackoverflow.com/a/70437874/355031
export const ReferenceN = Symbol();

// References store this symbol in `#value` until they resolve the target.
// I.e. `author.publisher` holds `undefined` once Joist knows the author has no publisher.
export const unloaded = Symbol("unloaded");
