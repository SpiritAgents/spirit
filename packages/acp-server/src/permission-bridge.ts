import type {
  AskQuestionsRequest,
  AskQuestionsResult,
  JsonValue,
  RuntimeApprovalDecision,
  RuntimePendingApproval,
} from "@spiritagent/agent-core";
import type { AgentSideConnection } from "@agentclientprotocol/sdk";
import type * as schema from "@agentclientprotocol/sdk";
import { resolveLocalizedToolCardHeadline } from "@spiritagent/provider/tool-card";
import { mapToolNameToKind } from "./tool-call-mapper.js";
import { buildApprovalPromptText } from "./approval-text.js";

export interface WorkspaceTrustRequestPayload {
  workspaceRoot: string;
  contentHash: string;
  hashChanged: boolean;
  hooks: Array<{ event: string; command: string; resolvedPath: string }>;
  mcp?: {
    contentHash: string;
    hashChanged: boolean;
    items: Array<{ name: string; transport: string; detail: string; sourcePath: string }>;
  };
}

export type WorkspaceTrustDecision = "allowOnce" | "deny" | "alwaysTrust";

export async function handleApprovalRequest(
  connection: AgentSideConnection,
  sessionId: string,
  approval: RuntimePendingApproval<JsonValue>,
): Promise<RuntimeApprovalDecision> {
  try {
    const callId = approval.toolCallId ?? `approval_${Date.now()}`;
    const toolCallId = approval.subagentSessionId
      ? `${approval.subagentSessionId}:${callId}`
      : callId;
    const kind = mapToolNameToKind(approval.toolName);

    const { title, body } = buildApprovalPromptText(approval.prompt, approval.toolName);
    const options = buildPermissionOptions(approval);
    // Reconstruct structured previews from the authorized operation. Opaque
    // tool inputs can contain private host metadata or provider-specific fields.
    const operation = approval.prompt.request;
    const preview =
      operation && "fileDiffPreview" in operation ? operation.fileDiffPreview : undefined;

    const response = await connection.requestPermission({
      sessionId,
      toolCall: {
        toolCallId,
        title:
          approval.toolName === "external"
            ? (resolveLocalizedToolCardHeadline(
                approval.hostUi?.providerTool?.headlines,
                "en-US",
              ) ?? title)
            : title,
        kind: kind as schema.ToolKind,
        status: "pending",
        ...(operation?.kind === "shell"
          ? { rawInput: { command: operation.command, terminal: operation.terminal } }
          : {}),
        content: [
          {
            type: "content",
            content: {
              type: "text",
              text: body || `Tool ${approval.toolName} requires permission.`,
            },
          },
          ...(preview
            ? [
                {
                  type: "diff" as const,
                  path: preview.path,
                  oldText: preview.original,
                  newText: preview.modified,
                },
              ]
            : []),
        ],
      },
      options,
    });

    return mapPermissionResponse(response, options);
  } catch (error) {
    console.error("[acp-server] Permission request failed:", error);
    return { kind: "deny", resultText: "Permission request failed." };
  }
}

const skipped = { status: "skipped" } as const;

async function askForm(
  connection: AgentSideConnection,
  sessionId: string,
  request: AskQuestionsRequest,
  toolCallId: string,
): Promise<AskQuestionsResult> {
  // Generate field keys so arbitrary question IDs cannot collide with companion fields.
  const properties: Record<string, schema.ElicitationPropertySchema> = {};
  const fields = request.questions.map((question, index) => {
    const key = "q" + index;
    const options = question.options?.map(({ id, label, summary }) => ({
      const: id,
      title: summary ? label + " — " + summary : label,
    }));
    const title = question.title;
    const custom =
      options?.length && question.allowCustomText !== false ? key + "_other" : undefined;
    properties[key] = !options?.length
      ? { type: "string", title }
      : question.allowMultiple
        ? { type: "array", title, items: { anyOf: options } }
        : { type: "string", title, oneOf: options };
    if (custom) properties[custom] = { type: "string", title: title + " (Additional Details)" };
    return { question, key, custom };
  });
  const result = await connection.unstable_createElicitation({
    mode: "form",
    sessionId,
    toolCallId,
    message: request.title || "Agent needs input",
    requestedSchema: { type: "object", properties },
  });
  if (result.action !== "accept" || !result.content) return skipped;
  const content = result.content;
  if (Object.keys(content).some((key) => !Object.hasOwn(properties, key))) return skipped;
  const answers = [];
  for (const { question, key, custom } of fields) {
    const value = content[key];
    const choices = question.options;
    const text = custom ? content[custom] : !choices?.length ? value : undefined;
    if (text !== undefined && typeof text !== "string") return skipped;
    let selectedOptionIds: string[] = [];
    if (choices?.length && value !== undefined) {
      if (question.allowMultiple && Array.isArray(value)) selectedOptionIds = value;
      else if (!question.allowMultiple && typeof value === "string") selectedOptionIds = [value];
      else return skipped;
      if (selectedOptionIds.length === 1) {
        const [selected] = selectedOptionIds;
        if (!choices.some((option) => option.id === selected)) return skipped;
      } else if (selectedOptionIds.length > 1) {
        if (selectedOptionIds.length > choices.length) return skipped;
        const unmatched = new Set(selectedOptionIds);
        if (unmatched.size !== selectedOptionIds.length) return skipped;
        for (const option of choices) {
          if (!unmatched.size) break;
          unmatched.delete(option.id);
        }
        if (unmatched.size) return skipped;
      }
    }
    answers.push({
      questionId: question.id,
      selectedOptionIds,
      ...(text?.trim() ? { customText: text.trim() } : {}),
    });
  }
  return answers.some((a) => a.selectedOptionIds.length || a.customText)
    ? { status: "answered", answers }
    : skipped;
}

