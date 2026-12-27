import {
  Client,
  LATEST_PROTOCOL_VERSION,
  StreamableHTTPClientTransport,
  type ClientCapabilities,
  type Transport,
  type Implementation,
  type ServerCapabilities,
} from "@modelcontextprotocol/client";
import {
  StdioClientTransport,
  type StdioServerParameters,
} from "@modelcontextprotocol/client/stdio";
import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/app-bridge";
import { z } from "zod";

import { DEFAULT_MCP_CLIENT_INFO } from "./config.js";
import {
  SPIRIT_ACCESS_KEY,
  SPIRIT_ACCESS_RESOLVE_METHOD,
  type McpAccessResolveResult,
} from "./access.js";
import { McpConnectionError } from "./errors.js";
import {
  McpExtensionServerUnavailableError,
  type McpExtensionTransportProvider,
} from "./extension-transport.js";
import { SPIRIT_PROVIDER_KEY } from "./provider.js";
import { SPIRIT_SESSION_KEY } from "./session.js";
import { SPIRIT_TOOL_CARD_KEY } from "./tool-card.js";
import {
  parseSpiritUiOpenParams,
  resolveSpiritUiOpen,
  SPIRIT_UI_EXPERIMENTAL_KEY,
  SPIRIT_UI_OPEN_METHOD,
  type ExtensionMcpServerOwnership,
  type McpUiOpener,
} from "./spirit-ui.js";
import type {
  McpClientInfo,
  ResolvedMcpServerConfig,
  ResolvedMcpStdioTransportConfig,
  ResolvedMcpTransportConfig,
} from "./types.js";

export const MCP_APPS_EXTENSION_ID = "io.modelcontextprotocol/ui";
export const MCP_APPS_RESOURCE_MIME_TYPE = RESOURCE_MIME_TYPE;

const SPIRIT_ACCESS_RESOLVE_RESULT = z.union([
  z.object({ skip: z.literal(true) }),
  z.object({
    skip: z.literal(false).optional(),
    requireConfirmation: z.literal(true).optional(),
    title: z.string().trim().min(1),
    primaryText: z.string().optional(),
    body: z.string().optional(),
    requestedApprovalLevel: z.enum(["default", "bypass-approval"]).optional(),
    notificationBody: z.string().trim().optional(),
    approvalToken: z
      .string()
      .refine((token) => token.trim().length > 0)
      .optional(),
  }),
]);

export type McpListToolsResult = Awaited<ReturnType<Client["listTools"]>>;
export type McpListResourcesResult = Awaited<ReturnType<Client["listResources"]>>;
export type McpListResourceTemplatesResult = Awaited<ReturnType<Client["listResourceTemplates"]>>;
export type McpListPromptsResult = Awaited<ReturnType<Client["listPrompts"]>>;
export type McpReadResourceResult = Awaited<ReturnType<Client["readResource"]>>;
export type McpGetPromptResult = Awaited<ReturnType<Client["getPrompt"]>>;
export type McpCallToolResult = Awaited<ReturnType<Client["callTool"]>>;
type McpSdkTransport = StdioClientTransport | StreamableHTTPClientTransport | Transport;
type McpConnectTransport = Parameters<Client["connect"]>[0];

export interface CreateMcpSdkClientOptions {
  onSpiritUiOpen?: (params: unknown) => Promise<Record<string, unknown>>;
  onToolsListChanged?: () => void;
  onResourcesListChanged?: () => void;
  mcpAppsUi?: boolean;
}

export function createMcpSdkClient(
  clientInfo: McpClientInfo = DEFAULT_MCP_CLIENT_INFO,
  options?: CreateMcpSdkClientOptions,
): Client {
  const capabilities: ClientCapabilities = {
    experimental: {
      [SPIRIT_UI_EXPERIMENTAL_KEY]: {},
      [SPIRIT_ACCESS_KEY]: {},
      [SPIRIT_PROVIDER_KEY]: {},
      [SPIRIT_SESSION_KEY]: {},
      [SPIRIT_TOOL_CARD_KEY]: {},
    },
    ...(options?.mcpAppsUi
      ? {
          extensions: {
            [MCP_APPS_EXTENSION_ID]: {
              mimeTypes: [MCP_APPS_RESOURCE_MIME_TYPE],
            },
          },
        }
      : {}),
  };
  const client = new Client(
    {
      name: clientInfo.name,
      version: clientInfo.version,
    },
    {
      capabilities,
    },
  );
  // Protocol option, not Client constructor — set after construct so spirit/ui/open
  // does not need a zod request schema from this isolated package.
  client.fallbackRequestHandler = async (request) => {
    if (request.method !== SPIRIT_UI_OPEN_METHOD) {
      throw new Error(`Unsupported MCP request: ${request.method}`);
    }
    if (!options?.onSpiritUiOpen) {
      return { kind: "unavailable", reason: "host-has-no-ui" };
    }
    return options.onSpiritUiOpen(request.params);
  };
  client.fallbackNotificationHandler = async (notification) => {
    if (notification.method === "notifications/tools/list_changed") {
      options?.onToolsListChanged?.();
    } else if (notification.method === "notifications/resources/list_changed") {
      options?.onResourcesListChanged?.();
    }
  };
  return client;
}

