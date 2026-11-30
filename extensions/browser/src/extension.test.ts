import assert from "node:assert/strict";
import { test, vi } from "vitest";
import type {
  SpiritDesktopOpenLinkContext,
  SpiritDesktopPageRequestContext,
  SpiritExtensionContext,
} from "@spiritagent/extension-toolkit/desktop-ui";
import { createBrowserExtension } from "./extension.js";

function createHarness() {
  const settingsStore: Record<string, string | number | boolean | null> = {
    "devtools-width": 320,
  };
  const openCalls: unknown[] = [];
  const emitted: Array<{ instanceId: string; event: string; params?: unknown }> = [];
  const tabs = {
    open: vi.fn(async (req: unknown) => {
      openCalls.push(req);
      return {
        id: "tab-new",
        kind: "extension" as const,
        extensionId: "built-in/browser",
        contributionId: "browser",
        instanceId: "tab-new",
        channelId: "ch-1",
        scope: { kind: "window-shared" },
      };
    }),
    focus: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    update: vi.fn(async () => undefined),
    emit: vi.fn((instanceId: string, event: string, params?: unknown) => {
      emitted.push({ instanceId, event, params });
    }),
  };
  const settings = {
    get: vi.fn(async (key: string) => settingsStore[key]),
    getAll: vi.fn(async () => ({ ...settingsStore })),
    set: vi.fn(async (key: string, value: string | number | boolean | null) => {
      settingsStore[key] = value;
    }),
    setAll: vi.fn(async (values: Record<string, string | number | boolean | null>) => {
      Object.assign(settingsStore, values);
      return { ...settingsStore };
    }),
  };
  const context = {
    extension: {
      id: "built-in/browser",
      name: "browser",
      version: "1.0.0",
      directoryPath: "/ext",
      manifestPath: "/ext/.spirit/extension.json",
      main: "index.mjs",
    },
    host: {
      ui: { open: vi.fn() },
      tabs,
      openExternal: vi.fn(async () => undefined),
      automationTriggers: { update: vi.fn(async () => undefined) },
    },
    signal: new AbortController().signal,
    log: () => undefined,
    settings,
    secrets: {
      get: vi.fn(),
      has: vi.fn(),
      set: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
  } as unknown as SpiritExtensionContext;

  const scanner = {
    list: vi.fn(async () => [{ port: 3000, url: "http://127.0.0.1:3000/", title: "Dev App" }]),
    scan: vi.fn(async (onFound?: (item: { port: number; url: string; title: string }) => void) => {
      const item = { port: 5173, url: "http://127.0.0.1:5173/", title: "Preview" };
      onFound?.(item);
      return [item];
    }),
  };

  const extension = createBrowserExtension(context, { scanner, warmUpScanner: false });
  return { context, extension, openCalls, emitted, scanner, settings };
}

test("onOpenLink uses window-scoped vacant reuse and forwards sourceTabId", async () => {
  const { context, extension, openCalls } = createHarness();
  const base = {
    ...context,
    actionId: "web-url",
  } as unknown as SpiritDesktopOpenLinkContext;

  assert.equal(await extension.onOpenLink({ ...base, url: "javascript:alert(1)" }), false);
  assert.equal(openCalls.length, 0);

  assert.equal(await extension.onOpenLink({ ...base, url: "https://example.com/a" }), true);
  assert.deepEqual(openCalls.at(-1), {
    contributionId: "browser",
    reuse: "vacant",
    initialParams: { url: "https://example.com/a" },
  });

  assert.equal(
    await extension.onOpenLink({ ...base, url: "https://example.com/b", sourceTabId: "tab-42" }),
    true,
  );
  assert.deepEqual(openCalls.at(-1), {
    contributionId: "browser",
    reuse: "vacant",
    preferInstanceId: "tab-42",
    initialParams: { url: "https://example.com/b" },
  });
});

test("onTabRequest streams local listeners and validates layout settings", async () => {
  const { context, extension, emitted } = createHarness();
  const makeRequest = (method: string, params?: unknown) =>
    ({
      ...context,
      contributionId: "browser",
      instanceId: "tab-1",
      method,
      params,
      context: { workspaceRoot: "", sessionKey: "", branch: "" },
    }) as SpiritDesktopPageRequestContext;

  const listed = await extension.onTabRequest(makeRequest("listLocalListeners"));
  assert.deepEqual(listed, [{ port: 3000, url: "http://127.0.0.1:3000/", title: "Dev App" }]);

  await extension.onTabRequest(makeRequest("scanLocalListeners"));
  assert.deepEqual(emitted, [
    {
      instanceId: "tab-1",
      event: "local-listener-found",
      params: { port: 5173, url: "http://127.0.0.1:5173/", title: "Preview" },
    },
    { instanceId: "tab-1", event: "local-listeners-done", params: undefined },
  ]);

  assert.deepEqual(
    await extension.onTabRequest(makeRequest("setLayout", { "devtools-width": 410.4 })),
    {
      "devtools-width": 410,
    },
  );
  await assert.rejects(
    extension.onTabRequest(makeRequest("setLayout", { "devtools-width": 100 })),
    /Invalid DevTools width/,
  );
});
