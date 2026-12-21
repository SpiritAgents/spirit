import { spawn, type SpawnOptions } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

import type { LspDiagnostic } from "@spiritagent/agent-core";

import { DEFAULT_LSP_INITIALIZE_TIMEOUT_MS } from "./config.js";
import { LspTimeoutError } from "./errors.js";
import { isWindowsPlatform } from "@spiritagent/process/windows-path";
import { normalizeLspFileUri } from "./paths.js";
import {
  createMessageConnection,
  StreamMessageReader,
  StreamMessageWriter,
  type MessageConnection,
} from "vscode-jsonrpc/node.js";
import type { InitializeParams, InitializeResult } from "vscode-languageserver-protocol";

const SHUTDOWN_REQUEST_TIMEOUT_MS = 2_000;

/** On Windows, .cmd/.bat requires shell:true, otherwise spawn throws EINVAL synchronously. */
export function buildLanguageServerSpawnOptions(command: string, cwd: string): SpawnOptions {
  const options: SpawnOptions = {
    cwd,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  };
  if (isWindowsPlatform() && /\.(?:cmd|bat)$/i.test(command)) {
    return { ...options, shell: true };
  }
  return options;
}

function waitForChildSpawn(child: ReturnType<typeof spawn>): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      child.off("spawn", onSpawn);
      reject(error);
    };
    const onSpawn = () => {
      child.off("error", onError);
      resolve();
    };
    child.once("error", onError);
    child.once("spawn", onSpawn);
  });
}

export interface LspConnectionExitInfo {
  code: number | null;
  signal: NodeJS.Signals | null;
}

export interface LspConnectionOptions {
  command: string;
  args: string[];
  cwd: string;
  workspaceRoot: string;
  onDiagnostics: (uri: string, diagnostics: LspDiagnostic[], version?: number) => void;
  onExit?: (info: LspConnectionExitInfo) => void;
  initializeTimeoutMs?: number;
}

export class LspConnection {
  private processStore: ReturnType<typeof spawn> | undefined;
  private connectionStore: MessageConnection | undefined;
  private startPromise: Promise<void> | undefined;

  async start(options: LspConnectionOptions): Promise<void> {
    if (this.startPromise) {
      return this.startPromise;
    }
    const pending = this.startInternal(options, () => pending);
    this.startPromise = pending;
    return pending;
  }

  get connection(): MessageConnection | undefined {
    return this.connectionStore;
  }

