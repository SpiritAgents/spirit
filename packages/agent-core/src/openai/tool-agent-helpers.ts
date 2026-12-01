import type { CodeModeSetting } from "../code-mode-config.js";
import { type JsonValue, type LlmMessage } from "../ports.js";
import {
  llmHistoryToOpenAiMessages,
  llmMessageToOpenAiMessage,
} from "./openai-multimodal-messages.js";
import {
  appendToolResultMessage,
  appendToolResultMessages,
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
  type ToolAgentEnabledRule,
  type ToolAgentEnabledSkillCatalogEntry,
  type ToolAgentExtensionSystemPrompt,
  type ToolAgentBasicInfo,
  type ToolAgentPlanMetadata,
  type ToolAgentState,
  type ToolAgentToolResult,
} from "../tool-agent.js";
import type { ToolAgentMcpToolCatalogSnapshot } from "../mcp/types.js";
import { userMessageContentMatchesInput } from "../runtime/user-turn-timestamp.js";

export {
  buildActiveSkillsBlockContent,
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
} from "../tool-agent.js";

export type OpenAiEnabledRule = ToolAgentEnabledRule;
export type OpenAiEnabledSkillCatalogEntry = ToolAgentEnabledSkillCatalogEntry;
export type OpenAiActiveSkillResourceEntry = ToolAgentActiveSkill["resources"][number];
export type OpenAiActiveSkill = ToolAgentActiveSkill;
export type OpenAiPlanMetadata = ToolAgentPlanMetadata;
export type OpenAiExtensionSystemPrompt = ToolAgentExtensionSystemPrompt;
export type OpenAiToolAgentBasicInfo = ToolAgentBasicInfo;
export type OpenAiToolAgentState = ToolAgentState;
export type OpenAiToolResult = ToolAgentToolResult;
export type OpenAiAttributionFlags = ToolAgentAttributionFlags;

export function startOpenAiToolAgentState(
  history: LlmMessage[],
  userInput: string,
  assetRoot = process.cwd(),
  enabledRules: OpenAiEnabledRule[] = [],
  enabledSkillCatalog: OpenAiEnabledSkillCatalogEntry[] = [],
  model: string,
  planMetadata?: OpenAiPlanMetadata,
  extensionSystemPrompts: OpenAiExtensionSystemPrompt[] = [],
  dreamsContextText?: string,
  basicInfo?: OpenAiToolAgentBasicInfo,
  hostUiPromptSection?: string,
  loopEnabled?: boolean,
  mcpToolCatalog?: ToolAgentMcpToolCatalogSnapshot,
  attribution?: OpenAiAttributionFlags,
  providerId?: string,
  webFetchEnabled?: boolean,
  codeMode?: CodeModeSetting,
): OpenAiToolAgentState {
  return startToolAgentState(
    buildOpenAiToolAgentMessages(
      history,
      assetRoot,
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
      providerId,
      webFetchEnabled,
      codeMode,
    ),
    userInput,
  );
}

export function continueOpenAiToolAgentState(
  history: LlmMessage[],
  assetRoot = process.cwd(),
  enabledRules: OpenAiEnabledRule[] = [],
  enabledSkillCatalog: OpenAiEnabledSkillCatalogEntry[] = [],
  model: string,
  planMetadata?: OpenAiPlanMetadata,
  extensionSystemPrompts: OpenAiExtensionSystemPrompt[] = [],
  dreamsContextText?: string,
  basicInfo?: OpenAiToolAgentBasicInfo,
  hostUiPromptSection?: string,
  loopEnabled?: boolean,
  mcpToolCatalog?: ToolAgentMcpToolCatalogSnapshot,
  attribution?: OpenAiAttributionFlags,
  providerId?: string,
  webFetchEnabled?: boolean,
  codeMode?: CodeModeSetting,
): OpenAiToolAgentState {
  return continueToolAgentState(
    buildOpenAiToolAgentMessages(
      history,
      assetRoot,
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
      providerId,
      webFetchEnabled,
      codeMode,
    ),
  );
}

function buildOpenAiToolAgentMessages(
  history: LlmMessage[],
  assetRoot: string,
  enabledRules: OpenAiEnabledRule[],
  enabledSkillCatalog: OpenAiEnabledSkillCatalogEntry[],
  model: string,
  planMetadata: OpenAiPlanMetadata | undefined,
  extensionSystemPrompts: OpenAiExtensionSystemPrompt[],
  dreamsContextText: string | undefined,
  basicInfo: OpenAiToolAgentBasicInfo | undefined,
  hostUiPromptSection: string | undefined,
  loopEnabled: boolean | undefined,
  mcpToolCatalog: ToolAgentMcpToolCatalogSnapshot | undefined,
  attribution: OpenAiAttributionFlags | undefined,
  providerId: string | undefined,
  webFetchEnabled: boolean | undefined,
  codeMode: CodeModeSetting | undefined,
): JsonValue[] {
  return buildToolAgentMessages({
    historyMessages: llmHistoryToOpenAiMessages(history, assetRoot),
    enabledRules,
    enabledSkillCatalog,
    ...(mcpToolCatalog === undefined ? {} : { mcpToolCatalog }),
    model,
    ...(providerId === undefined ? {} : { providerId }),
    ...(planMetadata === undefined ? {} : { planMetadata }),
    extensionSystemPrompts,
    ...(dreamsContextText === undefined ? {} : { dreamsContextText }),
    ...(basicInfo === undefined ? {} : { basicInfo }),
    ...(hostUiPromptSection === undefined ? {} : { hostUiPromptSection }),
    ...(loopEnabled === true ? { loopEnabled: true } : {}),
    ...(attribution === undefined ? {} : { attribution }),
    ...(webFetchEnabled === undefined ? {} : { webFetchEnabled }),
    ...(codeMode === undefined ? {} : { codeMode }),
  });
}

