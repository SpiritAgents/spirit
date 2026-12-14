/** @vitest-environment jsdom */

import assert from "node:assert/strict";
import { test } from "vitest";

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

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

const { createWorkspaceTaskTerminalSession } =
  await import("../../src/lib/workspace-task-terminal.ts");
const { createWorkspaceTerminalSession } = await import("../../src/lib/workspace-xterm.ts");
const { queryFocusedEditCommandState, resetEditCommandTargetsForTests } =
  await import("../../src/lib/edit-command-targets.ts");

function createFakeBridge() {
  const bridge = {
    created: [],
    killed: [],
    written: [],
    subscriber: null,
    nextId: 0,
    failNextCreate: null,
    rejectNextCreate: null,
    deferNextCreate: null,
    ptyCreate(request) {
      bridge.created.push(request);
      if (bridge.deferNextCreate !== null) {
        const pending = bridge.deferNextCreate;
        bridge.deferNextCreate = null;
        return pending;
      }
      if (bridge.rejectNextCreate !== null) {
        const err = bridge.rejectNextCreate;
        bridge.rejectNextCreate = null;
        return Promise.reject(err);
      }
      if (bridge.failNextCreate !== null) {
        const error = bridge.failNextCreate;
        bridge.failNextCreate = null;
        return Promise.resolve({ ok: false, error });
      }
      bridge.nextId += 1;
      return Promise.resolve({
        ok: true,
        id: `pty-${bridge.nextId}`,
        shellDisplayName: "fake-shell",
      });
    },
    ptyWrite(id, data) {
      bridge.written.push({ id, data });
    },
    ptyResize() {},
    ptyKill(id) {
      bridge.killed.push(id);
      return Promise.resolve();
    },
    ptySubscribe(callbacks) {
      bridge.subscriber = callbacks;
      return () => {
        bridge.subscriber = null;
      };
    },
    emitData(id, data) {
      bridge.subscriber?.onData({ id, data });
    },
    emitExit(id, exitCode) {
      bridge.subscriber?.onExit({ id, exitCode });
    },
  };
  return bridge;
}

function createSession(bridge) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const session = createWorkspaceTaskTerminalSession({
    container,
    bridge,
    exitedMessage: (exitCode) => `Exited with code ${exitCode}`,
  });
  const writes = [];
  const originalWrite = session.terminal.write.bind(session.terminal);
  session.terminal.write = (data, callback) => {
    writes.push(data);
    return originalWrite(data, callback);
  };
  return { session, writes, container };
}

function exitLineWrites(writes) {
  return writes.filter((data) => typeof data === "string" && data.includes("Exited with code"));
}

const INVOCATION = { file: "/bin/echo", args: ["hello"] };

test("start spawns via the extended pty create and resolves with the exit code", async () => {
  const bridge = createFakeBridge();
  const { session, writes } = createSession(bridge);

  const exitPromise = session.start(INVOCATION, {
    cwd: "/tmp",
    env: { TASK_ENV_MARK: "1" },
    echoLine: "$ echo hello",
  });
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(bridge.created.length, 1);
  const request = bridge.created[0];
  assert.equal(request.file, "/bin/echo");
  assert.deepEqual(request.args, ["hello"]);
  assert.equal(request.cwd, "/tmp");
  assert.deepEqual(request.env, { TASK_ENV_MARK: "1" });
  assert.ok(writes.some((data) => typeof data === "string" && data.includes("$ echo hello")));
  assert.equal(session.isRunning(), true);

  bridge.emitExit("pty-1", 5);
  assert.equal(await exitPromise, 5);
  assert.equal(session.isRunning(), false);
  session.dispose();
});

test("start forwards process output and keyboard input for the active pty", async () => {
  const bridge = createFakeBridge();
  const { session, writes } = createSession(bridge);
  const exitPromise = session.start(INVOCATION, { cwd: "/tmp" });
  await new Promise((resolve) => setTimeout(resolve, 0));

  bridge.emitData("pty-1", "process-output");
  assert.ok(writes.includes("process-output"));

  bridge.emitExit("pty-1", 0);
  assert.equal(await exitPromise, 0);
  session.dispose();
});

