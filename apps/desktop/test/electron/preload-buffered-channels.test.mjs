import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "vitest";

const desktopRoot = fileURLToPath(new URL("../..", import.meta.url));
const preloadCjsPath = path.join(desktopRoot, "dist-electron/electron/preload.cjs");

function runPreloadBufferingProbe() {
  const script = `
    const { EventEmitter } = require("node:events");
    const Module = require("node:module");

    const ipcBus = new EventEmitter();
    let exposedApi;

    globalThis.window = {
      addEventListener: () => {},
    };

    const originalLoad = Module._load;
    Module._load = function (request, parent, isMain) {
      if (request === "electron") {
        return {
          clipboard: {
            readText: () => "",
            writeText: () => {},
            availableFormats: () => [],
          },
          contextBridge: {
            exposeInMainWorld(_name, api) {
              exposedApi = api;
            },
          },
          ipcRenderer: {
            on: (channel, listener) => ipcBus.on(channel, listener),
            removeListener: (channel, listener) => ipcBus.removeListener(channel, listener),
            send: () => {},
            sendSync: () => undefined,
            invoke: async () => undefined,
          },
          webUtils: {
            getPathForFile: () => "",
          },
        };
      }
      return originalLoad.call(this, request, parent, isMain);
    };

    require(${JSON.stringify(preloadCjsPath)});

    const page = { kind: "page", extensionId: "personal/demo", contributionId: "tasks" };
    ipcBus.emit("desktop:notification-open", {}, { ...page, route: "item-42" });
    ipcBus.emit("desktop:notification-open", {}, { ...page, route: 123 });
    ipcBus.emit("desktop:open-url", {}, { url: "   " });
    ipcBus.emit("desktop:open-url", {}, { url: "  https://example.com/docs  " });
    ipcBus.emit("desktop:notify-refresh", {});

    const targets = [];
    const receivedUrls = [];
    let refreshCount = 0;

    const unsubTarget = exposedApi.subscribeNotificationOpen((payload) => {
      targets.push(payload);
    });
    const unsubUrl = exposedApi.subscribeOpenUrl((url) => {
      receivedUrls.push(url);
    });
    const unsubRefresh = exposedApi.subscribeNotifyRefresh(() => {
      refreshCount += 1;
    });

    ipcBus.emit("desktop:notification-open", {}, { kind: "session", sessionId: " " });
    ipcBus.emit("desktop:notification-open", {}, { kind: "session", sessionId: "session-1" });
    ipcBus.emit("desktop:notification-open", {}, { ...page, route: "item-99" });
    ipcBus.emit("desktop:open-url", {}, { url: "https://example.com/live" });
    ipcBus.emit("desktop:notify-refresh", {});

    unsubTarget();
    unsubUrl();
    unsubRefresh();

    // Events emitted after unsubscribe are buffered for the next subscriber rather than dropped.
    ipcBus.emit("desktop:notification-open", {}, { kind: "session", sessionId: "session-2" });
    exposedApi.subscribeNotificationOpen((payload) => targets.push(payload))();
    exposedApi.subscribeNotificationOpen((payload) => targets.push(payload))();
    ipcBus.emit("desktop:notify-refresh", {});
    let secondRefreshCount = 0;
    const unsubSecond = exposedApi.subscribeNotifyRefresh(() => {
      secondRefreshCount += 1;
    });
    unsubSecond();

    process.stdout.write(JSON.stringify({
      targets,
      receivedUrls,
      refreshCount,
      secondRefreshCount,
    }));
  `;

  const result = spawnSync(process.execPath, ["-e", script], {
    cwd: desktopRoot,
    encoding: "utf8",
  });
  assert.equal(
    result.status,
    0,
    `Preload probe failed (status=${result.status}):\nstderr=${result.stderr}\nstdout=${result.stdout}`,
  );
  return JSON.parse(result.stdout);
}

test("preload delivers buffered notification targets once, separately from URLs and refreshes", () => {
  const result = runPreloadBufferingProbe();
  assert.deepEqual(result.targets, [
    { kind: "page", extensionId: "personal/demo", contributionId: "tasks", route: "item-42" },
    { kind: "session", sessionId: "session-1" },
    { kind: "page", extensionId: "personal/demo", contributionId: "tasks", route: "item-99" },
    { kind: "session", sessionId: "session-2" },
  ]);
  assert.deepEqual(result.receivedUrls, ["https://example.com/docs", "https://example.com/live"]);
  assert.equal(result.refreshCount, 2);
  assert.equal(result.secondRefreshCount, 1);
});