export function appendOpenAiToolResultMessages(
  state: OpenAiToolAgentState,
  results: OpenAiToolResult[],
): OpenAiToolAgentState {
  return appendToolResultMessages(state, results);
}

export function appendOpenAiToolResultMessage(
  state: OpenAiToolAgentState,
  toolCallId: string,
  content: string,
): OpenAiToolAgentState {
  return appendToolResultMessage(state, toolCallId, content);
}

export function appendOpenAiUserMessage(
  state: OpenAiToolAgentState,
  content: string,
): OpenAiToolAgentState {
  return appendUserMessage(state, content);
}

export function appendOpenAiUserLlmMessage(
  state: OpenAiToolAgentState,
  message: LlmMessage,
  assetRoot = process.cwd(),
): OpenAiToolAgentState {
  if (message.role !== "user") {
    throw new Error("appendOpenAiUserLlmMessage only supports user messages.");
  }

  return {
    messages: [
      ...state.messages.map((item) => cloneJsonValue(item)),
      llmMessageToOpenAiMessage(message, assetRoot),
    ],
    steps: state.steps,
  };
}

export function extractLastOpenAiAssistantText(state: OpenAiToolAgentState): string | undefined {
  return extractLastAssistantText(state);
}

export function truncateOpenAiToolAgentStateForContextRetry(state: OpenAiToolAgentState): {
  state: OpenAiToolAgentState;
  changed: boolean;
} {
  return truncateToolAgentStateForContextRetry(state);
}

export function truncateOpenAiHistoryForCompaction(history: LlmMessage[]): {
  history: LlmMessage[];
  changed: boolean;
} {
  return truncateHistoryForCompaction(history);
}

export function rebuildOpenAiToolAgentStateAfterCompaction(
  history: LlmMessage[],
  userInput: string,
  retryState: OpenAiToolAgentState,
  assetRoot = process.cwd(),
  enabledRules: OpenAiEnabledRule[] = [],
  enabledSkillCatalog: OpenAiEnabledSkillCatalogEntry[] = [],
  model: string,
  planMetadata?: OpenAiPlanMetadata,
  extensionSystemPrompts: OpenAiExtensionSystemPrompt[] = [],
  dreamsContextText?: string,
  basicInfo?: OpenAiToolAgentBasicInfo,
  hostUiPromptSection?: string,
  loopEnabled?: boolean,
  mcpToolCatalog?: ToolAgentMcpToolCatalogSnapshot,
  attribution?: OpenAiAttributionFlags,
  providerId?: string,
  webFetchEnabled?: boolean,
  codeMode?: CodeModeSetting,
): OpenAiToolAgentState {
  const preservedSpiritSystemMessage = findSpiritSystemMessageContent(retryState.messages);
  const rebuilt = startOpenAiToolAgentState(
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
    providerId,
    webFetchEnabled,
    codeMode,
  );
  if (preservedSpiritSystemMessage !== undefined) {
    const preservedDreams = hasDreamsSystemMessage(preservedSpiritSystemMessage);
    const preservedBasicInfo = hasBasicInfoSystemMessage(preservedSpiritSystemMessage);
    const preservedLoop = hasLoopModeSystemMessage(preservedSpiritSystemMessage);
    const preservedAttribution = hasAttributionSystemMessage(preservedSpiritSystemMessage);
    rebuilt.messages[0] = {
      role: "system",
      content: buildToolAgentSystemMessage(
        model,
        providerId,
        { webFetchEnabled },
        preservedSpiritSystemMessage,
        preservedDreams ? undefined : buildDreamsSystemMessage(dreamsContextText),
        preservedLoop ? undefined : buildLoopModeSystemMessage(loopEnabled),
        preservedAttribution ? undefined : buildAttributionSystemMessage(attribution),
        preservedBasicInfo ? undefined : buildBasicInfoSystemMessage(basicInfo),
      ),
    };
  }
  rebuilt.steps = retryState.steps;

  const userIndex = findLastMatchingIndex(retryState.messages, (message) =>
    isOpenAiUserMessageForInput(message, userInput),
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

function isOpenAiUserMessageForInput(message: JsonValue, userInput: string): boolean {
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

export { llmHistoryToOpenAiMessages, llmMessageToOpenAiMessage };
