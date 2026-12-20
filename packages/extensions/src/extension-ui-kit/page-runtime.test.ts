/** @vitest-environment jsdom */

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import vm from "node:vm";
import { test } from "vitest";

const runtimeSource = stripTypeScriptTypes(
  await readFile(path.join(import.meta.dirname, "page-runtime.ts"), "utf8"),
);

function mountPageRuntime(bodyHtml: string) {
  document.documentElement.className = "";
  document.body.innerHTML = bodyHtml;

  const winListeners = new Map<string, Array<(event: unknown) => void>>();
  const rafQueue = new Map<number, FrameRequestCallback>();
  let nextRaf = 1;
  let computedStyleCalls = 0;
  let documentQsaCalls = 0;
  const observers: Array<{
    callback: MutationCallback;
    options: MutationObserverInit | null;
    disconnected: boolean;
  }> = [];

  class HarnessObserver {
    callback: MutationCallback;
    options: MutationObserverInit | null = null;
    disconnected = false;
    constructor(callback: MutationCallback) {
      this.callback = callback;
      observers.push(this);
    }
    observe(_target: Node, options?: MutationObserverInit) {
      this.options = options ?? null;
      this.disconnected = false;
    }
    disconnect() {
      this.disconnected = true;
    }
    takeRecords() {
      return [];
    }
  }

  const origGetComputedStyle = window.getComputedStyle.bind(window);
  const origDocQsa = document.querySelectorAll.bind(document);

  const fakeWin = new Proxy(window, {
    get(target, prop, receiver) {
      if (prop === "getComputedStyle") {
        return (el: Element) => {
          computedStyleCalls += 1;
          return origGetComputedStyle(el);
        };
      }
      if (prop === "MutationObserver") return HarnessObserver;
      if (prop === "requestAnimationFrame") {
        return (cb: FrameRequestCallback) => {
          const id = nextRaf++;
          rafQueue.set(id, cb);
          return id;
        };
      }
      if (prop === "cancelAnimationFrame") {
        return (id: number) => {
          rafQueue.delete(id);
        };
      }
      if (prop === "addEventListener") {
        return (type: string, fn: (event: unknown) => void) => {
          const list = winListeners.get(type) ?? [];
          list.push(fn);
          winListeners.set(type, list);
        };
      }
      if (prop === "matchMedia") {
        return () => ({
          matches: false,
          addEventListener() {},
          removeEventListener() {},
        });
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

  const fakeDoc = new Proxy(document, {
    get(target, prop, receiver) {
      if (prop === "querySelectorAll") {
        return (selector: string) => {
          documentQsaCalls += 1;
          return origDocQsa(selector);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

  const parent = { postMessage() {} };
  vm.runInNewContext(runtimeSource, {
    window: fakeWin,
    document: fakeDoc,
    parent,
    URLSearchParams,
    crypto: { randomUUID: () => "rpc-1" },
    location: {
      pathname: "/tab/personal%2Fdemo/github/instance-1/index.html",
      search: "?channelId=ch-1",
    },
    ResizeObserver: class {
      observe() {}
    },
    MutationObserver: HarnessObserver,
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      const id = nextRaf++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id: number) => {
      rafQueue.delete(id);
    },
  });

  const send = (data: Record<string, unknown>) => {
    for (const listener of winListeners.get("message") ?? []) {
      listener({
        source: parent,
        data: {
          extensionId: "personal/demo",
          contributionId: "github",
          instanceId: "instance-1",
          channelId: "ch-1",
          ...data,
        },
      });
    }
  };

  const flushRaf = () => {
    const entries = [...rafQueue.entries()];
    rafQueue.clear();
    for (const [, cb] of entries) cb(0);
  };

  return {
    send,
    flushRaf,
    observers,
    resetCounters: () => {
      computedStyleCalls = 0;
      documentQsaCalls = 0;
    },
    getComputedStyleCalls: () => computedStyleCalls,
    getDocumentQsaCalls: () => documentQsaCalls,
  };
}

test("backdropObserver scopes mutations to dirty subtrees instead of full-document rescans", () => {
  const env = mountPageRuntime(`
    <div id="card-a" data-state="closed">
      <span id="label-a" class="text-muted-foreground">A</span>
    </div>
    <div id="card-b" data-state="closed">
      <span id="label-b" class="text-muted-foreground">B</span>
      <span id="label-b2" class="text-foreground-subtle">B2</span>
    </div>
  `);

  env.send({
    type: "spirit-extension-page-context",
    locale: "en-US",
    theme: {
      htmlClassName: "dark spirit-desktop-native spirit-desktop-translucency",
      htmlStyle: "",
      cssText: "",
      useTranslucency: true,
    },
  });

  const labelA = document.getElementById("label-a")!;
  const labelB = document.getElementById("label-b")!;
  const cardA = document.getElementById("card-a")!;
  assert.equal(labelA.getAttribute("data-spirit-native-translucent-backdrop"), "true");
  assert.equal(labelB.getAttribute("data-spirit-native-translucent-backdrop"), "true");

  const observer = env.observers.at(-1)!;
  env.resetCounters();

  // Toggle data-state on cardA with an opaque inline background; only cardA's subtree is scanned.
  cardA.setAttribute("style", "background-color: rgb(15, 15, 15)");
  observer.callback(
    [
      {
        type: "attributes",
        attributeName: "style",
        target: cardA,
        oldValue: null,
      } as unknown as MutationRecord,
    ],
    observer as unknown as MutationObserver,
  );
  env.flushRaf();

  assert.equal(
    env.getDocumentQsaCalls(),
    0,
    "subtree mutation must not run document.querySelectorAll",
  );
  assert.equal(labelA.getAttribute("data-spirit-native-translucent-backdrop"), "false");
  assert.equal(labelB.getAttribute("data-spirit-native-translucent-backdrop"), "true");

  // Removing the translucent text class on labelA clears its backdrop attribute in-scope.
  env.resetCounters();
  labelA.className = "plain-text";
  observer.callback(
    [
      {
        type: "attributes",
        attributeName: "class",
        target: labelA,
        oldValue: "text-muted-foreground",
      } as unknown as MutationRecord,
    ],
    observer as unknown as MutationObserver,
  );
  env.flushRaf();

  assert.equal(env.getDocumentQsaCalls(), 0);
  assert.equal(labelA.getAttribute("data-spirit-native-translucent-backdrop"), null);
  assert.equal(labelB.getAttribute("data-spirit-native-translucent-backdrop"), "true");

  // Adding a new element only classifies the added subtree.
  env.resetCounters();
  const added = document.createElement("div");
  const addedLabel = document.createElement("span");
  addedLabel.className = "text-muted-foreground";
  added.appendChild(addedLabel);
  document.body.appendChild(added);
  observer.callback(
    [
      {
        type: "childList",
        target: document.body,
        addedNodes: [added],
        removedNodes: [],
      } as unknown as MutationRecord,
    ],
    observer as unknown as MutationObserver,
  );
  env.flushRaf();

  assert.equal(env.getDocumentQsaCalls(), 0);
  assert.equal(addedLabel.getAttribute("data-spirit-native-translucent-backdrop"), "true");

  // Removing elements when <html> itself is dark does not schedule a full rescan.
  env.resetCounters();
  added.remove();
  observer.callback(
    [
      {
        type: "childList",
        target: document.body,
        addedNodes: [],
        removedNodes: [added],
      } as unknown as MutationRecord,
    ],
    observer as unknown as MutationObserver,
  );
  env.flushRaf();
  assert.equal(env.getDocumentQsaCalls(), 0);
  assert.equal(env.getComputedStyleCalls(), 0);
});
