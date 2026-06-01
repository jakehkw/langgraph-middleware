# langgraph-middleware

[![npm version](https://img.shields.io/npm/v/langgraph-middleware.svg)](https://www.npmjs.com/package/langgraph-middleware)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Node.js](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)](https://nodejs.org/)

[English](https://github.com/jakehkw/langgraph-middleware) | **中文**

**langgraph-middleware** 為 LangGraph 的 `StateGraph` 帶來中介層風格的工具 — 用簡潔的鏈式 API 為圖節點加入 **before/after 鉤子**、**可重複使用的注入模組**、**錯誤攔截**，以及**觀測回呼**。

## ✨ 主要功能

| 方法 | 說明 |
|--------|-------------|
| `.middleware(name, before?, after?)` | 為節點包裹 **before** / **after** 鉤子，形成 subgraph <br> 同一節點不可重複套用 <br> `before` 鉤子**不得**回傳 `Command`（請在主節點或 `after` 鉤子中使用 Command 進行路由） |
| `.inject(...modules)` | 註冊可在 `compile()` 前執行的可重複使用結構模組 |
| `.observe(callbacks, ...nodes?)` | 為節點掛載 LangChain `BaseCallbackHandler` 實例以進行 tracing/logging |
| `.catch(handler, ...nodes?)` | 以 try/catch 包裹節點進行錯誤復原 <br>⚠️ **切勿**用於會呼叫 `interrupt()` 的節點 — `GraphInterrupt` 將被拒絕 |
| `.withNodes(...names)` | 型別層級輔助方法，告知 TypeScript 動態新增的節點名稱 |
| `.compileAsync(...)` | `compile()` 的非同步版本 — 支援非同步 inject 模組 |

- 所有方法皆支援方法鏈式呼叫
- 與 checkpoint、interrupt、streaming、retryPolicy 相容

## 📦 安裝

```bash
npm install langgraph-middleware @langchain/langgraph @langchain/core
```

## 適用場景

此函式庫適用於以下情境：

- 快速為特定節點加入 logging、validation、狀態轉換等前後處理
- 跨多個專案重複使用相同的圖結構（`.inject()`）
- 為特定節點掛載 tracing / callback handlers（`.observe()`）
- 快速增刪節點與邊，省去冗長的 `addNode`/`addEdge` 鏈（`.inject()`、`.middleware()`）
- 將節點包裝為 try/catch 區塊以實現優雅的錯誤復原（`.catch()`）
- 你接受 before/after 鉤子本質上是一個小型內部 subgraph 的事實（`.middleware()`）

### 不建議

- 重度依賴 `.catch()` 進行錯誤處理 — 複雜邏輯建議使用明確的錯誤處理節點

## 🚀 快速開始

### Middleware

`.middleware()` 內部會將你的節點轉為一個小型 subgraph（`before_{name}` → `{name}` → `after_{name}`）。

```ts
import { StateGraph, Annotation, START, END } from "@langchain/langgraph";
import "langgraph-middleware";

const GraphState = Annotation.Root({
  input: Annotation<string>(),
  logs: Annotation<string[]>({
    reducer: (curr, next) => [...(curr ?? []), ...(next ?? [])],
    default: () => [],
  }),
});

const graph = new StateGraph(GraphState)
  .addNode("process", async (state) => {
    return { result: `done: ${state.input}` };
  })
  .addEdge(START, "process")
  .addEdge("process", END)
  .middleware(
    "process",
    // before 鉤子
    (state) => {
      console.log("before:", state.input);
      return { logs: ["starting"] };
    },
    // after 鉤子
    (state) => {
      console.log("after:", state.result);
      return { logs: ["finished"] };
    }
  )
  .compile();

const result = await graph.invoke({ input: "hello" });
console.log(result);
```

### Inject 模組

建立可在編譯前修改任意圖的可重複使用模組：

```ts
import { StateGraph, Annotation, START, END, type StateGraphWithInject } from "@langchain/langgraph";
import "langgraph-middleware";

const MyAnnotation = Annotation.Root({ value: Annotation<string>() });

// 第二個泛型參數告知 TypeScript 此模組新增了哪些節點名稱
const addLoggingModule = (
  graph: StateGraphWithInject<StateGraph<typeof MyAnnotation>, "logger" | "prepare_logger">
) => {
  return graph
    .addNode("prepare_logger", (state) => state)
    .addNode("logger", async (state) => {
      console.log("State:", state);
      return {};
    })
    .addEdge(START, "prepare_logger")
    .addEdge("prepare_logger", "logger");
};

const graph = new StateGraph(MyAnnotation)
  .addNode("main", mainNode)
  .addEdge("logger", "main")
  .addEdge("main", END)
  .inject(addLoggingModule)
  .inject(state => state)                    // 內聯用法
  .inject(moduleA, moduleB, moduleC)         // 一次注入多個模組
  .compile(); // 若注入了非同步模組，請改用 compileAsync()
```

> **重要時序說明：** `.middleware()`、`.catch()`、`.observe()` 在 **builder-chain 時間點**掃描節點。透過 `.inject()` 新增的節點是在 **compile 時間點**（較晚）才註冊的。若要對 inject 新增的節點套用 middleware/catch/observe，請在 inject 模組*內部*呼叫這些方法。詳見 `examples/inject.ts`。

### 錯誤處理

```ts
const graph = new StateGraph(MyAnnotation)
  .addNode("risky", riskyNode)
  .addEdge(START, "risky")
  .addEdge("risky", END)
  .catch(
    (error, state, meta) => {
      console.error(`節點失敗:`, error);
      return { fallback: true, error: String(error) };
    },
    "risky", // 省略則包裹所有既有節點，或指定特定節點："node1", "node2", ...
  )
  .compile();
```

### 觀測性

```ts
import { BaseCallbackHandler } from "@langchain/core/callbacks/base";
import "langgraph-middleware";

class MyTimer extends BaseCallbackHandler {
  name = "MyTimer";
  async handleChainStart(_chain, _inputs, runId, _parentRunId, _tags, _metadata, _runType, name) {
    console.log(`⏱️  [${name}] 開始`);
  }
  async handleChainEnd(_outputs, runId) {
    console.log(`✅ [${runId.slice(0, 8)}] 完成`);
  }
}

const graph = new StateGraph(MyAnnotation)
  .addNode("step1", step1)
  .addNode("step2", step2)
  .addEdge(START, "step1")
  .addEdge("step1", "step2")
  .addEdge("step2", END)
  .observe([new MyTimer()]) // 省略節點名稱即套用至所有節點
  .compile();
```

## API 參考

### `.middleware(name, before?, after?, options?)`

為節點附加 before/after 鉤子。內部會建立一個 subgraph。

**限制：**
- 每個節點名稱**最多呼叫一次**（重複呼叫將拋出錯誤）
- `before` 函數**不得**回傳 `Command`（執行階段將拋出錯誤）

```ts
.middleware(
  "myNode",
  (state) => { /* before */ return { logs: ["start"] }; },
  (state) => { /* after  */ return { logs: ["end"] }; }
)
```

`after` 鉤子支援 `{ func, options }` 形式以設定 retryPolicy 或其他節點選項。`before` 鉤子同樣支援此形式。可選的第 4 個參數會將 compile 選項轉發給內部 subgraph。

### `.inject(...modules)`

註冊可重複使用的模組，在 `compile()` 之前依序執行。模組接收 `StateGraph` 實例，應回傳該實例以利鏈式呼叫。

```ts
.inject((graph) => {
  return graph
    .addNode("logger", (s) => { console.log(s); return {}; })
    .addEdge(START, "logger");
})
```

支援同步與非同步模組。存在非同步模組時請使用 `.compileAsync()` — 使用 `.compile()` 搭配非同步模組將拋出錯誤。

### `.catch(handler, ...names?)`

以 try/catch 包裹目標節點。handler 接收 `(error, state, meta)`，其中 `meta` 為 `RunnableConfig`（包含 `metadata`、`executionInfo` 等）。

- Handler 回傳值 → 該節點視為成功（短路掉任何剩餘的重試次數）
- Handler 拋出錯誤 → 錯誤傳播至 LangGraph 的常規 retryPolicy 邏輯

**⚠️ 切勿用於會呼叫 `interrupt()` 的節點。** 若攔截到 `GraphInterrupt`，將立即以一般 Error 重新拋出以防止 checkpoint 損壞。

若未提供節點名稱，將包裹所有*目前已註冊*的節點。

### `.observe(callbacks, ...names?)`

為節點掛載 LangChain `BaseCallbackHandler` 實例。回呼事件中的 `runName` 會設為節點名稱，方便在 trace 中識別。

若未提供節點名稱，將觀測所有*目前已註冊*的節點。

### `.withNodes(...names)`

純型別層級輔助方法。執行階段不做任何事 — 僅告知 TypeScript 特定節點名稱存在於 builder 上，使條件式 `addNode` 呼叫或 `.inject()` 使用後的型別推斷得以生效。

```ts
const builder = new StateGraph(GraphState)
  .addNode("node1", fn);

if (someCondition) {
  builder.addNode("node2", fn).addNode("node3", fn);
}

builder
  .withNodes("node2", "node3")  // TypeScript 現在知道這些節點存在
  .addEdge("__start__", "node1")
  .addEdge("node1", "node2")
  .addEdge("node2", "node3");
```

### `.compileAsync(...args)`

`compile()` 的非同步版本。在編譯前等待所有已註冊的 inject 模組（包含非同步模組）執行完畢。

```ts
const graph = await builder.compileAsync(checkpointerOptions);
```

## 範例

請參閱 `examples/` 目錄中的可執行示範：

| 檔案 | 說明 |
|------|-------------|
| `middleware.ts` | 含 traceable 包裝及 retryPolicy 的 before/after 鉤子 |
| `middleware-with-checkpointer.ts` | Middleware + checkpoint 持久化、xray 檢視 |
| `inject.ts` | 非同步 inject 模組、條件邊、錯誤處理器注入 |
| `catch.ts` | 使用 catch() 進行錯誤復原，支援多個目標節點 |
| `catch-with-retry.ts` | catch() + retryPolicy：條件式重新拋出模式 |
| `catch-interrupt-limitation.ts` | 說明 catch + interrupt() 的不相容性 |
| `observe.ts` | 基於回呼的計時/監控 |
| `withNodes.ts` | 型別層級輔助方法，用於動態新增的節點 |

執行任一範例：
```bash
npx tsx examples/<name>.ts
```

## 執行測試

所有功能均經過全面測試驗證：

```bash
npm test
```

## License

MIT © jakehkw

## 連結

- GitHub: https://github.com/jakehkw/langgraph-middleware
- npm: https://www.npmjs.com/package/langgraph-middleware
