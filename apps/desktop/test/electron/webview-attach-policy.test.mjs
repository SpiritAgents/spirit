import assert from "node:assert/strict";

import { test } from "vitest";

import { applyWebviewAttachPolicy } from "../../electron/webview-attach-policy.ts";

test("bridge web views attach with their preferences pinned to the hardened set", () => {
  const webPreferences = {
    preload: "/tmp/preload.js",
    preloadURL: "file:///tmp/preload.js",
    enableBlinkFeatures: "Feature",
    nodeIntegration: true,
    nodeIntegrationInSubFrames: true,
    contextIsolation: false,
    sandbox: false,
    webSecurity: false,
    allowRunningInsecureContent: true,
    webviewTag: true,
  };
  assert.equal(
    applyWebviewAttachPolicy(webPreferences, {
      src: "about:blank",
      partition: "persist:spirit-ext-built-in_browser-default",
    }),
    true,
  );
  assert.deepEqual(webPreferences, {
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    nodeIntegrationInWorker: false,
    contextIsolation: true,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    experimentalFeatures: false,
    webviewTag: false,
  });
  for (const partition of ["extension-webview-1f0c", "extension-webview-devtools-1f0c"]) {
    assert.equal(applyWebviewAttachPolicy({}, { src: "about:blank", partition }), true);
  }
});

test("web views outside the bridge shape do not attach", () => {
  for (const params of [
    { src: "about:blank" },
    { src: "about:blank", partition: "" },
    { src: "about:blank", partition: "persist:other" },
    { src: "about:blank", partition: "extension-webview-a/b" },
    { src: "file:///etc/hosts", partition: "extension-webview-1f0c" },
    { src: "https://example.test/", partition: "extension-webview-1f0c" },
  ]) {
    assert.equal(applyWebviewAttachPolicy({}, params), false, JSON.stringify(params));
  }
});
