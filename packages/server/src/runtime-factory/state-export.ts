import {
  buildAttributionSystemMessage,
  buildBasicInfoSystemMessage,
  buildExtensionsSystemMessage,
  buildMcpCatalogSystemMessage,
  buildRulesSystemMessage,
  buildSkillsCatalogSystemMessage,
  buildToolAgentHostPrompt,
  buildHarnessHostPrompt,
  continueToolAgentStateFromHistory,
  exportNeutralHistory,
  rebuildToolAgentStateAfterCompaction,
  startToolAgentStateFromHistory,
  type AgentRuntime,
  type JsonValue,
  type LlmMessage,
  type ProviderRuntimeConfig,
  type ToolAgentBasicInfo,
  type ToolAgentEnabledRule,
  type ToolAgentEnabledSkillCatalogEntry,
  type ToolAgentExtensionSystemPrompt,
  type ToolAgentState,
} from "@spiritagent/agent-core";
import type { HostToolExecutorProxy } from "@spiritagent/agent-core/host-bridge";

export interface RuntimePromptContextDeps {
  sessionId: string;
  workspaceRoot: string;
  transportConfig: ProviderRuntimeConfig;
  toolExecutor: HostToolExecutorProxy;
  enabledRules: ToolAgentEnabledRule[];
  enabledSkillCatalog: ToolAgentEnabledSkillCatalogEntry[];
  basicInfo: ToolAgentBasicInfo;
  harness?: boolean;
  hostUiPromptSection?: string;
  hostPromptProviderId?: string;
  resolveExtensionSystemPrompts: () => ToolAgentExtensionSystemPrompt[];
  getAttribution: () => { commitEnabled: boolean; prEnabled: boolean } | undefined;
}

export interface RuntimeStateFactories {
  createToolAgentState: (messages: LlmMessage[], userInput: string) => ToolAgentState;
  createContinuationState: (messages: LlmMessage[]) => ToolAgentState;
  rebuildRetryStateAfterCompaction: (
    messages: LlmMessage[],
    userInput: string,
    retryState: ToolAgentState,
  ) => ToolAgentState;
}

export function createRuntimeStateFactories(deps: RuntimePromptContextDeps): RuntimeStateFactories {
  const sharedHistoryOptions = () => {
    const attribution = deps.getAttribution();
    return {
      enabledRules: deps.enabledRules,
      enabledSkillCatalog: deps.enabledSkillCatalog,
      model: deps.transportConfig.model,
      extensionSystemPrompts: deps.resolveExtensionSystemPrompts(),
      basicInfo: deps.basicInfo,
      ...(deps.hostUiPromptSection === undefined
        ? {}
        : { hostUiPromptSection: deps.hostUiPromptSection }),
      mcpToolCatalog: deps.toolExecutor.mcpToolCatalogSnapshot(),
      ...(attribution === undefined ? {} : { attribution }),
      ...(deps.hostPromptProviderId === undefined
        ? {}
        : { providerDisplayName: deps.hostPromptProviderId }),
      ...(deps.transportConfig.webFetchEnabled === undefined
        ? {}
        : { webFetchEnabled: deps.transportConfig.webFetchEnabled }),
    };
  };

  return {
    createToolAgentState: (messages: LlmMessage[], userInput: string) =>
      startToolAgentStateFromHistory({
        history: messages,
        userInput,
        ...sharedHistoryOptions(),
      }),

    createContinuationState: (messages: LlmMessage[]) =>
      continueToolAgentStateFromHistory({
        history: messages,
        ...sharedHistoryOptions(),
      }),

    rebuildRetryStateAfterCompaction: (
      messages: LlmMessage[],
      _userInput: string,
      retryState: ToolAgentState,
    ) =>
      rebuildToolAgentStateAfterCompaction({
        history: messages,
        retryState,
        ...sharedHistoryOptions(),
      }),
  };
}

// The provider owns its tool surface, working transcript and context management.
function harnessSections(deps: RuntimePromptContextDeps) {
  const basicInfo = { ...deps.basicInfo };
  delete basicInfo.sessionTranscript;
  return {
    tool_agent: buildHarnessHostPrompt(
      deps.transportConfig.model,
      deps.sessionId,
      deps.hostPromptProviderId,
    ),
    hostUi: deps.hostUiPromptSection,
    rules: buildRulesSystemMessage(deps.enabledRules),
    skillsCatalog: buildSkillsCatalogSystemMessage(deps.enabledSkillCatalog),
    attribution: buildAttributionSystemMessage(deps.getAttribution()),
    extensions: buildExtensionsSystemMessage(deps.resolveExtensionSystemPrompts()),
    basicInfo: buildBasicInfoSystemMessage(basicInfo),
  };
}

export function buildHarnessSystemPrompt(deps: RuntimePromptContextDeps) {
  return Object.values(harnessSections(deps)).filter(Boolean).join("\n\n");
}

export function exportRuntimeStateSnapshot(
  runtime: AgentRuntime<ProviderRuntimeConfig, ToolAgentState, JsonValue>,
  deps: RuntimePromptContextDeps,
) {
  const apiMessages = exportNeutralHistory([...runtime.history()]);
  if (deps.harness)
    return {
      apiMessages,
      requestTrace: [...runtime.requestTrace()],
      systemPrompts: harnessSections(deps),
    };
  const rulesSystemPrompt = buildRulesSystemMessage(deps.enabledRules);
  const skillsCatalogSystemPrompt = buildSkillsCatalogSystemMessage(deps.enabledSkillCatalog);
  const mcpCatalogSystemPrompt = buildMcpCatalogSystemMessage(
    deps.toolExecutor.mcpToolCatalogSnapshot(),
  );
  const attributionSystemPrompt = buildAttributionSystemMessage(deps.getAttribution());
  const extensionsSystemPrompt = buildExtensionsSystemMessage(deps.resolveExtensionSystemPrompts());
  const basicInfoSystemPrompt = buildBasicInfoSystemMessage(deps.basicInfo);
  return {
    apiMessages,
    requestTrace: [...runtime.requestTrace()],
    systemPrompts: {
      tool_agent: buildToolAgentHostPrompt(deps.transportConfig.model, deps.hostPromptProviderId, {
        webFetchEnabled: deps.transportConfig.webFetchEnabled,
      }),
      ...(rulesSystemPrompt === undefined ? {} : { rules: rulesSystemPrompt }),
      ...(skillsCatalogSystemPrompt === undefined
        ? {}
        : { skillsCatalog: skillsCatalogSystemPrompt }),
      ...(mcpCatalogSystemPrompt === undefined ? {} : { mcpCatalog: mcpCatalogSystemPrompt }),
      ...(attributionSystemPrompt === undefined ? {} : { attribution: attributionSystemPrompt }),
      ...(extensionsSystemPrompt === undefined ? {} : { extensions: extensionsSystemPrompt }),
      ...(basicInfoSystemPrompt === undefined ? {} : { basicInfo: basicInfoSystemPrompt }),
      ...(deps.hostUiPromptSection === undefined ? {} : { hostUi: deps.hostUiPromptSection }),
    },
  };
}
