import { resolveDaemonUiLocale } from "../daemon-locale.js";
import { executeHostModelCommand } from "../model-commands.js";
import type { HostRpcHandlerMap } from "./types.js";

const CONFIG_METHODS = [
  "host.getConfig",
  "host.validateConfig",
  "host.replaceConfig",
  "host.updateConfig",
] as const;

export const configHandlers: HostRpcHandlerMap = Object.fromEntries(
  CONFIG_METHODS.map((method) => [
    method,
    async (params, ctx) => {
      const isMutation = method === "host.replaceConfig" || method === "host.updateConfig";
      const previousLocale = isMutation ? resolveDaemonUiLocale(ctx.spiritDataDir) : undefined;
      const result = await executeHostModelCommand(method, params, ctx.spiritDataDir, {
        ...(ctx.sessions?.providerRuntime ? { providerRuntime: ctx.sessions.providerRuntime } : {}),
        onProvidersChanged: (change) => ctx.notifyProvidersChanged(change),
      });
      if (isMutation) {
        void ctx.sessions?.workspaceCatalog?.notifyIfChanged().catch(() => {});
        if (resolveDaemonUiLocale(ctx.spiritDataDir) !== previousLocale) {
          await ctx.getExtensionRuntime().manager.refreshContributionPoints();
        }
      }
      return result;
    },
  ]),
);
