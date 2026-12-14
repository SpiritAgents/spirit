import assert from "node:assert/strict";
import { test } from "vitest";

import { resolveMainWindowInputShortcut } from "../../electron/main-window-shortcuts.ts";

function keyInput(overrides) {
  return {
    type: "keyDown",
    key: "",
    code: "",
    control: false,
    shift: false,
    alt: false,
    meta: false,
    isAutoRepeat: false,
    ...overrides,
  };
}

test("Windows main window binds advertised Ctrl+Q, Ctrl+R, Ctrl+Shift+R, F11, and F12", () => {
  const devWin = { platform: "win32", isDevChrome: true };
  assert.equal(
    resolveMainWindowInputShortcut(keyInput({ key: "q", code: "KeyQ", control: true }), devWin),
    "quit",
  );
  assert.equal(
    resolveMainWindowInputShortcut(keyInput({ key: "r", code: "KeyR", control: true }), devWin),
    "reload",
  );
  assert.equal(
    resolveMainWindowInputShortcut(
      keyInput({ key: "R", code: "KeyR", control: true, shift: true }),
      devWin,
    ),
    "force-reload",
  );
  assert.equal(
    resolveMainWindowInputShortcut(keyInput({ key: "F11", code: "F11" }), devWin),
    "toggle-fullscreen",
  );
  assert.equal(
    resolveMainWindowInputShortcut(keyInput({ key: "F12", code: "F12" }), devWin),
    "toggle-dev-tools",
  );
});

test("Windows packaged builds keep Ctrl+Q and F11 while disabling dev-only reload and DevTools shortcuts", () => {
  const prodWin = { platform: "win32", isDevChrome: false };
  assert.equal(
    resolveMainWindowInputShortcut(keyInput({ key: "q", code: "KeyQ", control: true }), prodWin),
    "quit",
  );
  assert.equal(
    resolveMainWindowInputShortcut(keyInput({ key: "F11", code: "F11" }), prodWin),
    "toggle-fullscreen",
  );
  assert.equal(
    resolveMainWindowInputShortcut(keyInput({ key: "r", code: "KeyR", control: true }), prodWin),
    null,
  );
  assert.equal(
    resolveMainWindowInputShortcut(
      keyInput({ key: "R", code: "KeyR", control: true, shift: true }),
      prodWin,
    ),
    null,
  );
  assert.equal(
    resolveMainWindowInputShortcut(keyInput({ key: "F12", code: "F12" }), prodWin),
    null,
  );
});

test("ignores AltGr combos, Shift+Ctrl+Q, keyUp, auto-repeat, and non-Windows Ctrl+Q/Ctrl+R", () => {
  const devWin = { platform: "win32", isDevChrome: true };
  // AltGr+Q on European Windows keyboards emits Ctrl+Alt+Q.
  assert.equal(
    resolveMainWindowInputShortcut(
      keyInput({ key: "@", code: "KeyQ", control: true, alt: true }),
      devWin,
    ),
    null,
  );
  assert.equal(
    resolveMainWindowInputShortcut(
      keyInput({ key: "Q", code: "KeyQ", control: true, shift: true }),
      devWin,
    ),
    null,
  );
  assert.equal(
    resolveMainWindowInputShortcut(
      keyInput({ type: "keyUp", key: "q", code: "KeyQ", control: true }),
      devWin,
    ),
    null,
  );
  assert.equal(
    resolveMainWindowInputShortcut(
      keyInput({ key: "r", code: "KeyR", control: true, isAutoRepeat: true }),
      devWin,
    ),
    null,
  );

  for (const platform of ["darwin", "linux"]) {
    const ctx = { platform, isDevChrome: true };
    assert.equal(
      resolveMainWindowInputShortcut(keyInput({ key: "q", code: "KeyQ", control: true }), ctx),
      null,
    );
    assert.equal(
      resolveMainWindowInputShortcut(keyInput({ key: "r", code: "KeyR", control: true }), ctx),
      null,
    );
    assert.equal(resolveMainWindowInputShortcut(keyInput({ key: "F11", code: "F11" }), ctx), null);
    assert.equal(
      resolveMainWindowInputShortcut(keyInput({ key: "F12", code: "F12" }), ctx),
      "toggle-dev-tools",
    );
  }
});
