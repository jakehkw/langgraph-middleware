/**
 * Example: Inject Modules
 * =======================
 * Demonstrates how to use `inject()` to register reusable modules that
 * modify the graph before compilation.
 *
 * Run: npx tsx examples/inject.ts
 */

import { StateGraph, Annotation, START, END, type StateGraphWithInject } from '@langchain/langgraph';
import { traceable } from 'langsmith/traceable';
import 'langgraph-middleware';

const GraphState = Annotation.Root({
  fullName: Annotation<string>,
  profile: Annotation<object>,
  error: Annotation<string | Error>,
});

/**
 * Modules are composable — you can mix and match them.
 */
const addProfileProcessModule = async (graph: StateGraphWithInject<StateGraph<typeof GraphState>, 'updateProfile' | 'fallback'>) => {
  // Dummy API call to simulate fetching user data
  const res = await fetch('https://dummyapi.io/data/v1/user?limit=10', {
    headers: { 'app-id': '6112dc7c3f812e0d9b6679dd' }
  });
  const data = await res.json();

  return graph
    .addNode('updateProfile', () => ({ profile: data.data[0], error: 'This is wrong' }))
    .addNode('fallback', () => ({ profile: {} }))
    .addConditionalEdges('updateProfile', s => {
      if (typeof s.profile !== 'object') {
        return 'fallback';
      }
      return 'updateName';
    })
};

const addSecondNode = async (graph: StateGraphWithInject<StateGraph<typeof GraphState>, 'second'>) => {
  return graph
    .addNode('second', s => s)
};

const injectErrorHandler = (graph: StateGraph<typeof GraphState>) => {
  const errorHandler = async (state: typeof GraphState.State) => {
      if (!state.error) {
          return state;
      }
      // you can throw
      // throw new Error("Error happened: " + state.error + '\n')

      process.stderr.write('Error happened: ' + state.error + '\n');
      return state;
  }

  graph.addNode(errorHandler.name, errorHandler);
  
  graph.edges.forEach((value) => {
      let node = value[0];
      if (node === START) node = value[1] as any;
      const branches = Object.keys(graph.branches)
      if (node !== START && !branches.find(b => b === node)) {
          graph.addConditionalEdges(node, (state) => {
              if (state.error) return errorHandler.name;
              return value[1];
          });
      }
  });

  return graph;
}

const builder = new StateGraph(GraphState)
  .inject(graph => {
    // I do nothing
    return graph;
  })
  .inject(addSecondNode, traceable(addProfileProcessModule, {name: 'addProfileProcessModule'}))
  .inject(injectErrorHandler)
  .addNode('updateName', s => ({
    ...s,
    fullName: s.profile.lastName + ' ' + s.profile.firstName
  }))
  .addEdge(START, 'updateProfile')
  .addEdge('updateName', END)
  .addEdge('fallback', END);

builder.compileAsync()
  .then(graph => {
    return graph.invoke({});
  })
  .then(result => {
    console.log('Result:');
    console.log(JSON.stringify(result, null, 2));
  })
  .catch(err => {
    console.log(err)
  })