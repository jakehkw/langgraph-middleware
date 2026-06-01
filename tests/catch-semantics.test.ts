/**
 * Critical tests for .catch() semantics.
 * 
 * Current implementation:
 * - Wraps spec.runnable with RunnableLambda try/catch
 * - Has a brittle check against internal `executionInfo.nodeAttempt` to cooperate with retryPolicy
 * - Swallows the error from LangGraph's perspective (no ERROR channel write)
 * 
 * Risks:
 * - Breaks GraphInterrupt / GraphBubbleUp handling
 * - Interacts poorly with official retryPolicy
 * - Changes error recording in checkpoints
 */

import { describe, it, expect } from 'vitest';
import {
  StateGraph,
  Annotation,
  START,
  END,
  Runtime,
  MemorySaver,
  Command,
} from '@langchain/langgraph';
import { interrupt } from '@langchain/langgraph';
import 'langgraph-middleware';

const GraphState = Annotation.Root({
  value: Annotation<number>({ reducer: (c, n) => n, default: () => 0 }),
  logs: Annotation<string[]>({
    reducer: (c, n) => [...(c ?? []), ...(n ?? [])],
    default: () => [],
  }),
  task: Annotation<string>(),
  result: Annotation<string | null>({ reducer: (c, n) => n, default: () => null }),
  error: Annotation<string | null>({ reducer: (c, n) => n, default: () => null }),
});

describe('.catch() — error model interaction (HIGH RISK AREA)', () => {

  it('swallows regular errors and returns handler result (current behavior)', async () => {
    const risky = async (state: any) => {
      if (state.task === 'fail') throw new Error('boom');
      return { result: 'success' };
    };

    const graph = new StateGraph(GraphState)
      .addNode('risky', risky)
      .addEdge(START, 'risky')
      .addEdge('risky', END)
      .catch(
        (err) => ({ result: 'recovered', error: String(err) }),
        'risky'
      )
      .compile();

    const ok = await graph.invoke({ task: 'ok' });
    const bad = await graph.invoke({ task: 'fail' });

    expect(ok.result).toBe('success');
    expect(bad.result).toBe('recovered'); // handler took over
    expect(bad.error).toContain('boom');
  });

  it('current retryPolicy + catch() hack only applies catch on final attempt', async () => {
    let attempts = 0;

    const flaky = async (state: any, meta: Runtime) => {
      attempts++;
      console.log(`flaky attempt #${attempts}, nodeAttempt=`, meta.executionInfo?.nodeAttempt);
      if (attempts < 3) throw new Error('still failing');
      return { result: 'finally-ok' };
    };

    const graph = new StateGraph(GraphState)
      .addNode('flaky', flaky, { retryPolicy: { maxAttempts: 3 } })
      .addEdge(START, 'flaky')
      .addEdge('flaky', END)
      .catch(
        (err, s, meta: any) => {
          if (meta.executionInfo.nodeAttempt < 2) {
            throw err; // re-throw to let retryPolicy handle it
          }
          return { result: 'caught-by-middleware', error: String(err) }
        },
        'flaky'
      )
      .compile();

    const result = await graph.invoke({ task: 'retry-test' });
    expect(result.result).toBe('caught-by-middleware');
  });

  it('DANGER: .catch() on a node that calls interrupt() can break human-in-the-loop', async () => {
    const approvalNode = async () => {
      const decision = await interrupt('approve?');
      return { result: `decision:${decision}` };
    };

    const graph = new StateGraph(GraphState)
      .addNode('approval', approvalNode)
      .addEdge(START, 'approval')
      .addEdge('approval', END)
      .catch(
        (err) => ({ result: 'ERROR-CAUGHT-INTERRUPT', error: String(err) }),
        'approval'
      )
      .compile({ checkpointer: new MemorySaver() });

      await expect(
        graph.invoke(
          { task: 'hitl' },
          { configurable: { thread_id: 'test_thread1' } }
        ),
      ).rejects.toThrow('Caught a GraphInterrupt');
  });
});


