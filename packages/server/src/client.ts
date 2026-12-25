import { spawn } from "node:child_process";
import { product, PRODUCT_BUILD_ID } from "@spiritagent/product";
import { fileURLToPath } from "node:url";

import { readCurrentToken } from "./auth-token.js";
import { listInstances, type ServerInstanceRecord } from "./instance-registry.js";
import type {
  JsonRpcErrorResponse,
  JsonRpcId,
  JsonRpcNotification,
  JsonRpcSuccessResponse,
  ServerHealthResult,
} from "./protocol/index.js";
import { domainErrorPayload, type DomainErrorPayload } from "@spiritagent/api/errors";

export interface ServerRpcProviderErrorPayload {
  name: string;
  instanceId?: string;
  reason?: string;
  detail?: string;
  modelName?: string;
  capability?: string;
  kind?: string;
  retryable?: boolean;
}

function readProviderErrorPayload(data: unknown): ServerRpcProviderErrorPayload | undefined {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return undefined;
  }
  const candidate = (data as Record<string, unknown>)["providerError"];
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return undefined;
  }
  const record = candidate as Record<string, unknown>;
  if (typeof record["name"] !== "string" || !record["name"]) {
    return undefined;
  }
  return {
    name: record["name"],
    ...(typeof record["instanceId"] === "string" ? { instanceId: record["instanceId"] } : {}),
    ...(typeof record["reason"] === "string" ? { reason: record["reason"] } : {}),
    ...(typeof record["detail"] === "string" ? { detail: record["detail"] } : {}),
    ...(typeof record["modelName"] === "string" ? { modelName: record["modelName"] } : {}),
    ...(typeof record["capability"] === "string" ? { capability: record["capability"] } : {}),
    ...(typeof record["kind"] === "string" ? { kind: record["kind"] } : {}),
    ...(typeof record["retryable"] === "boolean" ? { retryable: record["retryable"] } : {}),
  };
}

export class ServerRpcError extends Error {
  constructor(
    message: string,
    readonly domainError?: DomainErrorPayload,
    readonly providerError?: ServerRpcProviderErrorPayload,
  ) {
    super(message);
    this.name = "ServerRpcError";
  }
}

export interface ServerRpcClientOptions {
  url: string;
  token: string;
}

export type ServerNotificationListener = (notification: JsonRpcNotification) => void;
export type ServerDisconnectListener = (error: Error) => void;

export interface ConnectOrSpawnServerOptions {
  dataDir: string;
  entryPath?: string;
  connectTimeoutMs?: number;
  /** Pipe spawned daemon stderr into the parent process (dev ergonomics). */
  forwardStderr?: boolean;
}

export interface ConnectedServer {
  client: ServerRpcClient;
  instance: ServerInstanceRecord;
}

