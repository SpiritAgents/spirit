import { readFile } from "node:fs/promises";

import type { MessageConnection } from "vscode-jsonrpc/node.js";

import { DEFAULT_LSP_TIMING, type LspTimingConfig } from "./config.js";
import { LspConnection } from "./connection.js";
import { LspDocumentStore } from "./document-store.js";
import { LspDisabledError, LspTimeoutError } from "./errors.js";
import type { LspDiagnostic, LspFileChangeNotification } from "@spiritagent/agent-core";
import { fileUriForResolvedPath, normalizeLspFileUri } from "./paths.js";
import type { LspProviderId } from "./providers.js";
import type { ResolvedLanguageServerCommand } from "./resolve-server.js";

export const DEFAULT_LSP_MAX_OPEN_DOCUMENTS = 64;

export interface LspProviderSessionOptions {
  providerId: LspProviderId;
  workspaceRoot: string;
  timing?: LspTimingConfig;
  maxOpenDocuments?: number;
  supportsPath: (resolvedPath: string) => boolean;
}

type DiagnosticWaiter = (diagnostics: LspDiagnostic[], immediate?: boolean) => void;

export class LspProviderSession {
  private readonly documentStore = new LspDocumentStore();
  private readonly diagnosticsByUri = new Map<string, LspDiagnostic[]>();
  private readonly diagnosticsGenerationByUri = new Map<string, number>();
  private readonly diagnosticWaiters = new Map<string, Set<DiagnosticWaiter>>();
  private readonly debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly pendingSync = new Map<string, LspFileChangeNotification>();
  private readonly maxOpenDocuments: number;

  private contentMutationGeneration = 0;
  private enabledStore = false;
  private serverCommand: ResolvedLanguageServerCommand | undefined;
  private connection: LspConnection | undefined;
  private startPromise: Promise<void> | undefined;

  constructor(
    private readonly options: LspProviderSessionOptions,
    private readonly timing: LspTimingConfig = options.timing ?? DEFAULT_LSP_TIMING,
  ) {
    this.maxOpenDocuments = Math.max(1, options.maxOpenDocuments ?? DEFAULT_LSP_MAX_OPEN_DOCUMENTS);
  }

  get providerId(): LspProviderId {
    return this.options.providerId;
  }

  get enabled(): boolean {
    return this.enabledStore;
  }

  async probe(resolve: () => Promise<ResolvedLanguageServerCommand | undefined>): Promise<boolean> {
    const resolved = await resolve();
    if (!resolved) {
      this.enabledStore = false;
      this.serverCommand = undefined;
      return false;
    }
    this.serverCommand = resolved;
    this.enabledStore = true;
    return true;
  }

  resetProbe(): void {
    this.enabledStore = false;
    this.serverCommand = undefined;
  }

  getResolvedServer(): ResolvedLanguageServerCommand | undefined {
    return this.serverCommand ? { ...this.serverCommand } : undefined;
  }

  supportsPath(resolvedPath: string): boolean {
    return this.options.supportsPath(resolvedPath);
  }

  async syncFileChange(notification: LspFileChangeNotification): Promise<void> {
    if (!this.enabledStore || !this.supportsPath(notification.resolvedPath)) {
      return;
    }

    const uri = fileUriForResolvedPath(notification.resolvedPath);
    if (notification.kind === "delete_file" || !notification.after.exists) {
      this.clearDebounce(uri);
      this.pendingSync.delete(uri);
      // Use the same startup await as an in-flight edit so its didOpen precedes didClose.
      if (this.startPromise) {
        await this.ensureStarted();
      }
      await this.closeDocument(uri);
      return;
    }

    this.pendingSync.set(uri, {
      ...notification,
      after: {
        exists: true,
        ...(typeof notification.after.content === "string"
          ? { content: notification.after.content }
          : {}),
      },
    });
    this.scheduleDebouncedSync(uri);
  }

