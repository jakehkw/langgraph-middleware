/**
 * Example: .middleware() + Checkpointer (Persistence)
 * =====================================================
 * 
 * This example demonstrates what ACTUALLY happens when you combine
 * .middleware() with a real checkpointer (MemorySaver).
 * 
 * IMPORTANT:
 * - .middleware() turns your node into a *subgraph*
 * - With xray: true on getGraphAsync(), you will see synthetic nodes:
 *     "yourNode:before_yourNode" and "yourNode:after_yourNode"
 * - Callbacks (observe) will also see these internal node names
 * - Checkpoint namespaces can become more complex
 * 
 * Run: npx tsx examples/middleware-with-checkpointer.ts
 */

import { StateGraph, Annotation, START, END, MemorySaver } from '@langchain/langgraph';
import 'langgraph-middleware';

const GraphState = Annotation.Root({
  input: Annotation<string>(),
  output: Annotation<string>(),
  logs: Annotation<string[]>({
    reducer: (curr, next) => (curr ?? []).concat(next ?? []),
    default: () => [],
  }),
});

const mainLogic = async (state: typeof GraphState.State) => {
  console.log('   [mainLogic] executing...');
  return { output: `processed:${state.input}` };
};

const checkpointer = new MemorySaver();
const threadId = 'demo-mw-persistence';

const builder = new StateGraph(GraphState)
  .addNode('main', mainLogic)
  .addEdge(START, 'main')
  .addEdge('main', END)
  // This is where the magic (and complexity) happens
  .middleware(
    'main',
    () => {
      console.log('   [before hook]');
      return { logs: ['before-hook-ran'] };
    },
    () => {
      console.log('   [after hook]');
      return { logs: ['after-hook-ran'] };
    }
  );

const graph = builder.compile({ checkpointer });

console.log('=== First invocation ===');
const result = await graph.invoke(
  { input: 'hello' },
  { configurable: { thread_id: threadId } }
);
console.log('Result:', result);

console.log('\n=== Graph structure (xray) ===');
const xray = await graph.getGraphAsync({ xray: true });
console.log('Nodes visible with xray:', Object.keys((xray as any).nodes || {}));

console.log('\n=== Checkpoint history (namespaces) ===');
const history: any[] = [];
for await (const snapshot of graph.getStateHistory({ configurable: { thread_id: threadId } })) {
  history.push({
    step: snapshot.metadata?.step,
    ns: snapshot.config.configurable?.checkpoint_ns,
  });
}
console.log(history);

console.log('\n=== Key takeaway ===');
console.log('The internal before_/after_ nodes are real subgraphs.');
console.log('This affects visualization, callbacks, and (sometimes) checkpoint inspection.');

