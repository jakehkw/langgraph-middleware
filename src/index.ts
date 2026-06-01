/**
 * langgraph-middleware
 * ===================
 * Middleware utilities for LangGraph's `StateGraph`.
 *
 * @packageDocumentation
 */

/* eslint-disable @typescript-eslint/no-unused-vars */

// ── Module Augmentation ────────────────────────────────────────────
import type { 
  START, 
  CompiledStateGraph,
  StateDefinitionInit,
  ExtractStateType,
  ExtractUpdateType,
  StateDefinition,
  ToStateDefinition,
  AnyStateSchema,
} from '@langchain/langgraph';
import { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import type { StateOf, NodeNamesOf, ExtractStateGraphModule, LastFunction, StateCallback, MiddleHook } from './types';

type ExtractStateDefinition<T> = T extends AnyStateSchema ? T : T extends StateDefinitionInit ? ToStateDefinition<T> : StateDefinition;

declare module '@langchain/langgraph' {
  type StateGraphWithInject<
    T,
    NewNodes extends string | readonly string[] = typeof START,
  > = T extends StateGraph<infer A, infer B, infer C, infer Node, infer D, infer E, infer F, infer G, infer H, infer I>
    ? StateGraph<A, B, C, Node | (NewNodes extends readonly string[] ? NewNodes[number] : NewNodes), D, E, F, G, H, I>
    : never;

  interface StateGraph<
    SD extends StateDefinitionInit | unknown,
    S = ExtractStateType<SD>,
    U = ExtractUpdateType<SD, S>,
    N extends string = typeof START,
    I extends StateDefinitionInit = ExtractStateDefinition<SD>,
    O extends StateDefinitionInit = ExtractStateDefinition<SD>,
    C extends StateDefinitionInit = StateDefinition,
    NodeReturnType = unknown,
    InterruptType = unknown,
    WriterType = unknown,
  > {
    /**
     * Implementation of `StateGraph.prototype.inject`.
     *
     * Registers one or more functions that will be executed in order before the graph is compiled. 
     * Supports method chaining.
     * @param modules - One or more inject modules containing the graph instance in its param.
     * @returns `this` for chaining
     */
    inject<T extends ((p: this) => this)[]>(
      ...modules: T
    ): this;
    inject<T extends any[], U extends ExtractStateGraphModule<LastFunction<T[number]>>, const Nodes extends NodeNamesOf<Parameters<U>[0]>>(
      ...modules: T
    ): StateGraphWithInject<
      StateGraph<SD, S, ExtractUpdateType<SD, S>, NodeNamesOf<this> | N, ExtractStateDefinition<SD>, ExtractStateDefinition<SD>, StateDefinition, unknown, unknown, unknown>, 
      Nodes
    >;

    /**
     * Wraps one or more nodes with try/catch error handling.
     *
     * When a wrapped node throws, the error handler is invoked with:
     *   - `error` — the thrown value
     *   - `state` — the state at the time of failure
     *   - `meta`  — the RunnableConfig (with metadata, executionInfo, etc.)
     *
     * The handler's return value is used as the node's output, allowing graceful
     * recovery or state mutation on failure.
     *
     * ⚠️ IMPORTANT RESTRICTION:
     * You **cannot** use `.catch()` on nodes that may call `interrupt()`.
     * If `GraphInterrupt` is caught, it is immediately re-thrown as a regular
     * Error to prevent silent checkpoint corruption. The handler will NOT receive it.
     *
     * @param handler - Error handler receiving (error, state, meta)
     * @param names   - Optional list of node names to wrap; if omitted, all existing nodes
     * @returns `this` for chaining
     */
    catch(
      handler: (
        error: any,
        state: Partial<StateOf<this>>,
        meta: any,
      ) => Partial<StateOf<this>> | Promise<Partial<StateOf<this>>>,
      ...names: NodeNamesOf<this>[]
    ): this;

    /**
     * Attaches LangChain callback handlers to one or more nodes for
     * observability (logging, tracing, monitoring).
     *
     * Each targeted node is wrapped so that its execution is reported through
     * the provided callbacks. The `runName` in callback events is set to the
     * node name for easy identification.
     *
     * @param callbacks - Array of callback handlers to attach
     * @param names - Optional list of node names to observe; if omitted, all nodes
     * @returns `this` for chaining
     */
    observe(
      callbacks: BaseCallbackHandler[],
      ...names: NodeNamesOf<this>[]
    ): this;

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
     * @param name  - Name of a previously registered node
     * @param before - Optional before hook (plain function or { func, options })
     * @param after  - Optional after hook (plain function or { func, options })
     * @param options  - Compile options for the internal subgraph (advanced)
     * @returns `this` for chaining
     */
    middleware<T = MiddleHook<StateCallback<StateOf<this>>, StateOf<this>>, U = T, V = T>(
      name: NodeNamesOf<this>,
      before?: U,
      after?: V,
      options?: Parameters<this['compile']>[0],
    ): this;

    /**
     * Implementation of `StateGraph.prototype.compileAsync`
     * Execute all registered inject modules (including async ones) before compilation.
     *
     * @param args - Arguments forwarded to the original `compile()` method
     * @returns A Promise resolving to a compiled state graph
     */
    compileAsync(...args: any[]): Promise<CompiledStateGraph<any, any, any>>;

    /**
     * A type-level only chain method to explicitly tell TypeScript
     * that certain node names now exist on this builder.
     *
     * This is useful after .inject() or stepwise .addNode() calls,
     * where the variable's static type hasn't automatically picked up
     * the newly added nodes.
     *
     * Example:
     *   const b = new StateGraph(GraphState)
     *     .inject(addTimestampModule)
     *     .withNodes<'timestamp'>();
     *
     * After this, NodeNamesOf<typeof b> will include "timestamp".
     */
    withNodes<Nodes extends string[]>(
      ...names: Nodes
    ): StateGraphWithInject<
      StateGraph<SD, S, ExtractUpdateType<SD, S>, NodeNamesOf<this>, ExtractStateDefinition<SD>, ExtractStateDefinition<SD>, StateDefinition, unknown, unknown, unknown>, 
      Nodes
    >;
  }
}

// ═══════════════════════════════════════════════════════════════════════
// Apply prototype augmentations (side effects)
// ═══════════════════════════════════════════════════════════════════════

import { StateGraph } from '@langchain/langgraph';
import './compile.js';
import { inject } from './inject.js';
import { middleware } from './middleware.js';
import { catchError } from './catch.js';
import { observe } from './observe.js';
import { withNodes } from './withNodes';

const proto = StateGraph.prototype as any;

if (!Object.prototype.hasOwnProperty.call(proto, 'inject')) {
  proto.inject = inject;
}
if (!Object.prototype.hasOwnProperty.call(proto, 'middleware')) {
  proto.middleware = middleware;
}
if (!Object.prototype.hasOwnProperty.call(proto, 'catch')) {
  proto.catch = catchError;
}
if (!Object.prototype.hasOwnProperty.call(proto, 'observe')) {
  proto.observe = observe;
}
if (!Object.prototype.hasOwnProperty.call(proto, 'withNodes')) {
  proto.withNodes = withNodes;
}

export type { StateOf, NodeNamesOf } from './types.js';