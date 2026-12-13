import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, test, vi } from "vitest";

import { WorkspacePtyManager } from "../../dist-electron/electron/workspace-pty.js";

afterEach(() => {
  vi.useRealTimers();
});

function createFakeWebContents() {
  const sent = [];
  return {
    id: Math.floor(Math.random() * 1_000_000_000),
    sent,
    isDestroyed: () => false,
    send: (channel, payload) => {
      sent.push({ channel, payload });
    },
  };
}

function createFakePty(initialProcess = "zsh") {
  let dataListener = null;
  let exitListener = null;
  let processName = initialProcess;
  let processReadCount = 0;
  let pauseCount = 0;
  let resumeCount = 0;
  let killCount = 0;

  const pty = {
    get process() {
      processReadCount += 1;
      return processName;
    },
    onData(listener) {
      dataListener = listener;
      return { dispose: () => {} };
    },
    onExit(listener) {
      exitListener = listener;
      return { dispose: () => {} };
    },
    pause() {
      pauseCount += 1;
    },
    resume() {
      resumeCount += 1;
    },
    write() {},
    resize() {},
    kill() {
      killCount += 1;
    },
  };

  return {
    pty,
    emitData: (chunk) => dataListener?.(chunk),
    emitExit: (exitCode = 0, signal) => exitListener?.({ exitCode, signal }),
    setProcessName: (next) => {
      processName = next;
    },
    getProcessReadCount: () => processReadCount,
    getPauseCount: () => pauseCount,
    getResumeCount: () => resumeCount,
    getKillCount: () => killCount,
  };
}

