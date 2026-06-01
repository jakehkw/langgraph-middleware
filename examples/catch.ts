/**
 * Example: Error Handling with catch()
 * ====================================
 * Demonstrates how to use `catch()` to gracefully handle errors
 * thrown by graph nodes.
 *
 *
 * Run: npx tsx examples/catch.ts
 */
import { StateGraph, Annotation, START, END, Runtime } from '@langchain/langgraph';
import 'langgraph-middleware';

const GraphState = Annotation.Root({
  task: Annotation<string>,
  result: Annotation<string>,
  error: Annotation<string | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
});

const riskyNode = async (state: typeof GraphState.State, meta: Runtime) => {
  console.log('[Attempt] riskyNode: ' , meta.executionInfo?.nodeAttempt)
  if (state.task === 'fail') {
    throw new Error(`Task "${state.task}" is configured to fail!`);
  }
  return { result: `Completed task: ${state.task}` };
};

const finalizeNode = async (state: typeof GraphState.State) => {
  return { result: `Finalized: ${state.result ?? 'no result'}` };
};

const builder = new StateGraph(GraphState)
  .addNode('risky', riskyNode)
  .addNode('finalize', finalizeNode)
  .addEdge(START, 'risky')
  .addEdge('risky', 'finalize')
  .addEdge('finalize', END)
  // Wrap the 'risky' node with error handling
  .catch(
    (err, state, meta: any) => {
      console.error(`[catch] Node "${meta.metadata.langgraph_node}" failed:`, String(err));
      return {
        result: `Recovered from error in "${meta.metadata.langgraph_node}"`,
        error: String(err),
      };
    },
    'risky', 'finalize', // support [...node name], if empty, all nodes
  );

// ── Compile and test ──────────────────────────────────────────────────
const graph = builder.compile();

// Test 1: Successful execution
console.log('=== Test 1: Normal execution ===');
const successResult = await graph.invoke({ task: 'greet' });
console.log(successResult);

// Test 2: Error recovery
console.log('\n=== Test 2: Error recovery ===');
const errorResult = await graph.invoke({ task: 'fail' });
console.log(errorResult);
