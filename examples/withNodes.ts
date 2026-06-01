import { Annotation, StateGraph } from '@langchain/langgraph';
import 'langgraph-middleware';
const GraphState = Annotation.Root({});

const builder = new StateGraph(GraphState).addNode('node1', async (s) => s);

// Dynamically add nodes inside a conditional block
if (true) {
  builder.addNode('node2', s => s).addNode('node3', s => s);
}
builder
  .addEdge('__start__', 'node1')
  .addEdge('node1', 'node2') // <- can't detect 'node2'
  .addEdge('node2', 'node3') // <- can't detect 'node2' and 'node3'

// TypeScript cannot infer node2/node3 from the conditional block above.
// Use .withNodes() to explicitly inform the type system:
builder
  .withNodes('node2', 'node3')
  .addEdge('__start__', 'node1')
  .addEdge('node1', 'node2')
  .addEdge('node2', 'node3')

builder.compile().invoke({})
