import { fromJsonSchema } from "@modelcontextprotocol/server";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/server/validators/ajv";
import {
  normalizeAutomationTrigger,
  type AutomationExtensionTrigger,
  type AutomationTrigger,
  type AutomationTriggerInput,
} from "@spiritagent/automations";

type JsonObject = AutomationExtensionTrigger["config"];
export type CreateAutomationApprovalLevel = "default" | "bypass-approval";
export type AutomationTriggerValidator = (
  input: AutomationTriggerInput,
) => Promise<AutomationTrigger>;
export type AutomationTriggerToolContribution = {
  kind: string;
  inputSchema: JsonObject;
};

export const CREATE_AUTOMATION_TOOL_NAME = "create_automation";

const AUTOMATION_TITLE_MAX_CHARS = 80;

export function deriveAutomationTitle(overview: string, explicitTitle?: string): string {
  const trimmedExplicit = explicitTitle?.trim();
  if (trimmedExplicit) {
    return trimmedExplicit;
  }
  const firstLine = overview.trim().split(/\r?\n/u)[0]?.trim() ?? "";
  if (!firstLine) {
    throw new Error("create_automation requires a non-empty overview or title.");
  }
  return [...firstLine].length > AUTOMATION_TITLE_MAX_CHARS
    ? [...firstLine].slice(0, AUTOMATION_TITLE_MAX_CHARS).join("")
    : firstLine;
}

export function parseCreateAutomationApprovalLevel(value: unknown): CreateAutomationApprovalLevel {
  if (value === undefined || value === "default") return "default";
  if (value === "bypass-approval") return value;
  throw new Error("Invalid approval_level for create_automation.");
}

export function parseCreateAutomationTrigger(value: unknown): AutomationTriggerInput {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const candidate = value as Record<string, unknown>;
    if (
      typeof candidate.kind === "string" &&
      candidate.kind.startsWith("extension:") &&
      ("label" in candidate || "state" in candidate)
    ) {
      throw new Error("Extension trigger inputs cannot include label or state.");
    }
  }
  const normalized = normalizeAutomationTrigger(value);
  if (normalized) {
    return normalized;
  }
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    if (
      typeof record.kind === "string" &&
      record.kind.startsWith("extension:") &&
      record.config !== null &&
      typeof record.config === "object" &&
      !Array.isArray(record.config) &&
      Object.keys(record).every((key) => key === "kind" || key === "config")
    ) {
      return {
        kind: record.kind as `extension:${string}`,
        config: record.config as JsonObject,
      };
    }
  }
  throw new Error("Invalid automation trigger.");
}

export function parseCreateAutomationTriggerInput(
  parsed: Record<string, unknown>,
): AutomationTriggerInput {
  if (parsed.trigger === undefined) {
    throw new Error("create_automation is missing trigger.");
  }
  return parseCreateAutomationTrigger(parsed.trigger);
}

export type CreateAutomationPreviewInput = {
  title: string;
  overview: string;
  trigger: AutomationTrigger;
  approval_level: CreateAutomationApprovalLevel;
};

export async function previewCreateAutomationFromArguments(
  args: Record<string, unknown>,
  validate: AutomationTriggerValidator,
): Promise<CreateAutomationPreviewInput> {
  const overview = typeof args.overview === "string" ? args.overview : "";
  if (!overview.trim()) {
    throw new Error("create_automation requires a non-empty overview or title.");
  }
  const approvalLevel = parseCreateAutomationApprovalLevel(args.approval_level);
  const explicitTitle = typeof args.title === "string" ? args.title : undefined;
  const input = parseCreateAutomationTriggerInput(args);
  const trigger = await validate(input);
  return {
    title: deriveAutomationTitle(overview, explicitTitle),
    overview: overview.trim(),
    trigger,
    approval_level: approvalLevel,
  };
}

const TIME_TRIGGER_SCHEMA: JsonObject = {
  type: "object",
  properties: {
    kind: { type: "string", const: "time" },
    schedule: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["hourly", "daily", "weekly"] },
        hour: { type: "integer", minimum: 0, maximum: 23 },
        minute: { type: "integer", minimum: 0, maximum: 59 },
        weekday: { type: "integer", minimum: 0, maximum: 6 },
      },
      required: ["kind"],
      additionalProperties: false,
    },
  },
  required: ["kind", "schedule"],
  additionalProperties: false,
};

export function createAutomationContributedTool(
  contributions: readonly AutomationTriggerToolContribution[] = [],
) {
  return {
    name: CREATE_AUTOMATION_TOOL_NAME,
    description:
      "Create an automation that runs an agent turn with your prompt on the current workspace. " +
      "Triggers may be time-based or provided by installed extensions. Use when the user asks to automate recurring work or react to trigger events.",
    inputSchema: {
      type: "object",
      properties: {
        overview: {
          type: "string",
          description:
            "Agent prompt executed on each run. Write a self-contained instruction the automation agent can follow without extra context.",
        },
        title: {
          type: "string",
          description:
            "Short list title shown in the Automations UI. Optional; defaults to the first line of overview (max 80 characters).",
        },
        approval_level: {
          type: "string",
          enum: ["default", "bypass-approval"],
          description:
            "Approval policy when the automation runs. default: normal tool approval prompts; bypass-approval: skip high-risk approval prompts for that automation run. Omit to use default.",
        },
        trigger: {
          type: "object",
          description: "Trigger definition. Use one of the listed kinds and its matching schema.",
          oneOf: [
            TIME_TRIGGER_SCHEMA,
            ...contributions.map((contribution) => ({
              type: "object",
              properties: {
                kind: { type: "string", const: contribution.kind },
                config: contribution.inputSchema,
              },
              required: ["kind", "config"],
              additionalProperties: false,
            })),
          ],
        },
      },
      required: ["overview", "trigger"],
      additionalProperties: false,
    } satisfies JsonObject,
  };
}

// The SDK's default Ajv instance retains every compiled schema. Each version
// should live only as long as its registered tool and any calls in flight.
export function compileAutomationSchema(
  schema: ReturnType<typeof createAutomationContributedTool>["inputSchema"],
) {
  return fromJsonSchema<Record<string, unknown>>(
    schema as Parameters<typeof fromJsonSchema>[0],
    new AjvJsonSchemaValidator(),
  );
}
