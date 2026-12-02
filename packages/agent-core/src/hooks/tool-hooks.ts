import type {
  AuthorizationDecision,
  JsonObject,
  PermissionMemoryTarget,
  ToolApprovalPrompt,
  ToolApprovalRequest,
  ToolCallRequest,
  ToolExecutionOutput,
  ToolExecutor,
} from "../ports.js";
import type { HookRunner, HookSessionContext } from "./types.js";

import { HookDeniedError } from "./errors.js";
import {
  appendHookAdditionalContexts,
  applyUpdatedToolRequest,
  runPostToolUseHook,
  runPreToolUseHook,
  toolInputFromArgumentsJson,
} from "./integration.js";

export interface ToolHookRuntime<ToolRequest> {
  options: {
    hookRunner?: HookRunner;
    hookSessionContext?: HookSessionContext;
    toolExecutor: ToolExecutor<ToolRequest>;
  };
  recordContextMessage?(role: "system" | "user" | "assistant", content: string): void;
}

export type PreToolUseGateResult<ToolRequest> =
  | {
      kind: "ready";
      request: ToolRequest;
      effectiveToolInput?: JsonObject;
    }
  | {
      kind: "needs-approval";
      request: ToolRequest;
      prompt: ToolApprovalPrompt;
      effectiveToolInput?: JsonObject;
    }
  | { kind: "denied"; error: HookDeniedError };

export interface ToolApprovalGate {
  prompt: ToolApprovalPrompt;
  rememberTarget: PermissionMemoryTarget | undefined;
}

export type ToolApprovalGateResolution =
  | { kind: "needs-approval"; gate: ToolApprovalGate }
  | { kind: "denied"; reason: string };

export function resolveApprovalGateAfterAuthorize<ToolRequest>(
  preGate: PreToolUseGateResult<ToolRequest>,
  authorization: AuthorizationDecision,
  /**
   * Structured descriptor built on demand (ToolExecutor.describeApproval) for the corner where
   * a hook asks on a call the host auto-allowed — the hook prompt then renders the same rich
   * form as a direct tool approval.
   */
  describedApproval?: ToolApprovalRequest,
): ToolApprovalGateResolution | null {
  // A hook returning permission "allow" no longer skips host approval: hooks can only
  // tighten (allow -> ask/deny) or block, never loosen the host authorization outcome.
  // An allowlist deny denies outright; hook ask or an allowlist ask both end in
  // needs-approval (a hook ask keeps its own prompt, but carries the host's structured
  // request when one exists, so hosts can render the same rich approval form); only
  // allow + allow proceeds.
  if (authorization.kind === "denied") {
    return { kind: "denied", reason: authorization.reason };
  }

  if (preGate.kind === "needs-approval") {
    const hookPrompt = preGate.prompt;
    const structuredRequest =
      authorization.kind === "need-approval" ? authorization.approval : describedApproval;
    return {
      kind: "needs-approval",
      gate: {
        prompt:
          hookPrompt.kind === "hook" && structuredRequest !== undefined
            ? { ...hookPrompt, request: structuredRequest }
            : hookPrompt,
        rememberTarget:
          authorization.kind === "need-approval" ? authorization.rememberTarget : undefined,
      },
    };
  }

  if (authorization.kind === "need-approval") {
    return {
      kind: "needs-approval",
      gate: {
        prompt: { kind: "tool", request: authorization.approval },
        rememberTarget: authorization.rememberTarget,
      },
    };
  }

  return null;
}

/**
 * Resolves the approval gate after authorization. For the corner where a hook asks on a call
 * the host auto-allowed, the executor lazily describes the structured approval, so the hook
 * prompt renders the same rich form as a direct tool approval. Only that corner pays for
 * descriptor building (describeApproval may read file contents for previews).
 */
export async function resolveDescribedApprovalGate<ToolRequest>(
  toolExecutor: Pick<ToolExecutor<ToolRequest>, "describeApproval">,
  preGate: PreToolUseGateResult<ToolRequest>,
  authorization: AuthorizationDecision,
): Promise<ToolApprovalGateResolution | null> {
  const describedApproval =
    preGate.kind === "needs-approval" && authorization.kind === "allowed"
      ? await toolExecutor.describeApproval?.(preGate.request)
      : undefined;
  return resolveApprovalGateAfterAuthorize(preGate, authorization, describedApproval);
}

function preToolUseGateFromHookResult<ToolRequest>(
  request: ToolRequest,
  permission: "allow" | "ask" | undefined,
  userMessage: string | undefined,
): PreToolUseGateResult<ToolRequest> {
  if (permission === "ask") {
    return {
      kind: "needs-approval",
      request,
      prompt: { kind: "hook", message: userMessage?.trim() || undefined },
    };
  }

  return {
    kind: "ready",
    request,
  };
}

export async function runPreToolUseGate<ToolRequest>(
  runtime: ToolHookRuntime<ToolRequest>,
  call: ToolCallRequest,
  request: ToolRequest,
  parseUpdatedRequest?: (updatedInput: JsonObject) => Promise<ToolRequest>,
): Promise<PreToolUseGateResult<ToolRequest>> {
  try {
    const toolInput = toolInputFromArgumentsJson(call.argumentsJson);
    const preHook = await runPreToolUseHook(runtime.options, call, toolInput);
    appendHookAdditionalContexts(
      runtime.recordContextMessage
        ? (role, content) => runtime.recordContextMessage!(role, content)
        : undefined,
      preHook.additionalContexts,
    );

    let resolvedRequest = request;
    let effectiveToolInput: JsonObject | undefined;
    if (preHook.updatedInput) {
      effectiveToolInput = preHook.updatedInput;
      resolvedRequest = parseUpdatedRequest
        ? await parseUpdatedRequest(preHook.updatedInput)
        : await applyUpdatedToolRequest(runtime.options.toolExecutor, call, preHook.updatedInput);
    }

    const gate = preToolUseGateFromHookResult(
      resolvedRequest,
      preHook.permission === "allow" || preHook.permission === "ask"
        ? preHook.permission
        : undefined,
      preHook.userMessage,
    );
    if (gate.kind === "denied") {
      return gate;
    }
    return {
      ...gate,
      ...(effectiveToolInput ? { effectiveToolInput } : {}),
    };
  } catch (error) {
    if (error instanceof HookDeniedError) {
      return { kind: "denied", error };
    }
    throw error;
  }
}

export async function runPostToolUseSideEffects<ToolRequest>(
  runtime: ToolHookRuntime<ToolRequest>,
  call: Pick<ToolCallRequest, "id" | "name" | "argumentsJson">,
  toolInput: JsonObject,
  output: ToolExecutionOutput,
  durationMs: number,
  failed: boolean,
): Promise<void> {
  const postHook = await runPostToolUseHook(runtime.options, {
    toolName: call.name,
    toolCallId: call.id,
    toolInput,
    toolOutput: output.summaryText,
    durationMs,
    failed,
  });
  appendHookAdditionalContexts(
    runtime.recordContextMessage
      ? (role, content) => runtime.recordContextMessage!(role, content)
      : undefined,
    postHook.additionalContexts,
  );
}

export function hookDeniedToolOutput(error: HookDeniedError): string {
  return error.agentMessage ?? error.userMessage ?? error.message;
}

export function postHookToolInputFromPreGate<ToolRequest>(
  preGate: PreToolUseGateResult<ToolRequest>,
  argumentsJson: string,
): JsonObject {
  if (preGate.kind === "denied") {
    return toolInputFromArgumentsJson(argumentsJson);
  }
  return preGate.effectiveToolInput ?? toolInputFromArgumentsJson(argumentsJson);
}
