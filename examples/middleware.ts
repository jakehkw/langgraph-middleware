/**
 * Example: Middleware Usage
 * ==============================
 * Demonstrates how to use `middleware()` to add
 * before/after hooks to a LangGraph node — with full TypeScript support.
 *
 * Run: npx tsx examples/middleware.ts
 */

import { StateGraph, Annotation, START, END, MemorySaver } from '@langchain/langgraph';
import { traceable } from 'langsmith/traceable';
import 'langgraph-middleware';

const GraphState = Annotation.Root({
  input: Annotation<number>,
  output: Annotation<number>,
  logs: Annotation<string[]>({
    reducer: (curr, next) => (curr ?? []).concat(next ?? []),
    default: () => [],
  }),
});

const processNode = async (state: typeof GraphState.State) => {
  return { output: state.output + 1, logs: [`[middle] Previous: ${state.output}`]};
};

let attempt = 0;

const builder = new StateGraph(GraphState)
  .addNode('process', processNode)
  .addNode('test', () => ({ input: 100 }))
  .addEdge(START, 'process')
  .addEdge('process', 'test')
  .addEdge('test', END)
  // Attach before/after hooks to the 'process' node
  .middleware(
    'process',
    // Before hook: runs before the original node
    traceable((state) => {
        return { output: state.input + 1, logs: [`[before] Start: ${state.input}`] };
      }, {
        'name': 'before'
      }
    ),
    // After hook: runs after the original node
    {
      func: (state) => {
        attempt++;
        if (attempt < 3) {
          throw new Error(`Simulated failure on attempt ${attempt}`);
        }
        return { output: state.output + 1, logs: [`[after] End: ${state.output}`] };
      }, 
      options: {
        'retryPolicy': {
          'maxAttempts': 3
        }
      }
    }
  );

const graph = builder.compile({
  checkpointer: new MemorySaver(),
});

const result = await graph.invoke({ input: 0 },{
  configurable: { thread_id: 'build-2' },
});

console.log('Attempts:', attempt);
console.log('\nFinal state:');
console.log(JSON.stringify(result, null, 2));