  async getDiagnosticsForPath(
    resolvedPath: string,
    waitMs: number = this.timing.diagnosticsWaitMs,
  ): Promise<LspDiagnostic[]> {
    if (!this.enabledStore) {
      throw new LspDisabledError();
    }
    const uri = fileUriForResolvedPath(resolvedPath);
    const canonicalUri = normalizeLspFileUri(uri);
    // Flush sibling files first so LRU eviction cannot close `uri` after flushing it.
    let flushedOwnChange = false;
    let hasPendingOwn = false;
    const pendingUris = Array.from(this.pendingSync.keys());
    for (const pendingUri of pendingUris) {
      if (pendingUri === uri) {
        hasPendingOwn = true;
        continue;
      }
      await this.flushDebounce(pendingUri);
    }
    if (hasPendingOwn) {
      flushedOwnChange = await this.flushDebounce(uri);
    }

    // Skip the redundant disk re-read when `flushDebounce` just synced `uri`'s in-memory text.
    const syncedDiskChange =
      flushedOwnChange && this.documentStore.has(uri)
        ? false
        : await this.openOrSyncDocument(resolvedPath);
    if (!flushedOwnChange && !syncedDiskChange) {
      const cached = this.diagnosticsByUri.get(canonicalUri);
      const publishedGen = this.diagnosticsGenerationByUri.get(canonicalUri);
      if (cached !== undefined && publishedGen === this.contentMutationGeneration) {
        return [...cached];
      }
      // A dependency changed. Resend the unchanged text to trigger fresh diagnostics.
      if (cached !== undefined) {
        this.diagnosticsByUri.delete(canonicalUri);
        this.diagnosticsGenerationByUri.delete(canonicalUri);
        const connection = this.connection?.connection;
        const existing = this.documentStore.get(uri);
        if (connection && existing) {
          const refreshed = this.documentStore.replaceText(uri, existing.text);
          if (refreshed) {
            connection.sendNotification("textDocument/didChange", {
              textDocument: { uri, version: refreshed.version },
              contentChanges: [{ text: refreshed.text }],
            });
          }
        }
      }
    }
    return this.waitForDiagnostics(uri, waitMs, {
      settleQuietMs: this.timing.syncDebounceMs,
    });
  }

  getCachedDiagnosticsForResolvedPath(resolvedPath: string): LspDiagnostic[] {
    const canonicalUri = normalizeLspFileUri(fileUriForResolvedPath(resolvedPath));
    return [...(this.diagnosticsByUri.get(canonicalUri) ?? [])];
  }

  async dispose(): Promise<void> {
    for (const timer of this.debounceTimers.values()) {
      clearTimeout(timer);
    }
    this.debounceTimers.clear();
    this.pendingSync.clear();
    for (const [uri, waiters] of this.diagnosticWaiters) {
      this.diagnosticWaiters.delete(uri);
      for (const notify of waiters) {
        notify([], true);
      }
    }
    this.diagnosticsByUri.clear();
    this.diagnosticsGenerationByUri.clear();
    this.documentStore.clear();
    const connection = this.connection;
    this.connection = undefined;
    this.startPromise = undefined;
    this.enabledStore = false;
    this.serverCommand = undefined;
    await connection?.shutdown();
  }

  private scheduleDebouncedSync(uri: string): void {
    const existing = this.debounceTimers.get(uri);
    if (existing) {
      clearTimeout(existing);
    }
    const timer = setTimeout(() => {
      this.debounceTimers.delete(uri);
      void this.flushDebouncedSync(uri).catch(() => undefined);
    }, this.timing.syncDebounceMs);
    this.debounceTimers.set(uri, timer);
  }

  private async flushDebouncedSync(uri: string): Promise<boolean> {
    const notification = this.pendingSync.get(uri);
    if (!notification) {
      return false;
    }
    this.pendingSync.delete(uri);
    if (typeof notification.after.content !== "string") {
      return this.openOrSyncDocument(notification.resolvedPath);
    }
    const text = notification.after.content;
    await this.ensureStarted();
    const connection = this.connection?.connection;
    if (!connection) {
      return false;
    }

    const existing = this.documentStore.get(uri);
    const canonicalUri = normalizeLspFileUri(uri);
    if (!existing) {
      const opened = this.documentStore.open({
        workspaceRoot: this.options.workspaceRoot,
        resolvedPath: notification.resolvedPath,
        text,
      });
      this.contentMutationGeneration += 1;
      this.diagnosticsByUri.delete(canonicalUri);
      this.diagnosticsGenerationByUri.delete(canonicalUri);
      connection.sendNotification("textDocument/didOpen", {
        textDocument: {
          uri: opened.uri,
          languageId: opened.languageId,
          version: opened.version,
          text: opened.text,
        },
      });
      this.evictOverflowDocuments(connection);
      return true;
    }

    if (existing.text === text) {
      this.documentStore.touch(uri);
      return false;
    }

    const updated = this.documentStore.replaceText(uri, text);
    if (!updated) {
      return false;
    }
    this.contentMutationGeneration += 1;
    this.diagnosticsByUri.delete(canonicalUri);
    this.diagnosticsGenerationByUri.delete(canonicalUri);
    connection.sendNotification("textDocument/didChange", {
      textDocument: { uri, version: updated.version },
      contentChanges: [{ text }],
    });
    return true;
  }

