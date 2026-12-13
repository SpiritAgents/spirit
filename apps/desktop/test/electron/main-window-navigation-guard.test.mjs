import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { test } from "vitest";

import {
  attachMainWindowNavigationGuard,
  shouldBlockMainWindowNavigation,
} from "../../electron/main-window-navigation-guard.ts";

const DIST_DIR = path.resolve("/tmp/spirit-renderer-dist");
const PACKAGED_INDEX_URL = pathToFileURL(path.join(DIST_DIR, "index.html")).toString();

function createFakeWebContents() {
  const listeners = new Map();
  return {
    on(event, listener) {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
    },
    emit(event, details, legacyUrl) {
      for (const listener of listeners.get(event) ?? []) {
        listener(details, legacyUrl);
      }
    },
  };
}

function createNavEvent(url, overrides = {}) {
  let defaultPrevented = overrides.defaultPrevented ?? false;
  return {
    url,
    isMainFrame: overrides.isMainFrame ?? true,
    get defaultPrevented() {
      return defaultPrevented;
    },
    preventDefault() {
      defaultPrevented = true;
    },
  };
}

test("shouldBlockMainWindowNavigation allows trusted renderer URLs and active crash feedback URL only", () => {
  const packagedOpts = { rendererDistDir: DIST_DIR };
  assert.equal(shouldBlockMainWindowNavigation(PACKAGED_INDEX_URL, packagedOpts), false);
  assert.equal(
    shouldBlockMainWindowNavigation(`${PACKAGED_INDEX_URL}#/session/abc`, packagedOpts),
    false,
  );

  for (const blocked of [
    "",
    "about:blank",
    "https://example.test/dropped-link",
    "data:text/html,<h1>spoof</h1>",
    pathToFileURL("/etc/passwd").toString(),
    pathToFileURL(path.join(DIST_DIR, "other.html")).toString(),
  ]) {
    assert.equal(shouldBlockMainWindowNavigation(blocked, packagedOpts), true, blocked);
  }

  const feedbackUrl = "https://github.com/SpiritAgents/spirit/issues/new?title=crash";
  assert.equal(
    shouldBlockMainWindowNavigation(feedbackUrl, {
      ...packagedOpts,
      crashFeedbackUrl: feedbackUrl,
    }),
    false,
  );
  assert.equal(
    shouldBlockMainWindowNavigation(
      "https://github.com/SpiritAgents/spirit/issues/new?title=other",
      {
        ...packagedOpts,
        crashFeedbackUrl: feedbackUrl,
      },
    ),
    true,
  );

  const devOpts = { devServerUrl: "http://127.0.0.1:5173", rendererDistDir: DIST_DIR };
  assert.equal(shouldBlockMainWindowNavigation("http://127.0.0.1:5173/workspace", devOpts), false);
  assert.equal(shouldBlockMainWindowNavigation("http://127.0.0.1:5174/", devOpts), true);
  assert.equal(shouldBlockMainWindowNavigation(PACKAGED_INDEX_URL, devOpts), true);
});

test("attachMainWindowNavigationGuard blocks untrusted will-navigate and main-frame will-redirect", () => {
  const webContents = createFakeWebContents();
  const warnings = [];
  let activeCrashFeedbackUrl;

  attachMainWindowNavigationGuard(
    webContents,
    {
      rendererDistDir: () => DIST_DIR,
      getCrashFeedbackUrl: () => activeCrashFeedbackUrl,
    },
    { warn: (msg, meta) => warnings.push({ msg, meta }) },
  );

  // Trusted renderer navigation is allowed.
  const trustedNav = createNavEvent(`${PACKAGED_INDEX_URL}#/settings`);
  webContents.emit("will-navigate", trustedNav);
  assert.equal(trustedNav.defaultPrevented, false);

  // Dropping a file or external URL is blocked and logged.
  const fileDropNav = createNavEvent(pathToFileURL("/Users/demo/secret.txt").toString());
  webContents.emit("will-navigate", fileDropNav);
  assert.equal(fileDropNav.defaultPrevented, true);

  const externalNav = createNavEvent("https://example.test/");
  webContents.emit("will-navigate", externalNav);
  assert.equal(externalNav.defaultPrevented, true);
  assert.equal(warnings.length, 2);

  // Legacy (event, url) signature without details.url is also guarded.
  const legacyNav = {
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
  };
  webContents.emit("will-navigate", legacyNav, "https://legacy.example.test/");
  assert.equal(legacyNav.defaultPrevented, true);
  assert.equal(warnings.length, 3);

  // Crash page feedback link is left for showRendererCrashPage's external handler without warning.
  activeCrashFeedbackUrl = "https://github.com/SpiritAgents/spirit/issues/new?body=log";
  const feedbackNav = createNavEvent(activeCrashFeedbackUrl);
  webContents.emit("will-navigate", feedbackNav);
  assert.equal(feedbackNav.defaultPrevented, false);
  assert.equal(warnings.length, 3);

  // Already-prevented events do not emit duplicate warnings.
  const alreadyPrevented = createNavEvent("https://example.test/", { defaultPrevented: true });
  webContents.emit("will-navigate", alreadyPrevented);
  assert.equal(warnings.length, 3);

  // Main-frame redirects to untrusted origins (including crashFeedbackUrl) are blocked.
  const untrustedRedirect = createNavEvent(activeCrashFeedbackUrl, { isMainFrame: true });
  webContents.emit("will-redirect", untrustedRedirect);
  assert.equal(untrustedRedirect.defaultPrevented, true);
  assert.equal(warnings.length, 4);

  // Trusted main-frame redirects are allowed.
  const trustedRedirect = createNavEvent(`${PACKAGED_INDEX_URL}#/home`, { isMainFrame: true });
  webContents.emit("will-redirect", trustedRedirect);
  assert.equal(trustedRedirect.defaultPrevented, false);

  // Subframe redirects are ignored by the main-window guard.
  const subframeRedirect = createNavEvent("https://example.test/embed", { isMainFrame: false });
  webContents.emit("will-redirect", subframeRedirect);
  assert.equal(subframeRedirect.defaultPrevented, false);
  assert.equal(warnings.length, 4);
});

test("createMainWindow attaches the main-window navigation guard before loading the renderer", () => {
  const mainWindowPath = fileURLToPath(new URL("../../electron/main-window.ts", import.meta.url));
  const fullSource = readFileSync(mainWindowPath, "utf8");
  const createIdx = fullSource.indexOf("export async function createMainWindow");
  assert.ok(createIdx > -1, "main-window.ts must define createMainWindow");
  const source = fullSource.slice(createIdx);
  const guardIndex = source.indexOf("attachMainWindowNavigationGuard(");
  const loadIndex = source.indexOf("window.loadURL(");
  assert.ok(guardIndex > -1, "createMainWindow must call attachMainWindowNavigationGuard");
  assert.ok(loadIndex > -1, "createMainWindow must load the renderer");
  assert.ok(
    guardIndex < loadIndex,
    "attachMainWindowNavigationGuard must be registered before initial window load",
  );
});
