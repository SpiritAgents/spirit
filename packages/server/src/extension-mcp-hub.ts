import { randomUUID } from "node:crypto";

import {
  mcpExtensionServerKey,
  McpExtensionServerUnavailableError,
  type McpExtensionServerTarget,
  type McpExtensionTransportProvider,
} from "@spiritagent/agent-core";

/** One JSON-RPC message of an MCP connection, carried verbatim. */
type McpMessage = Record<string, unknown>;

/** Client-side transport surface the MCP SDK `Client` drives. */
interface ChannelTransport {
  start(): Promise<void>;
  send(message: McpMessage): Promise<void>;
  close(): Promise<void>;
  onmessage?: (message: McpMessage) => void;
  onclose?: () => void;
  onerror?: (error: Error) => void;
}

/** A client connection (Desktop) that serves extension MCP servers over the daemon socket. */
export interface ExtensionMcpRemoteHost {
  notify(method: string, params: unknown): void;
}

/** A server created in the daemon itself, for hosts without a separate UI process. */
export interface ExtensionMcpLocalServer {
  connect(transport: ChannelTransport): Promise<void>;
  close(): Promise<void>;
}

export const EXTENSION_MCP_OPEN = "mcp.extensionHost.open";
export const EXTENSION_MCP_MESSAGE = "mcp.extensionHost.message";
export const EXTENSION_MCP_CLOSE = "mcp.extensionHost.close";

class RemoteChannel implements ChannelTransport {
  onmessage?: (message: McpMessage) => void;
  onclose?: () => void;
  onerror?: (error: Error) => void;
  private closed = false;

  readonly key: string;

  constructor(
    readonly channelId: string,
    readonly host: ExtensionMcpRemoteHost,
    private readonly target: McpExtensionServerTarget,
    private readonly onClosed: (channel: RemoteChannel) => void,
  ) {
    this.key = mcpExtensionServerKey(target);
  }

  async start(): Promise<void> {
    this.host.notify(EXTENSION_MCP_OPEN, { channelId: this.channelId, ...this.target });
  }

  async send(message: McpMessage): Promise<void> {
    if (this.closed) throw new Error("The extension MCP channel is closed.");
    this.host.notify(EXTENSION_MCP_MESSAGE, { channelId: this.channelId, message });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.host.notify(EXTENSION_MCP_CLOSE, { channelId: this.channelId });
    this.end();
  }

  deliver(message: McpMessage): void {
    if (!this.closed) this.onmessage?.(message);
  }

  /** Ends the channel without notifying the host (it closed or went away). */
  end(): void {
    if (this.closed) return;
    this.closed = true;
    this.onClosed(this);
    this.onclose?.();
  }
}

/** In-process linked pair; messages are delivered asynchronously like a real transport. */
function createLinkedTransports(): [ChannelTransport, ChannelTransport] {
  let closed = false;
  const ends: ChannelTransport[] = [];
  const make = (index: 0 | 1): ChannelTransport => ({
    async start() {},
    async send(message) {
      if (closed) throw new Error("The extension MCP channel is closed.");
      queueMicrotask(() => ends[1 - index]?.onmessage?.(message));
    },
    async close() {
      if (closed) return;
      closed = true;
      for (const end of ends) end.onclose?.();
    },
  });
  ends.push(make(0), make(1));
  return [ends[0]!, ends[1]!];
}

/**
 * Daemon-side registry of extension-hosted MCP servers. A remote host (Desktop) attaches the
 * targets it serves over its client socket; each MCP client connection becomes one channel on
 * that socket. Targets a remote host does not serve may be served in-process.
 */
export class ExtensionMcpHub implements McpExtensionTransportProvider {
  private readonly remoteTargets = new Map<string, ExtensionMcpRemoteHost>();
  private readonly hostTargets = new Map<ExtensionMcpRemoteHost, Set<string>>();
  private readonly channels = new Map<string, RemoteChannel>();
  private localTargets = new Set<string>();
  private localFactory:
    | ((target: McpExtensionServerTarget) => Promise<ExtensionMcpLocalServer>)
    | undefined;
  private readonly listeners = new Set<(target: McpExtensionServerTarget) => void>();

  isAvailable(target: McpExtensionServerTarget): boolean {
    const key = mcpExtensionServerKey(target);
    return this.remoteTargets.has(key) || this.localTargets.has(key);
  }

