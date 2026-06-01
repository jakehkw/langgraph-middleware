import { END, START, StateGraph, isCommand, type NodeSpec } from '@langchain/langgraph';
import type { MiddleHook, StateCallback, StateOf } from './types';

type AnyNodeSpec = NodeSpec<any, any> & { [MIDDLEWARE_WRAPPED]?: boolean };

const MIDDLEWARE_WRAPPED = Symbol('middlewareWrapped');

const extract = <T extends StateGraph<any>>(par: MiddleHook<StateCallback<StateOf<T>>, StateOf<T>>) => {
  if (typeof par === 'function') {
    return { func: par, options: {} };
  }
  return { func: par.func, options: par.options ?? {} };
}

/**
 * Attach before/after hooks around a node.
 *
 * Restrictions (enforced):
 * - You may call .middleware() **at most once** per node name on a given builder.
 *   Nested / repeated calls on the same node are rejected (prevents non-linear execution and
 *   exponential before-hook duplication that occurs with deep nesting).
 * - The `before` function **must not** return a `Command`. Doing so will throw at runtime.
 *   Use the main node or the `after` hook for any Command-based routing.
 *
 * @typeParam T - The `StateGraph` subtype
 * @param this  - The `StateGraph` instance
 * @param name  - Name of a previously registered node
 * @param before - Hook executed before the original node (optional)
 * @param after  - Hook executed after the original node (optional)
 * @param options  - Compile options for the internal subgraph (advanced)
 * @returns `this` for chaining
 * @internal
 */
export function middleware<T extends StateGraph<any>>(
  this: T,
  name: string,
  before?: MiddleHook<StateCallback<StateOf<T>>, StateOf<T>>,
  after?: MiddleHook<StateCallback<StateOf<T>>, StateOf<T>>,
  options?: Parameters<T['compile']>[0],
) {
  const nodes = (this as any).nodes as Record<string, AnyNodeSpec>;
  const nodeSpec = nodes[name];

  if (!nodeSpec) {
    throw new Error(
      `Node "${name}" does not exist on this graph. ` +
        `Register it first with .addNode("${name}", ...)`,
    );
  }

  // Block nested middleware on the same node (prevents exponential before-hook duplication)
  if (nodeSpec[MIDDLEWARE_WRAPPED]) {
    throw new Error(
      `Cannot apply .middleware() to node "${name}" — it has already been wrapped by a previous .middleware() call.\n` +
      'Nested middleware on the same node is not supported.\n' +
      'If you need multiple before/after stages, compose the logic inside a single .middleware() call or use explicit nodes + edges instead.'
    );
  }

  const subGraph = new StateGraph(this.channels).addNode(name, nodeSpec.runnable);

  if (before) {
    const { func, options: nodeOptions } = extract(before);

    // Guard: Before hooks must never return Command (leads to surprising non-native behavior)
    const guardedBefore = async (state: any, config?: any) => {
      const result = await Promise.resolve(func(state, config));
      if (isCommand(result)) {
        throw new Error(
          `Before hooks passed to .middleware("${name}", beforeFn, ...) are not allowed to return Command objects.\n` +
          'Returning Command from a before hook does not behave reliably (the original node may still execute).\n' +
          'Please perform routing with Command from the main node function or the after hook instead.'
        );
      }
      return result;
    };

    subGraph
      .addNode('before_' + name, guardedBefore, nodeOptions)
      .addEdge(START, 'before_' + name)
      .addEdge('before_' + name, name);
  } else {
    subGraph.addEdge(START, name);
  }

  if (after) {
    const { func, options: nodeOptions } = extract(after);
    subGraph
      .addNode('after_' + name, func, nodeOptions)
      .addEdge(name, 'after_' + name)
      .addEdge('after_' + name, END);
  } else {
    subGraph.addEdge(name, END);
  }

  delete nodes[name];
  this.addNode(name, subGraph.compile(options));

  // Mark the newly wrapped node so future .middleware() calls on it are rejected
  const newSpec = nodes[name];
  if (newSpec) {
    newSpec[MIDDLEWARE_WRAPPED] = true;
  }

  return this;
}
