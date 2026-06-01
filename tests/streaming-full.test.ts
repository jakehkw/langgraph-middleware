/**
 * Full streaming behavior tests.
 *
 * Covers:
 * - stream() with values mode + .middleware()
 * - stream() with updates mode + .middleware()
 * - stream() with debug mode + .middleware()
 * - .observe() + streamEvents
 * - .catch() + streamEvents
 * - .observe() + .catch() + stream
 * - Stream with checkpointer + .middleware()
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
  text: Annotation<string>({ default: () => '' }),
  logs: Annotation<string[]>({
    reducer: (c, n) => [...(c ?? []), ...(n ?? [])],
    default: () => [],
  }),
  error: Annotation<string | null>({
    reducer: (c, n) => n,
    default: () => null,
  }),
});

/* ============================================================
   stream() values mode + .middleware()
   ============================================================ */

describe('stream() values mode + .middleware()', () => {

  it('values mode emits state after each internal subgraph step', async () => {
    const graph = new StateGraph(GraphState)
      .addNode('proc', (s) => ({ value: s.value + 100, logs: ['core'] }))
      .addEdge(START, 'proc')
      .addEdge('proc', END)
      .middleware('proc',
        (s) => ({ value: s.value + 1, logs: ['before'] }),
        (s) => ({ value: s.value + 10, logs: ['after'] }),
      )
      .compile();

    const states: any[] = [];
    for await (const state of await graph.stream({ value: 0 }, { streamMode: 'values' })) {
      states.push(state);
    }

    // At minimum we get the initial + final states
    expect(states.length).toBeGreaterThanOrEqual(2);
    // Final state should have all accumulations
    expect(states[states.length - 1].value).toBe(111); // 0 + 1 + 100 + 10
    expect(states[states.length - 1].logs).toContain('before');
    expect(states[states.length - 1].logs).toContain('core');
    expect(states[states.length - 1].logs).toContain('after');
  });

  it('values mode with multiple middleware-wrapped nodes', async () => {
    const graph = new StateGraph(GraphState)
      .addNode('a', (s) => ({ value: s.value + 10, logs: ['a-core'] }))
      .addNode('b', (s) => ({ value: s.value + 20, logs: ['b-core'] }))
      .addEdge(START, 'a')
      .addEdge('a', 'b')
      .addEdge('b', END)
      .middleware('a',
        () => ({ logs: ['a-before'] }),
        () => ({ logs: ['a-after'] }),
      )
      .middleware('b',
        () => ({ logs: ['b-before'] }),
        () => ({ logs: ['b-after'] }),
      )
      .compile();

    const states: any[] = [];
    for await (const state of await graph.stream({ value: 0 }, { streamMode: 'values' })) {
      states.push(state);
    }

    const final = states[states.length - 1];
    expect(final.value).toBe(30); // 0 + 10 + 20
    // All hooks should have fired
    for (const tag of ['a-before', 'a-core', 'a-after', 'b-before', 'b-core', 'b-after']) {
      expect(final.logs).toContain(tag);
    }
  });
});

/* ============================================================
   stream() updates mode + .middleware()
   ============================================================ */

describe('stream() updates mode + .middleware()', () => {

  it('updates mode shows per-node state deltas', async () => {
    const graph = new StateGraph(GraphState)
      .addNode('proc', (s) => ({ value: s.value + 100, logs: ['core'] }))
      .addEdge(START, 'proc')
      .addEdge('proc', END)
      .middleware('proc',
        (s) => ({ value: s.value + 1, logs: ['before'] }),
        (s) => ({ value: s.value + 10, logs: ['after'] }),
      )
      .compile();

    const updates: any[] = [];
    for await (const chunk of await graph.stream({ value: 0 }, { streamMode: 'updates' })) {
      updates.push(chunk);
    }

    // We should have updates from the subgraph internals (visible through the parent)
    expect(updates.length).toBeGreaterThanOrEqual(1);
    // The last update should come from the 'proc' node (the parent-level node)
    const lastUpdate = updates[updates.length - 1];
    expect(lastUpdate).toHaveProperty('proc');
  });
});

/* ============================================================
   stream() debug mode + .middleware()
   ============================================================ */

describe('stream() debug mode + .middleware()', () => {

  it('debug mode emits detailed task info for middleware subgraph nodes', async () => {
    const graph = new StateGraph(GraphState)
      .addNode('proc', (s) => ({ value: s.value + 10, logs: ['core'] }))
      .addEdge(START, 'proc')
      .addEdge('proc', END)
      .middleware('proc',
        () => ({ logs: ['before'] }),
        () => ({ logs: ['after'] }),
      )
      .compile();

    const debugEvents: any[] = [];
    for await (const event of await graph.stream({ value: 0 }, { streamMode: 'debug' })) {
      debugEvents.push(event);
    }

    // Debug mode should emit events for each step
    expect(debugEvents.length).toBeGreaterThan(0);

    // Find task_result events
    const taskResults = debugEvents.filter((e: any) => e.type === 'task_result');
    expect(taskResults.length).toBeGreaterThan(0);
  });
});