  open(target: McpExtensionServerTarget): ChannelTransport {
    const key = mcpExtensionServerKey(target);
    const host = this.remoteTargets.get(key);
    if (host) {
      const channel = new RemoteChannel(randomUUID(), host, target, (ended) => {
        if (this.channels.get(ended.channelId) === ended) this.channels.delete(ended.channelId);
      });
      this.channels.set(channel.channelId, channel);
      return channel;
    }
    const factory = this.localFactory;
    if (!factory || !this.localTargets.has(key)) {
      throw new McpExtensionServerUnavailableError(target);
    }
    return this.openLocal(target, factory);
  }

  private openLocal(
    target: McpExtensionServerTarget,
    factory: (target: McpExtensionServerTarget) => Promise<ExtensionMcpLocalServer>,
  ): ChannelTransport {
    const [client, serverSide] = createLinkedTransports();
    let server: ExtensionMcpLocalServer | undefined;
    const start = client.start.bind(client);
    client.start = async () => {
      server = await factory(target);
      await server.connect(serverSide);
      await start();
    };
    const close = client.close.bind(client);
    client.close = async () => {
      await close();
      await server?.close().catch(() => undefined);
    };
    return client;
  }

  onAvailabilityChange(listener: (target: McpExtensionServerTarget) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Replaces the targets a remote host serves; the latest attachment of a target wins. */
  attachRemoteHost(host: ExtensionMcpRemoteHost, targets: readonly McpExtensionServerTarget[]) {
    const changed: McpExtensionServerTarget[] = [];
    const next = new Set(targets.map(mcpExtensionServerKey));
    for (const key of this.hostTargets.get(host) ?? []) {
      if (!next.has(key) && this.remoteTargets.get(key) === host) {
        this.remoteTargets.delete(key);
        changed.push(parseKey(key));
      }
    }
    for (const target of targets) {
      const key = mcpExtensionServerKey(target);
      const previous = this.remoteTargets.get(key);
      if (previous !== host) {
        if (previous) this.hostTargets.get(previous)?.delete(key);
        this.remoteTargets.set(key, host);
        changed.push(target);
      }
    }
    this.hostTargets.set(host, next);
    this.closeChannels((channel) => channel.host === host && !next.has(channel.key));
    this.notify(changed);
  }

  /** A remote host went away: its targets become unavailable and its channels close. */
  detachRemoteHost(host: ExtensionMcpRemoteHost): void {
    const changed: McpExtensionServerTarget[] = [];
    for (const key of this.hostTargets.get(host) ?? []) {
      if (this.remoteTargets.get(key) === host) {
        this.remoteTargets.delete(key);
        changed.push(parseKey(key));
      }
    }
    this.hostTargets.delete(host);
    this.closeChannels((channel) => channel.host === host);
    this.notify(changed);
  }

  /** Targets served in-process when no remote host serves them. */
  setLocalTargets(
    targets: readonly McpExtensionServerTarget[],
    factory: (target: McpExtensionServerTarget) => Promise<ExtensionMcpLocalServer>,
  ): void {
    const next = new Set(targets.map(mcpExtensionServerKey));
    const changed = [...new Set([...next, ...this.localTargets])]
      .filter((key) => next.has(key) !== this.localTargets.has(key))
      .map(parseKey);
    this.localTargets = next;
    this.localFactory = factory;
    this.notify(changed);
  }

  /** A message from a remote host for one of its channels. */
  deliverFromHost(host: ExtensionMcpRemoteHost, channelId: string, message: unknown): void {
    const channel = this.channels.get(channelId);
    if (!channel || channel.host !== host) {
      throw new Error("Unknown extension MCP channel.");
    }
    if (typeof message !== "object" || message === null || Array.isArray(message)) {
      throw new Error("Extension MCP messages must be JSON-RPC objects.");
    }
    channel.deliver(message as McpMessage);
  }

  /** The remote host closed one channel (its server instance ended). */
  closedByHost(host: ExtensionMcpRemoteHost, channelId: string): void {
    const channel = this.channels.get(channelId);
    if (channel && channel.host === host) channel.end();
  }

  private closeChannels(predicate: (channel: RemoteChannel) => boolean): void {
    for (const channel of this.channels.values()) {
      if (predicate(channel)) channel.end();
    }
  }

  private notify(targets: readonly McpExtensionServerTarget[]): void {
    for (const target of targets) {
      for (const listener of this.listeners) listener(target);
    }
  }
}

function parseKey(key: string): McpExtensionServerTarget {
  const [extensionId = "", server = ""] = key.split("\u0000");
  return { extensionId, server };
}
