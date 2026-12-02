import {
  createLlmTransport,
  extractLastLlmAssistantText,
  isBedrockTransportConfig,
  startLlmToolAgentState,
  type LlmEnabledRule,
  type LlmEnabledSkillCatalogEntry,
  type LlmExtensionSystemPrompt,
  type LlmPlanMetadata,
  type LlmToolAgentBasicInfo,
  type LlmTransportConfig,
} from "@spiritagent/agent-core";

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
  transport: LlmTransportConfig;
  task: string;
  baseBranch: string;
  repoRoot: string;
  workspaceRoot: string;
  /** Config provider id, used as the prompt's provider display label. */
  providerId?: string;
  enabledRules?: readonly LlmEnabledRule[];
  enabledSkillCatalog?: readonly LlmEnabledSkillCatalogEntry[];
  extensionSystemPrompts?: readonly LlmExtensionSystemPrompt[];
  planMetadata?: LlmPlanMetadata;
  runtimeBasicInfo?: LlmToolAgentBasicInfo;
  dreamContextText?: string;
  errorMessages?: WorktreeNamingErrorMessages;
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
    transport: input.transport,
    prompt,
    workspaceRoot: input.workspaceRoot,
    enabledRules: input.enabledRules ?? [],
    enabledSkillCatalog: input.enabledSkillCatalog ?? [],
    extensionSystemPrompts: input.extensionSystemPrompts ?? [],
    ...(input.planMetadata !== undefined ? { planMetadata: input.planMetadata } : {}),
    ...(input.runtimeBasicInfo !== undefined ? { runtimeBasicInfo: input.runtimeBasicInfo } : {}),
    ...(input.dreamContextText !== undefined ? { dreamContextText: input.dreamContextText } : {}),
    errorMessages: input.errorMessages ?? defaultErrorMessages,
    ...(input.providerId !== undefined ? { providerId: input.providerId } : {}),
  });
  return parseGeneratedWorktreeNamingResponse(assistantText);
}

async function runWorktreeNamingRound(input: {
  transport: LlmTransportConfig;
  prompt: string;
  workspaceRoot: string;
  enabledRules: readonly LlmEnabledRule[];
  enabledSkillCatalog: readonly LlmEnabledSkillCatalogEntry[];
  extensionSystemPrompts: readonly LlmExtensionSystemPrompt[];
  planMetadata?: LlmPlanMetadata;
  runtimeBasicInfo?: LlmToolAgentBasicInfo;
  dreamContextText?: string;
  errorMessages: WorktreeNamingErrorMessages;
  providerId?: string;
}): Promise<string> {
  const transport: LlmTransportConfig = {
    ...input.transport,
    providerToolsEnabled: false,
  };
  const llmTransport = createLlmTransport(transport);

  const toolState = startLlmToolAgentState(
    [],
    input.prompt,
    input.workspaceRoot,
    [...input.enabledRules],
    [...input.enabledSkillCatalog],
    transport.model,
    input.planMetadata,
    [...input.extensionSystemPrompts],
    input.dreamContextText || undefined,
    input.runtimeBasicInfo,
    undefined,
    undefined,
    undefined,
    undefined,
    input.providerId ?? (isBedrockTransportConfig(transport) ? "bedrock" : undefined),
  );

  const completion = await llmTransport.startToolAgentRound(transport, toolState, []);
  if (completion.kind !== "success") {
    throw new Error(input.errorMessages.failurePrefix(completion.error));
  }
  if (completion.result.step.kind !== "final-response-ready") {
    throw new Error(input.errorMessages.incomplete);
  }

  const assistantText = extractLastLlmAssistantText(completion.result.state)?.trim();
  if (!assistantText) {
    throw new Error(input.errorMessages.noBody);
  }
  return assistantText;
}
