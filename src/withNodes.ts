/**
 * Runtime implementation for the new type-level helper method.
 * It does nothing at runtime — its only purpose is to help TypeScript
 * narrow the 4th generic (N) through the return type.
 *
 * @returns `this` for chaining
 * @internal
 */
export function withNodes(this: any) {
  return this;
}
