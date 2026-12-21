import assert from "node:assert/strict";
import { mkdirSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { test, vi } from "vitest";
import { BrowserWindow, ipcMain } from "./fixtures/electron.mjs";
import { createTempDir } from "./fixtures/temp-dir.mjs";

vi.mock("electron", () => import("./fixtures/electron.mjs"));

import {
  createTrustedIpcRegistrar,
  isTrustedIpcSenderFrame,
  isTrustedRendererUrl,
} from "../../electron/ipc-sender-guard.ts";
import { registerDesktopIpcHandlers } from "../../electron/register-ipc-handlers.ts";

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

test("registered Desktop IPC channels reject untrusted senders and preserve sync fallbacks", () => {
  const handles = new Map();
  const messages = new Map();
  const win = new BrowserWindow();
  const sender = win.webContents;
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    vi.spyOn(ipcMain, "handle").mockImplementation((name, handler) => handles.set(name, handler));
    vi.spyOn(ipcMain, "on").mockImplementation((name, handler) => messages.set(name, handler));
    registerDesktopIpcHandlers({
      rendererDistDir: () => DIST_DIR,
      runtimeState: {},
      configFlags: { readTranslucency: () => "all" },
    });
    sender.mainFrame = { url: PACKAGED_INDEX_URL, parent: null };
    const trusted = { sender, senderFrame: sender.mainFrame };
    assert.equal(handles.get("desktop:get-window-fullscreen")(trusted), false);
    messages.get("desktop:read-translucency")(trusted);
    assert.equal(trusted.returnValue, "all");

    const senderFrame = { url: "https://example.test/", parent: sender.mainFrame };
    for (const [name, handle] of handles) {
      assert.throws(() => handle({ sender, senderFrame }), /Untrusted IPC sender/, name);
    }
    for (const [name, listener] of messages) {
      const event = { sender, senderFrame };
      warn.mockClear();
      listener(event);
      assert.equal(warn.mock.calls.length, 1, name);
      if (name === "desktop:read-translucency") assert.equal(event.returnValue, "off");
    }
  } finally {
    win.destroy();
    vi.restoreAllMocks();
  }
});

test("createTrustedIpcRegistrar precomputes canonical path and skips realpathSync on cached IPC hits", () => {
  const rootDir = createTempDir("spirit-ipc-guard-cache-");
  const distDir = path.join(rootDir, "dist");
  mkdirSync(distDir, { recursive: true });
  const indexPath = path.join(distDir, "index.html");
  writeFileSync(indexPath, "<!doctype html><html></html>\n", "utf8");
  const indexUrl = pathToFileURL(indexPath).toString();

  const realpathSpy = vi.spyOn(realpathSync, "native");
  try {
    const handlers = new Map();
    const fakeIpc = {
      handle: (ch, fn) => handlers.set(ch, fn),
      on: (ch, fn) => handlers.set(ch, fn),
    };
    const registrar = createTrustedIpcRegistrar(fakeIpc, {
      rendererDistDir: distDir,
      isMainWindowWebContents: () => true,
    });
    // Canonical expectedIndexPath resolved exactly once during registrar creation.
    assert.equal(realpathSpy.mock.calls.length, 1);

    let count = 0;
    registrar.on("test:ping", () => {
      count += 1;
    });
    const listener = handlers.get("test:ping");

    // Repeated calls across varying hash/query routes incur zero additional realpathSync calls.
    for (let i = 0; i < 20; i += 1) {
      listener(makeEvent({ url: `${indexUrl}?tab=${i}#/session/${i}` }));
    }
    assert.equal(count, 20);
    assert.equal(realpathSpy.mock.calls.length, 1);

    // Direct isTrustedIpcSenderFrame also avoids per-call realpathSync once cached.
    const directOptions = { rendererDistDir: distDir, isMainWindowWebContents: () => true };
    assert.equal(
      isTrustedIpcSenderFrame(makeEvent({ url: `${indexUrl}#/first` }), directOptions),
      true,
    );
    const callsAfterWarmup = realpathSpy.mock.calls.length;
    for (let i = 0; i < 20; i += 1) {
      assert.equal(
        isTrustedIpcSenderFrame(makeEvent({ url: `${indexUrl}#/route/${i}` }), directOptions),
        true,
      );
    }
    assert.equal(realpathSpy.mock.calls.length, callsAfterWarmup);
  } finally {
    vi.restoreAllMocks();
  }
});