export async function handleQuestionsRequest(
  connection: AgentSideConnection,
  sessionId: string,
  request: AskQuestionsRequest,
  toolCallId: string,
  forms: boolean,
): Promise<AskQuestionsResult> {
  try {
    if (!request.questions.length) return skipped;
    if (forms) return await askForm(connection, sessionId, request, toolCallId);
    // A permission-only client can convey one exact option per question.
    if (request.questions.some((q) => !q.options?.length || q.allowMultiple)) {
      await connection.sessionUpdate({
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: {
            type: "text",
            text: "This question requires an editor with ACP form support.\n",
          },
        },
      });
      return skipped;
    }
    const answers = [];
    for (const question of request.questions) {
      const options = question.options!.map((option, index) => ({
        optionId: "choice-" + index,
        name: option.summary ? option.label + " — " + option.summary : option.label,
        kind: "allow_once" as const,
      }));
      const { outcome } = await connection.requestPermission({
        sessionId,
        toolCall: {
          toolCallId,
          title: question.title,
          kind: "other",
          status: "pending",
          content: [
            {
              type: "content",
              content: {
                type: "text",
                text: [request.title, question.title].filter(Boolean).join("\n"),
              },
            },
          ],
        },
        options: [...options, { optionId: "cancel", name: "Cancel", kind: "reject_once" }],
      });
      if (outcome.outcome !== "selected") return skipped;
      const selected = question.options![options.findIndex((o) => o.optionId === outcome.optionId)];
      if (!selected) return skipped;
      answers.push({ questionId: question.id, selectedOptionIds: [selected.id] });
    }
    return { status: "answered", answers };
  } catch (error) {
    console.error("[acp-server] Questionnaire request failed:", error);
    return skipped;
  }
}

export async function handleWorkspaceTrustRequest(
  connection: AgentSideConnection,
  sessionId: string,
  request: WorkspaceTrustRequestPayload,
): Promise<WorkspaceTrustDecision> {
  try {
    const sections: string[] = [];
    const hasHooks = request.hooks.length > 0;
    const mcpItems = request.mcp?.items ?? [];
    const hasMcp = mcpItems.length > 0;
    const anyChanged = request.hashChanged || request.mcp?.hashChanged === true;

    const capabilityLabel =
      hasHooks && hasMcp
        ? "Workspace capabilities"
        : hasMcp
          ? "Workspace MCP servers"
          : "Workspace hooks";
    const header = anyChanged
      ? `${capabilityLabel} in ${request.workspaceRoot} changed and require trust approval:`
      : `${capabilityLabel} in ${request.workspaceRoot} require trust approval:`;
    sections.push(header);

    if (hasHooks) {
      sections.push(request.hooks.map((hook) => `- [${hook.event}] ${hook.command}`).join("\n"));
    }
    if (hasMcp) {
      sections.push(
        mcpItems
          .map((server) => `- [mcp:${server.transport}] ${server.name}: ${server.detail}`)
          .join("\n"),
      );
    }

    const body = sections.join("\n");
    const title =
      hasHooks && hasMcp
        ? "Trust Workspace Capabilities"
        : hasMcp
          ? "Trust Workspace MCP Servers"
          : "Trust Workspace Hooks";

    const response = await connection.requestPermission({
      sessionId,
      toolCall: {
        toolCallId: `trust_${Date.now()}`,
        title,
        kind: "execute",
        status: "pending",
        content: [
          {
            type: "content",
            content: { type: "text", text: body },
          },
        ],
      },
      options: [
        { optionId: "allow", name: "Allow Once", kind: "allow_once" },
        { optionId: "allow-always", name: "Always Trust", kind: "allow_always" },
        { optionId: "reject", name: "Deny", kind: "reject_once" },
      ],
    });

    if (response.outcome.outcome === "cancelled") {
      return "deny";
    }
    switch (response.outcome.optionId) {
      case "allow":
        return "allowOnce";
      case "allow-always":
        return "alwaysTrust";
      default:
        return "deny";
    }
  } catch (error) {
    console.error("[acp-server] Workspace trust request failed:", error);
    return "deny";
  }
}

function buildPermissionOptions(
  approval: RuntimePendingApproval<JsonValue>,
): schema.PermissionOption[] {
  const options: schema.PermissionOption[] = [
    {
      optionId: "allow",
      name: "Allow",
      kind: "allow_once",
    },
  ];

  if (approval.rememberTarget !== undefined) {
    options.push({
      optionId: "allow-always",
      name: "Always Allow",
      kind: "allow_always",
    });
  }

  options.push({
    optionId: "reject",
    name: "Reject",
    kind: "reject_once",
  });

  return options;
}

function mapPermissionResponse(
  response: schema.RequestPermissionResponse,
  options: schema.PermissionOption[],
): RuntimeApprovalDecision {
  const outcome = response.outcome;

  if (outcome.outcome === "cancelled") {
    return { kind: "deny", resultText: "Operation cancelled." };
  }

  switch (options.find((option) => option.optionId === outcome.optionId)?.kind) {
    case "allow_once":
      return { kind: "allow" };
    case "allow_always":
      // ACP offers one remembered approval option. Limit its effect to this session.
      return { kind: "allow", remember: "session" };
    case "reject_once":
      return { kind: "deny", resultText: "User rejected this operation." };
    default:
      return { kind: "deny", resultText: `Unknown permission option: ${outcome.optionId}` };
  }
}
