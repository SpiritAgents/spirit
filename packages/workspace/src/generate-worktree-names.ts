import {
  startLlmToolAgentState,
  type LlmEnabledRule,
  type LlmEnabledSkillCatalogEntry,
  type LlmExtensionSystemPrompt,
  type LlmPlanMetadata,
  type LlmToolAgentBasicInfo,
} from "@spiritagent/agent-core";
import type { ProviderChatCapability, ResolvedModelProfile } from "@spiritagent/provider";

import {
  buildWorktreeNamingPrompt,
  parseGeneratedWorktreeNamingResponse,
  type GeneratedWorktreeNames,
} from "./worktree-naming.js";

export interface WorktreeNamingErrorMessages {
  failurePrefix: (error: string) => string;
  noBody: string;
  incomplete: string;
}

export interface GenerateWorktreeNamesFromTaskInput {
  chat: ProviderChatCapability;
  model: string;
  profile?: ResolvedModelProfile | undefined;
  /** Provider contribution default-locale display name for the system prompt. */
  providerDisplayName?: string;
  task: string;
  baseBranch: string;
  repoRoot: string;
  workspaceRoot: string;
  enabledRules?: readonly LlmEnabledRule[];
  enabledSkillCatalog?: readonly LlmEnabledSkillCatalogEntry[];
  extensionSystemPrompts?: readonly LlmExtensionSystemPrompt[];
  planMetadata?: LlmPlanMetadata;
  runtimeBasicInfo?: LlmToolAgentBasicInfo;
  dreamContextText?: string;
  errorMessages?: WorktreeNamingErrorMessages;
  signal?: AbortSignal;
}

const defaultErrorMessages: WorktreeNamingErrorMessages = {
  failurePrefix: (error) => `Worktree naming failed: ${error}`,
  noBody: "Worktree naming returned no assistant text.",
  incomplete: "Worktree naming did not return a direct text response.",
};

export async function generateWorktreeNamesFromTask(
  input: GenerateWorktreeNamesFromTaskInput,
): Promise<GeneratedWorktreeNames> {
  const prompt = buildWorktreeNamingPrompt({
    userPrompt: input.task,
    baseBranch: input.baseBranch,
    repoRoot: input.repoRoot,
  });
  const assistantText = await runWorktreeNamingRound({
    chat: input.chat,
    model: input.model,
    profile: input.profile,
    ...(input.providerDisplayName !== undefined
      ? { providerDisplayName: input.providerDisplayName }
      : {}),
    prompt,
    workspaceRoot: input.workspaceRoot,
    enabledRules: input.enabledRules ?? [],
    enabledSkillCatalog: input.enabledSkillCatalog ?? [],
    extensionSystemPrompts: input.extensionSystemPrompts ?? [],
    ...(input.planMetadata !== undefined ? { planMetadata: input.planMetadata } : {}),
    ...(input.runtimeBasicInfo !== undefined ? { runtimeBasicInfo: input.runtimeBasicInfo } : {}),
    ...(input.dreamContextText !== undefined ? { dreamContextText: input.dreamContextText } : {}),
    errorMessages: input.errorMessages ?? defaultErrorMessages,
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  });
  return parseGeneratedWorktreeNamingResponse(assistantText);
}

async function runWorktreeNamingRound(input: {
  chat: ProviderChatCapability;
  model: string;
  profile?: ResolvedModelProfile | undefined;
  providerDisplayName?: string;
  prompt: string;
  workspaceRoot: string;
  enabledRules: readonly LlmEnabledRule[];
  enabledSkillCatalog: readonly LlmEnabledSkillCatalogEntry[];
  extensionSystemPrompts: readonly LlmExtensionSystemPrompt[];
  planMetadata?: LlmPlanMetadata;
  runtimeBasicInfo?: LlmToolAgentBasicInfo;
  dreamContextText?: string;
  errorMessages: WorktreeNamingErrorMessages;
  signal?: AbortSignal;
}): Promise<string> {
  const toolState = startLlmToolAgentState(
    [],
    input.prompt,
    input.workspaceRoot,
    [...input.enabledRules],
    [...input.enabledSkillCatalog],
    input.model,
    input.planMetadata,
    [...input.extensionSystemPrompts],
    input.dreamContextText || undefined,
    input.runtimeBasicInfo,
    undefined,
    undefined,
    undefined,
    undefined,
    input.providerDisplayName,
  );
  const system: string[] = [];
  for (const msg of toolState.messages) {
    if (
      typeof msg === "object" &&
      msg !== null &&
      !Array.isArray(msg) &&
      msg.role === "system" &&
      typeof msg.content === "string" &&
      msg.content.trim().length > 0
    ) {
      system.push(msg.content);
    }
  }

  let streamedText = "";
  let finalText: string | undefined;
  for await (const event of input.chat.streamTurn({
    purpose: "utility",
    model: { name: input.model, profile: input.profile },
    knobs: {},
    system,
    messages: [
      {
        role: "user",
        content: [{ type: "text", text: input.prompt }],
      },
    ],
    tools: [],
    signal: input.signal ?? new AbortController().signal,
  })) {
    if (event.type === "text-delta") {
      streamedText += event.delta;
    } else if (event.type === "error") {
      throw new Error(input.errorMessages.failurePrefix(event.error.message));
    } else if (event.type === "finish") {
      if ((event.result.assistant.toolCalls?.length ?? 0) > 0) {
        throw new Error(input.errorMessages.incomplete);
      }
      finalText = event.result.assistant.content
        .filter((part): part is { type: "text"; text: string } => part.type === "text")
        .map((part) => part.text)
        .join("");
    }
  }

  const assistantText = (finalText ?? streamedText).trim();
  if (!assistantText) {
    throw new Error(input.errorMessages.noBody);
  }
  return assistantText;
}
