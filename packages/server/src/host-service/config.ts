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
      const result = await executeHostModelCommand(method, params, ctx.spiritDataDir, {
        ...(ctx.sessions?.providerRuntime ? { providerRuntime: ctx.sessions.providerRuntime } : {}),
        onProvidersChanged: (change) => ctx.notifyProvidersChanged(change),
      });
      if (method === "host.replaceConfig" || method === "host.updateConfig") {
        void ctx.sessions?.workspaceCatalog?.notifyIfChanged().catch(() => {});
      }
      return result;
    },
  ]),
);