test("respawn reuses the same xterm instance across two spawns", async () => {
  const bridge = createFakeBridge();
  const { session } = createSession(bridge);
  const terminalBefore = session.terminal;

  const first = session.start(INVOCATION, { cwd: "/tmp" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  bridge.emitExit("pty-1", 0);
  assert.equal(await first, 0);

  const second = session.respawn({ file: "/bin/true", args: [] }, { cwd: "/tmp" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(session.terminal, terminalBefore);
  assert.equal(bridge.created.length, 2);
  assert.equal(bridge.created[1].file, "/bin/true");
  assert.equal(session.isRunning(), true);

  bridge.emitExit("pty-2", 0);
  assert.equal(await second, 0);
  session.dispose();
});

test("start while a process is running rejects", async () => {
  const bridge = createFakeBridge();
  const { session } = createSession(bridge);
  const exitPromise = session.start(INVOCATION, { cwd: "/tmp" });
  await new Promise((resolve) => setTimeout(resolve, 0));

  await assert.rejects(session.start(INVOCATION, { cwd: "/tmp" }), /already has a running/);
  await assert.rejects(session.respawn(INVOCATION, { cwd: "/tmp" }), /already has a running/);

  bridge.emitExit("pty-1", 0);
  await exitPromise;
  session.dispose();
});

test("start rejects when the pty cannot be created", async () => {
  const bridge = createFakeBridge();
  bridge.failNextCreate = "spawn failed";
  const { session } = createSession(bridge);
  await assert.rejects(session.start(INVOCATION, { cwd: "/tmp" }), /spawn failed/);
  assert.equal(session.isRunning(), false);
  session.dispose();
});

test("start cleans up cleanly when ptyCreate rejects and allows a subsequent start", async () => {
  const bridge = createFakeBridge();
  bridge.rejectNextCreate = new Error("ipc invoke failed");
  const { session } = createSession(bridge);

  await assert.rejects(session.start(INVOCATION, { cwd: "/missing" }), /ipc invoke failed/);
  assert.equal(session.isRunning(), false);

  const exitPromise = session.start(INVOCATION, { cwd: "/tmp" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(session.isRunning(), true);
  bridge.emitExit("pty-1", 0);
  assert.equal(await exitPromise, 0);
  session.dispose();
});

test("start rejects a concurrent call while ptyCreate is still pending", async () => {
  const bridge = createFakeBridge();
  let resolveCreate;
  bridge.deferNextCreate = new Promise((resolve) => {
    resolveCreate = resolve;
  });
  const { session } = createSession(bridge);

  const first = session.start(INVOCATION, { cwd: "/tmp" });
  await assert.rejects(session.start(INVOCATION, { cwd: "/tmp" }), /already has a running/);

  resolveCreate({ ok: true, id: "pty-deferred", shellDisplayName: "fake-shell" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  bridge.emitExit("pty-deferred", 0);
  assert.equal(await first, 0);
  session.dispose();
});

test("dispose while ptyCreate is pending kills the orphaned pty and rejects start", async () => {
  const bridge = createFakeBridge();
  let resolveCreate;
  bridge.deferNextCreate = new Promise((resolve) => {
    resolveCreate = resolve;
  });
  const { session } = createSession(bridge);

  const pending = session.start(INVOCATION, { cwd: "/tmp" });
  assert.equal(session.isRunning(), true);
  session.dispose();
  resolveCreate({ ok: true, id: "pty-orphan", shellDisplayName: "fake-shell" });

  await assert.rejects(pending, /disposed/);
  assert.equal(session.isRunning(), false);
  assert.deepEqual(bridge.killed, ["pty-orphan"]);
});

test("kill while ptyCreate is pending kills the resolved pty and settles start on exit", async () => {
  const bridge = createFakeBridge();
  let resolveCreate;
  bridge.deferNextCreate = new Promise((resolve) => {
    resolveCreate = resolve;
  });
  const { session, writes } = createSession(bridge);

  const pending = session.start(INVOCATION, { cwd: "/tmp", echoLine: "$ echo hello" });
  assert.equal(session.isRunning(), true);

  session.kill();
  assert.deepEqual(bridge.killed, []);

  resolveCreate({ ok: true, id: "pty-killed-early", shellDisplayName: "fake-shell" });
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.deepEqual(bridge.killed, ["pty-killed-early"]);
  assert.equal(
    writes.some((data) => typeof data === "string" && data.includes("$ echo hello")),
    false,
  );
  bridge.emitExit("pty-killed-early", 143);
  assert.equal(await pending, 143);
  assert.equal(session.isRunning(), false);
  session.dispose();
});

test("dispose kills the live pty and later starts reject", async () => {
  const bridge = createFakeBridge();
  const { session } = createSession(bridge);
  const exitPromise = session.start(INVOCATION, { cwd: "/tmp" });
  await new Promise((resolve) => setTimeout(resolve, 0));

  session.dispose();
  assert.deepEqual(bridge.killed, ["pty-1"]);
  await assert.rejects(session.start(INVOCATION, { cwd: "/tmp" }), /disposed/);
  bridge.emitExit("pty-1", 0);
  assert.equal(await exitPromise, 0);
});

test("kill terminates the pty but keeps the xterm and settles start via the exit event", async () => {
  const bridge = createFakeBridge();
  const { session } = createSession(bridge);
  const exitPromise = session.start(INVOCATION, { cwd: "/tmp" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(session.isRunning(), true);

  session.kill();
  assert.deepEqual(bridge.killed, ["pty-1"]);
  // Still "running" until the real exit event arrives and settles the pending promise.
  assert.equal(session.isRunning(), true);

  bridge.emitExit("pty-1", 143);
  assert.equal(await exitPromise, 143);
  assert.equal(session.isRunning(), false);

  // The xterm is reusable after a kill.
  const second = session.start(INVOCATION, { cwd: "/tmp" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(bridge.created.length, 2);
  bridge.emitExit("pty-2", 0);
  assert.equal(await second, 0);
  session.dispose();
});

test("kill prints the exit line exactly once via the real exit event", async () => {
  const bridge = createFakeBridge();
  const { session, writes } = createSession(bridge);
  const exitPromise = session.start(INVOCATION, { cwd: "/tmp" });
  await new Promise((resolve) => setTimeout(resolve, 0));

  session.kill();
  bridge.emitExit("pty-1", 143);
  assert.equal(await exitPromise, 143);
  assert.deepEqual(exitLineWrites(writes), ["\r\n\x1b[90m[Exited with code 143]\x1b[0m\r\n"]);
  session.dispose();
});

test("dispose settles the pending start without printing anything", async () => {
  const bridge = createFakeBridge();
  const { session, writes } = createSession(bridge);
  const exitPromise = session.start(INVOCATION, { cwd: "/tmp" });
  await new Promise((resolve) => setTimeout(resolve, 0));

  session.dispose();
  assert.equal(await exitPromise, 0);
  assert.deepEqual(exitLineWrites(writes), []);
});

test("two sequential runs print the exit line exactly once each", async () => {
  const bridge = createFakeBridge();
  const { session, writes } = createSession(bridge);

  const first = session.start(INVOCATION, { cwd: "/tmp" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  bridge.emitExit("pty-1", 0);
  assert.equal(await first, 0);

  const second = session.respawn(INVOCATION, { cwd: "/tmp" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  bridge.emitExit("pty-2", 2);
  assert.equal(await second, 2);

  assert.deepEqual(exitLineWrites(writes), [
    "\r\n\x1b[90m[Exited with code 0]\x1b[0m\r\n",
    "\r\n\x1b[90m[Exited with code 2]\x1b[0m\r\n",
  ]);
  session.dispose();
});

test("replays output and exit emitted before ptyCreate resolves without hanging", async () => {
  const bridge = createFakeBridge();
  let resolveCreate;
  bridge.deferNextCreate = new Promise((resolve) => {
    resolveCreate = resolve;
  });
  const { session, writes } = createSession(bridge);

  const exitPromise = session.start(INVOCATION, {
    cwd: "/tmp",
    echoLine: "$ echo fast",
  });
  // Unrelated PTY output from another terminal must not leak into this session.
  bridge.emitData("pty-other", "unrelated-output");
  bridge.emitExit("pty-other", 99);
  // Fast task emits output and exits before the invoke response arrives.
  bridge.emitData("pty-fast", "fast-output");
  bridge.emitExit("pty-fast", 7);

  resolveCreate({ ok: true, id: "pty-fast", shellDisplayName: "fake-shell" });
  assert.equal(await exitPromise, 7);
  assert.equal(session.isRunning(), false);
  assert.equal(writes.includes("unrelated-output"), false);
  const echoIndex = writes.findIndex(
    (data) => typeof data === "string" && data.includes("$ echo fast"),
  );
  const outputIndex = writes.indexOf("fast-output");
  const exitIndex = writes.findIndex(
    (data) => typeof data === "string" && data.includes("Exited with code 7"),
  );
  assert.ok(echoIndex >= 0 && outputIndex > echoIndex && exitIndex > outputIndex);

  // Subsequent runs remain usable after a fast exit.
  const nextRun = session.start(INVOCATION, { cwd: "/tmp" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  bridge.emitExit("pty-1", 0);
  assert.equal(await nextRun, 0);
  session.dispose();
});

test("kill while ptyCreate is pending settles immediately if process already exited", async () => {
  const bridge = createFakeBridge();
  let resolveCreate;
  bridge.deferNextCreate = new Promise((resolve) => {
    resolveCreate = resolve;
  });
  const { session } = createSession(bridge);

  const pending = session.start(INVOCATION, { cwd: "/tmp", echoLine: "$ echo race" });
  session.kill();
  bridge.emitExit("pty-already-done", 3);

  resolveCreate({ ok: true, id: "pty-already-done", shellDisplayName: "fake-shell" });
  assert.equal(await pending, 3);
  assert.equal(session.isRunning(), false);
  assert.deepEqual(bridge.killed, []);
  session.dispose();
});

test("task terminal registers a terminal edit command target for copy, paste, and selectAll", async () => {
  resetEditCommandTargetsForTests();
  const bridge = createFakeBridge();
  const { session, container } = createSession(bridge);
  container.classList.add("workspace-terminal-xterm");
  const focusable = document.createElement("textarea");
  container.appendChild(focusable);

  const idleState = queryFocusedEditCommandState({
    activeElement: focusable,
    clipboardHasText: true,
  });
  assert.equal(idleState.canSelectAll, true);
  assert.equal(idleState.canPaste, false);

  const exitPromise = session.start(INVOCATION, { cwd: "/tmp" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const runningState = queryFocusedEditCommandState({
    activeElement: focusable,
    clipboardHasText: true,
  });
  assert.equal(runningState.canSelectAll, true);
  assert.equal(runningState.canPaste, true);

  bridge.emitExit("pty-1", 0);
  await exitPromise;
  const exitedState = queryFocusedEditCommandState({
    activeElement: focusable,
    clipboardHasText: true,
  });
  assert.equal(exitedState.canSelectAll, true);
  assert.equal(exitedState.canPaste, false);

  session.dispose();
  container.remove();
});

test("interactive workspace terminal replays early output and title emitted before ptyCreate resolves", async () => {
  const bridge = createFakeBridge();
  let resolveCreate;
  bridge.deferNextCreate = new Promise((resolve) => {
    resolveCreate = resolve;
  });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const titles = [];
  const session = createWorkspaceTerminalSession({
    container,
    cwd: "/tmp",
    bridge,
    onTitleChange: (title) => titles.push(title),
    onEmbedError: () => {},
    shellExitedMessage: (exitCode) => `Exited with code ${exitCode}`,
  });
  const writes = [];
  const originalWrite = session.terminal.write.bind(session.terminal);
  session.terminal.write = (data, callback) => {
    writes.push(data);
    return originalWrite(data, callback);
  };

  bridge.emitData("pty-early", "prompt$ ");
  bridge.subscriber?.onProcessTitle?.({ id: "pty-early", title: "zsh" });
  resolveCreate({ ok: true, id: "pty-early", shellDisplayName: "zsh" });
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.ok(writes.includes("prompt$ "));
  assert.ok(titles.includes("zsh"));
  session.dispose();
  container.remove();
});
