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
