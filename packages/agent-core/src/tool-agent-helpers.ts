import {
  cloneLlmMessageContent,
  cloneLlmProviderState,
  llmMessageHasMedia,
  llmMessageTextContent,
  type JsonObject,
  type JsonValue,
  type LlmMessage,
  type LlmProviderToolContentPart,
} from "./ports.js";
import {
  appendToolResultMessage,
  appendUserMessage,
  buildAttributionSystemMessage,
  buildBasicInfoSystemMessage,
  buildDreamsSystemMessage,
  buildLoopModeSystemMessage,
  buildToolAgentMessages,
  buildToolAgentSystemMessage,
  cloneJsonValue,
  continueToolAgentState,
  extractLastAssistantText,
  findLastMatchingIndex,
  findSpiritSystemMessageContent,
  hasAttributionSystemMessage,
  hasBasicInfoSystemMessage,
  hasDreamsSystemMessage,
  hasLoopModeSystemMessage,
  isJsonObject,
  startToolAgentState,
  truncateHistoryForCompaction,
  truncateToolAgentStateForContextRetry,
  type ToolAgentActiveSkill,
  type ToolAgentAttributionFlags,
  type ToolAgentBasicInfo,
  type ToolAgentEnabledRule,
  type ToolAgentEnabledSkillCatalogEntry,
  type ToolAgentExtensionSystemPrompt,
  type ToolAgentPlanMetadata,
  type ToolAgentState,
} from "./tool-agent.js";
import type { ToolAgentMcpToolCatalogSnapshot } from "./mcp/types.js";
import { userMessageContentMatchesInput } from "./runtime/user-turn-timestamp.js";

export {
  buildAgentModeSystemMessage,
  buildAttributionSystemMessage,
  buildBasicInfoSystemMessage,
  buildDreamsSystemMessage,
  buildLoopModeSystemMessage,
  buildExtensionsSystemMessage,
  mergeEnabledExtensionSystemPrompts,
  buildRulesSystemMessage,
  buildSkillsCatalogSystemMessage,
  buildMcpCatalogSystemMessage,
  buildSpiritCoreHostPrompt,
  buildToolAgentHostPrompt,
} from "./tool-agent.js";

export type LlmEnabledRule = ToolAgentEnabledRule;
export type LlmEnabledSkillCatalogEntry = ToolAgentEnabledSkillCatalogEntry;
export type LlmActiveSkillResourceEntry = ToolAgentActiveSkill["resources"][number];
export type LlmActiveSkill = ToolAgentActiveSkill;
export type LlmPlanMetadata = ToolAgentPlanMetadata;
export type LlmExtensionSystemPrompt = ToolAgentExtensionSystemPrompt;
export type LlmToolAgentBasicInfo = ToolAgentBasicInfo;
export type LlmToolAgentState = ToolAgentState;
export type LlmAttributionFlags = ToolAgentAttributionFlags;

export function llmMessageToStateMessage(message: LlmMessage): JsonObject {
  const providerStateEntry =
    message.providerState !== undefined
      ? { providerState: cloneLlmProviderState(message.providerState) }
      : {};

  if (
    message.role === "assistant" &&
    Array.isArray(message.toolCalls) &&
    message.toolCalls.length > 0
  ) {
    const textContent = llmMessageTextContent(message.content);
    const reasoningText = message.content
      .filter((part): part is { type: "reasoning"; text: string } => part.type === "reasoning")
      .map((part) => part.text)
      .join("");
    const providerTools = message.content
      .filter((part): part is LlmProviderToolContentPart => part.type === "provider-tool")
      .map((part) => cloneLlmProviderState(part) as LlmProviderToolContentPart);
    return {
      role: "assistant",
      content: textContent.length > 0 ? textContent : null,
      ...(reasoningText ? { reasoning: reasoningText } : {}),
      ...(providerTools.length > 0 ? { providerTools } : {}),
      tool_calls: message.toolCalls.map((toolCall) => ({
        id: toolCall.id,
        type: "function",
        function: {
          name: toolCall.name,
          arguments: toolCall.argumentsJson,
        },
      })),
      ...providerStateEntry,
    };
  }

  if (message.role === "user" && llmMessageHasMedia(message.content)) {
    return {
      role: "user",
      content: cloneLlmMessageContent(message.content) as unknown as JsonValue,
    };
  }

  if (message.role === "tool" && llmMessageHasMedia(message.content)) {
    return {
      role: "tool",
      content: cloneLlmMessageContent(message.content) as unknown as JsonValue,
      ...(message.toolCallId !== undefined ? { tool_call_id: message.toolCallId } : {}),
    };
  }

  if (message.role === "assistant") {
    const reasoningText = message.content
      .filter((part): part is { type: "reasoning"; text: string } => part.type === "reasoning")
      .map((part) => part.text)
      .join("");
    const providerTools = message.content
      .filter((part): part is LlmProviderToolContentPart => part.type === "provider-tool")
      .map((part) => cloneLlmProviderState(part) as LlmProviderToolContentPart);
    return {
      role: "assistant",
      content: llmMessageTextContent(message.content),
      ...(reasoningText ? { reasoning: reasoningText } : {}),
      ...(providerTools.length > 0 ? { providerTools } : {}),
      ...providerStateEntry,
    };
  }

  return {
    role: message.role,
    content: llmMessageTextContent(message.content),
    ...(message.toolCallId !== undefined ? { tool_call_id: message.toolCallId } : {}),
    ...providerStateEntry,
  };
}

