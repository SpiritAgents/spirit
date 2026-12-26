import { createHash } from "node:crypto";

import { describeError } from "../errors.js";
import { MCP_APP_MAX_CONCURRENCY_PER_SERVER } from "./apps.js";
import { SdkMcpConnection } from "./client.js";
import { McpConfigError, McpConnectionError } from "./errors.js";
import type { McpExtensionTransportProvider } from "./extension-transport.js";
import type { ResolvedMcpLogger } from "./logger.js";
import type { ExtensionMcpServerOwnership, McpUiOpener } from "./spirit-ui.js";
import type { McpServerStatusStore } from "./status-store.js";
import type { ResolvedMcpServerConfig } from "./types.js";

export const DEFAULT_MCP_POOL_IDLE_TIMEOUT_MS = 10 * 60_000;

interface PooledMcpConnection {
  digest: string;
  isExtensionTransport: boolean;
  connection: SdkMcpConnection;
  connectPromise?: Promise<SdkMcpConnection> | undefined;
  activeCalls: number;
  idleTimer?: ReturnType<typeof setTimeout> | undefined;
  /** Extension-owned servers share one spirit/ui/open handler without a call correlation ID, so distinct openers serialize while identical openers stay concurrent. */
  activeUiOpener?: McpUiOpener | undefined;
  activeUiOpenerCount: number;
  uiOpenerWaiters: Array<() => void>;
}

export class ServerConcurrencyLimiter {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly maxConcurrent: number) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrent) {
      await new Promise<void>((resolve) => {
        this.queue.push(resolve);
      });
    } else {
      this.active += 1;
    }
    try {
      return await task();
    } finally {
      const next = this.queue.shift();
      if (next) {
        next();
      } else {
        this.active -= 1;
      }
    }
  }
}

const TRANSPORT_FAILURE_CODES = new Set<string | number>([
  -32001,
  404,
  410,
  "EPIPE",
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_CLOSED",
  "UND_ERR_DESTROYED",
]);

const TRANSPORT_FAILURE_MESSAGE_PATTERN =
  /connection closed|transport closed|not connected|EPIPE|ECONNRESET|ECONNREFUSED|ETIMEDOUT|socket hang up|terminated|fetch failed|request timed out|UND_ERR_|session not found|HTTP 404|HTTP 410/iu;

export function isTransportFailureError(error: unknown): boolean {
  const visited = new Set<unknown>();
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current !== undefined && current !== null; depth += 1) {
    if (visited.has(current)) {
      break;
    }
    visited.add(current);
    if (current instanceof McpConnectionError) {
      return true;
    }
    if (typeof current === "object") {
      const record = current as { code?: unknown; cause?: unknown; message?: unknown };
      if (
        (typeof record.code === "string" || typeof record.code === "number") &&
        TRANSPORT_FAILURE_CODES.has(record.code)
      ) {
        return true;
      }
      const message =
        typeof record.message === "string"
          ? record.message
          : current instanceof Error
            ? current.message
            : "";
      if (TRANSPORT_FAILURE_MESSAGE_PATTERN.test(message)) {
        return true;
      }
      current = record.cause;
      continue;
    }
    if (TRANSPORT_FAILURE_MESSAGE_PATTERN.test(String(current))) {
      return true;
    }
    break;
  }
  return false;
}

export interface McpConnectionPoolHooks {
  statusStore: McpServerStatusStore;
  logger: ResolvedMcpLogger;
  enableMcpApps: boolean;
  idleTimeoutMs?: number | undefined;
  extensionTransports?: McpExtensionTransportProvider | undefined;
  connectionSignal?(server: ResolvedMcpServerConfig): AbortSignal | undefined;
  getExtensionOwnership(serverName: string): ExtensionMcpServerOwnership | undefined;
  onServerCatalogInvalidated(serverName: string): void;
}

export interface McpConnectionCallOptions {
  uiOpener?: McpUiOpener | undefined;
  retryOnTransportFailure?: boolean | undefined;
}

/** Manages pooled `SdkMcpConnection` instances, idle eviction, UI opener serialization, and app concurrency. */
export class McpConnectionPool {
  private readonly connections = new Map<string, PooledMcpConnection>();
  private readonly appCallSemaphores = new Map<string, ServerConcurrencyLimiter>();
  private readonly serverDigestCache = new WeakMap<ResolvedMcpServerConfig, string>();
  private disposed = false;

  constructor(private readonly hooks: McpConnectionPoolHooks) {}

  get isDisposed(): boolean {
    return this.disposed;
  }

  count(): number {
    return this.connections.size;
  }

  appLimiterForServer(serverName: string): ServerConcurrencyLimiter {
    let limiter = this.appCallSemaphores.get(serverName);
    if (!limiter) {
      limiter = new ServerConcurrencyLimiter(MCP_APP_MAX_CONCURRENCY_PER_SERVER);
      this.appCallSemaphores.set(serverName, limiter);
    }
    return limiter;
  }