it('.middleware() + streamEvents v3', async () => {
    const defaultState = { text: 'hello', value: 0, logs: [], error: null };
    const resultOfBefore = { text: 'before' };
    const resultOfNode = { text: 'processing' };
    const resultOfAfter = { text: 'after' };
    const stateLifeCycle = [
        {nodeName: 'processor', input: defaultState, output: undefined},
        {nodeName: 'before_processor', input: defaultState, output: undefined},
        {nodeName: 'before_processor', input: undefined, output: resultOfBefore},
        {nodeName: 'processor', input: { ...defaultState, ...resultOfBefore }, output: undefined},
        {nodeName: 'processor', input: undefined, output: resultOfNode},
        {nodeName: 'after_processor', input: { ...defaultState, ...resultOfNode }, output: undefined},
        {nodeName: 'after_processor', input: undefined, output: resultOfAfter},
        {nodeName: 'processor', input: undefined, output: { ...resultOfAfter, value: 0, logs: [], error: null }},
    ];
    const lifeCycle: any[] = [];

    const graph = new StateGraph(GraphState)
        .addNode('processor', async () => resultOfNode)
        .addEdge(START, 'processor')
        .addEdge('processor', END)
        .middleware('processor', () => resultOfBefore, () => resultOfAfter)
        .compile();

    const stream = await graph.streamEvents({ text: 'hello' }, { version: 'v3' });

    for await (const event of stream) {
        if (event.type === 'event' && event.method === 'tasks') {
        const { name, input, result } = event.params.data;
        lifeCycle.push({ nodeName: name, input, output: result });
        }
    }

    expect(lifeCycle).toEqual(stateLifeCycle);
});

/* ============================================================
   .observe() + streamEvents
   ============================================================ */

describe('.observe() + streamEvents', () => {

  it('streamEvents v3 sees callback-instrumented nodes', async () => {
    const events: string[] = [];

    class TestCallback extends BaseCallbackHandler {
      name = 'TestCallback';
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
        events.push(`start:${name}`);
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
        events.push(`end:${name}`);
      }
    }

    const graph = new StateGraph(GraphState)
      .addNode('step', async (s) => ({ value: s.value + 1 }))
      .addEdge(START, 'step')
      .addEdge('step', END)
      .observe([new TestCallback()], 'step')
      .compile();

    const stream = await graph.streamEvents({ value: 0 }, { version: 'v3' });
    for await (const _event of stream) {
      // consume stream
    }

    // The callback should have been invoked
    expect(events.some(e => e.includes('step'))).toBe(true);
  });

  it('.observe() on all nodes (no name filter) instruments every node', async () => {
    const events: string[] = [];

    class TestCallback extends BaseCallbackHandler {
      name = 'TestCallback';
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
        events.push(`start:${name}`);
      }
    }

    const graph = new StateGraph(GraphState)
      .addNode('a', async (s) => ({ value: s.value + 1 }))
      .addNode('b', async (s) => ({ value: s.value + 2 }))
      .addEdge(START, 'a')
      .addEdge('a', 'b')
      .addEdge('b', END)
      .observe([new TestCallback()]) // all nodes
      .compile();

    const stream = await graph.streamEvents({ value: 0 }, { version: 'v3' });
    for await (const _event of stream) {
      // consume
    }

    expect(events.some(e => e.includes('a'))).toBe(true);
    expect(events.some(e => e.includes('b'))).toBe(true);
  });
});

/* ============================================================
   .catch() + streamEvents
   ============================================================ */

describe('.catch() + streamEvents', () => {

  it('streamEvents when a node fails and catch recovers', async () => {
    const graph = new StateGraph(GraphState)
      .addNode('risky', () => { throw new Error('planned'); })
      .addEdge(START, 'risky')
      .addEdge('risky', END)
      .catch(
        () => ({ value: 999 }),
        'risky',
      )
      .compile();

    let streamError: any = null;
    const events: any[] = [];

    try {
      const stream = await graph.streamEvents({ value: 0 }, { version: 'v3' });
      for await (const event of stream) {
        events.push(event);
      }
    } catch (e) {
      streamError = e;
    }

    // Stream should complete normally (catch recovered the error)
    expect(streamError).toBeNull();
    // There should be events through the stream
    expect(events.length).toBeGreaterThan(0);
  });

  it('streamEvents when catch handler itself throws', async () => {
    const graph = new StateGraph(GraphState)
      .addNode('risky', () => { throw new Error('original'); })
      .addEdge(START, 'risky')
      .addEdge('risky', END)
      .catch(
        () => { throw new Error('handler failed'); },
        'risky',
      )
      .compile();

    // The error should propagate through the stream
    await expect(async () => {
      const stream = await graph.streamEvents({ value: 0 }, { version: 'v3' });
      for await (const _event of stream) {
        // should throw during iteration
      }
    }).rejects.toThrow('handler failed');
  });
});

