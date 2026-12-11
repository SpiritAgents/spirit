import type { ProviderChatCapability } from "@spiritagent/provider";

import {
  ProviderContractLlmTransport,
  type ProviderRuntimeConfig,
} from "../../provider-transport.js";
import { AgentRuntime, type RuntimeEvent } from "../../runtime.js";
import { startToolAgentStateFromHistory } from "../../tool-agent-helpers.js";
import { appendToolResultMessage, extractLastAssistantText } from "../../tool-agent.js";

import { DemoToolExecutor, type DemoToolRequest } from "./demo-tool.js";

export function createProviderDemoRuntime(options: {
  model?: string;
  chat: ProviderChatCapability;
  onEvent?: (event: RuntimeEvent<DemoToolRequest>) => void;
}) {
  const model = options.model ?? "demo-model";
  const config: ProviderRuntimeConfig = {
    instanceId: "demo-provider",
    model,
    providerDisplayName: "Demo Provider",
    profile: {
      name: model,
      capabilities: ["languageModel"],
      source: "described",
    },
    resolveKnobs: () => ({}),
    chat: options.chat,
  };
  return new AgentRuntime({
    config,
    llmTransport: new ProviderContractLlmTransport(),
    toolExecutor: new DemoToolExecutor(),
    createToolAgentState: (history, userInput) =>
      startToolAgentStateFromHistory({ history, userInput, model }),
    appendToolResultMessage,
    extractAssistantText: extractLastAssistantText,
    ...(options.onEvent ? { onEvent: options.onEvent } : {}),
  });
}
