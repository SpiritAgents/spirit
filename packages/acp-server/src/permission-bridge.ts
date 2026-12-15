import type {
  JsonValue,
  RuntimeApprovalDecision,
  RuntimePendingApproval,
} from "@spiritagent/agent-core";
import type { AgentSideConnection } from "@agentclientprotocol/sdk";
import type * as schema from "@agentclientprotocol/sdk";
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

/**
 * Handles a runtime approval request by asking the ACP client for permission.
 *
 * Converts agent-core's RuntimePendingApproval into an ACP requestPermission call,
 * then maps the client's response back to a RuntimeApprovalDecision.
 */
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

    // Build the descriptive text from the structured approval prompt
    const { title, body } = buildApprovalPromptText(approval.prompt, approval.toolName);

    const response = await connection.requestPermission({
      sessionId,
      toolCall: {
        toolCallId,
        title,
        kind: kind as schema.ToolKind,
        status: "pending",
        content: [
          {
            type: "content",
            content: {
              type: "text",
              text: body || `Tool ${approval.toolName} requires permission.`,
            },
          },
        ],
      },
      options: buildPermissionOptions(approval),
    });

    return mapPermissionResponse(response);
  } catch (error) {
    console.error("[acp-server] Permission request failed:", error);
    // If permission request fails (e.g. connection closed), deny the operation
    return { kind: "deny", resultText: "Permission request failed." };
  }
}

/**
 * Handles a questions-requested event by degrading to a simple allow/deny prompt.
 *
 * The full questions UI is not supported; the questions are presented as text
 * with an allow/deny prompt.
 */
export async function handleQuestionsRequest(
  connection: AgentSideConnection,
  sessionId: string,
  questions: { prompt?: string; questions?: unknown[] },
): Promise<boolean> {
  try {
    const description = questions.prompt ?? "The agent needs additional input.";
    const response = await connection.requestPermission({
      sessionId,
      toolCall: {
        toolCallId: `questions_${Date.now()}`,
        title: "Agent needs input",
        kind: "other",
        status: "pending",
        content: [
          {
            type: "content",
            content: { type: "text", text: description },
          },
        ],
      },
      options: [
        { optionId: "allow", name: "Continue", kind: "allow_once" },
        { optionId: "reject", name: "Cancel", kind: "reject_once" },
      ],
    });

    return response.outcome.outcome !== "cancelled" && response.outcome.optionId === "allow";
  } catch (error) {
    console.error("[acp-server] Questionnaire request failed:", error);
    return false;
  }
}

/**
 * Bridges a Daemon `workspace.trustRequested` prompt (workspace hooks trust) to ACP
 * `requestPermission` so hooks execute safely with explicit user consent.
 */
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

/**
 * Builds permission options based on whether the tool has a remember target.
 */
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

  // If there's a remember target, offer "always allow"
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

/**
 * Maps an ACP permission response to a RuntimeApprovalDecision.
 */
function mapPermissionResponse(
  response: schema.RequestPermissionResponse,
): RuntimeApprovalDecision {
  const outcome = response.outcome;

  if (outcome.outcome === "cancelled") {
    return { kind: "deny", resultText: "Operation cancelled." };
  }

  switch (outcome.optionId) {
    case "allow":
      return { kind: "allow" };
    case "allow-always":
      // Session-scoped on purpose: ACP has no third allow-kind option, so
      // the persistent "Always Allow" choice is intentionally not exposed
      // over ACP; allow-always only remembers for this session.
      return { kind: "allow", remember: "session" };
    case "reject":
      return { kind: "deny", resultText: "User rejected this operation." };
    default:
      return { kind: "deny", resultText: `Unknown permission option: ${outcome.optionId}` };
  }
}