  private evictOverflowDocuments(connection: MessageConnection): void {
    const evictedUris = this.documentStore.evictLeastRecentlyUsed(this.maxOpenDocuments);
    for (const evictedUri of evictedUris) {
      connection.sendNotification("textDocument/didClose", {
        textDocument: { uri: evictedUri },
      });
      const canonicalEvictedUri = normalizeLspFileUri(evictedUri);
      this.diagnosticsByUri.delete(canonicalEvictedUri);
      this.diagnosticsGenerationByUri.delete(canonicalEvictedUri);
      this.clearDebounce(evictedUri);
      this.pendingSync.delete(evictedUri);
    }
  }

  private async flushDebounce(uri: string): Promise<boolean> {
    const timer = this.debounceTimers.get(uri);
    if (timer) {
      clearTimeout(timer);
      this.debounceTimers.delete(uri);
    }
    return this.flushDebouncedSync(uri);
  }

  private clearDebounce(uri: string): void {
    const timer = this.debounceTimers.get(uri);
    if (timer) {
      clearTimeout(timer);
      this.debounceTimers.delete(uri);
    }
  }

  private async ensureStarted(): Promise<void> {
    if (!this.enabledStore || !this.serverCommand) {
      throw new LspDisabledError();
    }
    if (this.startPromise) {
      return this.startPromise;
    }
    const command = this.serverCommand;
    const connection = new LspConnection();
    this.connection = connection;
    this.startPromise = connection
      .start({
        command: command.command,
        args: command.args,
        cwd: this.options.workspaceRoot,
        workspaceRoot: this.options.workspaceRoot,
        ...(this.timing.initializeTimeoutMs !== undefined
          ? { initializeTimeoutMs: this.timing.initializeTimeoutMs }
          : {}),
        onDiagnostics: (uri, diagnostics, version) => {
          this.handlePublishedDiagnostics(uri, diagnostics, version);
        },
        onExit: () => {
          this.handleConnectionExit(connection);
        },
      })
      .catch((error) => {
        if (this.connection === connection) {
          this.startPromise = undefined;
          this.connection = undefined;
        }
        throw error;
      });
    return this.startPromise;
  }

  private handleConnectionExit(connection: LspConnection): void {
    if (this.connection !== connection) {
      return;
    }
    this.connection = undefined;
    this.startPromise = undefined;
    this.documentStore.clear();
    this.diagnosticsByUri.clear();
    this.diagnosticsGenerationByUri.clear();
    for (const [uri, waiters] of this.diagnosticWaiters) {
      this.diagnosticWaiters.delete(uri);
      for (const notify of waiters) {
        notify([], true);
      }
    }
  }

  private async openOrSyncDocument(resolvedPath: string): Promise<boolean> {
    if (!this.supportsPath(resolvedPath)) {
      return false;
    }
    const text = await readFile(resolvedPath, "utf8");
    const uri = fileUriForResolvedPath(resolvedPath);
    const canonicalUri = normalizeLspFileUri(uri);
    await this.ensureStarted();
    const connection = this.connection?.connection;
    if (!connection) {
      return false;
    }

    const existing = this.documentStore.get(uri);
    if (!existing) {
      // Read-only open to inspect diagnostics: does not bump `contentMutationGeneration`.
      const opened = this.documentStore.open({
        workspaceRoot: this.options.workspaceRoot,
        resolvedPath,
        text,
      });
      this.diagnosticsByUri.delete(canonicalUri);
      this.diagnosticsGenerationByUri.delete(canonicalUri);
      connection.sendNotification("textDocument/didOpen", {
        textDocument: {
          uri: opened.uri,
          languageId: opened.languageId,
          version: opened.version,
          text: opened.text,
        },
      });
      this.evictOverflowDocuments(connection);
      return true;
    }

    if (existing.text === text) {
      this.documentStore.touch(uri);
      return false;
    }

    const updated = this.documentStore.replaceText(uri, text);
    if (!updated) {
      return false;
    }
    this.contentMutationGeneration += 1;
    this.diagnosticsByUri.delete(canonicalUri);
    this.diagnosticsGenerationByUri.delete(canonicalUri);
    connection.sendNotification("textDocument/didChange", {
      textDocument: { uri, version: updated.version },
      contentChanges: [{ text }],
    });
    return true;
  }

