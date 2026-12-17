import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";

import { WorkspacePtyManager } from "../../dist-electron/electron/workspace-pty.js";

afterEach(() => {
  vi.useRealTimers();
});

function openPty({ readProcess = () => "sh", onExit } = {}) {
  vi.useFakeTimers();
  const sent = [];
  const webContents = {
    id: 1,
    isDestroyed: () => false,
    send: (channel, payload) => sent.push({ channel, payload }),
  };
  const pty = {
    get process() {
      return readProcess();
    },
    onData(listener) {
      this.emitData = listener;
    },
    onExit:
      onExit ??
      function (listener) {
        this.emitExit = listener;
      },
    pause: vi.fn(),
    resume: vi.fn(),
    write() {},
  };
  const manager = new WorkspacePtyManager({ loadPty: () => ({ spawn: () => pty }) });
  const created = manager.createSession(webContents, {
    cwd: import.meta.dirname,
    cols: 80,
    rows: 24,
  });
  assert.equal(created.ok, true);
  const chunks = () =>
    sent.filter((event) => event.channel === "desktop:pty-data").map((event) => event.payload.data);
  return { manager, webContents, id: created.id, sent, pty, chunks };
}

test("small writes coalesce and a 64 KiB burst flushes without waiting for the next interval", () => {
  const { pty, chunks } = openPty();
  pty.emitData("chunk-1-");
  pty.emitData("chunk-2");
  assert.deepEqual(chunks(), []);
  vi.advanceTimersByTime(12);
  assert.deepEqual(chunks(), ["chunk-1-chunk-2"]);

  const burst = "a".repeat(64 * 1024);
  pty.emitData(burst);
  vi.advanceTimersByTime(1);
  assert.deepEqual(chunks(), ["chunk-1-chunk-2", burst]);
});

test("backpressure pauses the producer until bounded IPC frames drain without splitting a surrogate pair", () => {
  const { pty, chunks } = openPty();
  const first = "A".repeat(64 * 1024 - 1) + "🌱";
  const second = "B".repeat(200 * 1024);
  pty.emitData(first);
  assert.equal(pty.pause.mock.calls.length, 0);
  pty.emitData(second);
  assert.equal(pty.pause.mock.calls.length, 1);
  assert.equal(pty.resume.mock.calls.length, 0);
  vi.advanceTimersByTime(10);
  for (const chunk of chunks()) {
    assert.ok(chunk.length <= 64 * 1024);
    assert.ok(chunk.isWellFormed());
  }
  assert.equal(chunks().join(""), first + second);
  assert.equal(pty.resume.mock.calls.length, 1);
});

test("buffered output arrives before the exit event", () => {
  const { pty, sent } = openPty();
  pty.emitData("final-stdout");
  pty.emitExit({ exitCode: 0 });
  assert.deepEqual(
    sent.map(({ channel }) => channel),
    ["desktop:pty-data", "desktop:pty-exit"],
  );
  assert.equal(sent[0].payload.data, "final-stdout");
  assert.equal(sent[1].payload.exitCode, 0);
});

test("process title checks wait for activity and coalesce writes", () => {
  const readProcess = vi.fn().mockReturnValueOnce("sh").mockReturnValue("/usr/bin/node");
  const { manager, webContents, id, sent } = openPty({ readProcess });
  vi.advanceTimersByTime(10_000);
  assert.equal(readProcess.mock.calls.length, 1);
  manager.write(webContents, id, "node");
  manager.write(webContents, id, "\r");
  vi.advanceTimersByTime(300);
  assert.equal(readProcess.mock.calls.length, 2);
  assert.deepEqual(sent, [
    { channel: "desktop:pty-process-title", payload: { id, title: "node" } },
  ]);
});

test("a synchronous exit during listener attachment leaves no dead session", () => {
  const { manager, webContents, id, sent } = openPty({
    onExit(listener) {
      listener({ exitCode: 1 });
    },
  });
  assert.equal(manager.assertOwner(webContents, id), null);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].channel, "desktop:pty-exit");
  assert.equal(sent[0].payload.exitCode, 1);
});
