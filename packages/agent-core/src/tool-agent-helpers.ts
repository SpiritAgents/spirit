import { isJsonObject } from "./json-guards.js";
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
  buildAttributionSystemMessage,
  buildBasicInfoSystemMessage,
  buildDreamsSystemMessage,
  buildLoopModeSystemMessage,
  buildToolAgentMessages,
  buildToolAgentSystemMessage,
  cloneJsonValue,
  continueToolAgentState,
  findLastMatchingIndex,
  findSpiritSystemMessageContent,
  hasAttributionSystemMessage,
  hasBasicInfoSystemMessage,
  hasDreamsSystemMessage,
  hasLoopModeSystemMessage,
  startToolAgentState,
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

export interface ToolAgentHistoryStateOptions {
  history: LlmMessage[];
  model: string;
  enabledRules?: ToolAgentEnabledRule[];
  enabledSkillCatalog?: ToolAgentEnabledSkillCatalogEntry[];
  planMetadata?: ToolAgentPlanMetadata;
  extensionSystemPrompts?: ToolAgentExtensionSystemPrompt[];
  dreamsContextText?: string;
  basicInfo?: ToolAgentBasicInfo;
  hostUiPromptSection?: string;
  loopEnabled?: boolean;
  mcpToolCatalog?: ToolAgentMcpToolCatalogSnapshot;
  attribution?: ToolAgentAttributionFlags;
  providerDisplayName?: string;
  webFetchEnabled?: boolean;
}

export interface StartToolAgentStateOptions extends ToolAgentHistoryStateOptions {
  userInput: string;
}

export interface RebuildToolAgentStateAfterCompactionOptions extends StartToolAgentStateOptions {
  retryState: ToolAgentState;
}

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

export function startToolAgentStateFromHistory(
  options: StartToolAgentStateOptions,
): ToolAgentState {
  return startToolAgentState(buildHistoryToolAgentMessages(options), options.userInput);
}

export function continueToolAgentStateFromHistory(
  options: ToolAgentHistoryStateOptions,
): ToolAgentState {
  return continueToolAgentState(buildHistoryToolAgentMessages(options));
}

function buildHistoryToolAgentMessages(options: ToolAgentHistoryStateOptions): JsonValue[] {
  return buildToolAgentMessages({
    historyMessages: llmHistoryToStateMessages(options.history),
    enabledRules: options.enabledRules ?? [],
    enabledSkillCatalog: options.enabledSkillCatalog ?? [],
    ...(options.mcpToolCatalog === undefined ? {} : { mcpToolCatalog: options.mcpToolCatalog }),
    model: options.model,
    ...(options.providerDisplayName === undefined
      ? {}
      : { providerId: options.providerDisplayName }),
    ...(options.planMetadata === undefined ? {} : { planMetadata: options.planMetadata }),
    extensionSystemPrompts: options.extensionSystemPrompts ?? [],
    ...(options.dreamsContextText === undefined
      ? {}
      : { dreamsContextText: options.dreamsContextText }),
    ...(options.basicInfo === undefined ? {} : { basicInfo: options.basicInfo }),
    ...(options.hostUiPromptSection === undefined
      ? {}
      : { hostUiPromptSection: options.hostUiPromptSection }),
    ...(options.loopEnabled === true ? { loopEnabled: true } : {}),
    ...(options.attribution === undefined ? {} : { attribution: options.attribution }),
    ...(options.webFetchEnabled === undefined ? {} : { webFetchEnabled: options.webFetchEnabled }),
  });
}

export function appendUserLlmMessage(state: ToolAgentState, message: LlmMessage): ToolAgentState {
  if (message.role !== "user") {
    throw new Error("appendUserLlmMessage only supports user messages.");
  }

  return {
    messages: [
      ...state.messages.map((item) => cloneJsonValue(item)),
      llmMessageToStateMessage(message),
    ],
    steps: state.steps,
  };
}

export function rebuildToolAgentStateAfterCompaction(
  options: RebuildToolAgentStateAfterCompactionOptions,
): ToolAgentState {
  const { retryState, userInput } = options;
  const preservedSpiritSystemMessage = findSpiritSystemMessageContent(retryState.messages);
  const rebuilt = startToolAgentStateFromHistory({
    history: options.history,
    userInput,
    model: options.model,
    enabledRules: preservedSpiritSystemMessage === undefined ? (options.enabledRules ?? []) : [],
    enabledSkillCatalog:
      preservedSpiritSystemMessage === undefined ? (options.enabledSkillCatalog ?? []) : [],
    ...(preservedSpiritSystemMessage === undefined && options.planMetadata !== undefined
      ? { planMetadata: options.planMetadata }
      : {}),
    extensionSystemPrompts:
      preservedSpiritSystemMessage === undefined ? (options.extensionSystemPrompts ?? []) : [],
    ...(preservedSpiritSystemMessage === undefined && options.dreamsContextText !== undefined
      ? { dreamsContextText: options.dreamsContextText }
      : {}),
    ...(options.basicInfo !== undefined ? { basicInfo: options.basicInfo } : {}),
    ...(options.hostUiPromptSection !== undefined
      ? { hostUiPromptSection: options.hostUiPromptSection }
      : {}),
    ...(options.loopEnabled !== undefined ? { loopEnabled: options.loopEnabled } : {}),
    ...(preservedSpiritSystemMessage === undefined && options.mcpToolCatalog !== undefined
      ? { mcpToolCatalog: options.mcpToolCatalog }
      : {}),
    ...(options.attribution !== undefined ? { attribution: options.attribution } : {}),
    ...(options.providerDisplayName !== undefined
      ? { providerDisplayName: options.providerDisplayName }
      : {}),
    ...(options.webFetchEnabled !== undefined ? { webFetchEnabled: options.webFetchEnabled } : {}),
  });
  if (preservedSpiritSystemMessage !== undefined) {
    const trimmedHostUi = options.hostUiPromptSection?.trim();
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
        options.model,
        options.providerDisplayName,
        { webFetchEnabled: options.webFetchEnabled },
        preservedHostUi ? undefined : options.hostUiPromptSection,
        preservedSpiritSystemMessage,
        preservedAttribution ? undefined : buildAttributionSystemMessage(options.attribution),
        preservedLoop ? undefined : buildLoopModeSystemMessage(options.loopEnabled),
        preservedBasicInfo ? undefined : buildBasicInfoSystemMessage(options.basicInfo),
        preservedDreams ? undefined : buildDreamsSystemMessage(options.dreamsContextText),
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
