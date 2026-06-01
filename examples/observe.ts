/**
 * Example: Observation with observe()
 * ===================================
 * Demonstrates how to use `observe()` to attach LangChain callback
 * handlers to nodes for logging, tracing, and monitoring.
 *
 * Run: npx tsx examples/observe.ts
 */

import { StateGraph, Annotation, START, END } from '@langchain/langgraph';
import { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import { Serialized } from '@langchain/core/load/serializable';
import { KVMap } from 'langsmith/schemas';
import 'langgraph-middleware';

const GraphState = Annotation.Root({
  text: Annotation<string>,
  result: Annotation<string>,
});

const step1 = async (state: typeof GraphState.State) => {
  // Simulate LLM call or processing
  await new Promise((r) => setTimeout(r, 100));
  return { result: `Step1 processed: ${state.text}` };
};

const step2 = async (state: typeof GraphState.State) => {
  await new Promise((r) => setTimeout(r, 50));
  return { result: `${state.result} → Step2 done` };
};

class TimingCallbackHandler extends BaseCallbackHandler {
  name = 'TimingCallbackHandler';
  private startTimes = new Map<string, number>();

  async handleChainStart(
    chain: Serialized,
    inputs: KVMap,
    runId: string,
    parentRunId?: string,
    tags?: string[],
    metadata?: KVMap,
    runType?: string,
    name?: string,
  ) {
    this.startTimes.set(runId, Date.now());
    console.log(`⏱️  [${name ?? chain.id.join('.')}] Started`);
  }

  async handleChainEnd(
    outputs: KVMap,
    runId: string,
  ) {
    const start = this.startTimes.get(runId);
    const elapsed = start ? Date.now() - start : -1;
    console.log(`✅ [run:${runId.slice(0, 8)}] Completed in ${elapsed}ms`);
  }

  async handleChainError(
    err: Error,
    runId: string,
  ) {
    console.error(`❌ [run:${runId.slice(0, 8)}] Error:`, err.message);
  }
}

const builder = new StateGraph(GraphState)
  .addNode('step1', step1)
  .addNode('step2', step2)
  .addEdge(START, 'step1')
  .addEdge('step1', 'step2')
  .addEdge('step2', END)
  // Attach the timing callback to all nodes
  .observe(
    [new TimingCallbackHandler()],
    // support [...node name], if empty, all nodes
  );

const graph = builder.compile();

console.log('Running graph with timing observation...\n');
const result = await graph.invoke({ text: 'Hello, observability!' });

console.log('\nFinal state:', result);