test("preload reads injected bootstrap flags without sync IPC and applies async updates across reloads", () => {
  const script = `
    const { EventEmitter } = require("node:events");
    const Module = require("node:module");

    const sessionStore = new Map();
    globalThis.sessionStorage = {
      getItem: (k) => (sessionStore.has(k) ? sessionStore.get(k) : null),
      setItem: (k, v) => { sessionStore.set(k, String(v)); },
    };
    globalThis.location = { protocol: "file:" };

    function bootPreload(extraArgs, clipboardFormats = []) {
      const ipcBus = new EventEmitter();
      let exposedApi;
      const sendSyncCalls = [];
      let clipboardReadTextCalls = 0;

      const originalArgv = process.argv.slice();
      process.argv = [...originalArgv, ...extraArgs];

      const originalLoad = Module._load;
      Module._load = function (request, parent, isMain) {
        if (request === "electron") {
          return {
            clipboard: {
              readText: () => {
                clipboardReadTextCalls += 1;
                return "secret";
              },
              writeText: () => {},
              availableFormats: () => clipboardFormats,
            },
            contextBridge: {
              exposeInMainWorld(_name, api) {
                exposedApi = api;
              },
            },
            ipcRenderer: {
              on: (channel, listener) => ipcBus.on(channel, listener),
              removeListener: (channel, listener) => ipcBus.removeListener(channel, listener),
              send: () => {},
              sendSync: (ch) => {
                sendSyncCalls.push(ch);
                if (ch === "desktop:read-translucency") return "sidebar";
                if (ch === "desktop:read-onboarding-completed") return true;
                if (ch === "desktop:read-os-prefers-dark") return true;
                return undefined;
              },
              invoke: async () => undefined,
            },
            webFrame: { setZoomFactor: () => {} },
            webUtils: { getPathForFile: () => "" },
          };
        }
        return originalLoad.call(this, request, parent, isMain);
      };

      delete require.cache[require.resolve(${JSON.stringify(preloadCjsPath)})];
      try {
        require(${JSON.stringify(preloadCjsPath)});
      } finally {
        Module._load = originalLoad;
        process.argv = originalArgv;
      }
      return {
        api: exposedApi,
        ipcBus,
        sendSyncCalls,
        getClipboardReadTextCalls: () => clipboardReadTextCalls,
      };
    }

    const arg = "--spirit-bootstrap-flags=translucency=all&onboardingCompleted=0&osPrefersDark=1";
    const first = bootPreload([arg], ["image/png"]);
    const initial = {
      translucency: first.api.readTranslucency(),
      onboardingCompleted: first.api.readOnboardingCompleted(),
      osPrefersDark: first.api.readOsPrefersDark(),
      syncCalls: first.sendSyncCalls.length,
    };

    // Guarded clipboard probe skips readText() on image-only clipboard.
    const kinds = first.api.readClipboardContentKinds();
    const imageReadTextCalls = first.getClipboardReadTextCalls();

    // Async push updates flags live and persists for reloads.
    first.ipcBus.emit("desktop:bootstrap-flags-updated", {}, {
      translucency: "off",
      onboardingCompleted: true,
      osPrefersDark: false,
    });
    const afterUpdate = {
      translucency: first.api.readTranslucency(),
      onboardingCompleted: first.api.readOnboardingCompleted(),
      osPrefersDark: first.api.readOsPrefersDark(),
      syncCalls: first.sendSyncCalls.length,
    };

    // Simulated reload in the same BrowserWindow keeps original argv but reads updated sessionStorage.
    const reloaded = bootPreload([arg]);
    const afterReload = {
      translucency: reloaded.api.readTranslucency(),
      onboardingCompleted: reloaded.api.readOnboardingCompleted(),
      osPrefersDark: reloaded.api.readOsPrefersDark(),
      syncCalls: reloaded.sendSyncCalls.length,
    };

    // Fallback when neither argv nor sessionStorage provides bootstrap flags.
    sessionStore.clear();
    const fallback = bootPreload([]);
    const fallbackResult = {
      translucency: fallback.api.readTranslucency(),
      onboardingCompleted: fallback.api.readOnboardingCompleted(),
      osPrefersDark: fallback.api.readOsPrefersDark(),
      syncCalls: fallback.sendSyncCalls.length,
    };

    process.stdout.write(JSON.stringify({
      initial,
      kinds,
      imageReadTextCalls,
      afterUpdate,
      afterReload,
      fallbackResult,
    }));
  `;

  const result = spawnSync(process.execPath, ["-e", script], {
    cwd: desktopRoot,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const parsed = JSON.parse(result.stdout);
  assert.deepEqual(parsed.initial, {
    translucency: "all",
    onboardingCompleted: false,
    osPrefersDark: true,
    syncCalls: 0,
  });
  assert.deepEqual(parsed.kinds, { hasText: false, hasImage: true, hasFile: false });
  assert.equal(parsed.imageReadTextCalls, 0);
  assert.deepEqual(parsed.afterUpdate, {
    translucency: "off",
    onboardingCompleted: true,
    osPrefersDark: false,
    syncCalls: 0,
  });
  assert.deepEqual(parsed.afterReload, {
    translucency: "off",
    onboardingCompleted: true,
    osPrefersDark: false,
    syncCalls: 0,
  });
  assert.deepEqual(parsed.fallbackResult, {
    translucency: "sidebar",
    onboardingCompleted: true,
    osPrefersDark: true,
    syncCalls: 3,
  });
});
