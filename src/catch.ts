import { GraphInterrupt, type StateGraph } from '@langchain/langgraph';
import { RunnableLambda } from '@langchain/core/runnables';
import type { StateOf, AnyNodeSpec } from './types.js';
import { getNodes } from './utils.js';

/**
 * Wraps one or more nodes with try/catch error handling.
 *
 * When a wrapped node throws, the error handler is invoked with:
 *   - `error` — the thrown value
 *   - `state` — the state at the time of failure
 *   - `meta` — the metadata for the node
 *
 * The handler's return value is used as the node's output, allowing graceful
 * recovery or state mutation on failure.
 *
 * @typeParam T - The `StateGraph` subtype
 * @param this  - The `StateGraph` instance
 * @param handler - Error handler receiving (error, state, meta)
 * @param names   - Optional list of node names to wrap; if omitted, all nodes
 * @returns `this` for chaining
 * @internal
 */
export function catchError<T extends StateGraph<any>>(
  this: T,
  handler: (
    error: unknown,
    state: Partial<StateOf<T>>,
    meta: any,
  ) => Partial<StateOf<T>> | Promise<Partial<StateOf<T>>>,
  ...names: string[]
) {
  const nodes = (this as any).nodes as Record<string, AnyNodeSpec>;
  const targets = getNodes(names, nodes);

  for (const [nodeName, spec] of Object.entries(targets)) {
    // Design:
    // We always run the original runnable first.
    // If it throws, we immediately give the error to the user's handler.
    //
    // - If handler returns a value → this attempt is treated as success.
    //   LangGraph will NOT retry further for this task (even if retries remained).
    // - If handler throws → the error propagates to LangGraph, which will then
    //   apply its normal retryPolicy logic for the next attempt (if any remain).
    //
    // Trade-off:
    // This means that for nodes with retryPolicy, using .catch will cause the
    // handler to be invoked on the FIRST error (not only the last).
    // Returning a value from the handler will short-circuit any remaining retries.
    //
    // This is the cleanest and most predictable behavior we can achieve at the
    // current wrapper level while still giving the user powerful control.
    const wrappedRunnable = RunnableLambda.from(
      async (state: StateOf<T>, config?: any) => {
        try {
          return await spec.runnable.invoke(state, config);
        } catch (err: unknown) {
          if (err instanceof GraphInterrupt) {
            throw new Error(`[.catch] Caught a GraphInterrupt in node "${nodeName}". 
              This likely means you are using .catch() on a node that calls interrupt(), which is not supported. 
              The interrupt will be treated as a normal error and passed to your handler, 
              which can lead to unexpected behavior. 
              Please remove .catch() from this node or ensure it does not call interrupt().`);
          }

          const result = await Promise.resolve(handler(err, state, config));
          // If the handler itself throws, it will propagate out of this RunnableLambda.
          // LangGraph will then treat it according to its normal error/retry rules.
          return result;
        }
      }
    );

    nodes[nodeName] = {
      ...spec,
      runnable: wrappedRunnable,
    };
  }

  return this;
}