export interface SdkMcpConnectionSpiritUi {
  ownership?: ExtensionMcpServerOwnership;
  opener?: McpUiOpener;
}

export interface SdkMcpConnectionOptions extends SdkMcpConnectionSpiritUi {
  mcpAppsUi?: boolean;
  extensionTransports?: McpExtensionTransportProvider;
  onUnexpectedClose?: () => void;
  onToolsListChanged?: () => void;
  onResourcesListChanged?: () => void;
}

export class SdkMcpConnection {
  private readonly clientStore: Client;
  private transportStore: McpSdkTransport | undefined;
  private serverNameStore: string | undefined;
  private timeoutMsStore: number | undefined;
  private protocolVersionStore = LATEST_PROTOCOL_VERSION;
  private spiritUiStore: SdkMcpConnectionSpiritUi;
  private connectionGeneration = 0;
  private broken = false;
  private readonly onUnexpectedCloseCallback: (() => void) | undefined;
  private readonly extensionTransports: McpExtensionTransportProvider | undefined;

  constructor(
    clientInfo: McpClientInfo = DEFAULT_MCP_CLIENT_INFO,
    options: SdkMcpConnectionOptions = {},
  ) {
    this.spiritUiStore = {
      ...(options.ownership ? { ownership: options.ownership } : {}),
      ...(options.opener ? { opener: options.opener } : {}),
    };
    this.onUnexpectedCloseCallback = options.onUnexpectedClose;
    this.extensionTransports = options.extensionTransports;
    this.clientStore = createMcpSdkClient(clientInfo, {
      mcpAppsUi: options.mcpAppsUi === true,
      ...(options.onToolsListChanged ? { onToolsListChanged: options.onToolsListChanged } : {}),
      ...(options.onResourcesListChanged
        ? { onResourcesListChanged: options.onResourcesListChanged }
        : {}),
      onSpiritUiOpen: async (params) => {
        const parsed = parseSpiritUiOpenParams(params);
        return resolveSpiritUiOpen({
          ownership: this.spiritUiStore.ownership,
          opener: this.spiritUiStore.opener,
          viewId: parsed.viewId,
          ...(parsed.params === undefined ? {} : { params: parsed.params }),
        });
      },
    });
  }

  get client(): Client {
    return this.clientStore;
  }

  get connectedServer(): string | undefined {
    return this.serverNameStore;
  }

  get isConnected(): boolean {
    return this.transportStore !== undefined && !this.broken;
  }

  get serverCapabilities(): ServerCapabilities | undefined {
    return this.clientStore.getServerCapabilities();
  }

  get serverVersion(): Implementation | undefined {
    return this.clientStore.getServerVersion();
  }

  get instructions(): string | undefined {
    return this.clientStore.getInstructions();
  }

  get protocolVersion(): string {
    return this.protocolVersionStore;
  }

  setSpiritUi(spiritUi: SdkMcpConnectionSpiritUi): void {
    this.spiritUiStore = {
      ...(spiritUi.ownership ? { ownership: spiritUi.ownership } : {}),
      ...(spiritUi.opener ? { opener: spiritUi.opener } : {}),
    };
  }

  async connect(server: ResolvedMcpServerConfig, signal?: AbortSignal): Promise<void> {
    await this.close();
    signal?.throwIfAborted();
    this.broken = false;
    const generation = ++this.connectionGeneration;
    const transport = createTransport(server.transport, this.extensionTransports);
    this.timeoutMsStore = server.transport.timeoutMs;
    let handshakeCompleted = false;
    let closedDuringConnect = false;
    this.clientStore.onclose = () => {
      if (this.connectionGeneration !== generation) {
        return;
      }
      if (!handshakeCompleted) {
        closedDuringConnect = true;
        return;
      }
      if (this.transportStore !== transport) {
        return;
      }
      this.broken = true;
      this.transportStore = undefined;
      this.onUnexpectedCloseCallback?.();
    };

    try {
      await this.clientStore.connect(
        // @modelcontextprotocol/client's Transport signature includes optional hooks that diverge from our union.
        transport as unknown as McpConnectTransport,
        signal ? { ...this.requestOptions(), signal } : this.requestOptions(),
      );
    } catch (error) {
      this.connectionGeneration += 1;
      await safeCloseTransport(transport);
      this.broken = true;
      throw new McpConnectionError(`MCP server connection failed: ${server.name}`, {
        cause: error,
      });
    }

    if (this.connectionGeneration !== generation || closedDuringConnect) {
      this.connectionGeneration += 1;
      await safeCloseTransport(transport);
      this.broken = true;
      throw new McpConnectionError(`MCP server connection closed during handshake: ${server.name}`);
    }

    handshakeCompleted = true;
    this.transportStore = transport;
    this.serverNameStore = server.name;
    this.protocolVersionStore =
      this.clientStore.getNegotiatedProtocolVersion() ?? resolveProtocolVersion(transport);
  }

