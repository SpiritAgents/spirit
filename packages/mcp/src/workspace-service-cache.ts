import path from "node:path";

import type {
  McpExtensionTransportProvider,
  McpExtraConfigProvider,
  McpService,
} from "@spiritagent/agent-core";

import { createHostMcpService, type WorkspaceMcpTrustScope } from "./mcp-config-source.js";

/** Per-workspace cache of host `McpService` instances (distinct from agent-core's server status store). */
export class WorkspaceMcpServiceCache {
  private readonly cache = new Map<string, McpService>();

  constructor(
    private readonly spiritDataDir: string,
    private readonly extraConfigs?: McpExtraConfigProvider,
    private readonly extensionTransports?: McpExtensionTransportProvider,
  ) {}

  forWorkspace(
    workspaceRoot: string,
    options?: {
      enableMcpApps?: boolean;
      includeWorkspace?: boolean;
      trust?: WorkspaceMcpTrustScope;
      /** A client may supply temporary servers even when file-backed workspace MCP is disabled. */
      isolatedSessionId?: string;
    },
  ): McpService {
    const resolvedRoot = path.resolve(workspaceRoot);
    const enableMcpApps = options?.enableMcpApps === true;
    const includeWorkspace = options?.includeWorkspace !== false;
    // When workspace config is excluded, session-scoped workspace trust can never apply, so
    // background sessions safely share the `no-ws` service instead of duplicating MCP servers.
    const effectiveTrust = includeWorkspace ? options?.trust : undefined;
    const key = `${resolvedRoot}|${enableMcpApps ? "mcp-apps" : "headless"}|${includeWorkspace ? "ws" : "no-ws"}\0${options?.isolatedSessionId ?? effectiveTrust?.sessionId ?? ""}`;
    let service = this.cache.get(key);
    if (!service) {
      service = createHostMcpService(
        resolvedRoot,
        this.spiritDataDir,
        includeWorkspace,
        {
          ...(this.extraConfigs ? { extraConfigs: this.extraConfigs } : {}),
          ...(this.extensionTransports ? { extensionTransports: this.extensionTransports } : {}),
          enableMcpApps,
        },
        effectiveTrust,
      );
      this.cache.set(key, service);
    }
    return service;
  }

  async refreshWorkspaceConfig(workspaceRoot: string): Promise<void> {
    const prefix = `${path.resolve(workspaceRoot)}|`;
    const targets: McpService[] = [];
    for (const [key, service] of this.cache.entries()) {
      if (key.startsWith(prefix)) {
        targets.push(service);
      }
    }
    await Promise.all(
      targets.map(async (service) => {
        const changed = await service.refreshConfig();
        if (changed) {
          service.startBackgroundRefreshInBackground(true);
        }
      }),
    );
  }

  async refreshAllConfigs(): Promise<void> {
    await Promise.all(
      [...this.cache.values()].map(async (service) => {
        const changed = await service.refreshConfig();
        if (changed) {
          service.startBackgroundRefreshInBackground(true);
        }
      }),
    );
  }

  async disposeWorkspace(workspaceRoot: string): Promise<void> {
    const prefix = `${path.resolve(workspaceRoot)}|`;
    await this.disposeMatching((key) => key.startsWith(prefix));
  }

  async disposeSession(sessionId: string): Promise<void> {
    await this.disposeMatching((key) => key.endsWith(`\0${sessionId}`));
  }

  private async disposeMatching(matches: (key: string) => boolean): Promise<void> {
    const toDispose: McpService[] = [];
    for (const [key, service] of this.cache.entries()) {
      if (matches(key)) {
        this.cache.delete(key);
        toDispose.push(service);
      }
    }
    await Promise.all(toDispose.map((service) => service.dispose()));
  }

  async disposeAll(): Promise<void> {
    const services = [...this.cache.values()];
    this.cache.clear();
    await Promise.all(services.map((service) => service.dispose()));
  }
}
