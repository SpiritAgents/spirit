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
  stagePendingDraft(explicitImages: string[]): {
    images: string[];
    resources: PendingMcpResource[];
    appContexts: ToolAgentMcpAppContext[];
    consumeAttachments(): void;
    consumeAppContexts(): void;
  };
  recordContextMessage(role: ContextMessageRole, content: string): void;
}

export async function prepareSubmittedUserTurn<Config, State, ToolRequest>(
  runtime: ContextRuntime<Config, State, ToolRequest>,
  userInput: string,
  explicitImages: string[],
  explicitWorkspaceFiles: PendingWorkspaceFile[] = [],
  activeSkillsForTurn: ToolAgentActiveSkill[] = [],
  threadMessage?: ThreadMessage,
  commitMcpPrompt?: () => void,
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
  const draft = runtime.stagePendingDraft(explicitImages);
  const workspaceFiles: PendingWorkspaceFile[] = [
    ...explicitWorkspaceFiles,
    ...(runtime.options.resolveWorkspaceFilesFromInput
      ? await runtime.options.resolveWorkspaceFilesFromInput(userInput)
      : []),
  ];
  const fileContexts: string[] = [];
  const imagePaths = new Set(draft.images);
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

    fileContexts.push(formatPendingWorkspaceFileContext(file));
  }

  const submitHookResult = await runSubmitPromptHook(runtime.options, userInput);
  const attachments = createLlmMessageContentFromTextAndImages(
    "",
    [...imagePaths],
    [...videoPaths],
    [...audioPaths],
    [...documentPaths],
  );
  if (!submitHookResult.denied && runtime.options.persistUserMedia) {
    for (const [index, part] of attachments.entries()) {
      if (
        part.type === "image" ||
        part.type === "video" ||
        part.type === "audio" ||
        part.type === "document"
      ) {
        const originalPath = part.path;
        try {
          part.path = await runtime.options.persistUserMedia(originalPath, part.type);
          part.originalPath = originalPath;
        } catch (error) {
          // Direct operations report invalid references through their tool lifecycle.
          if (!runtime.options.directToolTurn) throw error;
          attachments[index] = {
            type: "text",
            text: `[${part.type} unavailable]`,
            source: "harness",
          };
        }
      }
    }
  }

  // Discovery marks instructions as seen. Defer it and all history writes until media is durable.
  if (workspaceFiles.length > 0 && runtime.options.nestedAgentsTracker) {
    const notifications = await runtime.options.nestedAgentsTracker.discoverForWorkspaceFiles(
      workspaceFiles.map((file) => file.path),
    );
    const reminder = formatNestedAgentsReminder(notifications);
    if (reminder) {
      fileContexts.push(reminder);
    }
  }
  commitMcpPrompt?.();
  draft.consumeAttachments();
  for (const context of fileContexts) runtime.recordContextMessage("system", context);
  for (const resource of draft.resources) {
    runtime.recordContextMessage("system", formatPendingMcpResourceContext(resource));
  }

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
  draft.consumeAppContexts();
  const contentForLlm = formatUserMessageContentForLlm(
    userInput,
    activeSkillsForTurn,
    draft.appContexts,
  );
  runtime.historyStore.push({
    role: "user",
    content: [
      {
        type: "text",
        text: contentForLlm,
        userTextStart: contentForLlm.length - userInput.length,
      },
      ...attachments,
    ],
  });
  runtime.pendingUserTurnStore = userInput;
  return runtime.options.createToolAgentState(runtime.historyStore, userInput);
}