function isLoopbackHost(host: string): boolean {
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

type JsonRpcResponse = JsonRpcSuccessResponse | JsonRpcErrorResponse;

export class ProductBuildMismatchError extends Error {
  constructor(actual: unknown) {
    super(
      `${product.name} client requires product build ${PRODUCT_BUILD_ID} (${product.quality}), ` +
        `but the daemon reported ${typeof actual === "string" ? actual : "no product build identity"}. ` +
        "Use matching client and daemon builds.",
    );
    this.name = "ProductBuildMismatchError";
  }
}

export class ServerRpcClient {
  private readonly pending = new Map<
    JsonRpcId,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  private readonly notificationListeners = new Set<ServerNotificationListener>();
  private readonly disconnectListeners = new Set<ServerDisconnectListener>();
  private nextRequestId = 1;
  private socket: WebSocket | undefined;
  private connectionPromise: Promise<void> | undefined;
  private serverInstanceId: string | undefined;

  constructor(private readonly options: ServerRpcClientOptions) {}

  connect(): Promise<void> {
    if (this.connectionPromise) {
      return this.connectionPromise;
    }
    if (this.isConnected()) {
      return Promise.resolve();
    }
    this.connectionPromise = this.connectSocket().finally(() => {
      this.connectionPromise = undefined;
    });
    return this.connectionPromise;
  }

  // Lifecycle tools need the identity of an older daemon after rebuilding.
  // Never expose a usable RPC client without the normal product handshake.
  static async probeHealth(
    options: ServerRpcClientOptions,
    timeoutMs: number,
  ): Promise<ServerHealthResult> {
    const client = new ServerRpcClient(options);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        client.openSocket().then(() => client.call<ServerHealthResult>("server.health")),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Daemon health check timed out")), timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      client.close();
    }
  }

  private async openSocket(): Promise<void> {
    // Node's WebSocket API cannot set Authorization headers; the daemon also
    // accepts ?token= on the upgrade URL (see daemon.ts extractPresentedToken).
    const url = new URL(this.options.url);
    url.searchParams.set("token", this.options.token);
    const socket = new WebSocket(url);
    this.socket = socket;

    await new Promise<void>((resolve, reject) => {
      const onOpen = () => {
        cleanup();
        resolve();
      };
      const onError = () => {
        cleanup();
        reject(new Error(`failed to connect to ${product.name} Server at ${url.host}`));
      };
      const cleanup = () => {
        socket.removeEventListener("open", onOpen);
        socket.removeEventListener("error", onError);
      };
      socket.addEventListener("open", onOpen);
      socket.addEventListener("error", onError);
    });

    socket.addEventListener("message", (event) => {
      this.handleMessage(String(event.data));
    });
    socket.addEventListener("close", () => {
      if (this.socket === socket) {
        this.socket = undefined;
        this.serverInstanceId = undefined;
      }
      const error = new Error(`${product.name} Server connection closed`);
      this.rejectPending(error);
      for (const listener of this.disconnectListeners) {
        listener(error);
      }
    });
  }

  private async connectSocket(): Promise<void> {
    await this.openSocket();
    try {
      const health = await this.call<ServerHealthResult>("server.health");
      if (health?.productBuildId !== PRODUCT_BUILD_ID) {
        throw new ProductBuildMismatchError(health?.productBuildId);
      }
      if (typeof health.instanceId !== "string" || !health.instanceId) {
        throw new Error(`${product.name} Server health response has no instance identity`);
      }
      this.serverInstanceId = health.instanceId;
    } catch (error) {
      this.close();
      throw error;
    }
  }

  get instanceId(): string | undefined {
    return this.serverInstanceId;
  }

  isConnected(): boolean {
    return this.socket?.readyState === WebSocket.OPEN && this.serverInstanceId !== undefined;
  }

  async call<Result = unknown>(method: string, params?: unknown): Promise<Result> {
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      throw new Error(`${product.name} Server is not connected`);
    }
    if (!this.isConnected() && method !== "server.health") {
      throw new Error(`${product.name} Server product handshake is not complete`);
    }
    const id = this.nextRequestId++;
    const response = new Promise<Result>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (value) => resolve(value as Result),
        reject,
      });
    });
    socket.send(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        method,
        ...(params === undefined ? {} : { params }),
      }),
    );
    return response;
  }

  onNotification(listener: ServerNotificationListener): () => void {
    this.notificationListeners.add(listener);
    return () => this.notificationListeners.delete(listener);
  }

  onDisconnect(listener: ServerDisconnectListener): () => void {
    this.disconnectListeners.add(listener);
    return () => this.disconnectListeners.delete(listener);
  }

  close(): void {
    const socket = this.socket;
    this.socket = undefined;
    this.serverInstanceId = undefined;
    socket?.close();
    this.rejectPending(new Error(`${product.name} Server client closed`));
  }

  private handleMessage(raw: string): void {
    let message: unknown;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (!message || typeof message !== "object") {
      return;
    }
    const record = message as Record<string, unknown>;
    if (record["id"] !== undefined) {
      this.handleResponse(message as JsonRpcResponse);
      return;
    }
    if (typeof record["method"] === "string") {
      for (const listener of this.notificationListeners) {
        listener(message as JsonRpcNotification);
      }
    }
  }

  private handleResponse(response: JsonRpcResponse): void {
    const pending = this.pending.get(response.id as JsonRpcId);
    if (!pending) {
      return;
    }
    this.pending.delete(response.id as JsonRpcId);
    if ("error" in response) {
      pending.reject(
        new ServerRpcError(
          response.error.message,
          domainErrorPayload(response.error.data),
          readProviderErrorPayload(response.error.data),
        ),
      );
      return;
    }
    pending.resolve(response.result);
  }

  private rejectPending(error: Error): void {
    for (const pending of this.pending.values()) {
      pending.reject(error);
    }
    this.pending.clear();
  }
}

export async function connectOrSpawnServer(
  options: ConnectOrSpawnServerOptions,
): Promise<ConnectedServer> {
  const dataDir = process.env["SPIRIT_SERVER_DATA_DIR"]?.trim() || options.dataDir;
  const existing = await connectToRegisteredServer(dataDir);
  if (existing) {
    return existing;
  }

  const entryPath = options.entryPath ?? fileURLToPath(new URL("./entry.js", import.meta.url));
  const forwardStderr = options.forwardStderr === true;
  const child = spawn(process.execPath, [entryPath, "serve"], {
    detached: true,
    stdio: forwardStderr ? ["ignore", "ignore", "pipe"] : "ignore",
    env: {
      ...process.env,
      ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
      SPIRIT_SERVER_DATA_DIR: dataDir,
    },
  });
  if (forwardStderr && child.stderr) {
    child.stderr.on("data", (chunk: Buffer | string) => {
      process.stderr.write(chunk);
    });
  }
  child.unref();

  const INITIAL_SPAWN_POLL_MS = 10;
  const MAX_SPAWN_POLL_MS = 100;
  const deadline = Date.now() + (options.connectTimeoutMs ?? 15_000);
  let pollDelayMs = INITIAL_SPAWN_POLL_MS;
  while (Date.now() < deadline) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      break;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, Math.min(pollDelayMs, remainingMs)));
    pollDelayMs = Math.min(pollDelayMs * 2, MAX_SPAWN_POLL_MS);
    const connected = await connectToRegisteredServer(dataDir, child.pid);
    if (connected) {
      return connected;
    }
  }
  throw new Error(`timed out waiting for ${product.name} Server to start`);
}

async function connectToRegisteredServer(
  dataDir: string,
  preferredPid?: number,
): Promise<ConnectedServer | undefined> {
  const [token, instances] = await Promise.all([readCurrentToken(dataDir), listInstances(dataDir)]);
  if (!token || instances.length === 0) {
    return undefined;
  }
  const ordered =
    preferredPid === undefined
      ? [...instances].reverse()
      : [
          ...instances.filter((instance) => instance.pid === preferredPid),
          ...instances.filter((instance) => instance.pid !== preferredPid).reverse(),
        ];
  for (const instance of ordered) {
    if (!isLoopbackHost(instance.host)) {
      continue;
    }
    const client = new ServerRpcClient({
      url: `ws://${instance.host}:${instance.port}`,
      token,
    });
    try {
      await client.connect();
      if (client.instanceId !== instance.instanceId) {
        throw new Error("daemon health instanceId mismatch");
      }
      return { client, instance };
    } catch (error) {
      client.close();
      if (error instanceof ProductBuildMismatchError) {
        throw error;
      }
    }
  }
  return undefined;
}
