import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";

import { LspConnection, type LspConnectionExitInfo } from "./connection.js";
import { LspTimeoutError } from "./errors.js";
import { LspOrchestrator } from "./orchestrator.js";
import { fileUriForResolvedPath } from "./paths.js";
import { LspProviderSession } from "./provider-session.js";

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
    if (mode === "slow-shutdown") {
      setTimeout(() => {
        send({ jsonrpc: "2.0", id: message.id, result: null });
      }, 150);
      return;
    }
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
      if (mode === "versioned-with-stale" && version > 1) {
        send({
          jsonrpc: "2.0",
          method: "textDocument/publishDiagnostics",
          params: {
            uri,
            version: version - 1,
            diagnostics: [
              {
                severity: 2,
                message: "stale-v" + (version - 1),
                range: {
                  start: { line: 0, character: 0 },
                  end: { line: 0, character: 1 },
                },
              },
            ],
          },
        });
      }
      if (mode === "versioned-two-pass") {
        send({
          jsonrpc: "2.0",
          method: "textDocument/publishDiagnostics",
          params: {
            uri,
            version,
            diagnostics: [
              {
                severity: 2,
                message: "syntax-v" + version,
                range: {
                  start: { line: 0, character: 0 },
                  end: { line: 0, character: 1 },
                },
              },
            ],
          },
        });
        setTimeout(() => {
          send({
            jsonrpc: "2.0",
            method: "textDocument/publishDiagnostics",
            params: {
              uri,
              version,
              diagnostics: [
                {
                  severity: 1,
                  message: "semantic-v" + version,
                  range: {
                    start: { line: 0, character: 0 },
                    end: { line: 0, character: 1 },
                  },
                },
              ],
            },
          });
        }, 30);
        return;
      }
      send({
        jsonrpc: "2.0",
        method: "textDocument/publishDiagnostics",
        params: {
          uri,
          ...(mode === "versioned" || mode === "versioned-with-stale" ? { version } : {}),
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

    const diagA1 = await session.getDiagnosticsForPath(fileA);
    assert.equal(diagA1[0]?.message, "v1");
    await session.getDiagnosticsForPath(fileB);
    await session.getDiagnosticsForPath(fileC);

    const diagA2 = await session.getDiagnosticsForPath(fileA);
    assert.equal(diagA2[0]?.message, "v1");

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

    // Accessing A promoted it, so D must evict B.
    await session.getDiagnosticsForPath(fileD);
    events = await waitForEventCount(logPath, (items) =>
      items.some((event) => event.method === "textDocument/didClose"),
    );

    const closedUris = events
      .filter((event) => event.method === "textDocument/didClose")
      .map((event) => (event.params?.textDocument as { uri?: string } | undefined)?.uri);
    assert.deepEqual(closedUris, [fileUriForResolvedPath(fileB)]);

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

    await writeFile(fileA, "const a = 1;\n");
    await session.probe(async () => ({
      command: process.execPath,
      args: ["-e", MOCK_LSP_SERVER_SCRIPT, "crash-on-request", logPath],
    }));

    const firstDiag = await session.getDiagnosticsForPath(fileA);
    assert.equal(firstDiag[0]?.message, "v1");

    await writeFile(fileA, "const a = 'CRASH';\n");
    const crashDiag = await session.getDiagnosticsForPath(fileA);
    assert.deepEqual(crashDiag, []);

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

test("LspProviderSession cancels a pending edit on delete without starting the server", async () => {
  const workspaceRoot = await mkdtemp(path.join(tmpdir(), "spirit-lsp-cold-delete-"));
  const file = { path: "a.py", resolvedPath: path.join(workspaceRoot, "a.py") };
  const session = new LspProviderSession({
    providerId: "pyright",
    workspaceRoot,
    supportsPath: (resolvedPath) => resolvedPath.endsWith(".py"),
  });

  try {
    await session.probe(async () => ({
      command: process.execPath,
      args: ["-e", MOCK_LSP_SERVER_SCRIPT, "crash-during-initialize"],
    }));
    const edit = { exists: true, content: "x = 1\n" };
    await session.syncFileChange({
      ...file,
      kind: "edit_file",
      before: { exists: true },
      after: edit,
    });
    await session.syncFileChange({
      ...file,
      kind: "delete_file",
      before: edit,
      after: { exists: false },
    });
    await assert.rejects(session.getDiagnosticsForPath(file.resolvedPath), { code: "ENOENT" });

    // Only a document that needs to be opened should surface an initialization failure.
    await writeFile(file.resolvedPath, "x = 2\n");
    await assert.rejects(
      session.getDiagnosticsForPath(file.resolvedPath),
      /exited unexpectedly during initialize/u,
    );
    await session.probe(async () => ({
      command: process.execPath,
      args: ["-e", MOCK_LSP_SERVER_SCRIPT, "record"],
    }));
    const diagnostics = await session.getDiagnosticsForPath(file.resolvedPath);
    assert.equal(diagnostics[0]?.message, "v1");
    assert.deepEqual(await session.getDiagnosticsForPath(file.resolvedPath), diagnostics);
  } finally {
    await session.dispose();
    await rm(workspaceRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("LspProviderSession closes a document being opened during server startup", async () => {
  const workspaceRoot = await mkdtemp(path.join(tmpdir(), "spirit-lsp-start-delete-"));
  const logPath = path.join(workspaceRoot, "events.ndjson");
  const file = { path: "a.py", resolvedPath: path.join(workspaceRoot, "a.py") };
  const sibling = path.join(workspaceRoot, "b.py");
  const session = new LspProviderSession({
    providerId: "pyright",
    workspaceRoot,
    supportsPath: (resolvedPath) => resolvedPath.endsWith(".py"),
  });

  try {
    await writeFile(sibling, "import a\n");
    await session.probe(async () => ({
      command: process.execPath,
      args: ["-e", MOCK_LSP_SERVER_SCRIPT, "record", logPath],
    }));
    const edit = { exists: true, content: "x = 1\n" };
    await session.syncFileChange({
      ...file,
      kind: "edit_file",
      before: { exists: true },
      after: edit,
    });

    // Querying a sibling flushes the pending edit and starts the server before yielding.
    const diagnostics = session.getDiagnosticsForPath(sibling);
    await session.syncFileChange({
      ...file,
      kind: "delete_file",
      before: edit,
      after: { exists: false },
    });
    await diagnostics;
    const events = await readLoggedEvents(logPath);
    const uri = fileUriForResolvedPath(file.resolvedPath);
    assert.deepEqual(
      events
        .filter(
          (event) => (event.params?.textDocument as { uri?: string } | undefined)?.uri === uri,
        )
        .map((event) => event.method),
      ["textDocument/didOpen", "textDocument/didClose"],
    );
  } finally {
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

    await writeFile(fileB, "x = 2\n");
    await session.syncFileChange({
      kind: "edit_file",
      path: "b.py",
      resolvedPath: fileB,
      before: { exists: true, content: "x = 1\n" },
      after: { exists: true, content: "x = 2\n" },
    });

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

test("LspProviderSession ignores stale publishDiagnostics versions and coalesces multi-pass same-version diagnostics", async () => {
  const workspaceRoot = await mkdtemp(path.join(tmpdir(), "spirit-lsp-versioned-"));
  const fileA = path.join(workspaceRoot, "a.py");

  const staleSession = new LspProviderSession(
    {
      providerId: "pyright",
      workspaceRoot,
      supportsPath: (resolvedPath) => resolvedPath.endsWith(".py"),
    },
    {
      diagnosticsWaitMs: 3_000,
      writeAppendDiagnosticsWaitMs: 3_000,
      syncDebounceMs: 40,
      initializeTimeoutMs: 5_000,
    },
  );

  const twoPassSession = new LspProviderSession(
    {
      providerId: "pyright",
      workspaceRoot,
      supportsPath: (resolvedPath) => resolvedPath.endsWith(".py"),
    },
    {
      diagnosticsWaitMs: 3_000,
      writeAppendDiagnosticsWaitMs: 3_000,
      // Quiet window larger than the 30ms gap between pass 1 (syntax) and pass 2 (semantic).
      syncDebounceMs: 120,
      initializeTimeoutMs: 5_000,
    },
  );

  try {
    await writeFile(fileA, "x = 1\n");
    await staleSession.probe(async () => ({
      command: process.execPath,
      args: ["-e", MOCK_LSP_SERVER_SCRIPT, "versioned-with-stale"],
    }));

    const first = await staleSession.getDiagnosticsForPath(fileA);
    assert.equal(first[0]?.message, "v1");

    await writeFile(fileA, "x = 2\n");
    await staleSession.syncFileChange({
      kind: "edit_file",
      path: "a.py",
      resolvedPath: fileA,
      before: { exists: true, content: "x = 1\n" },
      after: { exists: true, content: "x = 2\n" },
    });
    const second = await staleSession.getDiagnosticsForPath(fileA);
    assert.equal(second[0]?.message, "v2");

    // Closing and reopening allocates a monotonic version (> 2) so stale v1/v2 cannot match.
    await staleSession.syncFileChange({
      kind: "delete_file",
      path: "a.py",
      resolvedPath: fileA,
      before: { exists: true, content: "x = 2\n" },
      after: { exists: false },
    });
    await writeFile(fileA, "x = 3\n");
    // Omitted after.content must fall back to reading disk content instead of syncing "".
    await staleSession.syncFileChange({
      kind: "create_file",
      path: "a.py",
      resolvedPath: fileA,
      before: { exists: false },
      after: { exists: true },
    });
    const reopened = await staleSession.getDiagnosticsForPath(fileA);
    assert.equal(reopened[0]?.message, "v3");

    // Multi-pass LSP servers publish syntax then semantic diagnostics with the same version;
    // waitForDiagnostics must coalesce over settleQuietMs and return the 2nd (semantic) pass.
    await twoPassSession.probe(async () => ({
      command: process.execPath,
      args: ["-e", MOCK_LSP_SERVER_SCRIPT, "versioned-two-pass"],
    }));
    const coalesced = await twoPassSession.getDiagnosticsForPath(fileA);
    assert.equal(coalesced[0]?.message, "semantic-v1");
  } finally {
    await staleSession.dispose();
    await twoPassSession.dispose();
    await rm(workspaceRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("LspOrchestrator.dispose shuts down multiple provider sessions concurrently", async () => {
  const workspaceRoot = await mkdtemp(path.join(tmpdir(), "spirit-lsp-parallel-dispose-"));
  const fileA = path.join(workspaceRoot, "a.py");
  const orchestrator = new LspOrchestrator(workspaceRoot);

  try {
    await writeFile(fileA, "x = 1\n");
    const providers = ["pyright", "gopls", "clangd"] as const;
    for (const providerId of providers) {
      const session = new LspProviderSession(
        {
          providerId,
          workspaceRoot,
          supportsPath: () => true,
        },
        {
          diagnosticsWaitMs: 2_000,
          writeAppendDiagnosticsWaitMs: 2_000,
          syncDebounceMs: 20,
          initializeTimeoutMs: 5_000,
        },
      );
      await session.probe(async () => ({
        command: process.execPath,
        args: ["-e", MOCK_LSP_SERVER_SCRIPT, "slow-shutdown"],
      }));
      await session.getDiagnosticsForPath(fileA);
      orchestrator.registerProviderSession(providerId, session);
    }

    const startedAt = Date.now();
    await orchestrator.dispose();
    const elapsedMs = Date.now() - startedAt;
    // 3 sessions * 150ms each would take >= 450ms serially; parallel should complete well under 400ms.
    assert.ok(elapsedMs < 400, `Expected parallel shutdown under 400ms, got ${elapsedMs}ms`);
    assert.equal(orchestrator.enabled, false);
  } finally {
    await orchestrator.dispose();
    await rm(workspaceRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
