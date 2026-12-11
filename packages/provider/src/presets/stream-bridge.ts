export {
  buildAiSdkTools,
  generateAiSdkJsonSchema,
  normalizeAiSdkUsage,
  normalizeFinishReason,
  streamAiSdkJsonSchema,
  streamAiSdkTurn,
  toJsonObject,
  toJsonValue,
  type ExtractProviderStateInput,
  type GenerateAiSdkJsonSchemaOptions,
  type StreamAiSdkJsonSchemaOptions,
  type StreamAiSdkTurnOptions,
} from "./shared/stream-bridge.js";
export {
  providerMessagesToAiSdkMessages,
  type AiSdkAssistantReasoningPart,
  type ProviderMessagesToAiSdkMessagesInput,
} from "./shared/messages.js";
export {
  classifyPresetError,
  isContextOverflowMessage,
  type ClassifyPresetErrorOptions,
} from "./shared/error-classify.js";
export {
  ANTHROPIC_EPHEMERAL_CACHE_CONTROL,
  applyAnthropicPromptCacheMarkers,
  findLeadingSystemCacheIndex,
  findRecentCacheableTurnTailIndices,
  hasNonEmptyCacheableMessageContent,
  normalizePromptCacheKey,
  PROMPT_CACHE_KEY_MAX_LENGTH,
} from "./shared/prompt-cache.js";