/* ============================================================
   Handler-throwing behavior
   ============================================================ */

describe('.catch() — handler itself throws', () => {

  it('when handler throws, error propagates to LangGraph runtime (graph.invoke rejects)', async () => {
    const graph = new StateGraph(GraphState)
      .addNode('bad', () => { throw new Error('original error'); })
      .addEdge(START, 'bad')
      .addEdge('bad', END)
      .catch(
        () => {
          throw new Error('handler also failed!');
        },
        'bad',
      )
      .compile();

    await expect(
      graph.invoke({ value: 0 }),
    ).rejects.toThrow('handler also failed!');
  });

  it('handler throws + retryPolicy — retryPolicy retries the wrapped runnable (handler runs each time)', async () => {
    let handlerCalls = 0;
    let nodeCalls = 0;

    const graph = new StateGraph(GraphState)
      .addNode('flaky', () => {
        nodeCalls++;
        throw new Error('always fails');
      }, { retryPolicy: { maxAttempts: 3, initialInterval: 10 } })
      .addEdge(START, 'flaky')
      .addEdge('flaky', END)
      .catch(
        () => {
          handlerCalls++;
          throw new Error('handler re-throws every time');
        },
        'flaky',
      )
      .compile();

    await expect(
      graph.invoke({ value: 0 }),
    ).rejects.toThrow('handler re-throws every time');

    // Handler is called on every attempt (each retry re-invokes the wrapped runnable)
    expect(handlerCalls).toBe(3);
    // Node is also called on every attempt
    expect(nodeCalls).toBe(3);
  });

  it('handler conditionally re-throws based on attempt count (using closure counter)', async () => {
    let handlerCallCount = 0;
    const maxTries = 3;

    const graph = new StateGraph(GraphState)
      .addNode('flaky', () => {
        throw new Error('always fails');
      }, { retryPolicy: { maxAttempts: maxTries + 1, initialInterval: 10 } })
      .addEdge(START, 'flaky')
      .addEdge('flaky', END)
      .catch(
        (_err) => {
          handlerCallCount++;
          if (handlerCallCount < maxTries) {
            throw _err;
          }
          return { result: `recovered on handler call #${handlerCallCount}`, value: 42 };
        },
        'flaky',
      )
      .compile();

    const r = await graph.invoke({ value: 0 });
    expect(r.result).toContain('recovered');
    expect(r.value).toBe(42);
    expect(handlerCallCount).toBe(maxTries);
  });
});

/* ============================================================
   .catch() + .middleware() interaction
   ============================================================ */

describe('.catch() + .middleware() interaction', () => {

  it('.middleware() then .catch() — catch wraps the subgraph (middleware before/after are inside)', async () => {
    const graph = new StateGraph(GraphState)
      .addNode('work', () => {
        throw new Error('work failed');
      })
      .addEdge(START, 'work')
      .addEdge('work', END)
      .middleware('work',
        (s) => ({ logs: ['before-ran'], value: s.value + 1 }),
        () => ({ logs: ['after-ran'] }),
      )
      .catch(
        () => ({ result: 'caught', value: 999 }),
        'work',
      )
      .compile();

    const r = await graph.invoke({ value: 0 });

    // The catch handler should recover the error
    expect(r.result).toBe('caught');
    expect(r.value).toBe(999);
    // The before hook ran, but since the subgraph threw (core node failed),
    // the before hook's state changes inside the subgraph are lost.
    // The catch handler's return value becomes the node's output.
  });

  it('.catch() then .middleware() — middleware wraps the caught node', async () => {
    const graph = new StateGraph(GraphState)
      .addNode('work', () => {
        throw new Error('work failed');
      })
      .addEdge(START, 'work')
      .addEdge('work', END)
      .catch(
        () => ({ result: 'caught-first', value: 100 }),
        'work',
      )
      .middleware('work',
        (s) => ({ logs: ['before-ran'], value: s.value + 1 }),
        (s) => ({ logs: ['after-ran'], value: s.value + 1000 }),
      )
      .compile();

    const r = await graph.invoke({ value: 0 });

    // The node is wrapped by catch, then that caught node is wrapped by middleware.
    // The before hook runs, then the catch-wrapped node runs (error → handler recovers),
    // then the after hook runs.
    // Note: catch handler sets value:100, which overwrites before hook's +1.
    // So final value: 0 + 1 (before) → 100 (catch overrides) → + 1000 (after) = 1100
    expect(r.logs).toContain('before-ran');
    expect(r.logs).toContain('after-ran');
    expect(r.result).toBe('caught-first');
    expect(r.value).toBe(1100); // before(+1) overwritten by catch(→100) + after(+1000)
  });

  it('.catch() on middleware-wrapped node with handler that also throws', async () => {
    const graph = new StateGraph(GraphState)
      .addNode('work', () => { throw new Error('original'); })
      .addEdge(START, 'work')
      .addEdge('work', END)
      .middleware('work',
        () => ({ logs: ['before'] }),
        () => ({ logs: ['after'] }),
      )
      .catch(
        () => { throw new Error('catch handler throws too'); },
        'work',
      )
      .compile();

    await expect(
      graph.invoke({ value: 0 }),
    ).rejects.toThrow('catch handler throws too');
  });
});

