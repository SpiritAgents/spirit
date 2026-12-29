import { createLlmMessageContentFromTextAndImages, type LlmMessage } from "../ports.js";
import { appendHookAdditionalContexts, runSubmitPromptHook } from "../hooks/integration.js";
import { SubmitPromptHookDeniedError } from "../hooks/errors.js";
import { formatNestedAgentsReminder } from "../nested-agents.js";

import {
  formatPendingMcpResourceContext,
  formatPendingWorkspaceFileContext,
  repairMissingToolResultsInHistory,
} from "./helpers.js";
import { formatUserMessageContentForLlm } from "./user-turn-timestamp.js";
import type { ToolAgentActiveSkill, ToolAgentMcpAppContext } from "../tool-agent.js";
import type {
  ThreadMessage,
  AgentRuntimeOptions,
  PendingMcpResource,
  PendingWorkspaceFile,
} from "./types.js";

type ContextMessageRole = "system" | "user" | "assistant";

export interface ContextRuntime<Config, State, ToolRequest> {
  options: AgentRuntimeOptions<Config, State, ToolRequest>;
  historyStore: LlmMessage[];
  pendingUserTurnStore: string | undefined;
  takePendingImages(): string[];
  takePendingMcpResources(): PendingMcpResource[];
  takePendingMcpAppModelContexts(): ToolAgentMcpAppContext[];
  recordContextMessage(role: ContextMessageRole, content: string): void;
}

export async function prepareSubmittedUserTurn<Config, State, ToolRequest>(
  runtime: ContextRuntime<Config, State, ToolRequest>,
  userInput: string,
  explicitImages: string[],
  explicitWorkspaceFiles: PendingWorkspaceFile[] = [],
  activeSkillsForTurn: ToolAgentActiveSkill[] = [],
  threadMessage?: ThreadMessage,
): Promise<State> {
  // A remote sender must never consume the recipient's draft attachments, skills or app context.
  if (threadMessage) {
    for (const context of threadMessage.additionalContexts)
      runtime.recordContextMessage("system", context);
    runtime.historyStore = repairMissingToolResultsInHistory(runtime.historyStore);
    runtime.recordContextMessage(
      "user",
      formatUserMessageContentForLlm(userInput, [], [], threadMessage.senderThreadId),
    );
    runtime.pendingUserTurnStore = userInput;
    return runtime.options.createToolAgentState(runtime.historyStore, userInput);
  }
  const images = explicitImages.length > 0 ? [...explicitImages] : runtime.takePendingImages();
  const workspaceFiles: PendingWorkspaceFile[] = [
    ...explicitWorkspaceFiles,
    ...(runtime.options.resolveWorkspaceFilesFromInput
      ? await runtime.options.resolveWorkspaceFilesFromInput(userInput)
      : []),
  ];
  const resources = runtime.takePendingMcpResources();
  const imagePaths = new Set(images);
  const videoPaths = new Set<string>();
  const audioPaths = new Set<string>();
  const documentPaths = new Set<string>();

  for (const file of workspaceFiles) {
    if (file.kind === "image") {
      imagePaths.add(file.path);
      continue;
    }

    if (file.kind === "video") {
      videoPaths.add(file.path);
      continue;
    }

    if (file.kind === "audio") {
      audioPaths.add(file.path);
      continue;
    }

    if (file.kind === "document") {
      documentPaths.add(file.path);
      continue;
    }

    runtime.recordContextMessage("system", formatPendingWorkspaceFileContext(file));
  }
  if (workspaceFiles.length > 0 && runtime.options.nestedAgentsTracker) {
    const notifications = await runtime.options.nestedAgentsTracker.discoverForWorkspaceFiles(
      workspaceFiles.map((file) => file.path),
    );
    const reminder = formatNestedAgentsReminder(notifications);
    if (reminder) {
      runtime.recordContextMessage("system", reminder);
    }
  }
  for (const resource of resources) {
    runtime.recordContextMessage("system", formatPendingMcpResourceContext(resource));
  }

  const submitHookResult = await runSubmitPromptHook(runtime.options, userInput);
  appendHookAdditionalContexts(
    (role, content) => runtime.recordContextMessage(role, content),
    submitHookResult.additionalContexts,
  );
  if (submitHookResult.denied) {
    throw new SubmitPromptHookDeniedError(
      submitHookResult.userMessage ?? submitHookResult.agentMessage ?? "Prompt denied by hook.",
      submitHookResult.followupMessage?.trim() || undefined,
    );
  }

  runtime.historyStore = repairMissingToolResultsInHistory(runtime.historyStore);
  const mcpAppContexts = runtime.takePendingMcpAppModelContexts();
  const contentForLlm = formatUserMessageContentForLlm(
    userInput,
    activeSkillsForTurn,
    mcpAppContexts,
  );
  runtime.historyStore.push({
    role: "user",
    content: [
      {
        type: "text",
        text: contentForLlm,
        userTextStart: contentForLlm.length - userInput.length,
      },
      ...createLlmMessageContentFromTextAndImages(
        "",
        [...imagePaths],
        [...videoPaths],
        [...audioPaths],
        [...documentPaths],
      ),
    ],
  });
  runtime.pendingUserTurnStore = userInput;
  return runtime.options.createToolAgentState(runtime.historyStore, userInput);
}