export function llmHistoryToStateMessages(history: readonly LlmMessage[]): JsonObject[] {
  return history.map((message) => llmMessageToStateMessage(message));
}

export function startLlmToolAgentState(
  history: LlmMessage[],
  userInput: string,
  _assetRoot = process.cwd(),
  enabledRules: LlmEnabledRule[] = [],
  enabledSkillCatalog: LlmEnabledSkillCatalogEntry[] = [],
  model: string,
  planMetadata?: LlmPlanMetadata,
  extensionSystemPrompts: LlmExtensionSystemPrompt[] = [],
  dreamsContextText?: string,
  basicInfo?: LlmToolAgentBasicInfo,
  hostUiPromptSection?: string,
  loopEnabled?: boolean,
  mcpToolCatalog?: ToolAgentMcpToolCatalogSnapshot,
  attribution?: LlmAttributionFlags,
  providerDisplayName?: string,
  webFetchEnabled?: boolean,
): LlmToolAgentState {
  return startToolAgentState(
    buildLlmToolAgentMessages(
      history,
      enabledRules,
      enabledSkillCatalog,
      model,
      planMetadata,
      extensionSystemPrompts,
      dreamsContextText,
      basicInfo,
      hostUiPromptSection,
      loopEnabled,
      mcpToolCatalog,
      attribution,
      providerDisplayName,
      webFetchEnabled,
    ),
    userInput,
  );
}

export function continueLlmToolAgentState(
  history: LlmMessage[],
  _assetRoot = process.cwd(),
  enabledRules: LlmEnabledRule[] = [],
  enabledSkillCatalog: LlmEnabledSkillCatalogEntry[] = [],
  model: string,
  planMetadata?: LlmPlanMetadata,
  extensionSystemPrompts: LlmExtensionSystemPrompt[] = [],
  dreamsContextText?: string,
  basicInfo?: LlmToolAgentBasicInfo,
  hostUiPromptSection?: string,
  loopEnabled?: boolean,
  mcpToolCatalog?: ToolAgentMcpToolCatalogSnapshot,
  attribution?: LlmAttributionFlags,
  providerDisplayName?: string,
  webFetchEnabled?: boolean,
): LlmToolAgentState {
  return continueToolAgentState(
    buildLlmToolAgentMessages(
      history,
      enabledRules,
      enabledSkillCatalog,
      model,
      planMetadata,
      extensionSystemPrompts,
      dreamsContextText,
      basicInfo,
      hostUiPromptSection,
      loopEnabled,
      mcpToolCatalog,
      attribution,
      providerDisplayName,
      webFetchEnabled,
    ),
  );
}

function buildLlmToolAgentMessages(
  history: LlmMessage[],
  enabledRules: LlmEnabledRule[],
  enabledSkillCatalog: LlmEnabledSkillCatalogEntry[],
  model: string,
  planMetadata: LlmPlanMetadata | undefined,
  extensionSystemPrompts: LlmExtensionSystemPrompt[],
  dreamsContextText: string | undefined,
  basicInfo: LlmToolAgentBasicInfo | undefined,
  hostUiPromptSection: string | undefined,
  loopEnabled: boolean | undefined,
  mcpToolCatalog: ToolAgentMcpToolCatalogSnapshot | undefined,
  attribution: LlmAttributionFlags | undefined,
  providerDisplayName: string | undefined,
  webFetchEnabled: boolean | undefined,
): JsonValue[] {
  return buildToolAgentMessages({
    historyMessages: llmHistoryToStateMessages(history),
    enabledRules,
    enabledSkillCatalog,
    ...(mcpToolCatalog === undefined ? {} : { mcpToolCatalog }),
    model,
    ...(providerDisplayName === undefined ? {} : { providerId: providerDisplayName }),
    ...(planMetadata === undefined ? {} : { planMetadata }),
    extensionSystemPrompts,
    ...(dreamsContextText === undefined ? {} : { dreamsContextText }),
    ...(basicInfo === undefined ? {} : { basicInfo }),
    ...(hostUiPromptSection === undefined ? {} : { hostUiPromptSection }),
    ...(loopEnabled === true ? { loopEnabled: true } : {}),
    ...(attribution === undefined ? {} : { attribution }),
    ...(webFetchEnabled === undefined ? {} : { webFetchEnabled }),
  });
}

export function appendLlmToolResultMessage(
  state: LlmToolAgentState,
  toolCallId: string,
  content: string,
): LlmToolAgentState {
  return appendToolResultMessage(state, toolCallId, content);
}

export function appendLlmUserMessage(state: LlmToolAgentState, content: string): LlmToolAgentState {
  return appendUserMessage(state, content);
}