test("re-validates external symlinks live and rejects path traversal, repointed symlinks, and mutated sender state", () => {
  const rootDir = createTempDir("spirit-ipc-guard-sec-");
  const realDistDir = path.join(rootDir, "real-dist");
  const linkedDistDir = path.join(rootDir, "linked-dist");
  const otherDir = path.join(rootDir, "other");
  mkdirSync(realDistDir, { recursive: true });
  mkdirSync(otherDir, { recursive: true });

  const indexPath = path.join(realDistDir, "index.html");
  const secretPath = path.join(otherDir, "secret.html");
  writeFileSync(indexPath, "<!doctype html>\n", "utf8");
  writeFileSync(secretPath, "secret\n", "utf8");

  symlinkSync(realDistDir, linkedDistDir);

  // Symlinked rendererDistDir (e.g. macOS /var -> /private/var) accepts both canonical and alias URLs.
  const linkedOptions = { rendererDistDir: linkedDistDir, isMainWindowWebContents: () => true };
  assert.equal(
    isTrustedRendererUrl(
      pathToFileURL(path.join(linkedDistDir, "index.html")).toString(),
      linkedOptions,
    ),
    true,
  );
  assert.equal(isTrustedRendererUrl(pathToFileURL(indexPath).toString(), linkedOptions), true);

  // External symlink pointing to index.html is accepted initially, then immediately rejected once repointed.
  const externalLink = path.join(otherDir, "alias.html");
  symlinkSync(indexPath, externalLink);
  const externalLinkUrl = pathToFileURL(externalLink).toString();
  const realOptions = { rendererDistDir: realDistDir, isMainWindowWebContents: () => true };
  assert.equal(isTrustedRendererUrl(externalLinkUrl, realOptions), true);

  unlinkSync(externalLink);
  symlinkSync(secretPath, externalLink);
  assert.equal(isTrustedRendererUrl(externalLinkUrl, realOptions), false);

  // Traversal & sneaky URLs are always rejected.
  for (const badUrl of [
    `${pathToFileURL(realDistDir).toString()}/../other/secret.html`,
    `${pathToFileURL(indexPath).toString()}/../../other/secret.html`,
    `${pathToFileURL(realDistDir).toString()}/%2e%2e/other/secret.html`,
    `${pathToFileURL(secretPath).toString()}?expected=${encodeURIComponent(pathToFileURL(indexPath).toString())}`,
    "",
    "   ",
  ]) {
    assert.equal(isTrustedRendererUrl(badUrl, realOptions), false, badUrl);
  }

  // Dynamic sender/frame checks remain enforced even after URL cache is warm.
  let allowWebContents = true;
  const senderOptions = {
    rendererDistDir: realDistDir,
    isMainWindowWebContents: () => allowWebContents,
  };
  const validUrl = pathToFileURL(indexPath).toString();
  assert.equal(isTrustedIpcSenderFrame(makeEvent({ url: validUrl }), senderOptions), true);

  allowWebContents = false;
  assert.equal(isTrustedIpcSenderFrame(makeEvent({ url: validUrl }), senderOptions), false);
  allowWebContents = true;
  assert.equal(
    isTrustedIpcSenderFrame(makeEvent({ url: validUrl, destroyed: true }), senderOptions),
    false,
  );
  assert.equal(
    isTrustedIpcSenderFrame(makeEvent({ url: validUrl, parent: {} }), senderOptions),
    false,
  );
});

test("devServerUrl rejects spoofed authority/protocol URLs and stays bounded under many routes", () => {
  const options = {
    devServerUrl: "http://127.0.0.1:5173",
    rendererDistDir: DIST_DIR,
  };

  for (let i = 0; i < 200; i += 1) {
    assert.equal(isTrustedRendererUrl(`http://127.0.0.1:5173/route-${i}?q=${i}`, options), true);
  }

  for (const badUrl of [
    "http://127.0.0.1:5173@evil.test/",
    "http://127.0.0.1:5173.evil.test/",
    "http://127.0.0.1:51730/",
    "https://127.0.0.1:5173/",
    "javascript:alert(1)",
    PACKAGED_INDEX_URL,
  ]) {
    assert.equal(isTrustedRendererUrl(badUrl, options), false, badUrl);
  }

  assert.equal(
    isTrustedRendererUrl("file:///index.html", {
      devServerUrl: "file:///index.html",
      rendererDistDir: DIST_DIR,
    }),
    false,
  );
  assert.equal(
    isTrustedRendererUrl("http://127.0.0.1:5173/", {
      devServerUrl: "not a valid url",
      rendererDistDir: DIST_DIR,
    }),
    false,
  );
});

test("does not pin ENOENT fallback and reflects repointed rendererDistDir symlinks", () => {
  const rootDir = createTempDir("spirit-ipc-guard-enoent-");
  const realV1 = path.join(rootDir, "v1");
  const realV2 = path.join(rootDir, "v2");
  const currentLink = path.join(rootDir, "current");
  mkdirSync(realV1, { recursive: true });
  mkdirSync(realV2, { recursive: true });
  symlinkSync(realV1, currentLink);

  const v1Index = path.join(realV1, "index.html");
  const v2Index = path.join(realV2, "index.html");
  const options = { rendererDistDir: currentLink, isMainWindowWebContents: () => true };

  // Calling before index.html exists must not permanently pin an ENOENT fallback matcher.
  assert.equal(
    isTrustedIpcSenderFrame(makeEvent({ url: pathToFileURL(v1Index).toString() }), options),
    false,
  );

  writeFileSync(v1Index, "<!doctype html>v1\n", "utf8");
  writeFileSync(v2Index, "<!doctype html>v2\n", "utf8");
  assert.equal(
    isTrustedIpcSenderFrame(makeEvent({ url: pathToFileURL(v1Index).toString() }), options),
    true,
  );

  // Repointing the symlinked rendererDistDir updates live isTrustedRendererUrl immediately
  // and expires the bounded isTrustedIpcSenderFrame matcher cache after TTL.
  unlinkSync(currentLink);
  symlinkSync(realV2, currentLink);
  assert.equal(isTrustedRendererUrl(pathToFileURL(v1Index).toString(), options), false);
  assert.equal(isTrustedRendererUrl(pathToFileURL(v2Index).toString(), options), true);

  const nowSpy = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 10_000);
  try {
    assert.equal(
      isTrustedIpcSenderFrame(makeEvent({ url: pathToFileURL(v1Index).toString() }), options),
      false,
    );
    assert.equal(
      isTrustedIpcSenderFrame(makeEvent({ url: pathToFileURL(v2Index).toString() }), options),
      true,
    );
  } finally {
    nowSpy.mockRestore();
  }
});
