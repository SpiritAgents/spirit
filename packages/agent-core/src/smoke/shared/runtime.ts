import { setTimeout as waitForDelay } from "node:timers/promises";

import type { ProviderChatCapability } from "@spiritagent/provider";

import type { LlmMessage } from "../../ports.js";
import { createLlmMessageContentFromText } from "../../ports.js";
import {
  ProviderContractLlmTransport,
  type ProviderRuntimeConfig,
} from "../../provider-transport.js";
import { AgentRuntime, type RuntimeEvent } from "../../runtime.js";
import {
  appendLlmToolResultMessage,
  extractLastLlmAssistantText,
  startLlmToolAgentState,
} from "../../tool-agent-helpers.js";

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
    createToolAgentState: (messages, userInput) =>
      startLlmToolAgentState(messages, userInput, process.cwd(), [], [], model),
    appendToolResultMessage: appendLlmToolResultMessage,
    extractAssistantText: extractLastLlmAssistantText,
    ...(options.onEvent ? { onEvent: options.onEvent } : {}),
  });
}

export async function pollRuntimeUntilIdle<Config, State, ToolRequest>(
  runtime: AgentRuntime<Config, State, ToolRequest>,
  timeoutMs = 60_000,
  pollIntervalMs = 50,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (runtime.isBusy() && Date.now() < deadline) {
    await waitForDelay(pollIntervalMs);
    await runtime.poll();
  }

  return !runtime.isBusy();
}

export function buildCompactSmokeHistory(): LlmMessage[] {
  return [
    {
      role: "assistant",
      content: createLlmMessageContentFromText("Let me list packages/agent-core first."),
      toolCalls: [
        {
          id: "call-list-agent-core",
          name: "list_dir",
          argumentsJson: '{"path":"packages/agent-core"}',
        },
      ],
    },
    {
      role: "tool",
      toolCallId: "call-list-agent-core",
      content: createLlmMessageContentFromText("package.json\nsrc/provider-transport.ts"),
    },
    {
      role: "user",
      content: createLlmMessageContentFromText(
        "Migrate the agent runtime to provider contracts without changing the UI yet.",
      ),
    },
    {
      role: "assistant",
      content: createLlmMessageContentFromText(
        "OK, migrate the low-level provider and tool runtime first.",
      ),
    },
    {
      role: "user",
      content: createLlmMessageContentFromText(
        "When compacting, keep the migration goal, the contract status, and the remaining work.",
      ),
    },
    {
      role: "assistant",
      content: createLlmMessageContentFromText(
        "Got it; the summary will keep the goal, the verified pipeline, and the pending host work.",
      ),
    },
  ];
}
