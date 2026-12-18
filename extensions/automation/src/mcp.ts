import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { McpServer } from "@modelcontextprotocol/server";
import { formatTimeOfDay, formatTriggerLabel } from "@spiritagent/automations";
import {
  readSpiritApprovalToken,
  readSpiritSessionContext,
  SPIRIT_ACCESS_KEY,
  SPIRIT_TOOL_CARD_KEY,
  SPIRIT_ACCESS_RESOLVE_METHOD,
  type SpiritExtensionMcpServerContext,
  type SpiritMcpAccessResolveResult,
} from "@spiritagent/extension-sdk";

import {
  compileAutomationSchema,
  createAutomationContributedTool,
  previewCreateAutomationFromArguments,
  type AutomationTriggerToolContribution,
  type CreateAutomationPreviewInput,
} from "./create-automation.js";
import { resolveLocale, resources } from "./locales.js";
import type { AutomationTasks } from "./tasks.js";
import { automationToolCard } from "./tool-card.js";
import type { TriggerRegistry } from "./triggers/index.js";

type Args = Record<string, unknown>;

function interpolate(template: string, values: Record<string, string>) {
  return template.replace(/\{\{([\w.]+)\}\}/gu, (token, key: string) => values[key] ?? token);
}

export function automationApproval(
  input: CreateAutomationPreviewInput,
  locale: string,
  productName: string,
) {
  const copy = resources[resolveLocale(locale)].translation;
  const titles = copy.approval.title;
  const { trigger, title } = input;
  function headline() {
    if (trigger.kind !== "time") {
      return interpolate(titles.createAutomationWithTrigger, { title, trigger: trigger.label });
    }
    const { schedule } = trigger;
    if (schedule.kind === "hourly") return interpolate(titles.createAutomationHourly, { title });
    const time = formatTimeOfDay(schedule.hour, schedule.minute);
    if (schedule.kind === "daily")
      return interpolate(titles.createAutomationDaily, { title, time });
    const weekday = copy.automations.schedule[`weekday${schedule.weekday}`];
    return interpolate(titles.createAutomationWeekly, { title, weekday, time });
  }
  return {
    title: headline(),
    body: input.overview,
    requestedApprovalLevel: input.approval_level,
    notificationBody: interpolate(copy.notification.approval.body.createAutomation, {
      "product.name": productName,
      title,
    }),
  };
}

