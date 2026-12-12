import type { HostToolRequest } from "@spiritagent/api/tools";
import {
  createHostAutomationStore,
  formatTriggerLabel,
  normalizeAutomationTrigger,
  type HostAutomationTrigger,
} from "@spiritagent/automations";
import {
  CREATE_AUTOMATION_TOOL_NAME,
  type AutomationTriggerToolInput,
} from "@spiritagent/automations/automation-host-tool";

import type { ToolServiceContext } from "./tool-service-context.js";

export async function resolveAutomationTrigger(
  ctx: Pick<ToolServiceContext, "validateAutomationTrigger">,
  input: AutomationTriggerToolInput,
): Promise<HostAutomationTrigger> {
  if (ctx.validateAutomationTrigger) {
    return ctx.validateAutomationTrigger(input);
  }
  const normalized = normalizeAutomationTrigger(input);
  if (!normalized) {
    throw new Error("Invalid automation trigger.");
  }
  return normalized;
}

export async function executeCreateAutomation<QuestionSpec>(
  ctx: Pick<
    ToolServiceContext,
    | "spiritDataDir"
    | "getAutomationCreateDefaults"
    | "validateAutomationTrigger"
    | "onAutomationCreated"
  >,
  request: Extract<HostToolRequest<QuestionSpec>, { name: typeof CREATE_AUTOMATION_TOOL_NAME }>,
): Promise<string> {
  const defaults = ctx.getAutomationCreateDefaults?.();
  if (!defaults) {
    throw new Error("create_automation is only available in Desktop and Web workbench hosts.");
  }
  const store = createHostAutomationStore(ctx.spiritDataDir);
  const definition = await store.create({
    title: request.title,
    overview: request.overview,
    trigger: await resolveAutomationTrigger(ctx, request.trigger),
    workspaceRoot: defaults.workspaceRoot,
    modelRef: defaults.modelRef,
    ...(defaults.effort !== undefined ? { effort: defaults.effort } : {}),
    approvalLevel: request.approval_level,
    enabled: true,
  });
  ctx.onAutomationCreated?.(definition);
  return JSON.stringify({
    action: "create_automation",
    id: definition.id,
    title: definition.title,
    trigger: formatTriggerLabel(definition.trigger),
    workspace: definition.workspaceRoot,
  });
}