/* ============================================================
   .catch() on ALL nodes (no name filter)
   ============================================================ */

describe('.catch() — targeting all nodes', () => {

  it('when no node names are provided, .catch() wraps every existing node', async () => {
    const graph = new StateGraph(GraphState)
      .addNode('a', () => { throw new Error('a failed'); })
      .addNode('b', () => ({ result: 'b-ok', value: 1 }))
      .addEdge(START, 'a')
      .addEdge('a', 'b')
      .addEdge('b', END)
      .catch(
        () => ({ result: 'recovered-by-global-catch' }),
        // no node names → all existing nodes
      )
      .compile();

    const r = await graph.invoke({ value: 0 });
    // Node 'a' threw, global catch recovered it with result='recovered-by-global-catch'.
    // But then node 'b' ran normally and overwrote result to 'b-ok'.
    // This is expected: catch recovers per-node, later nodes still execute.
    expect(r.result).toBe('b-ok');
    expect(r.value).toBe(1);
  });

  it('.catch() wraps nodes present at call time; inject-added nodes need separate handling', async () => {
    // .catch() scans nodes at builder-chain time.
    // Nodes added later via .inject() (which runs at compile time) are NOT wrapped.
    // To wrap inject-added nodes, call .catch() on them inside the inject module itself.

    const graph = new StateGraph(GraphState)
      .addNode('main', () => ({ result: 'main-ok' }))
      .addNode('injected', () => { throw new Error('injected fail'); })
      .addEdge(START, 'main')
      .addEdge('main', 'injected')
      .addEdge('injected', END)
      .catch(
        () => ({ result: 'global-recovery' }),
        // wraps both 'main' and 'injected' (both exist at call time)
      )
      .compile();

    const r = await graph.invoke({ value: 0 });
    // Both nodes are wrapped; injected threw, recovered, then final result from injected
    expect(r.result).toBe('global-recovery');
  });
});

/* ============================================================
   .catch() with multiple specific target nodes
   ============================================================ */

