import { type ChatArchive } from "@spiritagent/agent-core";
import { type HostAutomationDefinition } from "@spiritagent/automations";
import { normalizeApprovalLevel } from "@spiritagent/permissions/approval-level";

import type { DesktopHostRuntime } from "@spiritagent/sessions/host/runtime";
import {
  closeRemoteDesktopRuntime,
  openRemoteDesktopRuntime,
  replyRemoteWorkspaceCapabilityTrust,
} from "@spiritagent/sessions/host/remote-runtime";
import { spiritDataDir, type DesktopConfigFile } from "@spiritagent/sessions/host/storage";

export interface CreateAutomationRuntimeInput {
  definition: HostAutomationDefinition;
  config: DesktopConfigFile;
  /** ID of the run's session. */
  sessionId: string;
  runId: string;
  title: string;
}

export interface AutomationRuntimeHandle {
  runtime: DesktopHostRuntime;
  dispose: () => Promise<void>;
  consumeTrustBlocked: () => boolean;
}

export function buildEmptyAutomationArchive(
  approvalLevel: HostAutomationDefinition["approvalLevel"],
): ChatArchive {
  return {
    messages: [],
    assistantAux: [],
    llmHistory: [],
    subagentSessions: [],
    loopEnabled: false,
    approvalLevel: normalizeApprovalLevel(approvalLevel),
  };
}

/** An automation run is a daemon session of kind `automation` that names its automation. */
export function buildAutomationRemoteRuntimeCreateInput(input: CreateAutomationRuntimeInput) {
  return {
    dataDir: spiritDataDir(),
    sessionId: input.sessionId,
    sessionKind: "automation" as const,
    origin: { automationId: input.definition.id, automationRunId: input.runId },
    title: input.title,
    workspaceRoot: input.definition.workspaceRoot,
    modelRef: input.definition.modelRef,
    ...(input.definition.effort !== undefined ? { effort: input.definition.effort } : {}),
    agentMode: "agent" as const,
    archive: buildEmptyAutomationArchive(input.definition.approvalLevel),
    approvalLevel: normalizeApprovalLevel(input.definition.approvalLevel),
  };
}

export async function createAutomationRuntime(
  input: CreateAutomationRuntimeInput,
): Promise<AutomationRuntimeHandle> {
  let trustBlocked = false;
  let runtime: DesktopHostRuntime | undefined;

  runtime = await openRemoteDesktopRuntime({
    ...buildAutomationRemoteRuntimeCreateInput(input),
    onWorkspaceCapabilityTrustRequested: (requestId) => {
      void handleAutomationWorkspaceCapabilityTrust(
        () => runtime,
        requestId,
        input.definition.approvalLevel,
        () => {
          trustBlocked = true;
        },
      );
    },
  });

  return {
    runtime,
    dispose: async () => {
      await closeRemoteDesktopRuntime(runtime);
    },
    consumeTrustBlocked: () => {
      if (!trustBlocked) {
        return false;
      }
      trustBlocked = false;
      return true;
    },
  };
}

export async function disposeAutomationRuntime(handle: AutomationRuntimeHandle): Promise<void> {
  await handle.dispose();
}

async function handleAutomationWorkspaceCapabilityTrust(
  runtimeRef: () => DesktopHostRuntime | undefined,
  requestId: string,
  approvalLevel: HostAutomationDefinition["approvalLevel"],
  markBlocked: () => void,
): Promise<void> {
  const runtime = runtimeRef();
  if (!runtime) {
    return;
  }
  if (approvalLevel === "bypass-approval") {
    await replyRemoteWorkspaceCapabilityTrust(runtime, requestId, "allowOnce");
    return;
  }
  markBlocked();
  await replyRemoteWorkspaceCapabilityTrust(runtime, requestId, "deny");
}