  private async closeDocument(uri: string): Promise<void> {
    const connection = this.connection?.connection;
    const canonicalUri = normalizeLspFileUri(uri);
    if (connection && this.documentStore.has(uri)) {
      connection.sendNotification("textDocument/didClose", {
        textDocument: { uri },
      });
    }
    this.contentMutationGeneration += 1;
    this.documentStore.close(uri);
    this.diagnosticsByUri.delete(canonicalUri);
    this.diagnosticsGenerationByUri.delete(canonicalUri);
    this.diagnosticWaiters.delete(canonicalUri);
  }

  private handlePublishedDiagnostics(
    uri: string,
    diagnostics: LspDiagnostic[],
    version?: number,
  ): void {
    const canonicalUri = normalizeLspFileUri(uri);
    const currentDoc = this.documentStore.get(canonicalUri) ?? this.documentStore.get(uri);
    // Ignore diagnostics published for any version other than the currently open document version.
    if (version !== undefined && currentDoc !== undefined && version !== currentDoc.version) {
      return;
    }
    this.diagnosticsByUri.set(canonicalUri, diagnostics);
    this.diagnosticsGenerationByUri.set(canonicalUri, this.contentMutationGeneration);
    const waiters = this.diagnosticWaiters.get(canonicalUri);
    if (!waiters) {
      return;
    }
    for (const notify of waiters) {
      notify(diagnostics, false);
    }
  }

  private async waitForDiagnostics(
    uri: string,
    waitMs: number,
    options?: { settleQuietMs?: number },
  ): Promise<LspDiagnostic[]> {
    const settleQuietMs = options?.settleQuietMs ?? 0;
    const canonicalUri = normalizeLspFileUri(uri);

    if (settleQuietMs <= 0) {
      const cached = this.diagnosticsByUri.get(canonicalUri);
      if (cached) {
        return [...cached];
      }

      return new Promise<LspDiagnostic[]>((resolve, reject) => {
        const timeout = setTimeout(() => {
          const waiters = this.diagnosticWaiters.get(canonicalUri);
          waiters?.delete(resolveWithDiagnostics);
          reject(new LspTimeoutError());
        }, waitMs);

        const resolveWithDiagnostics: DiagnosticWaiter = (diagnostics) => {
          clearTimeout(timeout);
          const waiters = this.diagnosticWaiters.get(canonicalUri);
          waiters?.delete(resolveWithDiagnostics);
          if (waiters?.size === 0) {
            this.diagnosticWaiters.delete(canonicalUri);
          }
          resolve([...diagnostics]);
        };

        const waiters = this.diagnosticWaiters.get(canonicalUri) ?? new Set();
        waiters.add(resolveWithDiagnostics);
        this.diagnosticWaiters.set(canonicalUri, waiters);
      }).catch((error) => {
        if (error instanceof LspTimeoutError) {
          return [...(this.diagnosticsByUri.get(canonicalUri) ?? [])];
        }
        throw error;
      });
    }

    return new Promise<LspDiagnostic[]>((resolve) => {
      let settleTimer: ReturnType<typeof setTimeout> | undefined;
      const overallTimer = setTimeout(() => {
        cleanup();
        resolve([...(this.diagnosticsByUri.get(canonicalUri) ?? [])]);
      }, waitMs);

      const cleanup = () => {
        clearTimeout(overallTimer);
        if (settleTimer) {
          clearTimeout(settleTimer);
        }
        const waiters = this.diagnosticWaiters.get(canonicalUri);
        waiters?.delete(onPublish);
        if (waiters?.size === 0) {
          this.diagnosticWaiters.delete(canonicalUri);
        }
      };

      const finish = () => {
        cleanup();
        resolve([...(this.diagnosticsByUri.get(canonicalUri) ?? [])]);
      };

      const onPublish: DiagnosticWaiter = (_diagnostics, immediate) => {
        if (immediate) {
          finish();
          return;
        }
        if (settleTimer) {
          clearTimeout(settleTimer);
        }
        settleTimer = setTimeout(finish, settleQuietMs);
      };

      const waiters = this.diagnosticWaiters.get(canonicalUri) ?? new Set();
      waiters.add(onPublish);
      this.diagnosticWaiters.set(canonicalUri, waiters);

      const cached = this.diagnosticsByUri.get(canonicalUri);
      if (cached) {
        onPublish(cached, false);
      }
    });
  }
}
