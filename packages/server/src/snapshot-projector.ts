import type { BridgeRuntimeSnapshot } from "@spiritagent/agent-core/host-bridge";
import type { RuntimeSubagentSessionSummary } from "@spiritagent/agent-core";

import type { ServerRuntimeResult } from "./runtime-factory.js";

/**
 * Projects a session runtime into the daemon runtime snapshot shape consumed by
 * CLI, Desktop, Web, and ACP clients.
 */
export function buildServerSnapshot(
  runtimeResult: ServerRuntimeResult,
  nativeChildSessions: readonly RuntimeSubagentSessionSummary[] = [],
): BridgeRuntimeSnapshot {
  const target = runtimeResult.runtime;
  const pendingUserTurn = target.pendingUserTurn();
  const pendingAuxState = target.pendingAuxState();
  const currentPendingApproval = target.currentPendingApproval();
  const currentPendingQuestions = target.currentPendingQuestions();
  const backgroundToolStatus = target.backgroundToolStatus();
  const childSessions = [...target.childSessions()];
  const knownChildKeys = new Set(
    childSessions.map((child) => `${child.sessionId}\n${child.parentToolCallId}`),
  );
  for (const child of nativeChildSessions) {
    const key = `${child.sessionId}\n${child.parentToolCallId}`;
    if (!knownChildKeys.has(key)) {
      knownChildKeys.add(key);
      childSessions.push(child);
    }
  }

  const model = runtimeResult.modelRef;
  return {
    ...(model?.selectedByThread
      ? {
          threadModel: {
            providerId: model.providerId,
            name: model.name,
            ...(model.options ? { options: model.options } : {}),
          },
        }
      : {}),
    ...(pendingUserTurn !== undefined ? { pendingUserTurn } : {}),
    pendingImagePaths: [...target.pendingImagePaths()],
    pendingMcpResources: target.pendingMcpResources().map((resource) => ({
      server: resource.server,
      displayName: resource.displayName,
      uri: resource.uri,
      ...(resource.mimeType !== undefined ? { mimeType: resource.mimeType } : {}),
      readAtUnixMs: resource.readAtUnixMs,
      content: resource.content,
    })),
    ...(pendingAuxState !== undefined ? { pendingAuxState } : {}),
    hasPendingApproval: target.hasPendingApproval(),
    hasPendingManualApproval: target.hasPendingManualApproval(),
    hasPendingQuestions: target.hasPendingQuestions(),
    ...(currentPendingApproval !== undefined ? { currentPendingApproval } : {}),
    childSessions,
    ...(currentPendingQuestions !== undefined ? { currentPendingQuestions } : {}),
    isBusy: target.isBusy(),
    approvalLevel: runtimeResult.approvalLevelSnapshot(),
    ...(backgroundToolStatus !== undefined ? { backgroundToolStatus } : {}),
    backgroundTasks: target.backgroundTaskRecords(),
    backgroundTaskNotifications: target.backgroundTaskNotifications(),
  };
}
