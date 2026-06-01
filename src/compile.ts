import { StateGraph, type CompiledStateGraph } from '@langchain/langgraph';
import { getInjectModules } from './inject.js';

/** Reference to the original `StateGraph.prototype.compile` method. */
const originalCompile = StateGraph.prototype.compile;

/**
 * Overrides `StateGraph.prototype.compile` to execute all registered inject
 * modules before the original compilation logic runs.
 *
 * **Important:** Async inject modules are NOT supported here — use
 * `.compileAsync()` for modules that return a `Promise`.
 *
 * @param args - Arguments forwarded to the original `compile()` method
 * @returns A compiled state graph
 * @internal
 */
(StateGraph.prototype as any).compile = function (...args: unknown[]) {
  const self = this as any;
  const modules = getInjectModules(self);

  for (const mod of modules) {
    const result = mod(self);
    if (result instanceof Promise) {
      throw new Error(
        'Async module detected in StateGraph.inject(). ' +
          'Module must be synchronous when using .compile() — ' +
          'if you need async setup, use .compileAsync() instead.',
      );
    }
  }

  return originalCompile.apply(self, args as any);
};

/**
 * Implementation of `StateGraph.prototype.compileAsync`
 * Execute all registered inject modules (including async ones) before compilation.
 *
 * @param args - Arguments forwarded to the original `compile()` method
 * @returns A Promise resolving to a compiled state graph
 * @internal
 */
(StateGraph.prototype as any).compileAsync = async function (...args: unknown[]) {
  const self = this as any;
  const modules = getInjectModules(self);

  for (const mod of modules) {
    await Promise.resolve(mod(self));
  }

  return originalCompile.apply(self as any, args as any) as CompiledStateGraph<any, any, any>;
};
