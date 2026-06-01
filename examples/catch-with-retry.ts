/**
 * Example: .catch() + retryPolicy — Recommended Usage
 *
 * Key concepts:
 * - When a node has retryPolicy, .catch's handler is called on EVERY failure
 * - Users can decide inside the handler:
 *   1. Return a value → treat this attempt as success (short-circuits remaining retries)
 *   2. Re-throw → let LangGraph continue with its normal retryPolicy logic
 *
 * Run: npx tsx examples/catch-with-retry.ts
 */

import { StateGraph, Annotation, START, END, MemorySaver } from '@langchain/langgraph';
import 'langgraph-middleware';

const GraphState = Annotation.Root({
  task: Annotation<string>(),
  result: Annotation<string | null>({ 
    reducer: (_, next) => next,
    default: () => null 
  }),
  attempts: Annotation<number[]>({
    reducer: (curr, next) => [...(curr ?? []), ...(next ?? [])],
    default: () => [],
  }),
});

const checkpointer = new MemorySaver();
const threadId = 'catch-retry-demo';

// A flaky node with retryPolicy (max 4 attempts)
const flakyNode = async (state: any) => {
  const attempt = (state.attempts?.length ?? 0) + 1;
  state.attempts.push(attempt);

  console.log(`[flakyNode] Attempt #${attempt}`);

  if (attempt < 3) {
    throw new Error(`Attempt ${attempt} failed`);
  }

  return { result: 'Succeeded on attempt 3' };
};

const graph = new StateGraph(GraphState)
  .addNode('flaky', flakyNode, {
    retryPolicy: { maxAttempts: 4, initialInterval: 50 },
  })
  .addEdge(START, 'flaky')
  .addEdge('flaky', END)
  .catch((error, state) => {
    const currentAttempt = state.attempts.length;

    console.log(`[catch handler] Called on failure #${currentAttempt}`);

    // Strategy 1: Recover early on the 2nd failure
    if (currentAttempt === 2) {
      console.log('  → Choosing to recover, returning fallback');
      return {
        result: 'Recovered by catch on attempt 2',
      };
    }

    // Otherwise, let the error propagate (LangGraph handles retry)
    console.log('  → Choosing to re-throw the error');
    throw error;
  }, 'flaky')
  .compile({ checkpointer });

console.log('=== Starting execution ===\n');

const result = await graph.invoke(
  { task: 'demo' },
  { configurable: { thread_id: threadId } }
);

console.log('\n=== Final result ===');
console.log(result);
console.log('Actual attempts:', result.attempts);
