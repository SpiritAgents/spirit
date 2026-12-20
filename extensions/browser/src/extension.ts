import type {
  SpiritDesktopOpenLinkContext,
  SpiritDesktopPageRequestContext,
  SpiritDesktopTabsHost,
  SpiritExtensionContext,
  SpiritExtensionMcpServerContext,
} from "@spiritagent/extension-sdk";
import { normalizeBrowserUrl } from "./browser-url.js";
import { createLocalListenersScanner, type LocalListenersScanner } from "./local-listeners.js";
import { BROWSER_MCP_SERVER_NAME, createBrowserMcpServer } from "./mcp/browser-mcp-server.js";

const BROWSER_TAB_ID = "browser";
const DEVTOOLS_WIDTH_KEY = "devtools-width";
const DEVTOOLS_MIN_WIDTH_PX = 200;

export interface BrowserExtensionDependencies {
  scanner?: LocalListenersScanner;
  warmUpScanner?: boolean;
}

export function createBrowserExtension(
  context: SpiritExtensionContext,
  dependencies: BrowserExtensionDependencies = {},
) {
  const scanner =
    dependencies.scanner ??
    createLocalListenersScanner({
      warmUp: dependencies.warmUpScanner ?? false,
      log: context.log,
    });

  async function openUrlInBrowserTab(
    tabs: SpiritDesktopTabsHost,
    rawUrl: string,
    options?: { preferInstanceId?: string },
  ): Promise<boolean> {
    const url = normalizeBrowserUrl(rawUrl);
    if (!url) {
      return false;
    }
    await tabs.open({
      contributionId: BROWSER_TAB_ID,
      reuse: "vacant",
      ...(options?.preferInstanceId ? { preferInstanceId: options.preferInstanceId } : {}),
      initialParams: { url },
    });
    return true;
  }

  return {
    mcpServers: {
      [BROWSER_MCP_SERVER_NAME]: ({ host, product }: SpiritExtensionMcpServerContext) =>
        createBrowserMcpServer({ host, product }),
    },
    async onOpenLink(input: SpiritDesktopOpenLinkContext): Promise<boolean> {
      return openUrlInBrowserTab(
        input.host.tabs,
        input.url,
        input.sourceTabId ? { preferInstanceId: input.sourceTabId } : undefined,
      );
    },
    async onTabRequest(input: SpiritDesktopPageRequestContext): Promise<unknown> {
      if (input.method === "listLocalListeners") {
        return scanner.list();
      }
      if (input.method === "scanLocalListeners") {
        const endpoints = await scanner.scan((item) => {
          if (input.signal.aborted) {
            return;
          }
          input.host.tabs.emit(input.instanceId, "local-listener-found", item);
        });
        if (!input.signal.aborted) {
          input.host.tabs.emit(input.instanceId, "local-listeners-done");
        }
        return endpoints;
      }
      if (input.method === "openUrlInNewTab") {
        const url = (input.params as { url?: unknown } | undefined)?.url;
        if (typeof url !== "string") {
          throw new Error("A URL string is required.");
        }
        return openUrlInBrowserTab(input.host.tabs, url);
      }
      if (input.method === "getLayout") {
        return input.settings.getAll();
      }
      if (input.method === "setLayout") {
        const values = input.params as Record<string, unknown> | undefined;
        if (!values || typeof values !== "object") {
          throw new Error("Layout preferences are required.");
        }
        const width = values[DEVTOOLS_WIDTH_KEY];
        if (width === undefined) {
          return input.settings.getAll();
        }
        if (typeof width !== "number" || !Number.isFinite(width) || width < DEVTOOLS_MIN_WIDTH_PX) {
          throw new Error("Invalid DevTools width preference.");
        }
        return input.settings.setAll({ [DEVTOOLS_WIDTH_KEY]: Math.round(width) });
      }
      throw new Error(`Unknown Browser page request: ${input.method}`);
    },
    dispose(): void {},
  };
}

export function activate(context: SpiritExtensionContext) {
  return createBrowserExtension(context);
}
