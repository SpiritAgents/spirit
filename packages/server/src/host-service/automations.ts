import type { AutomationTasksApi } from "@spiritagent/extension-sdk/automation";

import { optionalBoolean, requireNonEmptyString } from "./params.js";
import type { HostHandlerContext, HostRpcHandlerMap } from "./types.js";

async function tasks(ctx: HostHandlerContext): Promise<AutomationTasksApi> {
  const runtime = ctx.getExtensionRuntime();
  await runtime.ensureSeeded();
  const api = await runtime.manager.resolveApi<AutomationTasksApi>(
    "automation.tasks",
    "^1.0.0",
    ctx.getExtensionHostBridge().createUnboundHostProxy(ctx.caller?.clientId),
  );
  if (!api)
    throw new Error(
      "Automation is unavailable. Enable an extension that provides automation.tasks.",
    );
  return api;
}

export const automationHandlers: HostRpcHandlerMap = {
  "host.listAutomations": async (_params, ctx) => ({ items: await (await tasks(ctx)).list() }),
  "host.toggleAutomation": async (params, ctx) => {
    const selector = requireNonEmptyString(params, "id");
    const enabled = optionalBoolean(params, "enabled");
    return (await tasks(ctx)).toggle(selector, enabled);
  },
  "host.runAutomation": async (params, ctx) => {
    const selector = requireNonEmptyString(params, "id");
    return (await tasks(ctx)).run(selector);
  },
};