/** One compiled input contract for all MCP connections of an activation. */
export function createAutomationMcpTool() {
  let definition = createAutomationContributedTool();
  let schema = compileAutomationSchema(definition.inputSchema);
  const listeners = new Set<() => void>();
  return {
    name: definition.name,
    description: definition.description,
    get inputSchema() {
      return schema;
    },
    update(contributions: readonly AutomationTriggerToolContribution[]) {
      const next = createAutomationContributedTool(contributions);
      if (isDeepStrictEqual(next.inputSchema, definition.inputSchema)) return;
      schema = compileAutomationSchema(next.inputSchema);
      definition = next;
      for (const listener of listeners) listener();
    },
    onChange(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

// Providers can return equivalent JSON objects with different key order.
function approvalDigest(value: unknown): string {
  const json = JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );
  return createHash("sha256").update(json).digest("base64url");
}

export function createAutomationMcpServer(
  context: SpiritExtensionMcpServerContext,
  tasks: Pick<AutomationTasks, "save" | "validate">,
  triggers: Pick<TriggerRegistry, "registrationGeneration">,
  definition: ReturnType<typeof createAutomationMcpTool>,
) {
  const { host, signal } = context;
  signal.throwIfAborted();
  const copy = (locale: string) => resources[resolveLocale(locale)].translation;
  const server = new McpServer(
    {
      name: "automation",
      title: copy(context.locale).mcp.automation.displayName,
      version: "1.0.0",
    },
    { capabilities: { tools: { listChanged: true } } },
  );
  async function prepare(args: Args, meta: unknown, locale: string) {
    signal.throwIfAborted();
    const caller = readSpiritSessionContext(meta);
    if (!caller) throw new Error("Missing caller session context for create_automation.");
    const session = await host.sessions.get(caller.sessionId);
    if (!session) throw new Error(`Unknown session: ${caller.sessionId}`);
    const model = await host.models.getDefault("secondary");
    if (!model) throw new Error(copy(locale).error.secondaryLanguageModelNotConfigured);
    let generation: string | undefined;
    const preview = await previewCreateAutomationFromArguments(args, (input) => {
      if (input.kind !== "time") generation = triggers.registrationGeneration(input.kind);
      return tasks.validate(input, locale);
    });
    const defaults = { workspaceRoot: session.workspaceRoot, ...model };
    // Retain no pending approvals on the server. Recompute the same decision
    // from the current session, defaults and normalized provider result.
    const approvalToken = `${locale}:${approvalDigest({ caller, defaults, preview, generation })}`;
    return { preview, defaults, approvalToken, generation };
  }

  const tool = server.registerTool(
    definition.name,
    {
      description: definition.description,
      inputSchema: definition.inputSchema,
      annotations: { openWorldHint: false, destructiveHint: false, idempotentHint: false },
      _meta: {
        [SPIRIT_ACCESS_KEY]: { perCall: true },
        [SPIRIT_TOOL_CARD_KEY]: automationToolCard,
      },
    },
    async (args: Args, ctx) => {
      const meta = ctx.mcpReq["_meta"];
      const approved = readSpiritApprovalToken(meta);
      const locale = approved?.split(":", 1)[0] || context.locale;
      const { preview, defaults, approvalToken, generation } = await prepare(args, meta, locale);
      signal.throwIfAborted();
      if (
        (approved !== undefined && approved !== approvalToken) ||
        (preview.trigger.kind !== "time" &&
          generation !== triggers.registrationGeneration(preview.trigger.kind))
      ) {
        throw new Error("Automation details changed. Request approval again before creating it.");
      }
      const task = await tasks.save({
        ...defaults,
        title: preview.title,
        overview: preview.overview,
        trigger: preview.trigger,
        approvalLevel: preview.approval_level,
        enabled: true,
      });
      const payload = {
        action: definition.name,
        id: task.id,
        title: task.title,
        trigger: formatTriggerLabel(task.trigger),
        workspace: task.workspaceRoot,
      };
      return {
        content: [{ type: "text" as const, text: JSON.stringify(payload) }],
        structuredContent: payload,
      };
    },
  );

  server.server.fallbackRequestHandler = async (
    request,
    ctx,
  ): Promise<SpiritMcpAccessResolveResult> => {
    const params = request.params;
    if (request.method !== SPIRIT_ACCESS_RESOLVE_METHOD || params?.name !== definition.name) {
      throw new Error(`Unsupported request: ${request.method}`);
    }
    const result = await definition.inputSchema["~standard"].validate(params.arguments);
    if (result.issues) {
      throw new Error(
        `Invalid arguments for create_automation: ${result.issues.map((issue) => issue.message).join(", ")}`,
      );
    }
    const locale = typeof params.locale === "string" ? params.locale : context.locale;
    const { preview, approvalToken } = await prepare(
      result.value,
      params["_meta"] ?? ctx.mcpReq["_meta"],
      locale,
    );
    return { ...automationApproval(preview, locale, context.product.name), approvalToken };
  };

  const unsubscribe = definition.onChange(() => {
    if (signal.aborted) return;
    tool.update({ paramsSchema: definition.inputSchema });
  });
  signal.addEventListener("abort", unsubscribe, { once: true });
  const close = server.close.bind(server);
  server.close = async () => {
    signal.removeEventListener("abort", unsubscribe);
    unsubscribe();
    await close();
  };
  return server;
}
