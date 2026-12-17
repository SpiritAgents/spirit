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

    ipcBus.emit("desktop:automation-notification", {}, { automationId: 123 });
    ipcBus.emit("desktop:automation-notification", {}, { automationId: "auto-42" });
    ipcBus.emit("desktop:open-url", {}, { url: "   " });
    ipcBus.emit("desktop:open-url", {}, { url: "  https://example.com/docs  " });
    ipcBus.emit("desktop:notify-refresh", {});

    const receivedAutomations = [];
    const receivedUrls = [];
    let refreshCount = 0;

    const unsubAuto = exposedApi.subscribeAutomationNotification((payload) => {
      receivedAutomations.push(payload);
    });
    const unsubUrl = exposedApi.subscribeOpenUrl((url) => {
      receivedUrls.push(url);
    });
    const unsubRefresh = exposedApi.subscribeNotifyRefresh(() => {
      refreshCount += 1;
    });

    ipcBus.emit("desktop:automation-notification", {}, { automationId: "auto-99" });
    ipcBus.emit("desktop:open-url", {}, { url: "https://example.com/live" });
    ipcBus.emit("desktop:notify-refresh", {});

    unsubAuto();
    unsubUrl();
    unsubRefresh();

    // Events emitted after unsubscribe are buffered for the next subscriber rather than dropped.
    ipcBus.emit("desktop:notify-refresh", {});
    let secondRefreshCount = 0;
    const unsubSecond = exposedApi.subscribeNotifyRefresh(() => {
      secondRefreshCount += 1;
    });
    unsubSecond();

    process.stdout.write(JSON.stringify({
      receivedAutomations,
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

test("preload buffers desktop:automation-notification, desktop:open-url, and desktop:notify-refresh", () => {
  const result = runPreloadBufferingProbe();
  assert.deepEqual(result.receivedAutomations, [
    { automationId: "auto-42" },
    { automationId: "auto-99" },
  ]);
  assert.deepEqual(result.receivedUrls, ["https://example.com/docs", "https://example.com/live"]);
  assert.equal(result.refreshCount, 2);
  assert.equal(result.secondRefreshCount, 1);
});