async function withTempCwd(run) {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "spirit-pty-batch-"));
  try {
    await run(cwd);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

test("coalesces multiple rapid onData chunks into 1 IPC send after the batch interval", async () => {
  await withTempCwd(async (cwd) => {
    vi.useFakeTimers();
    const fake = createFakePty();
    const manager = new WorkspacePtyManager({
      loadPty: () => ({ spawn: () => fake.pty }),
    });
    const webContents = createFakeWebContents();
    const created = manager.createSession(webContents, { cwd, cols: 80, rows: 24 });
    assert.equal(created.ok, true);

    fake.emitData("chunk-1-");
    fake.emitData("chunk-2-");
    fake.emitData("chunk-3");

    const dataEventsBeforeFlush = webContents.sent.filter((e) => e.channel === "desktop:pty-data");
    assert.equal(dataEventsBeforeFlush.length, 0);

    vi.advanceTimersByTime(12);

    const dataEventsAfterFlush = webContents.sent.filter((e) => e.channel === "desktop:pty-data");
    assert.equal(dataEventsAfterFlush.length, 1);
    assert.equal(dataEventsAfterFlush[0].payload.data, "chunk-1-chunk-2-chunk-3");
  });
});

test("flushes >=64KB burst immediately without waiting for the 12ms coalescing window", async () => {
  await withTempCwd(async (cwd) => {
    vi.useFakeTimers();
    const fake = createFakePty();
    const manager = new WorkspacePtyManager({
      loadPty: () => ({ spawn: () => fake.pty }),
    });
    const webContents = createFakeWebContents();
    const created = manager.createSession(webContents, { cwd, cols: 80, rows: 24 });
    assert.equal(created.ok, true);

    const bigChunk = "a".repeat(64 * 1024);
    fake.emitData(bigChunk);

    vi.advanceTimersByTime(1);

    const dataEvents = webContents.sent.filter((e) => e.channel === "desktop:pty-data");
    assert.equal(dataEvents.length, 1);
    assert.equal(dataEvents[0].payload.data.length, 64 * 1024);
  });
});

test("applies backpressure pause at >=256KB high watermark and resumes once drained", async () => {
  await withTempCwd(async (cwd) => {
    vi.useFakeTimers();
    const fake = createFakePty();
    const manager = new WorkspacePtyManager({
      loadPty: () => ({ spawn: () => fake.pty }),
    });
    const webContents = createFakeWebContents();
    const created = manager.createSession(webContents, { cwd, cols: 80, rows: 24 });
    assert.equal(created.ok, true);

    const partA = "A".repeat(140 * 1024);
    const partB = "B".repeat(140 * 1024);
    fake.emitData(partA);
    assert.equal(fake.getPauseCount(), 0);

    fake.emitData(partB);
    assert.equal(fake.getPauseCount(), 1);
    assert.equal(fake.getResumeCount(), 0);

    // Drain scheduled 0ms ticks until all 280KB is flushed in <=64KB IPC frames.
    vi.advanceTimersByTime(10);

    const dataEvents = webContents.sent.filter((e) => e.channel === "desktop:pty-data");
    assert.ok(dataEvents.length >= 4, `expected chunked drain, got ${dataEvents.length} sends`);
    for (const event of dataEvents) {
      assert.ok(event.payload.data.length <= 64 * 1024);
    }
    const combined = dataEvents.map((e) => e.payload.data).join("");
    assert.equal(combined, partA + partB);
    assert.equal(fake.getResumeCount(), 1);
  });
});

test("flushes buffered data synchronously before emitting desktop:pty-exit", async () => {
  await withTempCwd(async (cwd) => {
    vi.useFakeTimers();
    const fake = createFakePty();
    const manager = new WorkspacePtyManager({
      loadPty: () => ({ spawn: () => fake.pty }),
    });
    const webContents = createFakeWebContents();
    const created = manager.createSession(webContents, { cwd, cols: 80, rows: 24 });
    assert.equal(created.ok, true);

    fake.emitData("final-stdout");
    fake.emitExit(0);

    assert.equal(webContents.sent.length, 2);
    assert.equal(webContents.sent[0].channel, "desktop:pty-data");
    assert.equal(webContents.sent[0].payload.data, "final-stdout");
    assert.equal(webContents.sent[1].channel, "desktop:pty-exit");
    assert.equal(webContents.sent[1].payload.exitCode, 0);
  });
});

test("does not poll pty.process while idle and throttles process-title checks during activity", async () => {
  await withTempCwd(async (cwd) => {
    vi.useFakeTimers();
    const fake = createFakePty("zsh");
    const manager = new WorkspacePtyManager({
      loadPty: () => ({ spawn: () => fake.pty }),
    });
    const webContents = createFakeWebContents();
    const created = manager.createSession(webContents, { cwd, cols: 80, rows: 24 });
    assert.equal(created.ok, true);

    // Only a single initial read at creation time.
    assert.equal(fake.getProcessReadCount(), 1);

    // Staying idle for 10 seconds must trigger zero background pty.process reads.
    vi.advanceTimersByTime(10_000);
    assert.equal(fake.getProcessReadCount(), 1);

    // Activity triggers a debounced check and emits the updated process title.
    fake.setProcessName("/usr/bin/node");
    manager.write(webContents, created.id, "node\r");
    vi.advanceTimersByTime(300);

    assert.equal(fake.getProcessReadCount(), 2);
    const titleEvents = webContents.sent.filter((e) => e.channel === "desktop:pty-process-title");
    assert.equal(titleEvents.length, 1);
    assert.equal(titleEvents[0].payload.title, "node");
  });
});

test("does not retain a dead session if onExit fires synchronously during listener attach", async () => {
  await withTempCwd(async (cwd) => {
    const fake = createFakePty("sh");
    const syncExitPty = {
      ...fake.pty,
      onExit(listener) {
        listener({ exitCode: 1, signal: undefined });
        return { dispose: () => {} };
      },
    };
    const manager = new WorkspacePtyManager({
      loadPty: () => ({ spawn: () => syncExitPty }),
    });
    const webContents = createFakeWebContents();
    const created = manager.createSession(webContents, { cwd, cols: 80, rows: 24 });
    assert.equal(created.ok, true);
    assert.equal(manager.assertOwner(webContents, created.id), null);
    const exitEvents = webContents.sent.filter((e) => e.channel === "desktop:pty-exit");
    assert.equal(exitEvents.length, 1);
    assert.equal(exitEvents[0].payload.exitCode, 1);
  });
});
