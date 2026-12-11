import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { test } from "vitest";

import {
  createTrustedIpcRegistrar,
  isTrustedIpcSenderFrame,
} from "../../electron/ipc-sender-guard.ts";

const DIST_DIR = path.resolve("/tmp/spirit-renderer-dist");
const PACKAGED_INDEX_URL = pathToFileURL(path.join(DIST_DIR, "index.html")).toString();

function makeEvent({
  url,
  parent = null,
  isMainFrame = true,
  type = "window",
  destroyed = false,
  missingFrame = false,
}) {
  const senderFrame = missingFrame ? null : { url, parent };
  const mainFrame = isMainFrame ? senderFrame : { url: PACKAGED_INDEX_URL, parent: null };
  return {
    sender: {
      mainFrame,
      getType: () => type,
      isDestroyed: () => destroyed,
    },
    senderFrame,
    returnValue: undefined,
  };
}

test("accepts main-frame IPC from packaged renderer index.html and rejects untrusted origins/frames", () => {
  const options = {
    rendererDistDir: DIST_DIR,
    isMainWindowWebContents: () => true,
  };

  assert.equal(
    isTrustedIpcSenderFrame(makeEvent({ url: `${PACKAGED_INDEX_URL}#/session/1` }), options),
    true,
  );

  // Rejects subframes, non-main frames, webview guests, destroyed senders, and other URLs.
  for (const invalid of [
    makeEvent({ url: PACKAGED_INDEX_URL, parent: {} }),
    makeEvent({ url: PACKAGED_INDEX_URL, isMainFrame: false }),
    makeEvent({ url: PACKAGED_INDEX_URL, type: "webview" }),
    makeEvent({ url: PACKAGED_INDEX_URL, destroyed: true }),
    makeEvent({ url: PACKAGED_INDEX_URL, missingFrame: true }),
    makeEvent({ url: "https://example.test/" }),
    makeEvent({ url: "about:blank" }),
    makeEvent({ url: "data:text/html,<h1>crash</h1>" }),
    makeEvent({ url: pathToFileURL(path.join(DIST_DIR, "other.html")).toString() }),
    makeEvent({ url: pathToFileURL("/etc/passwd").toString() }),
  ]) {
    assert.equal(isTrustedIpcSenderFrame(invalid, options), false);
  }

  // Rejects senders that do not belong to a live BrowserWindow.
  assert.equal(
    isTrustedIpcSenderFrame(makeEvent({ url: PACKAGED_INDEX_URL }), {
      ...options,
      isMainWindowWebContents: () => false,
    }),
    false,
  );
});

test("validates exact dev server origin when devServerUrl is configured", () => {
  const options = {
    devServerUrl: "http://127.0.0.1:5173",
    rendererDistDir: DIST_DIR,
    isMainWindowWebContents: () => true,
  };

  assert.equal(
    isTrustedIpcSenderFrame(makeEvent({ url: "http://127.0.0.1:5173/workspace?foo=1" }), options),
    true,
  );
  assert.equal(
    isTrustedIpcSenderFrame(makeEvent({ url: "http://127.0.0.1:5174/" }), options),
    false,
  );
  assert.equal(
    isTrustedIpcSenderFrame(makeEvent({ url: "https://127.0.0.1:5173/" }), options),
    false,
  );
  assert.equal(isTrustedIpcSenderFrame(makeEvent({ url: PACKAGED_INDEX_URL }), options), false);
});

test("createTrustedIpcRegistrar blocks untrusted handle and on calls with safe sync fallback", () => {
  const handleHandlers = new Map();
  const onHandlers = new Map();
  const warnings = [];
  const fakeIpc = {
    handle(channel, fn) {
      handleHandlers.set(channel, fn);
    },
    on(channel, fn) {
      onHandlers.set(channel, fn);
    },
  };

  const registrar = createTrustedIpcRegistrar(
    fakeIpc,
    {
      rendererDistDir: DIST_DIR,
      isMainWindowWebContents: () => true,
    },
    { warn: (msg) => warnings.push(msg) },
  );

  let invoked = 0;
  registrar.handle("desktop:invoke", () => {
    invoked += 1;
    return "ok";
  });
  registrar.on(
    "desktop:read-translucency",
    (event) => {
      invoked += 1;
      event.returnValue = "all";
    },
    { returnValue: "off" },
  );

  // Trusted sender succeeds.
  assert.equal(handleHandlers.get("desktop:invoke")(makeEvent({ url: PACKAGED_INDEX_URL })), "ok");
  const trustedSyncEvent = makeEvent({ url: PACKAGED_INDEX_URL });
  onHandlers.get("desktop:read-translucency")(trustedSyncEvent);
  assert.equal(trustedSyncEvent.returnValue, "all");
  assert.equal(invoked, 2);

  // Untrusted iframe sender is blocked on both handle and sync on.
  assert.throws(
    () =>
      handleHandlers.get("desktop:invoke")(makeEvent({ url: "https://evil.example/", parent: {} })),
    /Untrusted IPC sender/,
  );
  const untrustedSyncEvent = makeEvent({ url: "https://evil.example/", parent: {} });
  onHandlers.get("desktop:read-translucency")(untrustedSyncEvent);
  assert.equal(untrustedSyncEvent.returnValue, "off");
  assert.equal(invoked, 2);
  assert.equal(warnings.length, 2);
});

test("apps/desktop/electron routes all ipcMain handlers through createTrustedIpcRegistrar", () => {
  const electronDir = fileURLToPath(new URL("../../electron", import.meta.url));
  const electronFiles = readdirSync(electronDir).filter(
    (entry) => entry.endsWith(".ts") && entry !== "ipc-sender-guard.ts",
  );
  assert.ok(electronFiles.includes("main.ts"));
  assert.ok(electronFiles.includes("register-ipc-handlers.ts"));
  for (const fileName of electronFiles) {
    const source = readFileSync(path.join(electronDir, fileName), "utf8");
    assert.equal(
      /\bipcMain\.(?:handle|on)\s*\(/u.test(source),
      false,
      `All ipcMain.handle and ipcMain.on calls in ${fileName} must go through trustedIpc`,
    );
  }
  const registerSource = readFileSync(path.join(electronDir, "register-ipc-handlers.ts"), "utf8");
  assert.match(registerSource, /\bcreateTrustedIpcRegistrar\s*\(/u);
});
