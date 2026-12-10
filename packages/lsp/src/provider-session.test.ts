import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";

import { LspConnection, type LspConnectionExitInfo } from "./connection.js";
import { LspTimeoutError } from "./errors.js";
import { fileUriForResolvedPath } from "./paths.js";
import { LspProviderSession } from "./provider-session.js";

/**
 * Minimal real JSON-RPC stdio LSP test double run via `process.execPath -e`.
 * Modes:
 * - "record": handles initialize/shutdown, logs notifications as NDJSON to argv[2],
 *   publishes one synthetic diagnostic on didOpen/didChange.
 * - "hang-initialize": never responds to initialize.
 * - "crash-during-initialize": exits immediately with code 2.
 * - "crash-on-request": completes initialize, then exits with code 1 upon receiving
 *   `custom/crash` request (without responding) or `textDocument/didChange` containing "CRASH".
 */
const MOCK_LSP_SERVER_SCRIPT = `
const fs = require("node:fs");
const mode = process.argv[1];
const logFile = process.argv[2];

if (mode === "crash-during-initialize") {
  process.exit(2);
}

let buffer = Buffer.alloc(0);

function send(message) {
  const payload = Buffer.from(JSON.stringify(message), "utf8");
  const header = Buffer.from("Content-Length: " + payload.length + "\\r\\n\\r\\n", "utf8");
  process.stdout.write(Buffer.concat([header, payload]));
}

function logEvent(event) {
  if (logFile) {
    fs.appendFileSync(logFile, JSON.stringify(event) + "\\n");
  }
}

function handleMessage(message) {
  if (message.method === "initialize") {
    if (mode === "hang-initialize") {
      return;
    }
    if (mode === "slow-initialize") {
      setTimeout(() => {
        send({ jsonrpc: "2.0", id: message.id, result: { capabilities: {} } });
      }, 150);
      return;
    }
    send({ jsonrpc: "2.0", id: message.id, result: { capabilities: {} } });
    return;
  }

  if (message.method === "shutdown") {
    send({ jsonrpc: "2.0", id: message.id, result: null });
    return;
  }

  if (message.method === "exit") {
    process.exit(0);
  }

  if (mode === "crash-on-request") {
    if (message.method === "custom/crash") {
      process.exit(1);
    }
    if (
      message.method === "textDocument/didChange" &&
      Array.isArray(message.params?.contentChanges) &&
      String(message.params.contentChanges[0]?.text ?? "").includes("CRASH")
    ) {
      process.exit(1);
    }
  }

  logEvent({ method: message.method, params: message.params });

  if (message.method === "textDocument/didOpen" || message.method === "textDocument/didChange") {
    const uri = message.params?.textDocument?.uri;
    const version = message.params?.textDocument?.version ?? 0;
    if (typeof uri === "string") {
      send({
        jsonrpc: "2.0",
        method: "textDocument/publishDiagnostics",
        params: {
          uri,
          diagnostics: [
            {
              severity: 2,
              message: "v" + version,
              range: {
                start: { line: 0, character: 0 },
                end: { line: 0, character: 1 },
              },
            },
          ],
        },
      });
    }
  }
}

process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (true) {
    const headerEnd = buffer.indexOf("\\r\\n\\r\\n");
    if (headerEnd < 0) {
      break;
    }
    const headerText = buffer.subarray(0, headerEnd).toString("utf8");
    const match = /Content-Length:\\s*(\\d+)/i.exec(headerText);
    if (!match) {
      break;
    }
    const contentLength = Number(match[1]);
    const bodyStart = headerEnd + 4;
    if (buffer.length < bodyStart + contentLength) {
      break;
    }
    const bodyText = buffer.subarray(bodyStart, bodyStart + contentLength).toString("utf8");
    buffer = buffer.subarray(bodyStart + contentLength);
    handleMessage(JSON.parse(bodyText));
  }
});
`;

