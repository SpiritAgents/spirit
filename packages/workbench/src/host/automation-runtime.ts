import { type ChatArchive } from "@spiritagent/agent-core";
import { type HostAutomationDefinition } from "@spiritagent/automations";
import { normalizeApprovalLevel } from "@spiritagent/permissions/approval-level";

import {
  openRemoteDesktopRuntime,
  type RemoteDesktopRuntime,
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
  runtime: RemoteDesktopRuntime;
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
  let runtime: RemoteDesktopRuntime | undefined;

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
      await runtime.close();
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
  runtimeRef: () => RemoteDesktopRuntime | undefined,
  requestId: string,
  approvalLevel: HostAutomationDefinition["approvalLevel"],
  markBlocked: () => void,
): Promise<void> {
  const runtime = runtimeRef();
  if (!runtime) {
    return;
  }
  if (approvalLevel === "bypass-approval") {
    await runtime.replyWorkspaceCapabilityTrust(requestId, "allowOnce");
    return;
  }
  markBlocked();
  await runtime.replyWorkspaceCapabilityTrust(requestId, "deny");
}
