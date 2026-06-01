import type { StateGraph, NodeSpec } from '@langchain/langgraph';
import { RunnableLambda } from '@langchain/core/runnables';
import type { RunnableConfig } from '@langchain/core/runnables';
import type { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import type { StateOf } from './types.js';
import { getNodes } from './utils.js';

type AnyNodeSpec = NodeSpec<any, any>;

/**
 * Attaches LangChain callback handlers to one or more nodes for
 * observability (logging, tracing, monitoring).
 *
 * Each targeted node is wrapped so that its execution is reported through
 * the provided callbacks. The `runName` in callback events is set to the
 * node name for easy identification.
 *
 * @typeParam T - The `StateGraph` subtype
 * @param this      - The `StateGraph` instance
 * @param callbacks - Array of callback handlers to attach
 * @param names     - Optional list of node names to observe; if omitted, all nodes
 * @returns `this` for chaining
 * @internal
 */
export function observe<T extends StateGraph<any>>(
  this: T,
  callbacks: BaseCallbackHandler[],
  ...names: string[]
) {
  const nodes = (this as any).nodes as Record<string, AnyNodeSpec>;
  const targets = getNodes(names, nodes);

  for (const [nodeName, spec] of Object.entries(targets)) {
    const wrappedRunnable = RunnableLambda.from(
      async (state: StateOf<T>, config?: RunnableConfig) =>
        spec.runnable.invoke(state, config),
    ).withConfig({
      callbacks,
      runName: nodeName,
    });

    nodes[nodeName] = {
      ...spec,
      runnable: wrappedRunnable,
    };
  }

  return this;
}
