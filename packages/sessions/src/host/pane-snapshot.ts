import { projectInlineThreads } from "./subagent-viewer.js";
import { appendQueuedUserTurnSnapshots } from "./message-queue.js";
import { isSessionBundleBusy } from "./session-bundle.js";
import type { DesktopConversationSnapshotView } from "./conversation-snapshot.js";
import type { SessionBundle } from "./session-bundle.js";

import type {
  ConversationSnapshot,
  DesktopGitSnapshot,
  DesktopWorkspaceBinding,
  ModelRef,
  PaneSessionSlice,
  PendingAssistantAux,
} from "@spiritagent/api/types";
import { mapPendingAuxState, mapPendingToolApproval } from "./snapshot-mappers.js";
import { mapPendingQuestions } from "./service-utils.js";
import type { DesktopToolRequest } from "@spiritagent/api/commands";

export function buildPaneSessionSlice(input: {
  bundle: SessionBundle;
  conversationSnapshotView?: DesktopConversationSnapshotView;
  livePendingAux?: PendingAssistantAux;
  isForegroundActive: boolean;
  pendingApproval?: {
    requestId?: string;
    toolName: string;
    request: DesktopToolRequest;
    prompt: import("@spiritagent/agent-core").ToolApprovalPrompt;
    rememberTarget?: import("@spiritagent/agent-core").PermissionMemoryTarget;
    subagentSessionId?: string;
  };
  pendingQuestions?: import("@spiritagent/agent-core").RuntimePendingQuestions<DesktopToolRequest>;
  pendingImagePaths?: string[];
  pendingMcpResources?: import("@spiritagent/api/types").PendingMcpResource[];
  pendingUserTurn?: string;
  paneWorkspace?: {
    workspaceRoot: string;
    workspaceBinding: DesktopWorkspaceBinding;
    git: DesktopGitSnapshot;
  };
  paneModel?: {
    activeModel: ModelRef;
    activeApiKeyConfigured: boolean;
  };
}): PaneSessionSlice {
  const { bundle } = input;
  const rawConversationMessages = input.conversationSnapshotView
    ? input.conversationSnapshotView.buildMessagesWithPendingAssistant({
        messages: bundle.messageTimeline.toMessages(),
        livePendingAux: input.livePendingAux,
        rewindableMessageIds: bundle.rewindableMessageIds,
      })
    : bundle.messageTimeline.toMessages();

  const conversationMessages = appendQueuedUserTurnSnapshots(
    rawConversationMessages,
    bundle.queuedUserTurns,
  );

  const conversation: ConversationSnapshot = {
    revision: bundle.conversationRevision,
    messages: projectInlineThreads(bundle, conversationMessages),
    approvalLevel: bundle.approvalLevel,
    ...(input.pendingUserTurn ? { pendingUserTurn: input.pendingUserTurn } : {}),
    pendingImagePaths: [...(input.pendingImagePaths ?? [])],
    pendingMcpResources: [...(input.pendingMcpResources ?? [])],
    ...(input.livePendingAux ? { pendingAuxState: mapPendingAuxState(input.livePendingAux)! } : {}),
    ...(input.pendingApproval
      ? {
          pendingToolApproval: mapPendingToolApproval({
            requestId: input.pendingApproval.requestId,
            toolName: input.pendingApproval.toolName,
            request: input.pendingApproval.request,
            prompt: input.pendingApproval.prompt,
            ...(input.pendingApproval.rememberTarget
              ? { rememberTarget: input.pendingApproval.rememberTarget }
              : {}),
            ...(input.pendingApproval.subagentSessionId
              ? { subagentSessionId: input.pendingApproval.subagentSessionId }
              : {}),
          }),
        }
      : {}),
    ...(input.pendingQuestions
      ? { pendingQuestions: mapPendingQuestions(input.pendingQuestions) }
      : {}),
    ...(bundle.runtime?.threadModel ? { threadModel: bundle.runtime.threadModel } : {}),
    ...(bundle.runtime?.composerPrediction
      ? { composerPrediction: bundle.runtime.composerPrediction }
      : {}),
    isBusy: isSessionBundleBusy(bundle),
    ...(bundle.rewindWarnings.length > 0
      ? { rewindWarnings: bundle.rewindWarnings.map((warning) => ({ ...warning })) }
      : {}),
    ...(bundle.cachedTodoSnapshot ? { todos: bundle.cachedTodoSnapshot } : {}),
    ...(bundle.contextUsage ? { contextUsage: { ...bundle.contextUsage } } : {}),
    ...(bundle.lastInputTokens !== undefined ? { lastInputTokens: bundle.lastInputTokens } : {}),
  };

  return {
    conversation,
    ...(bundle.activeSession ? { activeSession: { ...bundle.activeSession } } : {}),
    isForegroundActive: input.isForegroundActive,
    ...(input.paneWorkspace && !input.isForegroundActive
      ? {
          workspaceRoot: input.paneWorkspace.workspaceRoot,
          workspaceBinding: input.paneWorkspace.workspaceBinding,
          git: input.paneWorkspace.git,
        }
      : {}),
    ...(input.paneModel && !input.isForegroundActive ? input.paneModel : {}),
  };
}
