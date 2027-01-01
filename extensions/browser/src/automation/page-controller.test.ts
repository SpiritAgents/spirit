import assert from "node:assert/strict";
import { test } from "vitest";

import type { CdpAXNode } from "./cdp.js";
import { PageController, type PageHost, type PageState } from "./page-controller.js";

function createMockPageHost(options?: {
  initialUrl?: string;
  initialLoading?: boolean;
  axNodes?: CdpAXNode[];
  onEvaluate?: (expression: string, params: Record<string, unknown>) => Promise<unknown> | unknown;
}) {
  const sent: Array<{ method: string; params: Record<string, unknown> | undefined }> = [];
  const listeners = new Set<(method: string, params: unknown) => void>();
  const state: PageState = {
    url: options?.initialUrl ?? "http://127.0.0.1:3000/start",
    title: "Test",
    isLoading: options?.initialLoading ?? false,
    canGoBack: false,
    canGoForward: false,
  };
  let getStateCalls = 0;

  const host: PageHost = {
    cdp: {
      send: async <T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> => {
        sent.push({ method, params });
        if (method === "Page.getFrameTree") {
          return { frameTree: { frame: { id: "main", url: state.url } } } as T;
        }
        if (method === "Page.getLayoutMetrics") {
          return {
            cssVisualViewport: { clientWidth: 1280, clientHeight: 800 },
            cssContentSize: { width: 1280, height: 2400 },
          } as T;
        }
        if (method === "Accessibility.getFullAXTree") {
          return { nodes: options?.axNodes ?? [] } as T;
        }
        if (method === "DOM.resolveNode") {
          return { object: { type: "object", objectId: "obj-1" } } as T;
        }
        if (method === "Runtime.evaluate" || method === "Runtime.callFunctionOn") {
          const expr = String(params?.expression ?? params?.functionDeclaration ?? "");
          if (options?.onEvaluate) {
            const value = await options.onEvaluate(expr, params ?? {});
            return { result: { type: typeof value, value } } as T;
          }
          return { result: { type: "string", value: expr } } as T;
        }
        return {} as T;
      },
      onEvent: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    navigate: async (url) => {
      state.url = url;
      return { ...state };
    },
    goBack: async () => ({ ...state }),
    goForward: async () => ({ ...state }),
    reload: async () => ({ ...state }),
    getState: async () => {
      getStateCalls += 1;
      return { ...state };
    },
    capture: async () => "data:image/png;base64,AAAA",
    downloads: () => [],
  };

  const emit = (method: string, params: Record<string, unknown>) => {
    for (const listener of listeners) listener(method, params);
  };

  return { host, sent, state, emit, getStateCalls: () => getStateCalls };
}

test("evaluate chooses expression vs body locally without Runtime.compileScript", async () => {
  const { host, sent } = createMockPageHost();
  const controller = new PageController(host);
  await controller.initialize();
  sent.length = 0;

  const exprResult = await controller.evaluate({ script: "await Promise.resolve(1 + 2)" });
  assert.match(
    String(exprResult.value),
    /^\(async \(\) => \(await Promise\.resolve\(1 \+ 2\)\n\)\)\(\)$/,
  );

  const bodyResult = await controller.evaluate({ script: "const x = 1; return x + 2;" });
  assert.match(
    String(bodyResult.value),
    /^\(async \(\) => \{const x = 1; return x \+ 2;\n\}\)\(\)$/,
  );

  // Malformed expression attempt must fall back to body form just like V8 compilation.
  const tricky = await controller.evaluate({ script: "1); return 2; (3" });
  assert.match(String(tricky.value), /^\(async \(\) => \{/);

  assert.equal(
    sent.filter((call) => call.method === "Runtime.compileScript").length,
    0,
    "Runtime.compileScript must not be called",
  );
  assert.equal(sent.filter((call) => call.method === "Runtime.evaluate").length, 3);
  controller.dispose();
});

test("screenshot fullPage reads viewport and content size from a single Page.getLayoutMetrics call", async () => {
  const { host, sent } = createMockPageHost();
  const controller = new PageController(host);
  await controller.initialize();
  sent.length = 0;

  const shot = await controller.screenshot({ fullPage: true });
  assert.equal(shot.width, 1280);
  assert.equal(shot.height, 2400);
  assert.equal(sent.filter((call) => call.method === "Page.getLayoutMetrics").length, 1);
  controller.dispose();
});

test("initialize enables Network domain eagerly so prior requests are captured by networkRequests", async () => {
  const { host, sent, emit } = createMockPageHost();
  const controller = new PageController(host);
  await controller.initialize();

  const networkEnables = sent.filter((call) => call.method === "Network.enable");
  assert.equal(networkEnables.length, 1);
  assert.deepEqual(networkEnables[0]?.params, { maxPostDataSize: 65_536 });

  emit("Network.requestWillBeSent", {
    requestId: "r1",
    request: { url: "http://127.0.0.1:3000/api", method: "GET" },
  });
  const captured = controller.networkRequests({ limit: 50 });
  assert.equal(captured.requests.length, 1);
  assert.equal(captured.requests[0]?.url, "http://127.0.0.1:3000/api");
  controller.dispose();
});

test("console events count argument separators when clipping a message", () => {
  const { host, emit } = createMockPageHost();
  const controller = new PageController(host);
  const exact = "x".repeat(10_000);
  const log = (...values: string[]) =>
    emit("Runtime.consoleAPICalled", {
      type: "log",
      args: values.map((value) => ({ type: "string", value })),
    });
  log();
  log("", "result");
  log(exact);
  log(exact, "");
  log(exact.slice(1), "");
  log("tag", exact, "tail");
  emit("Runtime.consoleAPICalled", {
    type: "log",
    args: [
      { type: "number", unserializableValue: "NaN" },
      { type: "object", description: "Object" },
    ],
  });
  emit("Log.entryAdded", { entry: { level: "info", text: exact + "!" } });
  const { messages } = controller.consoleMessages({ limit: 10 });
  assert.deepEqual(
    messages.map(({ text, textTruncated }) => [text, textTruncated]),
    [
      ["", false],
      [" result", false],
      [exact, false],
      [exact + "…", true],
      [exact.slice(1) + " ", false],
      ["tag " + exact.slice(4) + "…", true],
      ["NaN Object", false],
      [exact + "…", true],
    ],
  );
  controller.dispose();
});

test("wait for url wakes immediately on CDP navigation events without polling", async () => {
  const { host, state, emit, getStateCalls } = createMockPageHost({
    initialUrl: "http://127.0.0.1:3000/login",
  });
  const controller = new PageController(host);
  await controller.initialize();

  setTimeout(() => {
    state.url = "http://127.0.0.1:3000/dashboard";
    emit("Page.navigatedWithinDocument", { frameId: "main", url: state.url });
  }, 40);

  const outcome = await controller.wait({ url: "/dashboard", timeoutMs: 2_000 });
  assert.equal(outcome.met, true);
  assert.equal(getStateCalls(), 2);
  controller.dispose();
});

test("wait observers coalesce via setTimeout (background-tab safe) and observe all attributes for text", async () => {
  const scripts: string[] = [];
  const { host } = createMockPageHost({
    onEvaluate: (expr) => {
      scripts.push(expr);
      return true;
    },
  });
  const controller = new PageController(host);
  await controller.initialize();

  await controller.wait({ text: "Dialog opened", timeoutMs: 1_000 });
  await controller.wait({ selector: ".modal", timeoutMs: 1_000 });

  assert.equal(scripts.length, 2);
  for (const script of scripts) {
    assert.ok(!script.includes("requestAnimationFrame"), "background tabs must not rely on rAF");
  }
  assert.ok(
    !scripts[0]!.includes("attributeFilter"),
    "text observer must observe all visibility-toggling attributes (open, data-state, etc.)",
  );
  controller.dispose();
});

test("dispose unblocks pending wait cleanly without leaking timers", async () => {
  const { host } = createMockPageHost({
    onEvaluate: () => new Promise(() => undefined),
  });
  const controller = new PageController(host);
  await controller.initialize();

  const pending = controller.wait({ text: "Never arrives", timeoutMs: 10_000 });
  setTimeout(() => controller.dispose(), 20);
  const outcome = await pending;
  assert.equal(outcome.met, false);
});