  async shutdown(): Promise<void> {
    const connection = this.connectionStore;
    const child = this.processStore;
    this.connectionStore = undefined;
    this.processStore = undefined;
    this.startPromise = undefined;

    if (connection) {
      let shutdownTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        const shutdownRequest = connection.sendRequest("shutdown");
        void shutdownRequest.catch(() => undefined);
        await Promise.race([
          shutdownRequest,
          new Promise<void>((resolve) => {
            shutdownTimer = setTimeout(resolve, SHUTDOWN_REQUEST_TIMEOUT_MS);
          }),
        ]);
        const exitNotification = connection.sendNotification("exit");
        void exitNotification.catch(() => undefined);
        let exitFlushTimer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          exitNotification,
          new Promise<void>((resolve) => {
            exitFlushTimer = setTimeout(resolve, 50);
          }),
        ]);
        if (exitFlushTimer) {
          clearTimeout(exitFlushTimer);
        }
      } catch {
        // best effort
      } finally {
        if (shutdownTimer) {
          clearTimeout(shutdownTimer);
        }
      }
      connection.dispose();
    }

    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill();
    }
  }

  private cleanupAfterStartupFailure(
    child: ReturnType<typeof spawn>,
    connection: MessageConnection | undefined,
    pendingStart: Promise<void>,
  ): void {
    if (this.processStore === child) {
      this.processStore = undefined;
    }
    if (connection && this.connectionStore === connection) {
      this.connectionStore = undefined;
    }
    if (this.startPromise === pendingStart) {
      this.startPromise = undefined;
    }
    connection?.dispose();
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
    }
  }

  private async startInternal(
    options: LspConnectionOptions,
    getPendingStart: () => Promise<void>,
  ): Promise<void> {
    const spawnOptions = buildLanguageServerSpawnOptions(options.command, options.cwd);
    const child = spawn(options.command, options.args, spawnOptions);
    this.processStore = child;

    child.stderr?.on("data", (chunk) => {
      const text = String(chunk).trim();
      if (text.length > 0) {
        console.error(`[lsp] ${text}`);
      }
    });

    try {
      await waitForChildSpawn(child);
    } catch (error) {
      this.cleanupAfterStartupFailure(child, undefined, getPendingStart());
      throw error;
    }

    if (this.processStore !== child) {
      this.cleanupAfterStartupFailure(child, undefined, getPendingStart());
      throw new Error("Language server connection was shut down during startup");
    }

    if (!child.stdout || !child.stdin) {
      this.cleanupAfterStartupFailure(child, undefined, getPendingStart());
      throw new Error("Language server child process is missing stdio pipes");
    }

    // Prevent EPIPE / ERR_STREAM_DESTROYED from turning into an uncaught exception if the child
    // exits or is killed while an outgoing notification write is still flushing.
    child.stdin.on("error", () => undefined);

    const connection = createMessageConnection(
      new StreamMessageReader(child.stdout),
      new StreamMessageWriter(child.stdin),
    );
    this.connectionStore = connection;

    let rejectOnEarlyExit: ((error: Error) => void) | undefined;
    const earlyExitPromise = new Promise<never>((_resolve, reject) => {
      rejectOnEarlyExit = reject;
    });
    // Prevent unhandled rejection if exit happens after initialize settles.
    void earlyExitPromise.catch(() => undefined);

    let initialized = false;
    const handleEarlyOrUnexpectedExit = (code: number | null, signal: NodeJS.Signals | null) => {
      if (this.processStore !== child) {
        return;
      }
      const activeConnection = this.connectionStore;
      this.connectionStore = undefined;
      this.processStore = undefined;
      this.startPromise = undefined;

      if (!initialized) {
        const reason = signal ? `signal ${signal}` : `code ${String(code)}`;
        rejectOnEarlyExit?.(
          new Error(`Language server exited unexpectedly during initialize (${reason})`),
        );
      }
      activeConnection?.dispose();
      options.onExit?.({ code, signal });
    };

    if (child.exitCode !== null || child.signalCode !== null) {
      handleEarlyOrUnexpectedExit(child.exitCode, child.signalCode);
      const reason = child.signalCode
        ? `signal ${child.signalCode}`
        : `code ${String(child.exitCode)}`;
      throw new Error(`Language server exited unexpectedly during initialize (${reason})`);
    }

    child.once("exit", handleEarlyOrUnexpectedExit);

    connection.onNotification("textDocument/publishDiagnostics", (params) => {
      if (!params || typeof params !== "object") {
        return;
      }
      const uri = normalizeLspFileUri(typeof params.uri === "string" ? params.uri : "");
      const diagnostics = Array.isArray(params.diagnostics) ? params.diagnostics : [];
      const version = typeof params.version === "number" ? params.version : undefined;
      options.onDiagnostics(uri, diagnostics as LspDiagnostic[], version);
    });

    connection.listen();

    const rootUri = pathToFileURL(path.resolve(options.workspaceRoot)).href;
    const initializeParams: InitializeParams = {
      processId: process.pid,
      rootUri,
      capabilities: {
        textDocument: {
          // Some servers skip pushing diagnostics unless publishDiagnostics is declared.
          publishDiagnostics: {
            relatedInformation: true,
          },
          synchronization: {
            dynamicRegistration: false,
            didSave: true,
            willSave: false,
            willSaveWaitUntil: false,
          },
        },
        workspace: {
          workspaceFolders: true,
        },
      },
      workspaceFolders: [
        {
          uri: rootUri,
          name: path.basename(options.workspaceRoot),
        },
      ],
    };

    const initializeTimeoutMs = options.initializeTimeoutMs ?? DEFAULT_LSP_INITIALIZE_TIMEOUT_MS;
    const initializeRequest = connection.sendRequest<InitializeResult>(
      "initialize",
      initializeParams,
    );
    // Avoid unhandled rejection if connection is disposed after a timeout or early exit.
    void initializeRequest.catch(() => undefined);

    let initializeTimer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      initializeTimer = setTimeout(() => {
        reject(new LspTimeoutError("Timed out waiting for language server initialize response."));
      }, initializeTimeoutMs);
    });
    void timeoutPromise.catch(() => undefined);

    let result: InitializeResult;
    try {
      result = await Promise.race([initializeRequest, timeoutPromise, earlyExitPromise]);
    } catch (error) {
      this.cleanupAfterStartupFailure(child, connection, getPendingStart());
      throw error;
    } finally {
      if (initializeTimer) {
        clearTimeout(initializeTimer);
      }
    }

    if (this.processStore !== child || this.connectionStore !== connection) {
      this.cleanupAfterStartupFailure(child, connection, getPendingStart());
      throw new Error("Language server connection was shut down during startup");
    }

    if (!result) {
      this.cleanupAfterStartupFailure(child, connection, getPendingStart());
      throw new Error("Language server initialize returned empty result");
    }

    initialized = true;
    connection.sendNotification("initialized");
  }
}
