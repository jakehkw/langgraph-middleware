import type { StateGraph } from '@langchain/langgraph';

type Graph = StateGraph<any>

// ── Per-graph inject module queue ─────────────────────────────────────
// We use a WeakMap keyed on each StateGraph instance so that modules are
// garbage-collected when the graph is no longer referenced.
const modulesMap = new WeakMap<
  Graph,
  ((...p: any) => any)[]
>();

/**
 * Retrieves (or creates) the inject-module queue for a given `StateGraph`
 * instance.
 * @internal
 */
export function getInjectModules(
  graph: Graph,
): ((...p: any) => any)[] {
  let list = modulesMap.get(graph);
  if (!list) {
    list = [];
    modulesMap.set(graph, list);
  }
  return list;
}

/**
 * Implementation of `StateGraph.prototype.inject`.
 *
 * Registers one or more functions that will be executed in order before the graph is compiled. 
 * Supports method chaining.
 *
 * @param this  - The `StateGraph` instance
 * @param modules - One or more inject modules
 * @returns `this` for chaining
 * @internal
 */
export function inject(
  this: Graph,
  ...modules: ((...p: any) => any)[]
) {
  const list = getInjectModules(this);
  list.push(...modules);
  return this;
}