/* ============================================================
   .observe() + .catch() + stream
   ============================================================ */

describe('.observe() + .catch() + stream', () => {

  it('observe + catch together with streamEvents', async () => {
    const events: string[] = [];

    class TestCallback extends BaseCallbackHandler {
      name = 'TestCallback';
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
        events.push(`start:${name}`);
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
        events.push(`end:${name}`);
      }
    }

    const graph = new StateGraph(GraphState)
      .addNode('step', () => { throw new Error('fail'); })
      .addEdge(START, 'step')
      .addEdge('step', END)
      .observe([new TestCallback()], 'step')
      .catch(
        () => ({ value: 42 }),
        'step',
      )
      .compile();

    const stream = await graph.streamEvents({ value: 0 }, { version: 'v3' });
    for await (const _event of stream) {
      // consume
    }

    // The observe callback should have been invoked (it wraps around catch)
    expect(events.length).toBeGreaterThan(0);
  });
});

/* ============================================================
   Stream with checkpointer + .middleware()
   ============================================================ */

describe('Stream + checkpointer + .middleware()', () => {

  it('stream values with checkpointer and middleware emits per-step states', async () => {
    const cp = new MemorySaver();
    const threadId = 'stream-cp-mw-test';

    const graph = new StateGraph(GraphState)
      .addNode('proc', (s) => ({ value: s.value + 50, logs: ['core'] }))
      .addEdge(START, 'proc')
      .addEdge('proc', END)
      .middleware('proc',
        (s) => ({ value: s.value + 5, logs: ['before'] }),
        (s) => ({ value: s.value + 5, logs: ['after'] }),
      )
      .compile({ checkpointer: cp });

    const states: any[] = [];
    for await (const state of await graph.stream(
      { value: 0 },
      { streamMode: 'values', configurable: { thread_id: threadId } },
    )) {
      states.push(state);
    }

    expect(states.length).toBeGreaterThan(0);
    const final = states[states.length - 1];
    expect(final.value).toBe(60); // 0 + 5 + 50 + 5
    expect(final.logs).toContain('before');
    expect(final.logs).toContain('core');
    expect(final.logs).toContain('after');

    // Verify checkpoint was saved
    const latestState = await graph.getState({ configurable: { thread_id: threadId } });
    expect(latestState.values.value).toBe(60);
  });

  it('stream updates with checkpointer shows node-level deltas', async () => {
    const cp = new MemorySaver();

    const graph = new StateGraph(GraphState)
      .addNode('proc', (s) => ({ value: s.value + 10, logs: ['core'] }))
      .addEdge(START, 'proc')
      .addEdge('proc', END)
      .middleware('proc',
        () => ({ logs: ['before'] }),
        () => ({ logs: ['after'] }),
      )
      .compile({ checkpointer: cp });

    const updates: any[] = [];
    for await (const chunk of await graph.stream(
      { value: 0 },
      { streamMode: 'updates', configurable: { thread_id: 'stream-updates-cp' } },
    )) {
      updates.push(chunk);
    }

    expect(updates.length).toBeGreaterThan(0);
    // The last chunk should come from the proc node
    const lastChunk = updates[updates.length - 1];
    expect(lastChunk).toHaveProperty('proc');
  });
});

/* ============================================================
   stream() without middleware — baseline reference
   ============================================================ */

describe('stream() baseline (no middleware)', () => {

  it('values mode without middleware emits initial + final state', async () => {
    const graph = new StateGraph(GraphState)
      .addNode('proc', (s) => ({ value: s.value + 1 }))
      .addEdge(START, 'proc')
      .addEdge('proc', END)
      .compile();

    const states: any[] = [];
    for await (const state of await graph.stream({ value: 0 }, { streamMode: 'values' })) {
      states.push(state);
    }

    expect(states.length).toBeGreaterThanOrEqual(2);
    expect(states[states.length - 1].value).toBe(1);
  });

  it('updates mode without middleware', async () => {
    const graph = new StateGraph(GraphState)
      .addNode('proc', (s) => ({ value: s.value + 1 }))
      .addEdge(START, 'proc')
      .addEdge('proc', END)
      .compile();

    const updates: any[] = [];
    for await (const chunk of await graph.stream({ value: 0 }, { streamMode: 'updates' })) {
      updates.push(chunk);
    }

    expect(updates.length).toBeGreaterThanOrEqual(1);
    expect(updates[updates.length - 1]).toHaveProperty('proc');
  });
});