  async close(): Promise<void> {
    const transport = this.transportStore;
    // Advance generation before closing so any late SDK/stdio onclose callback
    // from this transport is ignored even after close() resolves or connect() starts.
    this.connectionGeneration += 1;
    this.transportStore = undefined;
    this.serverNameStore = undefined;
    this.timeoutMsStore = undefined;
    this.protocolVersionStore = LATEST_PROTOCOL_VERSION;
    this.broken = false;

    if (transport) {
      // Detach transport callbacks before closing so a late child-process exit from
      // this transport cannot invoke Client._onclose() after a subsequent reconnect.
      delete transport.onclose;
      delete transport.onerror;
      await transport.close();
    }
  }

  async listTools(): Promise<McpListToolsResult> {
    return this.clientStore.listTools(undefined, this.requestOptions());
  }

  async listResources(): Promise<McpListResourcesResult> {
    return this.clientStore.listResources(undefined, this.requestOptions());
  }

  async listResourceTemplates(): Promise<McpListResourceTemplatesResult> {
    return this.clientStore.listResourceTemplates(undefined, this.requestOptions());
  }

  async listPrompts(): Promise<McpListPromptsResult> {
    return this.clientStore.listPrompts(undefined, this.requestOptions());
  }

  async readResource(uri: string, signal?: AbortSignal): Promise<McpReadResourceResult> {
    return this.clientStore.readResource(
      { uri },
      signal ? { ...this.requestOptions(), signal } : this.requestOptions(),
    );
  }

  async getPrompt(
    name: string,
    args?: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<McpGetPromptResult> {
    return this.clientStore.getPrompt(
      {
        name,
        ...(args === undefined ? {} : { arguments: args }),
      },
      signal ? { ...this.requestOptions(), signal } : this.requestOptions(),
    );
  }

  /** `spirit/access/resolve`: resolves whether to skip approval or prompt with localized copy. */
  async resolveAccess(
    name: string,
    args: Record<string, unknown>,
    options?: { locale?: string; meta?: Record<string, unknown> },
  ): Promise<McpAccessResolveResult> {
    const locale = options?.locale?.trim() || "en-US";
    const result = await this.clientStore.request(
      {
        method: SPIRIT_ACCESS_RESOLVE_METHOD,
        params: {
          name,
          arguments: args,
          locale,
          ...(options?.meta ? { _meta: options.meta } : {}),
        },
      },
      SPIRIT_ACCESS_RESOLVE_RESULT,
      this.requestOptions(),
    );
    if (result.skip === true) {
      return { skip: true };
    }
    const body = result.body?.trim();
    return {
      skip: false,
      title: result.title.trim(),
      ...(result.requireConfirmation ? { requireConfirmation: true } : {}),
      ...(result.primaryText?.trim() ? { primaryText: result.primaryText } : {}),
      ...(body ? { body } : {}),
      ...(result.requestedApprovalLevel
        ? { requestedApprovalLevel: result.requestedApprovalLevel }
        : {}),
      ...(result.notificationBody ? { notificationBody: result.notificationBody } : {}),
      ...(result.approvalToken ? { approvalToken: result.approvalToken } : {}),
    };
  }

  async callTool(
    name: string,
    args?: Record<string, unknown>,
    options?: { timeoutMs?: number; meta?: Record<string, unknown> },
  ): Promise<McpCallToolResult> {
    return this.clientStore.callTool(
      {
        name,
        ...(args === undefined ? {} : { arguments: args }),
        ...(options?.meta ? { _meta: options.meta } : {}),
      },
      this.requestOptions(options?.timeoutMs),
    );
  }

  private requestOptions(timeoutMs = this.timeoutMsStore): { timeout: number } | undefined {
    return timeoutMs === undefined ? undefined : { timeout: timeoutMs };
  }
}

export function createTransport(
  config: ResolvedMcpTransportConfig,
  extensionTransports?: McpExtensionTransportProvider,
): McpSdkTransport {
  switch (config.type) {
    case "extension": {
      const target = { extensionId: config.extensionId, server: config.server };
      if (!extensionTransports?.isAvailable(target)) {
        throw new McpExtensionServerUnavailableError(target);
      }
      return extensionTransports.open(target);
    }
    case "stdio":
      return new StdioClientTransport(buildStdioServerParameters(config));
    case "http":
      return new StreamableHTTPClientTransport(
        new URL(config.url),
        Object.keys(config.headers).length > 0
          ? {
              requestInit: {
                headers: config.headers,
              },
            }
          : {},
      );
  }
}

function buildStdioServerParameters(
  config: ResolvedMcpStdioTransportConfig,
): StdioServerParameters {
  return {
    command: config.command,
    args: config.args,
    env: config.env,
    stderr: config.stderr,
    ...(config.cwd === undefined ? {} : { cwd: config.cwd }),
  };
}

async function safeCloseTransport(transport: McpSdkTransport): Promise<void> {
  try {
    await transport.close();
  } catch {
    return;
  }
}

function resolveProtocolVersion(transport: McpSdkTransport): string {
  if (transport instanceof StreamableHTTPClientTransport) {
    return transport.protocolVersion ?? LATEST_PROTOCOL_VERSION;
  }

  return LATEST_PROTOCOL_VERSION;
}