export function appendLlmUserLlmMessage(
  state: LlmToolAgentState,
  message: LlmMessage,
  _assetRoot = process.cwd(),
): LlmToolAgentState {
  if (message.role !== "user") {
    throw new Error("appendLlmUserLlmMessage only supports user messages.");
  }

  return {
    messages: [
      ...state.messages.map((item) => cloneJsonValue(item)),
      llmMessageToStateMessage(message),
    ],
    steps: state.steps,
  };
}

export function extractLastLlmAssistantText(state: LlmToolAgentState): string | undefined {
  return extractLastAssistantText(state);
}

export function truncateLlmToolAgentStateForContextRetry(state: LlmToolAgentState): {
  state: LlmToolAgentState;
  changed: boolean;
} {
  return truncateToolAgentStateForContextRetry(state);
}

export function truncateLlmHistoryForCompaction(history: LlmMessage[]): {
  history: LlmMessage[];
  changed: boolean;
} {
  return truncateHistoryForCompaction(history);
}

export function rebuildLlmToolAgentStateAfterCompaction(
  history: LlmMessage[],
  userInput: string,
  retryState: LlmToolAgentState,
  assetRoot = process.cwd(),
  enabledRules: LlmEnabledRule[] = [],
  enabledSkillCatalog: LlmEnabledSkillCatalogEntry[] = [],
  model: string,
  planMetadata?: LlmPlanMetadata,
  extensionSystemPrompts: LlmExtensionSystemPrompt[] = [],
  dreamsContextText?: string,
  basicInfo?: LlmToolAgentBasicInfo,
  hostUiPromptSection?: string,
  loopEnabled?: boolean,
  mcpToolCatalog?: ToolAgentMcpToolCatalogSnapshot,
  attribution?: LlmAttributionFlags,
  providerDisplayName?: string,
  webFetchEnabled?: boolean,
): LlmToolAgentState {
  const preservedSpiritSystemMessage = findSpiritSystemMessageContent(retryState.messages);
  const rebuilt = startLlmToolAgentState(
    history,
    userInput,
    assetRoot,
    preservedSpiritSystemMessage === undefined ? enabledRules : [],
    preservedSpiritSystemMessage === undefined ? enabledSkillCatalog : [],
    model,
    preservedSpiritSystemMessage === undefined ? planMetadata : undefined,
    preservedSpiritSystemMessage === undefined ? extensionSystemPrompts : [],
    preservedSpiritSystemMessage === undefined ? dreamsContextText : undefined,
    basicInfo,
    hostUiPromptSection,
    loopEnabled,
    preservedSpiritSystemMessage === undefined ? mcpToolCatalog : undefined,
    attribution,
    providerDisplayName,
    webFetchEnabled,
  );
  if (preservedSpiritSystemMessage !== undefined) {
    const trimmedHostUi = hostUiPromptSection?.trim();
    const preservedHostUi =
      trimmedHostUi !== undefined &&
      trimmedHostUi.length > 0 &&
      preservedSpiritSystemMessage.includes(trimmedHostUi);
    const preservedDreams = hasDreamsSystemMessage(preservedSpiritSystemMessage);
    const preservedBasicInfo = hasBasicInfoSystemMessage(preservedSpiritSystemMessage);
    const preservedLoop = hasLoopModeSystemMessage(preservedSpiritSystemMessage);
    const preservedAttribution = hasAttributionSystemMessage(preservedSpiritSystemMessage);
    rebuilt.messages[0] = {
      role: "system",
      content: buildToolAgentSystemMessage(
        model,
        providerDisplayName,
        { webFetchEnabled },
        preservedHostUi ? undefined : hostUiPromptSection,
        preservedSpiritSystemMessage,
        preservedAttribution ? undefined : buildAttributionSystemMessage(attribution),
        preservedLoop ? undefined : buildLoopModeSystemMessage(loopEnabled),
        preservedBasicInfo ? undefined : buildBasicInfoSystemMessage(basicInfo),
        preservedDreams ? undefined : buildDreamsSystemMessage(dreamsContextText),
      ),
    };
  }
  rebuilt.steps = retryState.steps;

  const userIndex = findLastMatchingIndex(retryState.messages, (message) =>
    isStateUserMessageForInput(message, userInput),
  );

  if (userIndex < 0) {
    return {
      messages: retryState.messages.map((message) => cloneJsonValue(message)),
      steps: retryState.steps,
    };
  }

  rebuilt.messages.push(
    ...retryState.messages.slice(userIndex + 1).map((message) => cloneJsonValue(message)),
  );
  return rebuilt;
}

function isStateUserMessageForInput(message: JsonValue, userInput: string): boolean {
  if (!isJsonObject(message) || message.role !== "user") {
    return false;
  }

  if (typeof message.content === "string") {
    return userMessageContentMatchesInput(message.content, userInput);
  }

  if (!Array.isArray(message.content)) {
    return false;
  }

  return message.content.some(
    (part) =>
      isJsonObject(part) &&
      part.type === "text" &&
      typeof part.text === "string" &&
      userMessageContentMatchesInput(part.text, userInput),
  );
}
