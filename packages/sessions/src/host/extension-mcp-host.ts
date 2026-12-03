import type { ServerRpcClient } from "./server-connector.js";

/** Must match the daemon's protocol constants (packages/server/src/protocol/methods.ts). */
const ATTACH = "mcp.extensionHost.attach";
const SEND = "mcp.extensionHost.send";
const CLOSED = "mcp.extensionHost.closed";
const OPEN = "mcp.extensionHost.open";
const MESSAGE = "mcp.extensionHost.message";
const CLOSE = "mcp.extensionHost.close";

export interface ExtensionMcpHostTarget {
  extensionId: string;
  server: string;
}

/** A hosted MCP server instance; shaped like an MCP SDK `McpServer`. */
export interface ExtensionMcpHostServer {
  connect(transport: ExtensionMcpHostTransport): Promise<void>;
  close(): Promise<void>;
}

type JsonRpcMessage = Record<string, unknown>;

/** Server-side transport of one daemon channel, shaped like an MCP SDK `Transport`. */
export interface ExtensionMcpHostTransport {
  start(): Promise<void>;
  send(message: JsonRpcMessage): Promise<void>;
  close(): Promise<void>;
  onmessage?: (message: JsonRpcMessage) => void;
  onclose?: () => void;
  onerror?: (error: Error) => void;
}

interface Channel {
  transport: ExtensionMcpHostTransport;
  /** Messages that arrived before the server finished connecting. */
  pending: JsonRpcMessage[];
  server?: ExtensionMcpHostServer;
  closed: boolean;
}

export interface DesktopExtensionMcpHostOptions {
  listTargets(): Promise<ExtensionMcpHostTarget[]>;
  createServer(target: ExtensionMcpHostTarget): Promise<ExtensionMcpHostServer>;
  log?: (message: string) => void;
}

/**
 * Serves extension-hosted MCP servers to the daemon over the shared Desktop connection. Each
 * daemon channel is one MCP client connection and gets its own server instance; everything
 * ends when the connection drops, so tools never outlive the attached Desktop.
 */
export class DesktopExtensionMcpHost {
  private client: ServerRpcClient | undefined;
  private readonly channels = new Map<string, Channel>();
  private unsubscribe: (() => void) | undefined;

  constructor(private readonly options: DesktopExtensionMcpHostOptions) {}

  /** Binds to a new daemon connection and declares the served targets. */
  async attach(client: ServerRpcClient): Promise<void> {
    this.detach();
    this.client = client;
    const stopNotifications = client.onNotification((notification) =>
      this.handleNotification(notification.method, notification.params),
    );
    const stopDisconnect = client.onDisconnect(() => {
      if (this.client === client) this.detach();
    });
    this.unsubscribe = () => {
      stopNotifications();
      stopDisconnect();
    };
    await this.refresh();
  }

  /** Re-declares the served targets, for example after extensions changed. */
  async refresh(): Promise<void> {
    const client = this.client;
    if (!client) return;
    const servers = await this.options.listTargets();
    if (this.client === client) await client.call(ATTACH, { servers });
  }

  private detach(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.client = undefined;
    for (const channelId of this.channels.keys()) this.endChannel(channelId, false);
  }

  private handleNotification(method: string, rawParams: unknown): void {
    const params = (rawParams ?? {}) as Record<string, unknown>;
    const channelId = typeof params.channelId === "string" ? params.channelId : undefined;
    if (!channelId) return;
    if (method === OPEN) {
      const extensionId = params.extensionId;
      const server = params.server;
      if (typeof extensionId === "string" && typeof server === "string") {
        this.openChannel(channelId, { extensionId, server });
      }
    } else if (method === MESSAGE) {
      const channel = this.channels.get(channelId);
      const message = params.message;
      if (!channel || typeof message !== "object" || message === null) return;
      if (channel.server) channel.transport.onmessage?.(message as JsonRpcMessage);
      else channel.pending.push(message as JsonRpcMessage);
    } else if (method === CLOSE) {
      this.endChannel(channelId, false);
    }
  }

  private openChannel(channelId: string, target: ExtensionMcpHostTarget): void {
    const client = this.client;
    if (!client) return;
    const channel: Channel = {
      pending: [],
      closed: false,
      transport: {
        start: async () => {},
        send: async (message) => {
          if (channel.closed) throw new Error("The extension MCP channel is closed.");
          await client.call(SEND, { channelId, message });
        },
        close: async () => this.endChannel(channelId, true),
      },
    };
    this.channels.set(channelId, channel);
    void (async () => {
      try {
        const server = await this.options.createServer(target);
        if (channel.closed) {
          await server.close();
          return;
        }
        await server.connect(channel.transport);
        channel.server = server;
        for (const message of channel.pending.splice(0)) channel.transport.onmessage?.(message);
      } catch (error) {
        this.options.log?.(
          `[extension-mcp] ${target.extensionId}/${target.server} failed to start: ${error instanceof Error ? error.message : String(error)}`,
        );
        this.endChannel(channelId, true);
      }
    })();
  }

  private endChannel(channelId: string, notifyDaemon: boolean): void {
    const channel = this.channels.get(channelId);
    if (!channel || channel.closed) return;
    channel.closed = true;
    this.channels.delete(channelId);
    channel.transport.onclose?.();
    void channel.server?.close().catch(() => undefined);
    if (notifyDaemon) void this.client?.call(CLOSED, { channelId }).catch(() => undefined);
  }
}
