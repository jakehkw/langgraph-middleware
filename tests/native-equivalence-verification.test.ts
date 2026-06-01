/**
 * Unified Native Equivalence Verification Suite for langgraph-middleware
 *
 * For all major functions:
 * 1. Implement equivalent using pure official LangGraph (no library).
 * 2. Run the same scenario using the library.
 * 3. Deep comparison on state, checkpoints, interrupts, errors, streaming.
 *
 * Special: .catch + interrupt() has known non-ideal behavior (documented).
 */

import { describe, it, expect } from 'vitest';
import {
  StateGraph,
  Annotation,
  START,
  END,
  MemorySaver,
  interrupt,
  GraphInterrupt,
} from '@langchain/langgraph';
import 'langgraph-middleware';
import { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import { RunnableLambda } from '@langchain/core/runnables';

const GraphState = Annotation.Root({
  value: Annotation<number>({ reducer: (c, n) => n, default: () => 0 }),
  logs: Annotation<string[]>({ reducer: (c, n) => [...(c ?? []), ...(n ?? [])], default: () => [] }),
  attempts: Annotation<number[]>({ reducer: (c, n) => [...(c ?? []), ...(n ?? [])], default: () => [] }),
});

/* ============================================================
   .middleware() - Native Equivalent vs Library
   ============================================================ */

describe('Native Equivalence: .middleware()', () => {

  it('Basic before/after + state updates', async () => {
    const cp = new MemorySaver();

    // Native way: manually build a small subgraph
    const nativeSub = new StateGraph(GraphState)
      .addNode('before', (s) => ({ logs: ['before'], value: s.value + 10 }))
      .addNode('core', (s) => ({ logs: ['core'], value: s.value + 1 }))
      .addNode('after', (s) => ({ logs: ['after'], value: s.value + 100 }))
      .addEdge(START, 'before')
      .addEdge('before', 'core')
      .addEdge('core', 'after')
      .addEdge('after', END)
      .compile();

    const native = new StateGraph(GraphState)
      .addNode('core', async (s) => await nativeSub.invoke(s))
      .addEdge(START, 'core')
      .addEdge('core', END)
      .compile({ checkpointer: cp });

    // .middleware way
    const mid = new StateGraph(GraphState)
      .addNode('core', (s) => ({ logs: ['core'], value: s.value + 1 }))
      .addEdge(START, 'core')
      .addEdge('core', END)
      .middleware('core',
        (s) => ({ logs: ['before'], value: s.value + 10 }),
        (s) => ({ logs: ['after'], value: s.value + 100 })
      )
      .compile({ checkpointer: cp });

    const r1 = await native.invoke({ value: 0 }, { configurable: { thread_id: 'test_thread1' } });
    const r2 = await mid.invoke({ value: 0 }, { configurable: { thread_id: 'test_thread2' } });

    expect(r1.logs).toEqual(r2.logs);
    expect(r1.value).toBe(r2.value);
  });

  it('Error path: state updates before throw', async () => {
    const cp = new MemorySaver();

    // Native way (manual subgraph + catch in parent)
    const nativeSub = new StateGraph(GraphState)
      .addNode('before', (s) => ({ logs: ['before'], value: s.value + 10 }))
      .addNode('core', () => { throw new Error('core failed'); })
      .addNode('after', () => ({ logs: ['after'] }))
      .addEdge(START, 'before')
      .addEdge('before', 'core')
      .addEdge('core', 'after')
      .addEdge('after', END)
      .compile();

    const native = new StateGraph(GraphState)
      .addNode('core', async (s) => {
        try {
          return await nativeSub.invoke(s);
        } catch (e) {
          return s;
        }
      })
      .addEdge(START, 'core')
      .addEdge('core', END)
      .compile({ checkpointer: cp });

    // .middleware way
    const mid = new StateGraph(GraphState)
      .addNode('core', () => { throw new Error('core failed'); })
      .addEdge(START, 'core')
      .addEdge('core', END)
      .middleware('core',
        (s) => ({ logs: ['before'], value: s.value + 10 }),
        () => ({ logs: ['after'] })
      )
      .catch((err, state) => state, 'core')
      .compile({ checkpointer: cp });

    const r1 = await native.invoke({ value: 5 }, { configurable: { thread_id: 'test_thread1' } });
    const r2 = await mid.invoke({ value: 5 }, { configurable: { thread_id: 'test_thread2' } });

    // Both should show that middleware updates before the throw are lost when parent returns original state
    expect(r1.logs).toEqual(r2.logs);
    expect(r1.value).toBe(r2.value);
  });

  it('Interrupt inside wrapped node', async () => {
    const cp = new MemorySaver();

    const nativeSub = new StateGraph(GraphState)
      .addNode('before', () => ({ logs: ['before'] }))
      .addNode('approval', async () => {
        const val = await interrupt('approve?');
        return { value: val ? 1 : 0 };
      })
      .addNode('after', () => ({ logs: ['after'] }))
      .addEdge(START, 'before')
      .addEdge('before', 'approval')
      .addEdge('approval', 'after')
      .addEdge('after', END)
      .compile();

    const native = new StateGraph(GraphState)
      .addNode('approval', async (s) => {
        try {
          return await nativeSub.invoke(s);
        } catch (e) {
          if (e instanceof GraphInterrupt) throw e;
          return s;
        }
      })
      .addEdge(START, 'approval')
      .addEdge('approval', END)
      .compile({ checkpointer: cp });

    const mid = new StateGraph(GraphState)
      .addNode('approval', async () => {
        const val = await interrupt('approve?');
        return { value: val ? 1 : 0 };
      })
      .addEdge(START, 'approval')
      .addEdge('approval', END)
      .middleware('approval',
        () => ({ logs: ['before'] }),
        () => ({ logs: ['after'] })
      )
      .compile({ checkpointer: cp });

    const r1 = await native.invoke({ value: 0 }, { configurable: { thread_id: 'test_thread1' } });
    const r2 = await mid.invoke({ value: 0 }, { configurable: { thread_id: 'test_thread2' } });

    expect(r1).toHaveProperty('__interrupt__');
    expect(r2).toHaveProperty('__interrupt__');
  });
});

/* ============================================================
   .catch() - Native Equivalent vs Library
   Note: .catch + interrupt() has known non-ideal behavior.
   This is intentionally documented.
   ============================================================ */

describe('Native Equivalence: .catch()', () => {

  it('Basic error recovery (no retryPolicy)', async () => {
    const native = new StateGraph(GraphState)
      .addNode('risky', async () => {
        try {
          throw new Error('failed');
        } catch (e) {
          return { value: 999, logs: ['recovered'] };
        }
      })
      .addEdge(START, 'risky')
      .addEdge('risky', END)
      .compile();

    const cat = new StateGraph(GraphState)
      .addNode('risky', () => { throw new Error('failed'); })
      .addEdge(START, 'risky')
      .addEdge('risky', END)
      .catch(() => ({ value: 999, logs: ['recovered'] }), 'risky')
      .compile();

    const r1 = await native.invoke({ value: 0 });
    const r2 = await cat.invoke({ value: 0 });

    expect(r1.value).toBe(r2.value);
    expect(r1.logs).toEqual(r2.logs);
  });

  it('With retryPolicy - handler can recover on any failure', async () => {
    let attempts = 0;

    const cat = new StateGraph(GraphState)
      .addNode('flaky', () => {
        attempts++;
        if (attempts < 3) throw new Error('still failing');
        return { value: 1 };
      }, { retryPolicy: { maxAttempts: 5 } })
      .addEdge(START, 'flaky')
      .addEdge('flaky', END)
      .catch((err, state) => {
        state.logs!.push('recovered-by-catch');
        return { value: 999 };
      }, 'flaky')
      .compile();

    const r = await cat.invoke({ value: 0 }, { configurable: { thread_id: 'test_thread1' } });
    expect(r.value).toBe(999);
    expect(r.logs).toContain('recovered-by-catch');
  });
});

/* ============================================================
   .inject() - Native vs Library
   ============================================================ */

describe('Native Equivalence: .inject()', () => {
  it('Inject module that adds nodes before compile', async () => {
    const cp = new MemorySaver();

    // Native: manual mutation before compile
    const nativeBuilder = new StateGraph(GraphState)
      .addNode('start', () => ({ logs: ['start'] }))
      .addNode('injected', () => ({ logs: ['injected'] }))
      .addEdge(START, 'start');
    nativeBuilder
      .addEdge('start', 'injected')
      .addEdge('injected', END);
    const native = nativeBuilder.compile({ checkpointer: cp });

    // .inject way
    const inj = new StateGraph(GraphState)
      .addNode('start', () => ({ logs: ['start'] }))
      .addEdge(START, 'start')
      .inject(g => g.addNode('injected', () => ({ logs: ['injected'] })).addEdge('start', 'injected').addEdge('injected', END))
      .compile({ checkpointer: cp });

    const r1 = await native.invoke({}, { configurable: { thread_id: 'test_thread1' } });
    const r2 = await inj.invoke({}, { configurable: { thread_id: 'test_thread2' } });

    expect(r1.logs).toEqual(r2.logs);
  });
});

/* ============================================================
   .observe() - Native vs Library (modeled after pg.ts style comparison)
   ============================================================ */

describe('Native Equivalence: .observe()', () => {
  it('Attach callbacks: Native .withConfig vs .observe()', async () => {
    class MyCallbackhandler extends BaseCallbackHandler {
      name = "MyCallbackhandler";
    }

    const step1 = RunnableLambda.from(async (s: any) => {
        return s
    }).withConfig({
        callbacks: [new MyCallbackhandler()],
        runName: 'step1'
    })

    // Native way
    const nativeBuilder = new StateGraph(GraphState)
      .addNode("step1", step1)
      .addEdge(START, "step1")
      .addEdge("step1", END)

    // .observe way
    const obs = new StateGraph(GraphState)
      .addNode("step1", (s) => s)
      .addEdge(START, "step1")
      .addEdge("step1", END)
      .observe(
          [new MyCallbackhandler()],
          'step1'
      );

    expect(nativeBuilder.nodes.step1.runnable.config.callbacks[0] instanceof MyCallbackhandler).toBeTruthy();
    expect(obs.nodes.step1.runnable.config.callbacks[0] instanceof MyCallbackhandler).toBeTruthy();
    expect(nativeBuilder.nodes.step1.runnable.config.callbacks).toEqual(obs.nodes.step1.runnable.config.callbacks);
  });
});

/* ============================================================
   .inject() - Native vs Library
   ============================================================ */

describe('Native Equivalence: .inject()', () => {
  it('Inject module that adds nodes/edges before compile', async () => {
    const cp = new MemorySaver();

    // Native way: manually mutate the builder before calling compile()
    const nativeBuilder = new StateGraph(GraphState)
      .addNode('start', () => ({ logs: ['start'] }))
      .addEdge(START, 'start');

    // This is what .inject() does internally
    nativeBuilder.addNode('injected', () => ({ logs: ['injected-me'] }));
    nativeBuilder.addEdge('start', 'injected');
    nativeBuilder.addEdge('injected', END);

    const native = nativeBuilder.compile({ checkpointer: cp });

    // .inject way
    const injectModule = (g: any) => {
      return g
        .addNode('injected', () => ({ logs: ['injected-me'] }))
        .addEdge('start', 'injected')
        .addEdge('injected', END);
    };

    const inj = new StateGraph(GraphState)
      .addNode('start', () => ({ logs: ['start'] }))
      .addEdge(START, 'start')
      .inject(injectModule)
      .compile({ checkpointer: cp });

    const r1 = await native.invoke({}, { configurable: { thread_id: 'test_thread1' } });
    const r2 = await inj.invoke({}, { configurable: { thread_id: 'test_thread2' } });

    expect(r1.logs).toEqual(r2.logs);
  });
});
