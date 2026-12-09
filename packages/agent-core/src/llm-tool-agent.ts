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
  appendLlmToolResultMessage,
  appendLlmUserLlmMessage,
  appendLlmUserMessage,
  continueLlmToolAgentState,
  extractLastLlmAssistantText,
  rebuildLlmToolAgentStateAfterCompaction,
  startLlmToolAgentState,
  truncateLlmHistoryForCompaction,
  truncateLlmToolAgentStateForContextRetry,
} from "./tool-agent-helpers.js";
export {
  assistantToolCallMessageFromState as assistantToolCallMessageFromLlmState,
  finalAssistantHistoryMessageFromState as finalAssistantHistoryMessageFromLlmState,
  type ToolAgentMcpAppContext,
} from "./tool-agent.js";

export type {
  LlmActiveSkill,
  LlmActiveSkillResourceEntry,
  LlmEnabledRule,
  LlmEnabledSkillCatalogEntry,
  LlmExtensionSystemPrompt,
  LlmPlanMetadata,
  LlmToolAgentBasicInfo,
  LlmToolAgentState,
} from "./tool-agent-helpers.js";
