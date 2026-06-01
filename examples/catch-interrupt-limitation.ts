/**
 * IMPORTANT DOCUMENTATION EXAMPLE
 *
 * .catch() + interrupt() Known Limitation
 *
 * When using .catch() on a node that calls interrupt() (or may produce GraphInterrupt),
 * unexpected behavior can occur:
 * - The interrupt may be swallowed by the error handler.
 * - Checkpointing and resume semantics can be affected.
 *
 * Recommendation: Do NOT use .catch() on nodes that use interrupt().
 * Handle errors inside the node or with explicit error-handling nodes instead.
 *
 * Run: npx tsx examples/catch-interrupt-limitation.ts
 */

import { StateGraph, Annotation, START, END, MemorySaver, interrupt } from '@langchain/langgraph';
import 'langgraph-middleware';

const GraphState = Annotation.Root({
  value: Annotation<number>({ 
    reducer: (_, next) => next,
    default: () => 0 
  }),
});

async function run() {
  const cp = new MemorySaver();

  const graph = new StateGraph(GraphState)
    .addNode('risky', async () => {
      const decision = await interrupt('Need human approval');
      return { value: decision ? 1 : 0 };
    })
    .addEdge(START, 'risky')
    .addEdge('risky', END)
    // WARNING: This combination is not recommended
    .catch((err) => {
      console.log('[.catch] Handler received:', err);
      return { value: 42 }; // This may swallow or interfere with the interrupt
    }, 'risky')
    .compile({ checkpointer: cp });

  console.log('=== Demonstrating .catch() + interrupt() Limitation ===\n');

  // This will throw an error because .catch() detects GraphInterrupt and rejects it.
  await graph.invoke({ value: 0 }, { configurable: { thread_id: 'limitation-demo' } });
}

run().catch(console.error);