  resolvedServerPoolDigest(server: ResolvedMcpServerConfig): string {
    const cached = this.serverDigestCache.get(server);
    if (cached !== undefined) {
      return cached;
    }
    const digest = createHash("sha1")
      .update(
        JSON.stringify({
          server,
          enableMcpApps: this.hooks.enableMcpApps,
        }),
      )
      .digest("hex");
    this.serverDigestCache.set(server, digest);
    return digest;
  }

  async withConnection<T>(
    server: ResolvedMcpServerConfig,
    operation: (connection: SdkMcpConnection) => Promise<T>,
    options?: McpConnectionCallOptions,
  ): Promise<T> {
    const allowRetry = options?.retryOnTransportFailure === true;
    let attempt = 0;

    while (true) {
      attempt += 1;
      const entry = await this.acquire(server);
      entry.activeCalls += 1;
      if (entry.idleTimer) {
        clearTimeout(entry.idleTimer);
        entry.idleTimer = undefined;
      }

      const ownership = this.hooks.getExtensionOwnership(server.name);
      const targetOpener = options?.uiOpener;
      let acquiredOpener = false;

      if (ownership && ownership.viewIds.length > 0) {
        while (
          entry.activeUiOpenerCount > 0 &&
          entry.activeUiOpener !== targetOpener &&
          this.connections.get(server.name) === entry &&
          entry.connection.isConnected
        ) {
          await new Promise<void>((resolve) => {
            entry.uiOpenerWaiters.push(resolve);
          });
        }
        if (this.connections.get(server.name) !== entry || !entry.connection.isConnected) {
          entry.activeCalls = Math.max(0, entry.activeCalls - 1);
          if (this.disposed) {
            throw new McpConnectionError(`MCP service has been disposed: ${server.name}`);
          }
          continue;
        }
        entry.activeUiOpener = targetOpener;
        entry.activeUiOpenerCount += 1;
        acquiredOpener = true;
        entry.connection.setSpiritUi({
          ownership,
          ...(targetOpener ? { opener: targetOpener } : {}),
        });
      } else {
        entry.connection.setSpiritUi(ownership ? { ownership } : {});
      }

      try {
        return await operation(entry.connection);
      } catch (error) {
        if (error instanceof McpConfigError) {
          if (
            entry.connection.isConnected &&
            this.hooks.statusStore.get(server.name)?.state === "loading"
          ) {
            this.hooks.statusStore.clearServerError(server.name);
            this.hooks.statusStore.setServerState(server.name, "ready", {
              cachedTools: this.hooks.statusStore.get(server.name)?.cachedTools ?? 0,
            });
          }
          throw error;
        }
        const transportFailed = !entry.connection.isConnected || isTransportFailureError(error);
        if (transportFailed) {
          await this.evictEntry(server.name, entry, `error:${server.name}`);
          if (allowRetry && attempt < 2 && !this.disposed) {
            continue;
          }
        }
        this.hooks.statusStore.setServerState(server.name, "error", {
          lastError: describeError(error),
        });
        throw error;
      } finally {
        if (acquiredOpener) {
          entry.activeUiOpenerCount = Math.max(0, entry.activeUiOpenerCount - 1);
          if (entry.activeUiOpenerCount === 0) {
            entry.activeUiOpener = undefined;
            entry.connection.setSpiritUi(ownership ? { ownership } : {});
            const waiters = entry.uiOpenerWaiters.splice(0);
            for (const wake of waiters) {
              wake();
            }
          }
        }
        entry.activeCalls = Math.max(0, entry.activeCalls - 1);
        if (this.connections.get(server.name) === entry && entry.activeCalls === 0) {
          this.scheduleIdleEviction(server.name, entry);
        }
      }
    }
  }

  async evictServer(serverName: string, reason: string): Promise<void> {
    const entry = this.connections.get(serverName);
    if (!entry) {
      return;
    }
    await this.evictEntry(serverName, entry, reason);
  }

