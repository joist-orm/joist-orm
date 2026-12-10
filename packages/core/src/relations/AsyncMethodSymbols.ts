// These symbols live in their own module, instead of `hasAsyncMethod.ts`, to avoid an import cycle.
// `hasAsyncMethod.ts` imports `loadHints.ts`, which leads to `hasReactiveAsyncMethod.ts`, whose class uses
// `AsyncMethodM` as a computed key. That key is read while the class is defined, which was before
// `hasAsyncMethod.ts` had finished loading, so CommonJS runners like jest failed with a ReferenceError.
export const AsyncMethodM = Symbol();
export const AsyncMethodPopulateSecret = Symbol();