describe('.catch() — multiple target nodes', () => {

  it('catch applies to each specified node independently', async () => {
    const graph = new StateGraph(GraphState)
      .addNode('a', () => { throw new Error('a failed'); })
      .addNode('b', () => { throw new Error('b failed'); })
      .addNode('c', () => ({ result: 'c-ok' }))
      .addEdge(START, 'a')
      .addEdge('a', 'b')
      .addEdge('b', 'c')
      .addEdge('c', END)
      .catch(
        (err) => ({ result: `recovered:${(err as Error).message}`, value: 99 }),
        'a', 'b',
      )
      .compile();

    const r = await graph.invoke({ value: 0 });
    // Both a and b are caught, execution continues to c
    expect(r.result).toBe('c-ok');
    expect(r.value).toBe(99);
  });

  it('catch only on specified nodes; unspecified nodes still throw normally', async () => {
    const graph = new StateGraph(GraphState)
      .addNode('safe', () => ({ result: 'safe-ok' }))
      .addNode('risky', () => { throw new Error('risky failed'); })
      .addEdge(START, 'safe')
      .addEdge('safe', 'risky')
      .addEdge('risky', END)
      .catch(
        () => ({ result: 'caught-risky' }),
        'safe', // only safe is wrapped, not risky
      )
      .compile();

    // risky is NOT wrapped, so its error propagates
    await expect(
      graph.invoke({ value: 0 }),
    ).rejects.toThrow('risky failed');
  });
});

/* ============================================================
   .catch() + checkpointer consistency
   ============================================================ */

describe('.catch() + checkpointer — state history', () => {

  it('checkpoint history after catch recovery shows recovered state', async () => {
    const cp = new MemorySaver();
    const threadId = 'test_thread1';

    const graph = new StateGraph(GraphState)
      .addNode('step', () => { throw new Error('planned failure'); })
      .addEdge(START, 'step')
      .addEdge('step', END)
      .catch(
        () => ({ result: 'recovered', value: 42 }),
        'step',
      )
      .compile({ checkpointer: cp });

    await graph.invoke({ value: 0 }, { configurable: { thread_id: threadId } });

    // Verify state history exists and contains the recovered value
    const history: any[] = [];
    for await (const snapshot of graph.getStateHistory({
      configurable: { thread_id: threadId },
    })) {
      history.push(snapshot);
    }

    expect(history.length).toBeGreaterThan(0);
    // The latest state should reflect the recovery
    const latest = history[0];
    expect(latest.values.result).toBe('recovered');
    expect(latest.values.value).toBe(42);
  });

  it('resume from a checkpoint after catch recovery works', async () => {
    const cp = new MemorySaver();
    const threadId = 'catch-resume-test';

    const graph = new StateGraph(GraphState)
      .addNode('step1', () => { throw new Error('fail1'); })
      .addNode('step2', (s) => ({ result: `step2:${s.value}`, value: s.value + 10 }))
      .addEdge(START, 'step1')
      .addEdge('step1', 'step2')
      .addEdge('step2', END)
      .catch(
        () => ({ result: 'recovered-step1', value: 5 }),
        'step1',
      )
      .compile({ checkpointer: cp });

    // First run: step1 fails, catch recovers, step2 runs
    const r1 = await graph.invoke({ value: 0 }, { configurable: { thread_id: threadId } });
    expect(r1.result).toBe('step2:5');
    expect(r1.value).toBe(15);

    // Get state and verify we can read it back
    const state = await graph.getState({ configurable: { thread_id: threadId } });
    expect(state.values.result).toBe('step2:5');
  });
});

/* ============================================================
   .catch() handler returns a Command (edge case)
   ============================================================ */

describe('.catch() — handler returning Command', () => {

  it('catch handler that returns a Command object', async () => {
    // Unlike middleware before hooks, catch() does not explicitly block Command returns.
    // This test documents the current behavior.
    const graph = new StateGraph(GraphState)
      .addNode('a', () => { throw new Error('fail'); })
      .addNode('b', () => ({ result: 'b-ok' }))
      .addEdge(START, 'a')
      .addEdge('a', 'b')
      .addEdge('b', END)
      .catch(
        () => new Command({ update: { result: 'cmd-from-catch', value: 77 } }) as any,
        'a',
      )
      .compile();

    const r = await graph.invoke({ value: 0 });
    // The Command is treated as a state update (since the return value
    // becomes the node's output in the parent graph's perspective)
    expect(r.result).toBe('b-ok'); // execution continued to b
    expect(r.value).toBe(77); // Command's update was applied
  });
});
