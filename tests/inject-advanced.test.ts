/**
 * Advanced .inject() tests.
 *
 * Covers:
 * - compileAsync() with async inject modules
 * - Multiple inject modules ordering
 * - Async inject that fails
 * - .inject() + .middleware() + .catch() integration
 * - Inject module that mutates edges, branches, and conditionals
 * - Empty inject (no modules)
 */

import { describe, it, expect } from 'vitest';
import {
  StateGraph,
  Annotation,
  START,
  END,
} from '@langchain/langgraph';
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
});

/* ============================================================
   compileAsync() with async inject
   ============================================================ */

describe('compileAsync() + async inject', () => {

  it('compileAsync executes async inject modules before compilation', async () => {
    let asyncModuleRan = false;

    const asyncModule = async (g: any) => {
      // Simulate async setup (e.g., fetching config, initializing clients)
      await new Promise((r) => setTimeout(r, 10));
      asyncModuleRan = true;
      return g
        .addNode('async-node', () => ({ logs: ['async-injected'] }))
        .addEdge(START, 'async-node')
        .addEdge('async-node', END);
    };

    const graph = await new StateGraph(GraphState)
      .inject(asyncModule)
      .compileAsync();

    expect(asyncModuleRan).toBe(true);

    const r = await graph.invoke({ value: 0 });
    expect(r.logs).toContain('async-injected');
  });

  it('compileAsync supports mixed sync and async modules', async () => {
    const order: string[] = [];

    const syncModule = (g: any) => {
      order.push('sync');
      return g
        .addNode('sync-node', () => ({ logs: ['sync'] }))
        .addEdge(START, 'sync-node');
    };

    const asyncModule = async (g: any) => {
      order.push('async-start');
      await new Promise((r) => setTimeout(r, 10));
      order.push('async-end');
      return g
        .addEdge('sync-node', 'async-node')
        .addEdge('async-node', END);
    };

    const asyncModule2 = async (g: any) => {
      order.push('async2');
      return g.addNode('async-node', () => ({ logs: ['async'] }));
    };

    const graph = await new StateGraph(GraphState)
      .inject(syncModule, asyncModule2, asyncModule)
      .compileAsync();

    // Modules run in registration order
    expect(order[0]).toBe('sync');
    // async modules are awaited in order
    expect(order).toContain('async-start');
    expect(order).toContain('async-end');

    const r = await graph.invoke({ value: 0 });
    expect(r.logs).toContain('sync');
    expect(r.logs).toContain('async');
  });

  it('using compile() with async module throws', () => {
    const asyncModule = async (g: any) => {
      await new Promise((r) => setTimeout(r, 10));
      return g.addNode('n', () => ({}));
    };

    const builder = new StateGraph(GraphState)
      .addNode('main', () => ({ value: 1 }))
      .addEdge(START, 'main')
      .addEdge('main', END)
      .inject(asyncModule);

    expect(() => builder.compile()).toThrow(/Async module detected/);
  });

  it('async module that throws causes compileAsync to reject', async () => {
    const badAsyncModule = async (_g: any) => {
      await new Promise((r) => setTimeout(r, 10));
      throw new Error('async setup failed');
    };

    const builder = new StateGraph(GraphState)
      .addNode('main', () => ({ value: 1 }))
      .addEdge(START, 'main')
      .addEdge('main', END)
      .inject(badAsyncModule);

    await expect(builder.compileAsync()).rejects.toThrow('async setup failed');
  });
});

/* ============================================================
   Multiple inject modules ordering
   ============================================================ */

describe('.inject() — module ordering', () => {

  it('modules execute in registration order', async () => {
    const order: string[] = [];

    const m1 = (g: any) => {
      order.push('m1');
      return g;
    };
    const m2 = (g: any) => {
      order.push('m2');
      return g;
    };
    const m3 = (g: any) => {
      order.push('m3');
      return g;
    };

    const graph = new StateGraph(GraphState)
      .addNode('main', () => ({ value: 1 }))
      .addEdge(START, 'main')
      .addEdge('main', END)
      .inject(m1)
      .inject(m2)
      .inject(m3)
      .compile();

    await graph.invoke({ value: 0 });
    expect(order).toEqual(['m1', 'm2', 'm3']);
  });

  it('multiple modules can each add nodes and edges that build on each other', async () => {
    const moduleA = (g: any) =>
      g.addNode('a', () => ({ logs: ['a'] })).addEdge(START, 'a');

    const moduleB = (g: any) =>
      g.addNode('b', () => ({ logs: ['b'] })).addEdge('a', 'b');

    const moduleC = (g: any) =>
      g.addNode('c', () => ({ logs: ['c'] })).addEdge('b', 'c').addEdge('c', END);

    const graph = new StateGraph(GraphState)
      .inject(moduleA, moduleB, moduleC)
      .compile();

    const r = await graph.invoke({ value: 0 });
    expect(r.logs).toEqual(['a', 'b', 'c']);
  });

  it('adding a node with duplicate name throws (LangGraph prevents override)', () => {
    const builder = new StateGraph(GraphState)
      .addNode('x', () => ({ logs: ['from-first'] }))
      .addEdge(START, 'x')
      .addEdge('x', END);

    // LangGraph does not allow adding a node with the same name twice
    expect(() =>
      builder.addNode('x', () => ({ logs: ['from-second'] })),
    ).toThrow(/already present/);
  });
});

