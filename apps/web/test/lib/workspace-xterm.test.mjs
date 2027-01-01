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

function mountTerminal(bridge) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const titles = [];
  const errors = [];
  const session = createWorkspaceTerminalSession({
    container,
    cwd: "/workspace",
    bridge,
    onTitleChange: (title) => titles.push(title),
    onEmbedError: (message) => errors.push(message),
    shellExitedMessage: (code) => `Exited with code ${code}`,
  });
  const output = async () => {
    const { terminal } = session;
    await new Promise((resolve) => terminal.write("", resolve));
    const buffer = terminal.buffer.active;
    return Array.from({ length: buffer.length }, (_, i) =>
      buffer.getLine(i).translateToString(true),
    ).filter(Boolean);
  };
  return { ...session, titles, errors, output };
}

test("shares a bridge while routing early output, titles and exits to concurrent terminal tabs", async () => {
  const pending = [];
  const bridge = createFakeBridge(() => new Promise((resolve) => pending.push(resolve)));
  const first = mountTerminal(bridge);
  const second = mountTerminal(bridge);
  try {
    const events = bridge.subscriber;
    events.onData({ id: "one", data: "early" });
    events.onProcessTitle({ id: "one", title: "job" });
    events.onData({ id: "two", data: "other" });
    pending[1]({ ok: true, id: "two", shellDisplayName: "second" });
    await flushAsync();
    events.onData({ id: "two", data: " live" });
    events.onData({ id: "one", data: " output" });
    events.onExit({ id: "one", exitCode: 13 });
    events.onData({ id: "one", data: "late" });
    pending[0]({ ok: true, id: "one", shellDisplayName: "first" });
    await flushAsync();
    assert.deepEqual(await first.output(), ["early output", "[Exited with code 13]"]);
    first.dispose();
    assert.equal(bridge.unsubscribed, 0);
    events.onProcessTitle({ id: "one", title: "stale" });
    events.onProcessTitle({ id: "two", title: "running" });
    events.onExit({ id: "two", exitCode: 0 });
    assert.deepEqual(first.titles, ["first", "job"]);
    assert.deepEqual(second.titles, ["second", "running"]);
    assert.deepEqual(await second.output(), ["other live", "[Exited with code 0]"]);
  } finally {
    first.dispose();
    second.dispose();
  }
  assert.equal(bridge.unsubscribed, 1);
});

test("a failed or cancelled creation does not detach other terminals or cross bridge instances", async () => {
  const pending = [];
  const bridge = createFakeBridge(
    () => new Promise((resolve, reject) => pending.push({ resolve, reject })),
  );
  const otherBridge = createFakeBridge(async () => ({
    ok: true,
    id: "one",
    shellDisplayName: "shell",
  }));
  const active = mountTerminal(bridge);
  const other = mountTerminal(otherBridge);
  const failed = mountTerminal(bridge);
  const cancelled = mountTerminal(bridge);
  try {
    pending[0].resolve({ ok: true, id: "one", shellDisplayName: "shell" });
    pending[1].reject(new Error("disconnected"));
    cancelled.dispose();
    pending[2].resolve({ ok: true, id: "orphan", shellDisplayName: "shell" });
    await flushAsync();
    assert.deepEqual(failed.errors, ["disconnected"]);
    assert.deepEqual(bridge.killed, ["orphan"]);
    bridge.subscriber.onData({ id: "orphan", data: "stale" });
    bridge.subscriber.onData({ id: "one", data: "first" });
    otherBridge.subscriber.onData({ id: "one", data: "second" });
    assert.deepEqual(await active.output(), ["first"]);
    assert.deepEqual(await other.output(), ["second"]);
  } finally {
    active.dispose();
    other.dispose();
    failed.dispose();
    cancelled.dispose();
  }
  assert.equal(bridge.unsubscribed, 1);
  assert.equal(otherBridge.unsubscribed, 1);
});
