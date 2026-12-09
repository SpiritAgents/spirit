/** @vitest-environment jsdom */

import assert from "node:assert/strict";
import { afterEach, test } from "vitest";

let resizeObserverDisconnectCount = 0;

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {
    resizeObserverDisconnectCount += 1;
  }
};

if (typeof window.matchMedia !== "function") {
  window.matchMedia = (query) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  });
}

const { resetEditCommandTargetsForTests } = await import("../../src/lib/edit-command-targets.ts");
const { createWorkspaceTerminalSession } = await import("../../src/lib/workspace-xterm.ts");

afterEach(() => {
  resetEditCommandTargetsForTests();
  document.body.innerHTML = "";
  resizeObserverDisconnectCount = 0;
});

function createFakeBridge(ptyCreateImpl) {
  const bridge = {
    killed: [],
    unsubscribed: 0,
    subscriber: null,
    ptyCreate: ptyCreateImpl,
    ptyWrite() {},
    ptyResize() {},
    ptyKill(id) {
      bridge.killed.push(id);
      return Promise.resolve();
    },
    ptySubscribe(callbacks) {
      bridge.subscriber = callbacks;
      return () => {
        bridge.unsubscribed += 1;
        bridge.subscriber = null;
      };
    },
  };
  return bridge;
}

function flushAsync() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

test("surfaces error and tears down when ptyCreate returns { ok: false }", async () => {
  const errors = [];
  const bridge = createFakeBridge(() =>
    Promise.resolve({ ok: false, error: "cwd is not a valid directory" }),
  );
  const container = document.createElement("div");
  document.body.appendChild(container);

  const session = createWorkspaceTerminalSession({
    container,
    cwd: "/missing/workspace",
    bridge,
    onEmbedError: (message) => errors.push(message),
    shellExitedMessage: (code) => `Exited with code ${code}`,
  });

  await flushAsync();

  assert.deepEqual(errors, ["cwd is not a valid directory"]);
  assert.equal(bridge.unsubscribed, 1);
  assert.equal(bridge.subscriber, null);
  assert.equal(resizeObserverDisconnectCount, 1);

  // Subsequent dispose() from React cleanup is idempotent.
  session.dispose();
  assert.equal(bridge.unsubscribed, 1);
  assert.equal(resizeObserverDisconnectCount, 1);
});

test("surfaces error and tears down without unhandled rejection when ptyCreate rejects", async () => {
  const unhandled = [];
  const onUnhandled = (reason) => {
    unhandled.push(reason);
  };
  process.on("unhandledRejection", onUnhandled);

  try {
    const errors = [];
    const bridge = createFakeBridge(() => Promise.reject(new Error("ipc channel failed")));
    const container = document.createElement("div");
    document.body.appendChild(container);

    const session = createWorkspaceTerminalSession({
      container,
      cwd: "/missing/workspace",
      bridge,
      onEmbedError: (message) => errors.push(message),
      shellExitedMessage: (code) => `Exited with code ${code}`,
    });

    await flushAsync();

    assert.deepEqual(unhandled, []);
    assert.deepEqual(errors, ["ipc channel failed"]);
    assert.equal(bridge.unsubscribed, 1);
    assert.equal(bridge.subscriber, null);
    assert.equal(resizeObserverDisconnectCount, 1);

    session.dispose();
    assert.equal(bridge.unsubscribed, 1);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("ignores ptyCreate rejection after session is already disposed", async () => {
  const unhandled = [];
  const onUnhandled = (reason) => {
    unhandled.push(reason);
  };
  process.on("unhandledRejection", onUnhandled);

  try {
    const errors = [];
    let rejectCreate;
    const bridge = createFakeBridge(
      () =>
        new Promise((_resolve, reject) => {
          rejectCreate = reject;
        }),
    );
    const container = document.createElement("div");
    document.body.appendChild(container);

    const session = createWorkspaceTerminalSession({
      container,
      cwd: "/missing/workspace",
      bridge,
      onEmbedError: (message) => errors.push(message),
      shellExitedMessage: (code) => `Exited with code ${code}`,
    });

    session.dispose();
    rejectCreate(new Error("ipc rejected after dispose"));
    await flushAsync();

    assert.deepEqual(unhandled, []);
    assert.deepEqual(errors, []);
    assert.equal(bridge.unsubscribed, 1);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("kills orphaned pty when ptyCreate resolves after session is disposed", async () => {
  const errors = [];
  let resolveCreate;
  const bridge = createFakeBridge(
    () =>
      new Promise((resolve) => {
        resolveCreate = resolve;
      }),
  );
  const container = document.createElement("div");
  document.body.appendChild(container);

  const session = createWorkspaceTerminalSession({
    container,
    cwd: "/tmp",
    bridge,
    onEmbedError: (message) => errors.push(message),
    shellExitedMessage: (code) => `Exited with code ${code}`,
  });

  session.dispose();
  resolveCreate({ ok: true, id: "pty-orphan", shellDisplayName: "zsh" });
  await flushAsync();

  assert.deepEqual(errors, []);
  assert.deepEqual(bridge.killed, ["pty-orphan"]);
});
