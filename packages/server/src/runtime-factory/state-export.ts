import {
  buildAgentModeSystemMessage,
  buildAttributionSystemMessage,
  buildBasicInfoSystemMessage,
  buildExtensionsSystemMessage,
  buildLoopModeSystemMessage,
  buildMcpCatalogSystemMessage,
  buildRulesSystemMessage,
  buildSkillsCatalogSystemMessage,
  buildToolAgentHostPrompt,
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
  type ToolAgentPlanMetadata,
  type ToolAgentState,
} from "@spiritagent/agent-core";
import type { HostToolExecutorProxy } from "@spiritagent/agent-core/host-bridge";

export interface RuntimePromptContextDeps {
  workspaceRoot: string;
  transportConfig: ProviderRuntimeConfig;
  toolExecutor: HostToolExecutorProxy;
  enabledRules: ToolAgentEnabledRule[];
  enabledSkillCatalog: ToolAgentEnabledSkillCatalogEntry[];
  basicInfo: ToolAgentBasicInfo;
  hostUiPromptSection?: string;
  hostPromptProviderId?: string;
  getPlanMetadata: () => ToolAgentPlanMetadata | undefined;
  resolveExtensionSystemPrompts: () => ToolAgentExtensionSystemPrompt[];
  getLoopEnabled: () => boolean;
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
    const planMetadata = deps.getPlanMetadata();
    const attribution = deps.getAttribution();
    return {
      enabledRules: deps.enabledRules,
      enabledSkillCatalog: deps.enabledSkillCatalog,
      model: deps.transportConfig.model,
      ...(planMetadata === undefined ? {} : { planMetadata }),
      extensionSystemPrompts: deps.resolveExtensionSystemPrompts(),
      basicInfo: deps.basicInfo,
      ...(deps.hostUiPromptSection === undefined
        ? {}
        : { hostUiPromptSection: deps.hostUiPromptSection }),
      loopEnabled: deps.getLoopEnabled(),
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
      userInput: string,
      retryState: ToolAgentState,
    ) =>
      rebuildToolAgentStateAfterCompaction({
        history: messages,
        userInput,
        retryState,
        ...sharedHistoryOptions(),
      }),
  };
}

export function exportRuntimeStateSnapshot(
  runtime: AgentRuntime<ProviderRuntimeConfig, ToolAgentState, JsonValue>,
  deps: RuntimePromptContextDeps,
) {
  const apiMessages = exportNeutralHistory([...runtime.history()]);
  const rulesSystemPrompt = buildRulesSystemMessage(deps.enabledRules);
  const skillsCatalogSystemPrompt = buildSkillsCatalogSystemMessage(deps.enabledSkillCatalog);
  const mcpCatalogSystemPrompt = buildMcpCatalogSystemMessage(
    deps.toolExecutor.mcpToolCatalogSnapshot(),
  );
  const agentModeSystemPrompt = buildAgentModeSystemMessage(deps.getPlanMetadata());
  const attributionSystemPrompt = buildAttributionSystemMessage(deps.getAttribution());
  const loopModeSystemPrompt = buildLoopModeSystemMessage(runtime.loopEnabled());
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
      agentMode: agentModeSystemPrompt,
      ...(attributionSystemPrompt === undefined ? {} : { attribution: attributionSystemPrompt }),
      ...(loopModeSystemPrompt === undefined ? {} : { loopMode: loopModeSystemPrompt }),
      ...(extensionsSystemPrompt === undefined ? {} : { extensions: extensionsSystemPrompt }),
      ...(basicInfoSystemPrompt === undefined ? {} : { basicInfo: basicInfoSystemPrompt }),
      ...(deps.hostUiPromptSection === undefined ? {} : { hostUi: deps.hostUiPromptSection }),
    },
  };
}
