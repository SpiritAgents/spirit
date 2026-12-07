import { randomUUID } from "node:crypto";

import {
  connectOrSpawnServer,
  type ServerDisconnectListener,
  type ServerNotificationListener,
  type ServerRpcClient,
} from "@spiritagent/server/client";
import { SERVER_INITIALIZE, type JsonRpcNotification } from "@spiritagent/server";

export type AcpDaemonConnector = () => Promise<ServerRpcClient>;
export type AcpDaemonConnectedListener = (client: ServerRpcClient) => Promise<void> | void;

export interface AcpDaemonConnectionOptions {
  dataDir: string;
  workspaceRoot?: string;
  clientId?: string;
  /** Optional connector override (primarily for tests using an in-process daemon). */
  connect?: AcpDaemonConnector;
}

/**
 * Lazily connects to (or spawns) the shared Spirit Server daemon over WebSocket JSON-RPC
 * and initializes the connection as an `acp` client.
 */
export class AcpDaemonConnection {
  private readonly dataDir: string;
  private readonly workspaceRoot: string | undefined;
  private readonly clientId: string;
  private readonly connector: AcpDaemonConnector;
  private readonly notificationListeners = new Set<ServerNotificationListener>();
  private readonly disconnectListeners = new Set<ServerDisconnectListener>();
  private readonly connectedListeners = new Set<AcpDaemonConnectedListener>();
  private client: ServerRpcClient | undefined;
  private pendingClient: ServerRpcClient | undefined;
  private connecting: Promise<ServerRpcClient> | undefined;
  private unsubscribeNotification: (() => void) | undefined;
  private unsubscribeDisconnect: (() => void) | undefined;
  private closed = false;

  constructor(options: AcpDaemonConnectionOptions) {
    this.dataDir = options.dataDir;
    this.workspaceRoot = options.workspaceRoot;
    this.clientId = options.clientId ?? `acp_${process.pid}_${randomUUID().slice(0, 8)}`;
    this.connector =
      options.connect ??
      (async () => {
        const connected = await connectOrSpawnServer({ dataDir: this.dataDir });
        return connected.client;
      });
  }

  async ensureConnected(): Promise<ServerRpcClient> {
    if (this.closed) {
      throw new Error("ACP daemon connection is closed.");
    }
    if (this.client?.isConnected()) {
      return this.client;
    }
    if (this.connecting) {
      return this.connecting;
    }
    const pending = this.openConnection().finally(() => {
      if (this.connecting === pending) {
        this.connecting = undefined;
      }
    });
    this.connecting = pending;
    return pending;
  }

  private async openConnection(): Promise<ServerRpcClient> {
    const client = await this.connector();
    if (this.closed) {
      client.close();
      throw new Error("ACP daemon connection is closed.");
    }
    this.detachClientListeners();
    this.pendingClient = client;
    this.unsubscribeNotification = client.onNotification((notification: JsonRpcNotification) => {
      for (const listener of this.notificationListeners) {
        listener(notification);
      }
    });
    this.unsubscribeDisconnect = client.onDisconnect((error: Error) => {
      if (this.client === client || this.pendingClient === client) {
        this.detachClientListeners();
        if (this.client === client) {
          this.client = undefined;
        }
        if (this.pendingClient === client) {
          this.pendingClient = undefined;
        }
      }
      for (const listener of this.disconnectListeners) {
        listener(error);
      }
    });
    try {
      await client.call(SERVER_INITIALIZE, {
        clientKind: "acp",
        clientId: this.clientId,
        ...(this.workspaceRoot ? { workspaceRoot: this.workspaceRoot } : {}),
      });
      for (const listener of this.connectedListeners) {
        await listener(client);
      }
      if (this.closed || this.pendingClient !== client || !client.isConnected()) {
        throw new Error("ACP daemon connection closed during initialization.");
      }
      this.pendingClient = undefined;
      this.client = client;
      return client;
    } catch (error) {
      if (this.client === client || this.pendingClient === client) {
        this.detachClientListeners();
      }
      if (this.client === client) {
        this.client = undefined;
      }
      if (this.pendingClient === client) {
        this.pendingClient = undefined;
      }
      client.close();
      throw error;
    }
  }

  private detachClientListeners(): void {
    this.unsubscribeNotification?.();
    this.unsubscribeNotification = undefined;
    this.unsubscribeDisconnect?.();
    this.unsubscribeDisconnect = undefined;
  }

  async call<Result = unknown>(method: string, params?: unknown): Promise<Result> {
    const client = await this.ensureConnected();
    return client.call<Result>(method, params);
  }

  onNotification(listener: ServerNotificationListener): () => void {
    this.notificationListeners.add(listener);
    return () => this.notificationListeners.delete(listener);
  }

  onDisconnect(listener: ServerDisconnectListener): () => void {
    this.disconnectListeners.add(listener);
    return () => this.disconnectListeners.delete(listener);
  }

  /**
   * Invoked during connection establishment (initial connect and reconnect) right after
   * `server.initialize` completes and before `ensureConnected()` / queued `call()`s resume.
   */
  onConnected(listener: AcpDaemonConnectedListener): () => void {
    this.connectedListeners.add(listener);
    return () => this.connectedListeners.delete(listener);
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.detachClientListeners();
    const current = this.client;
    const pending = this.pendingClient;
    this.client = undefined;
    this.pendingClient = undefined;
    current?.close();
    if (pending && pending !== current) {
      pending.close();
    }
    this.notificationListeners.clear();
    this.disconnectListeners.clear();
    this.connectedListeners.clear();
  }
}