  async evictStale(resolvedServers: Record<string, ResolvedMcpServerConfig>): Promise<void> {
    const evictions: Promise<void>[] = [];
    for (const [serverName, entry] of this.connections.entries()) {
      const next = resolvedServers[serverName];
      if (!next || !next.enabled || this.resolvedServerPoolDigest(next) !== entry.digest) {
        evictions.push(this.evictEntry(serverName, entry, `configChange:${serverName}`));
      }
    }
    if (evictions.length > 0) {
      await Promise.all(evictions);
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    const entries = [...this.connections.entries()];
    this.connections.clear();
    await Promise.all(
      entries.map(async ([serverName, entry]) => {
        if (entry.idleTimer) {
          clearTimeout(entry.idleTimer);
          entry.idleTimer = undefined;
        }
        if (entry.connectPromise) {
          try {
            await entry.connectPromise;
          } catch {
            // Connection attempt failed; still attempt cleanup below.
          }
        }
        await this.closeConnectionQuietly(entry.connection, `dispose:${serverName}`);
      }),
    );
  }

  private async acquire(server: ResolvedMcpServerConfig): Promise<PooledMcpConnection> {
    const digest = this.resolvedServerPoolDigest(server);

    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (this.disposed) {
        throw new McpConnectionError(`MCP service has been disposed: ${server.name}`);
      }

      const signal = this.hooks.connectionSignal?.(server);
      if (signal?.aborted) {
        throw new McpConfigError("MCP server authorization expired.");
      }
      const existing = this.connections.get(server.name);
      if (existing) {
        if (existing.digest === digest) {
          if (existing.connectPromise) {
            try {
              await existing.connectPromise;
            } catch (error) {
              if (
                !this.disposed &&
                this.connections.get(server.name) !== undefined &&
                this.connections.get(server.name) !== existing
              ) {
                continue;
              }
              throw error;
            }
            if (this.connections.get(server.name) === existing && existing.connection.isConnected) {
              return existing;
            }
            continue;
          }
          if (existing.connection.isConnected) {
            return existing;
          }
        }
        await this.evictEntry(server.name, existing, `replace:${server.name}`);
        continue;
      }

      this.hooks.statusStore.setServerState(server.name, "loading");
      const ownership = this.hooks.getExtensionOwnership(server.name);
      const entry: PooledMcpConnection = {
        digest,
        isExtensionTransport: server.transport.type === "extension",
        connection: new SdkMcpConnection(undefined, {
          mcpAppsUi: this.hooks.enableMcpApps,
          ...(this.hooks.extensionTransports
            ? { extensionTransports: this.hooks.extensionTransports }
            : {}),
          ...(ownership ? { ownership } : {}),
          onUnexpectedClose: () => {
            if (this.connections.get(server.name) === entry) {
              this.connections.delete(server.name);
            }
            if (entry.idleTimer) {
              clearTimeout(entry.idleTimer);
              entry.idleTimer = undefined;
            }
            const waiters = entry.uiOpenerWaiters.splice(0);
            for (const wake of waiters) {
              wake();
            }
          },
          onToolsListChanged: () => {
            this.hooks.onServerCatalogInvalidated(server.name);
          },
          onResourcesListChanged: () => {
            this.hooks.onServerCatalogInvalidated(server.name);
          },
        }),
        activeCalls: 0,
        activeUiOpenerCount: 0,
        uiOpenerWaiters: [],
      };

      const connectPromise = (async () => {
        try {
          await entry.connection.connect(server, signal);
          if (this.disposed || this.connections.get(server.name) !== entry) {
            await this.closeConnectionQuietly(entry.connection, `abortedConnect:${server.name}`);
            throw new McpConnectionError(
              `MCP connection invalidated during startup: ${server.name}`,
            );
          }
          return entry.connection;
        } catch (error) {
          if (this.connections.get(server.name) === entry) {
            this.connections.delete(server.name);
          }
          this.hooks.statusStore.setServerState(server.name, "error", {
            lastError: describeError(error),
          });
          throw error;
        } finally {
          entry.connectPromise = undefined;
        }
      })();

      entry.connectPromise = connectPromise;
      this.connections.set(server.name, entry);
      await connectPromise;
      return entry;
    }

    throw new McpConnectionError(`Failed to acquire pooled MCP connection: ${server.name}`);
  }

  private async evictEntry(
    serverName: string,
    expected: PooledMcpConnection,
    reason: string,
  ): Promise<void> {
    if (this.connections.get(serverName) === expected) {
      this.connections.delete(serverName);
    }
    if (expected.idleTimer) {
      clearTimeout(expected.idleTimer);
      expected.idleTimer = undefined;
    }
    const waiters = expected.uiOpenerWaiters.splice(0);
    for (const wake of waiters) {
      wake();
    }
    if (expected.connectPromise) {
      try {
        await expected.connectPromise;
      } catch {
        // Ignore startup error during eviction.
      }
    }
    await this.closeConnectionQuietly(expected.connection, reason);
  }

  private scheduleIdleEviction(serverName: string, entry: PooledMcpConnection): void {
    const capabilities = entry.connection.serverCapabilities;
    if (
      entry.isExtensionTransport &&
      (capabilities?.tools?.listChanged === true || capabilities?.resources?.listChanged === true)
    ) {
      // In-process extension servers advertising dynamic list_changed stay connected until
      // McpService.dispose() so notifications are never dropped by idle eviction.
      return;
    }
    const idleMs = this.hooks.idleTimeoutMs ?? DEFAULT_MCP_POOL_IDLE_TIMEOUT_MS;
    if (idleMs <= 0) {
      return;
    }
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer);
    }
    entry.idleTimer = setTimeout(() => {
      entry.idleTimer = undefined;
      if (this.connections.get(serverName) === entry && entry.activeCalls === 0) {
        void this.evictEntry(serverName, entry, `idle:${serverName}`);
      }
    }, idleMs);
    entry.idleTimer.unref?.();
  }

  private async closeConnectionQuietly(
    connection: SdkMcpConnection,
    context: string,
  ): Promise<void> {
    try {
      await connection.close();
    } catch (error) {
      this.hooks.logger.error("[mcp-service] connection.close failed", {
        context,
        error: describeError(error),
      });
    }
  }
}