/* ============================================================
   .inject() + .middleware() + .catch() integration
   ============================================================ */

describe('.inject() + .middleware() + .catch() integration', () => {

  it('middleware/catch/observe apply to nodes that exist at builder-chain time (inject runs later)', async () => {
    // IMPORTANT: .middleware(), .catch(), .observe() scan nodes AT CALL TIME.
    // .inject() modules run AT COMPILE TIME (later).
    // So middleware/catch/observe cannot see nodes added by inject.
    // To use these APIs on a node, add it directly before calling them.

    const graph = new StateGraph(GraphState)
      .addNode('risky', () => { throw new Error('fail'); })
      .addEdge(START, 'risky')
      .addEdge('risky', END)
      .middleware('risky',
        () => ({ logs: ['before'] }),
        () => ({ logs: ['after'] }),
      )
      .catch(
        () => ({ value: 42, logs: ['caught'] }),
        'risky',
      )
      .compile();

    const r = await graph.invoke({ value: 0 });
    expect(r.value).toBe(42);
    expect(r.logs).toContain('caught');
  });

  it('inject module applying middleware/catch inside itself is a valid pattern', async () => {
    // The inject module can apply middleware/catch to nodes it creates,
    // because at that point (compile time) the node already exists.
    const module = (g: any) => {
      g.addNode('risky', () => { throw new Error('fail'); })
        .addEdge(START, 'risky')
        .addEdge('risky', END);
      // Apply catch inside the inject module (at compile time)
      g.catch(
        () => ({ result: 'caught-in-module', value: 77, logs: ['mod-caught'] }),
        'risky',
      );
      return g;
    };

    const graph = new StateGraph(GraphState)
      .inject(module)
      .compile();

    const r = await graph.invoke({ value: 0 });
    expect(r.result).toBe('caught-in-module');
    expect(r.value).toBe(77);
    expect(r.logs).toContain('mod-caught');
  });

  it('.catch() at builder time wraps existing nodes; inject-added nodes need catch inside inject', async () => {
    // .catch() scans nodes when called (builder time).
    // Since inject modules run at compile time, inject-added nodes are not wrapped.
    // To wrap inject-added nodes, apply .catch() inside the inject module.

    const graph = new StateGraph(GraphState)
      .addNode('step1', () => { throw new Error('fail1'); })
      .addNode('step2', () => ({ result: 'step2-ok' }))
      .addEdge(START, 'step1')
      .addEdge('step1', 'step2')
      .addEdge('step2', END)
      .catch(
        () => ({ result: 'recovered' }),
      )
      .compile();

    const r = await graph.invoke({ value: 0 });
    // step1 failed, catch recovered, step2 ran and set result to 'step2-ok'
    expect(r.result).toBe('step2-ok');
  });
});

/* ============================================================
   Inject with conditional edges
   ============================================================ */

describe('.inject() — conditional edges', () => {

  it('inject module can add conditional edges', async () => {
    const graph = new StateGraph(GraphState)
      .addNode('start', () => ({ value: 100 }))
      .addEdge(START, 'start')
      .inject((g) =>
        g.addNode('even', () => ({ result: 'even-path', logs: ['even'] }))
          .addNode('odd', () => ({ result: 'odd-path', logs: ['odd'] }))
          .addConditionalEdges('start', (s) => {
            return s.value % 2 === 0 ? 'even' : 'odd';
          })
          .addEdge('even', END)
          .addEdge('odd', END),
      )
      .compile();

    const r = await graph.invoke({ value: 0 });
    // value 100 is even → goes to 'even'
    expect(r.result).toBe('even-path');
    expect(r.logs).toContain('even');
  });
});

/* ============================================================
   Edge cases
   ============================================================ */

describe('.inject() — edge cases', () => {

  it('empty inject does nothing', async () => {
    const graph = new StateGraph(GraphState)
      .addNode('main', () => ({ value: 99 }))
      .addEdge(START, 'main')
      .addEdge('main', END)
      .inject() // no modules
      .compile();

    const r = await graph.invoke({ value: 0 });
    expect(r.value).toBe(99);
  });

  it('inject module that returns undefined (no-op)', async () => {
    const graph = new StateGraph(GraphState)
      .addNode('main', () => ({ value: 99 }))
      .addEdge(START, 'main')
      .addEdge('main', END)
      .inject((_g) => {
        // returns nothing, effectively a no-op
      })
      .compile();

    const r = await graph.invoke({ value: 0 });
    expect(r.value).toBe(99);
  });

  it('compile() behaves identically to compileAsync() when no async modules', async () => {
    const buildGraph = () =>
      new StateGraph(GraphState)
        .addNode('main', () => ({ value: 77 }))
        .addEdge(START, 'main')
        .addEdge('main', END)
        .inject((g) => g); // sync no-op module

    const g1 = buildGraph().compile();
    const g2 = await buildGraph().compileAsync();

    const r1 = await g1.invoke({ value: 0 });
    const r2 = await g2.invoke({ value: 0 });

    expect(r1.value).toBe(r2.value);
  });
});
