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

/** An extension-hosted MCP server instantiated inside the Daemon's HostExtensionManager. */
export interface ExtensionMcpLocalServer {
  connect(transport: ChannelTransport): Promise<void>;
  close(): Promise<void>;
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
 * Daemon-side registry of extension-hosted MCP servers. Every `extension`-transport MCP server
 * runs directly inside the Daemon's single `HostExtensionManager` and receives a capability-routed
 * reverse-RPC host proxy (failing cleanly with `HostCapabilityUnavailableError` if a required
 * client capability such as `webViews` is not attached).
 */
export class ExtensionMcpHub implements McpExtensionTransportProvider {
  private localTargets = new Set<string>();
  private localFactory:
    | ((target: McpExtensionServerTarget) => Promise<ExtensionMcpLocalServer>)
    | undefined;
  private readonly listeners = new Set<(target: McpExtensionServerTarget) => void>();

  isAvailable(target: McpExtensionServerTarget): boolean {
    return this.localTargets.has(mcpExtensionServerKey(target));
  }

  open(target: McpExtensionServerTarget): ChannelTransport {
    const key = mcpExtensionServerKey(target);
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

  /** Replaces the set of extension-hosted MCP targets served in-process by the Daemon. */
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
