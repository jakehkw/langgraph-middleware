/**
 * Full API composition tests.
 *
 * Covers:
 * - All four APIs (.inject + .middleware + .catch + .observe) combined
 * - Various ordering of API composition
 * - Checkpoint deep comparison (state history, namespaces, step counts)
 * - Multiple nodes with mixed API applications
 * - Full workflow: inject → middleware → catch → observe → compile → invoke → stream → getState
 */

import { describe, it, expect } from 'vitest';
import {
  StateGraph,
  Annotation,
  START,
  END,
  MemorySaver,
} from '@langchain/langgraph';
import { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import { Serialized } from '@langchain/core/load/serializable';
import 'langgraph-middleware';

const GraphState = Annotation.Root({
  value: Annotation<number>({ reducer: (c, n) => n, default: () => 0 }),
  logs: Annotation<string[]>({
    reducer: (c, n) => [...(c ?? []), ...(n ?? [])],
    default: () => [],
  }),
  result: Annotation<string | null>({
    reducer: (c, n) => n,
    default: () => null,
  }),
  error: Annotation<string | null>({
    reducer: (c, n) => n,
    default: () => null,
  }),
});

/* ============================================================
   ALL four APIs combined
   ============================================================ */

describe('Full API composition — ALL four', () => {

  it('inject + middleware + catch + observe all together (all nodes must exist before API calls)', async () => {
    const callbackLog: string[] = [];

    class TestCB extends BaseCallbackHandler {
      name = 'TestCB';
      async handleChainStart(
        _chain: Serialized,
        _inputs: any,
        _runId: string,
        _parentRunId?: string,
        _tags?: string[],
        _metadata?: any,
        _runType?: string,
        name?: string,
      ) {
        callbackLog.push(`cb-start:${name}`);
      }
      async handleChainEnd(
        _outputs: any,
        _runId: string,
        _parentRunId?: string,
        _tags?: string[],
        _metadata?: any,
        _runType?: string,
        name?: string,
      ) {
        callbackLog.push(`cb-end:${name}`);
      }
    }

    // All nodes must exist BEFORE calling middleware/catch/observe.
    // Inject modules run at compile time, so nodes added by inject
    // are NOT visible to middleware/catch/observe at builder time.
    const graph = new StateGraph(GraphState)
      .addNode('init', (s) => ({ value: s.value + 1, logs: ['init'] }))
      .addNode('risky', () => { throw new Error('boom'); })
      .addNode('final', (s: any) => ({
        result: `done:${s.value}`,
        logs: ['final-node'],
      }))
      .addEdge(START, 'init')
      .addEdge('init', 'risky')
      .addEdge('risky', 'final')
      .addEdge('final', END)
      .middleware('init',
        () => ({ logs: ['init-before'] }),
        () => ({ logs: ['init-after'] }),
      )
      .catch(
        () => ({ value: 42, logs: ['caught-boom'] }),
        'risky',
      )
      .observe([new TestCB()], 'risky', 'final')
      .compile();

    const r = await graph.invoke({ value: 0 });

    // Verify: init with middleware ran
    expect(r.logs).toContain('init-before');
    expect(r.logs).toContain('init');
    expect(r.logs).toContain('init-after');

    // Verify: risky threw, catch recovered
    expect(r.logs).toContain('caught-boom');

    // Verify: final node ran after recovery
    expect(r.logs).toContain('final-node');
    expect(r.result).toBe('done:42');

    // Verify: observe callbacks fired
    expect(callbackLog.length).toBeGreaterThan(0);
    expect(callbackLog.some((e) => e.includes('risky') || e.includes('final'))).toBe(true);
  });

  it('different order: catch → middleware → observe', async () => {
    const callbackLog: string[] = [];

    class TestCB extends BaseCallbackHandler {
      name = 'TestCB';
      async handleChainStart(
        _chain: Serialized,
        _inputs: any,
        _runId: string,
        _parentRunId?: string,
        _tags?: string[],
        _metadata?: any,
        _runType?: string,
        name?: string,
      ) {
        callbackLog.push(name!);
      }
    }

    const graph = new StateGraph(GraphState)
      .addNode('proc', () => { throw new Error('fail'); })
      .addEdge(START, 'proc')
      .addEdge('proc', END)
      // 1. catch first
      .catch(
        () => ({ result: 'caught', value: 5 }),
        'proc',
      )
      // 2. middleware second
      .middleware('proc',
        (s) => ({ value: s.value + 10, logs: ['mw-before'] }),
        (s) => ({ value: s.value + 100, logs: ['mw-after'] }),
      )
      // 3. observe
      .observe([new TestCB()], 'proc')
      .compile();

    const r = await graph.invoke({ value: 0 });

    // The middleware wraps the catch-wrapped node.
    // before → catch-wrapped(core throws → handler recovers → value=5) → after adds 100
    // But catch handler's value:5 overwrites before's +10 contribution.
    // So: before sets value to 0+10=10, catch handler sets value to 5, after adds 100 → 105
    expect(r.result).toBe('caught');
    expect(r.value).toBe(105);
    expect(r.logs).toContain('mw-before');
    expect(r.logs).toContain('mw-after');
  });
});

/* ============================================================
   Checkpoint deep comparison
   ============================================================ */

describe('Checkpoint deep comparison', () => {

  it('checkpoint consistency with middleware + catch + checkpointer', async () => {
    const cp = new MemorySaver();
    const threadId = 'deep-cp-full';

    const graph = new StateGraph(GraphState)
      .addNode('step1', (s) => ({ value: s.value + 10, logs: ['step1'] }))
      .addNode('step2', () => { throw new Error('step2 fails'); })
      .addEdge(START, 'step1')
      .addEdge('step1', 'step2')
      .addEdge('step2', END)
      .middleware('step1',
        () => ({ logs: ['s1-before'] }),
        () => ({ logs: ['s1-after'] }),
      )
      .catch(
        () => ({ result: 'recovered-step2', value: 99 }),
        'step2',
      )
      .compile({ checkpointer: cp });

    await graph.invoke({ value: 0 }, { configurable: { thread_id: threadId } });

    // Verify state
    const state = await graph.getState({ configurable: { thread_id: threadId } });
    expect(state.values.result).toBe('recovered-step2');
    expect(state.values.value).toBe(99);
    expect(state.values.logs).toContain('s1-before');
    expect(state.values.logs).toContain('step1');
    expect(state.values.logs).toContain('s1-after');

    // Verify history has multiple entries
    const history: any[] = [];
    for await (const snap of graph.getStateHistory({
      configurable: { thread_id: threadId },
    })) {
      history.push(snap);
    }
    expect(history.length).toBeGreaterThanOrEqual(2);

    // Each snapshot should have a step number
    for (const snap of history) {
      expect(snap.metadata).toHaveProperty('step');
    }

    // Steps should be sequential (descending in history)
    const steps = history.map((h: any) => h.metadata.step).filter(Boolean);
    for (let i = 0; i < steps.length - 1; i++) {
      expect(steps[i]!).toBeGreaterThanOrEqual(steps[i + 1]!);
    }
  });

  it('checkpoint namespaces with middleware subgraph', async () => {
    const cp = new MemorySaver();
    const threadId = 'cp-ns-test';

    const graph = new StateGraph(GraphState)
      .addNode('work', (s) => ({ value: s.value + 50, logs: ['core'] }))
      .addEdge(START, 'work')
      .addEdge('work', END)
      .middleware('work',
        () => ({ logs: ['before'] }),
        () => ({ logs: ['after'] }),
      )
      .compile({ checkpointer: cp });

    await graph.invoke({ value: 0 }, { configurable: { thread_id: threadId } });

    // Get all history entries with their namespaces
    const nsEntries: string[] = [];
    for await (const snap of graph.getStateHistory({
      configurable: { thread_id: threadId },
    })) {
      const ns = snap.config?.configurable?.checkpoint_ns || '(root)';
      nsEntries.push(ns);
    }

    // Document current behavior: middleware subgraph creates namespace entries
    expect(nsEntries.length).toBeGreaterThan(0);
  });

  it('graph state can be re-read after full composition execution', async () => {
    const cp = new MemorySaver();
    const threadId = 'cp-reread';

    const graph = new StateGraph(GraphState)
      .addNode('step', (s) => ({ value: s.value + 1, logs: ['step'], result: 'ok' }))
      .addEdge(START, 'step')
      .addEdge('step', END)
      .middleware('step',
        () => ({ logs: ['before'] }),
        () => ({ logs: ['after'] }),
      )
      .catch(
        () => ({ result: 'never-called', value: -1 }),
        'step',
      )
      .compile({ checkpointer: cp });

    await graph.invoke({ value: 0 }, { configurable: { thread_id: threadId } });

    // Re-read state
    const s = await graph.getState({ configurable: { thread_id: threadId } });
    expect(s.values.result).toBe('ok');
    expect(s.values.value).toBe(1);

    // Invoke again on the same thread (should continue from last state)
    const r2 = await graph.invoke(
      { value: 100 },
      { configurable: { thread_id: threadId } },
    );
    expect(r2.value).toBe(101); // 100 + 1
    expect(r2.result).toBe('ok');
  });
});

/* ============================================================
   Mixed API application across multiple nodes
   ============================================================ */

describe('Mixed API application across nodes', () => {

  it('each node gets different API combinations', async () => {
    // node-a: middleware only
    // node-b: catch only
    // node-c: observe only
    // node-d: middleware + catch
    // node-e: middleware + observe
    // node-f: catch + observe

    const observeLog: string[] = [];
    class TestCB extends BaseCallbackHandler {
      name = 'TestCB';
      async handleChainStart(
        _chain: Serialized,
        _inputs: any,
        _runId: string,
        _parentRunId?: string,
        _tags?: string[],
        _metadata?: any,
        _runType?: string,
        name?: string,
      ) {
        observeLog.push(name!);
      }
    }

    const graph = new StateGraph(GraphState)
      .addNode('a', (s) => ({ value: s.value + 1, logs: ['a'] }))
      .addNode('b', () => { throw new Error('b-fail'); })
      .addNode('c', (s) => ({ value: s.value + 1, logs: ['c'] }))
      .addNode('d', () => { throw new Error('d-fail'); })
      .addNode('e', (s) => ({ value: s.value + 1, logs: ['e'] }))
      .addEdge(START, 'a')
      .addEdge('a', 'b')
      .addEdge('b', 'c')
      .addEdge('c', 'd')
      .addEdge('d', 'e')
      .addEdge('e', END)
      // a: middleware only
      .middleware('a',
        () => ({ logs: ['a-before'] }),
        () => ({ logs: ['a-after'] }),
      )
      // b: catch only
      .catch(
        () => ({ value: 10, logs: ['b-caught'] }),
        'b',
      )
      // c: observe only
      .observe([new TestCB()], 'c')
      // d: middleware + catch
      .middleware('d',
        () => ({ logs: ['d-before'] }),
        () => ({ logs: ['d-after'] }),
      )
      .catch(
        () => ({ value: 20, logs: ['d-caught'] }),
        'd',
      )
      // e: observe (added to existing)
      .observe([new TestCB()], 'e')
      .compile();

    const r = await graph.invoke({ value: 0 });

    // a: middleware ran
    expect(r.logs).toContain('a-before');
    expect(r.logs).toContain('a');
    expect(r.logs).toContain('a-after');

    // b: threw, caught
    expect(r.logs).toContain('b-caught');

    // c: ran normally
    expect(r.logs).toContain('c');

    // d: threw, caught
    expect(r.logs).toContain('d-caught');

    // e: ran normally
    expect(r.logs).toContain('e');

    // Final value: d's catch set to 20, e added 1 = 21
    expect(r.value).toBe(21);

    // Observe callbacks fired for c and e
    expect(observeLog.some((n) => n === 'c')).toBe(true);
    expect(observeLog.some((n) => n === 'e')).toBe(true);
  });
});

/* ============================================================
   Full workflow: build → compile → invoke → stream → getState
   ============================================================ */

describe('Full workflow integration', () => {

  it('complete lifecycle: inject → build → compile → invoke → stream → getState', async () => {
    const cp = new MemorySaver();
    const threadId = 'full-lifecycle';

    // Build with inject
    const graph = new StateGraph(GraphState)
      .inject((g) =>
        g.addNode('greet', (s: any) => ({
          value: s.value + 1,
          logs: [`hello-${s.value}`],
        })),
      )
      .addNode('process', (s) => ({ value: s.value + 10, logs: ['processed'] }))
      .addEdge(START, 'greet')
      .addEdge('greet', 'process')
      .addEdge('process', END)
      .middleware('process',
        () => ({ logs: ['proc-before'] }),
        () => ({ logs: ['proc-after'] }),
      )
      .catch(
        (err, _s) => ({ error: String(err), logs: ['catch-never-called'] }),
        'greet',
      )
      .compile({ checkpointer: cp });

    // Invoke
    const r1 = await graph.invoke(
      { value: 0 },
      { configurable: { thread_id: threadId } },
    );
    expect(r1.value).toBe(11); // 0 + 1 + 10

    // Stream
    const streamValues: any[] = [];
    for await (const state of await graph.stream(
      { value: 100 },
      { streamMode: 'values', configurable: { thread_id: threadId } },
    )) {
      streamValues.push(state);
    }
    const finalStreamed = streamValues[streamValues.length - 1];
    expect(finalStreamed.value).toBe(111); // 100 + 1 + 10

    // Get state
    const state = await graph.getState({ configurable: { thread_id: threadId } });
    expect(state.values.value).toBe(111);
    expect(state.values.logs).toContain('hello-100');
    expect(state.values.logs).toContain('processed');
    expect(state.values.logs).toContain('proc-before');
    expect(state.values.logs).toContain('proc-after');

    // Get state history
    let historyCount = 0;
    for await (const _snap of graph.getStateHistory({
      configurable: { thread_id: threadId },
    })) {
      historyCount++;
    }
    expect(historyCount).toBeGreaterThan(0);
  });
});

describe('API composition & inject mutation risks', () => {

  it('order of middleware then catch vs catch then middleware produces the same result', async () => {
    const node = async (s: any) => ({ value: s.value + 1 });

    // Order A
    const g1 = new StateGraph(GraphState)
      .addNode('n', node)
      .addEdge(START, 'n')
      .addEdge('n', END)
      .middleware('n', () => ({ logs: ['mw-before'] }), () => ({ logs: ['mw-after'] }))
      .catch(() => ({ logs: ['caught'] }), 'n')
      .compile();

    // Order B
    const g2 = new StateGraph(GraphState)
      .addNode('n', node)
      .addEdge(START, 'n')
      .addEdge('n', END)
      .catch(() => ({ logs: ['caught'] }), 'n')
      .middleware('n', () => ({ logs: ['mw-before'] }), () => ({ logs: ['mw-after'] }))
      .compile();

    const r1 = await g1.invoke({ value: 0 });
    const r2 = await g2.invoke({ value: 0 });
    expect(r1.logs).toEqual(r2.logs);
  });

  it('inject() can perform dangerous direct mutation of edges/branches', async () => {
    const dangerousInject = (g: any) => {
      // This pattern exists in the official examples/inject.ts
      g.addNode('injected', () => ({ logs: ['injected'] }));
      return g;
    };

    const builder = new StateGraph(GraphState)
      .inject(dangerousInject)
      .addNode('main', () => ({ value: 42 }))
      .addEdge(START, 'main')
      .addEdge('main', END);

    // LangGraph's compile-time validation catches the unreachable node added by the inject module.
    expect(() => builder.compile()).toThrow(/is not reachable/);
  });

  it('observe() + middleware() together — callbacks attach to the subgraph', async () => {
    const nodeName = 'work';
    const events: string[] = [];
    const graphPreserveNode = [nodeName, 'LangGraph', START];
    class MyCallbackhandler extends BaseCallbackHandler {
      name = "MyCallbackhandler";

      async handleChainStart(
        chain: Serialized,
        inputs: any,
        runId: string,
        parentRunId?: string,
        tags?: string[],
        metadata?: any,
        runType?: string,
        name?: string,
      ) {
        events.push(name!);
      }
    }

    const graph = new StateGraph(GraphState)
      .addNode(nodeName, async (s) => ({ value: s.value + 1, logs: ['work_log'] }))
      .addEdge(START, nodeName)
      .addEdge(nodeName, END)
      // .middleware() generate a subgraph
      .middleware(nodeName, () => ({ logs: ['before_log'] }), () => ({ logs: ['after_log'] }))
      .observe([new MyCallbackhandler()], nodeName)
      .compile();

    await graph.invoke({ value: 1 });

    expect(events).toEqual(graphPreserveNode.concat([`before_${nodeName}`, nodeName, `after_${nodeName}`]));
  });
});