async function readLoggedEvents(
  logPath: string,
): Promise<Array<{ method: string; params?: Record<string, unknown> }>> {
  try {
    const raw = await readFile(logPath, "utf8");
    return raw
      .split(/\r?\n/u)
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as { method: string; params?: Record<string, unknown> });
  } catch {
    return [];
  }
}

async function waitForEventCount(
  logPath: string,
  predicate: (events: Array<{ method: string; params?: Record<string, unknown> }>) => boolean,
  timeoutMs = 2_000,
): Promise<Array<{ method: string; params?: Record<string, unknown> }>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const events = await readLoggedEvents(logPath);
    if (predicate(events)) {
      return events;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return readLoggedEvents(logPath);
}

test("LspProviderSession evicts LRU open documents with didClose and suppresses duplicate didChange notifications", async () => {
  const workspaceRoot = await mkdtemp(path.join(tmpdir(), "spirit-lsp-lru-"));
  const logPath = path.join(workspaceRoot, "events.ndjson");
  const fileA = path.join(workspaceRoot, "a.py");
  const fileB = path.join(workspaceRoot, "b.py");
  const fileC = path.join(workspaceRoot, "c.py");
  const fileD = path.join(workspaceRoot, "d.py");

  const session = new LspProviderSession(
    {
      providerId: "pyright",
      workspaceRoot,
      maxOpenDocuments: 3,
      supportsPath: (resolvedPath) => resolvedPath.endsWith(".py"),
    },
    {
      diagnosticsWaitMs: 2_000,
      writeAppendDiagnosticsWaitMs: 2_000,
      syncDebounceMs: 20,
      initializeTimeoutMs: 5_000,
    },
  );

  try {
    await writeFile(fileA, "const a = 1;\n");
    await writeFile(fileB, "const b = 1;\n");
    await writeFile(fileC, "const c = 1;\n");
    await writeFile(fileD, "const d = 1;\n");

    await session.probe(async () => ({
      command: process.execPath,
      args: ["-e", MOCK_LSP_SERVER_SCRIPT, "record", logPath],
    }));

    // Open A, B, C via getDiagnosticsForPath (waits for published diagnostics).
    const diagA1 = await session.getDiagnosticsForPath(fileA);
    assert.equal(diagA1[0]?.message, "v1");
    await session.getDiagnosticsForPath(fileB);
    await session.getDiagnosticsForPath(fileC);

    // Calling getDiagnosticsForPath on unchanged A must NOT send a duplicate didChange,
    // must still return cached diagnostics, and must promote A in LRU order (making B oldest).
    const diagA2 = await session.getDiagnosticsForPath(fileA);
    assert.equal(diagA2[0]?.message, "v1");

    // Also syncFileChange with identical content must not emit didChange.
    await session.syncFileChange({
      kind: "edit_file",
      path: "a.py",
      resolvedPath: fileA,
      before: { exists: true, content: "const a = 1;\n" },
      after: { exists: true, content: "const a = 1;\n" },
    });
    await new Promise((resolve) => setTimeout(resolve, 60));

    let events = await readLoggedEvents(logPath);
    const didChangesBeforeEdit = events.filter(
      (event) => event.method === "textDocument/didChange",
    );
    assert.equal(didChangesBeforeEdit.length, 0);

    // Opening D exceeds maxOpenDocuments (3), evicting B (the LRU document) via didClose.
    await session.getDiagnosticsForPath(fileD);
    events = await waitForEventCount(logPath, (items) =>
      items.some((event) => event.method === "textDocument/didClose"),
    );

    const closedUris = events
      .filter((event) => event.method === "textDocument/didClose")
      .map((event) => (event.params?.textDocument as { uri?: string } | undefined)?.uri);
    assert.deepEqual(closedUris, [fileUriForResolvedPath(fileB)]);

    // Modifying A sends a single didChange with version 2.
    await writeFile(fileA, "const a = 2;\n");
    const diagAEdited = await session.getDiagnosticsForPath(fileA);
    assert.equal(diagAEdited[0]?.message, "v2");

    events = await waitForEventCount(
      logPath,
      (items) => items.filter((event) => event.method === "textDocument/didChange").length === 1,
    );
    const didChangesAfterEdit = events.filter((event) => event.method === "textDocument/didChange");
    assert.equal(didChangesAfterEdit.length, 1);
  } finally {
    await session.dispose();
    await rm(workspaceRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("LspConnection rejects with LspTimeoutError when initialize hangs and cleans up child process", async () => {
  const workspaceRoot = await mkdtemp(path.join(tmpdir(), "spirit-lsp-init-timeout-"));
  const connection = new LspConnection();
  try {
    const startedAt = Date.now();
    await assert.rejects(
      () =>
        connection.start({
          command: process.execPath,
          args: ["-e", MOCK_LSP_SERVER_SCRIPT, "hang-initialize"],
          cwd: workspaceRoot,
          workspaceRoot,
          initializeTimeoutMs: 150,
          onDiagnostics: () => {},
        }),
      (error: unknown) => error instanceof LspTimeoutError,
    );
    const elapsedMs = Date.now() - startedAt;
    assert.ok(elapsedMs < 2_000, `Expected initialize timeout quickly, got ${elapsedMs}ms`);
    assert.equal(connection.connection, undefined);
  } finally {
    await connection.shutdown();
    await rm(workspaceRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("LspConnection rejects immediately when language server exits during initialize", async () => {
  const workspaceRoot = await mkdtemp(path.join(tmpdir(), "spirit-lsp-init-crash-"));
  const connection = new LspConnection();
  try {
    const startedAt = Date.now();
    await assert.rejects(
      () =>
        connection.start({
          command: process.execPath,
          args: ["-e", MOCK_LSP_SERVER_SCRIPT, "crash-during-initialize"],
          cwd: workspaceRoot,
          workspaceRoot,
          initializeTimeoutMs: 5_000,
          onDiagnostics: () => {},
        }),
      /exited unexpectedly during initialize/u,
    );
    const elapsedMs = Date.now() - startedAt;
    assert.ok(elapsedMs < 2_000, `Expected immediate exit failure, got ${elapsedMs}ms`);
    assert.equal(connection.connection, undefined);
  } finally {
    await connection.shutdown();
    await rm(workspaceRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("LspConnection and LspProviderSession reject pending requests and recover cleanly after child crash", async () => {
  const workspaceRoot = await mkdtemp(path.join(tmpdir(), "spirit-lsp-crash-cleanup-"));
  const logPath = path.join(workspaceRoot, "events.ndjson");
  const fileA = path.join(workspaceRoot, "a.py");

  const rawConnection = new LspConnection();
  let exitInfo: LspConnectionExitInfo | undefined;

  const session = new LspProviderSession(
    {
      providerId: "pyright",
      workspaceRoot,
      supportsPath: (resolvedPath) => resolvedPath.endsWith(".py"),
    },
    {
      diagnosticsWaitMs: 2_000,
      writeAppendDiagnosticsWaitMs: 2_000,
      syncDebounceMs: 20,
      initializeTimeoutMs: 5_000,
    },
  );

  try {
    // 1. Direct LspConnection crash: pending request must reject and onExit must fire.
    await rawConnection.start({
      command: process.execPath,
      args: ["-e", MOCK_LSP_SERVER_SCRIPT, "crash-on-request"],
      cwd: workspaceRoot,
      workspaceRoot,
      initializeTimeoutMs: 5_000,
      onDiagnostics: () => {},
      onExit: (info) => {
        exitInfo = info;
      },
    });
    assert.ok(rawConnection.connection);
    await assert.rejects(() => rawConnection.connection!.sendRequest("custom/crash"));
    assert.equal(rawConnection.connection, undefined);
    assert.equal(exitInfo?.code, 1);

    // 2. LspProviderSession crash recovery: after crash, documentStore is cleared and next sync re-opens cleanly.
    await writeFile(fileA, "const a = 1;\n");
    await session.probe(async () => ({
      command: process.execPath,
      args: ["-e", MOCK_LSP_SERVER_SCRIPT, "crash-on-request", logPath],
    }));

    const firstDiag = await session.getDiagnosticsForPath(fileA);
    assert.equal(firstDiag[0]?.message, "v1");

    // Trigger crash via didChange containing "CRASH".
    await writeFile(fileA, "const a = 'CRASH';\n");
    const crashDiag = await session.getDiagnosticsForPath(fileA);
    assert.deepEqual(crashDiag, []);

    // Next diagnostics call must cleanly restart the server and send didOpen (version 1 again).
    await writeFile(fileA, "const a = 3;\n");
    const recoveredDiag = await session.getDiagnosticsForPath(fileA);
    assert.equal(recoveredDiag[0]?.message, "v1");

    const events = await readLoggedEvents(logPath);
    const didOpenCount = events.filter((event) => event.method === "textDocument/didOpen").length;
    assert.equal(didOpenCount, 2);
  } finally {
    await rawConnection.shutdown();
    await session.dispose();
    await rm(workspaceRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("LspProviderSession flushes pending sibling edits and refreshes stale cross-file diagnostics", async () => {
  const workspaceRoot = await mkdtemp(path.join(tmpdir(), "spirit-lsp-cross-file-"));
  const logPath = path.join(workspaceRoot, "events.ndjson");
  const fileA = path.join(workspaceRoot, "a.py");
  const fileB = path.join(workspaceRoot, "b.py");

  const session = new LspProviderSession(
    {
      providerId: "pyright",
      workspaceRoot,
      supportsPath: (resolvedPath) => resolvedPath.endsWith(".py"),
    },
    {
      diagnosticsWaitMs: 2_000,
      writeAppendDiagnosticsWaitMs: 2_000,
      syncDebounceMs: 20,
      initializeTimeoutMs: 5_000,
    },
  );

  try {
    await writeFile(fileA, "import b\n");
    await writeFile(fileB, "x = 1\n");
    await session.probe(async () => ({
      command: process.execPath,
      args: ["-e", MOCK_LSP_SERVER_SCRIPT, "record", logPath],
    }));

    const diagA1 = await session.getDiagnosticsForPath(fileA);
    assert.equal(diagA1[0]?.message, "v1");

    // Edit sibling file B via debounced syncFileChange without touching file A.
    await writeFile(fileB, "x = 2\n");
    await session.syncFileChange({
      kind: "edit_file",
      path: "b.py",
      resolvedPath: fileB,
      before: { exists: true, content: "x = 1\n" },
      after: { exists: true, content: "x = 2\n" },
    });

    // Immediately querying unchanged file A must flush B's pending sync and refresh A's diagnostics.
    const diagA2 = await session.getDiagnosticsForPath(fileA);
    assert.equal(diagA2[0]?.message, "v2");

    const events = await readLoggedEvents(logPath);
    const openedB = events.some(
      (event) =>
        event.method === "textDocument/didOpen" &&
        (event.params?.textDocument as { uri?: string } | undefined)?.uri ===
          fileUriForResolvedPath(fileB),
    );
    assert.equal(openedB, true);
  } finally {
    await session.dispose();
    await rm(workspaceRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("LspConnection aborts startup cleanly when shutdown() is called concurrently with start()", async () => {
  const workspaceRoot = await mkdtemp(path.join(tmpdir(), "spirit-lsp-concurrent-shutdown-"));
  const connection = new LspConnection();
  try {
    const startPromise = connection.start({
      command: process.execPath,
      args: ["-e", MOCK_LSP_SERVER_SCRIPT, "slow-initialize"],
      cwd: workspaceRoot,
      workspaceRoot,
      initializeTimeoutMs: 5_000,
      onDiagnostics: () => {},
    });
    // Allow spawn to start, then shut down before initialize responds.
    await new Promise((resolve) => setTimeout(resolve, 40));
    await connection.shutdown();

    await assert.rejects(
      () => startPromise,
      /shut down during startup|disposed|exited unexpectedly/u,
    );
    assert.equal(connection.connection, undefined);
  } finally {
    await connection.shutdown();
    await rm(workspaceRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
