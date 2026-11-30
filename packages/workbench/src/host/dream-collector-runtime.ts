import { type RuntimeTurnResult } from "@spiritagent/agent-core";
import { setImmediate as waitForImmediate } from "node:timers/promises";

import type { HostDreamSourceSessionRef } from "@spiritagent/automations/dreams";
import type { ModelRef } from "@spiritagent/config";

import type { DesktopToolRequest } from "@spiritagent/sessions/host/contracts";
import type { DesktopHostRuntime } from "@spiritagent/sessions/host/runtime";
import {
  closeRemoteDesktopRuntime,
  openRemoteDesktopRuntime,
  replyRemoteWorkspaceCapabilityTrust,
} from "@spiritagent/sessions/host/remote-runtime";
import { buildEmptyAutomationArchive } from "./automation-runtime.js";
import { spiritDataDir } from "@spiritagent/sessions/host/storage";

export interface CreateDreamCollectorRuntimeInput {
  /** ID of the collector's own session. */
  sessionId: string;
  title?: string;
  workspaceRoot: string;
  gitBranch: string;
  modelRef: ModelRef;
  dreamSourceSession: HostDreamSourceSessionRef;
  approvalLevel?: "default" | "auto-approval" | "bypass-approval";
}

export interface DreamCollectorRuntimeHandle {
  runtime: DesktopHostRuntime;
  dispose: () => Promise<void>;
}

export function buildDreamCollectorRemoteCreateInput(input: CreateDreamCollectorRuntimeInput) {
  return {
    dataDir: spiritDataDir(),
    sessionId: input.sessionId,
    ...(input.title ? { title: input.title } : {}),
    workspaceRoot: input.workspaceRoot,
    modelRef: input.modelRef,
    agentMode: "agent" as const,
    archive: buildEmptyAutomationArchive(input.approvalLevel ?? "auto-approval"),
    approvalLevel: input.approvalLevel ?? ("auto-approval" as const),
    sessionKind: "dream-collector" as const,
    dreamScope: {
      workspaceRoot: input.workspaceRoot,
      gitBranch: input.gitBranch,
    },
    dreamSourceSession: input.dreamSourceSession,
  };
}

export async function createDreamCollectorRuntime(
  input: CreateDreamCollectorRuntimeInput,
): Promise<DreamCollectorRuntimeHandle> {
  let runtime: DesktopHostRuntime | undefined;
  runtime = await openRemoteDesktopRuntime({
    ...buildDreamCollectorRemoteCreateInput(input),
    onWorkspaceCapabilityTrustRequested: (requestId) => {
      void replyRemoteWorkspaceCapabilityTrust(runtime!, requestId, "allowOnce").catch((error) => {
        console.warn("[dream-collector] replyWorkspaceCapabilityTrust failed", error);
      });
    },
  });

  return {
    runtime,
    // Nothing else attaches to a collector session, so it is closed rather than left running.
    dispose: async () => {
      await closeRemoteDesktopRuntime(runtime, { closeSession: true });
    },
  };
}

export async function disposeDreamCollectorRuntime(
  handle: DreamCollectorRuntimeHandle,
): Promise<void> {
  await handle.dispose();
}

export async function submitDreamCollectorTurn(
  runtime: DesktopHostRuntime,
  text: string,
): Promise<RuntimeTurnResult<unknown, DesktopToolRequest>> {
  await runtime.startUserTurnStreaming(text);
  return waitForDreamCollectorTurnResult(runtime);
}

export async function resumeDreamCollectorTurn(
  runtime: DesktopHostRuntime,
  resume: () => Promise<void>,
): Promise<RuntimeTurnResult<unknown, DesktopToolRequest>> {
  await resume();
  return waitForDreamCollectorTurnResult(runtime);
}

async function waitForDreamCollectorTurnResult(
  runtime: DesktopHostRuntime,
): Promise<RuntimeTurnResult<unknown, DesktopToolRequest>> {
  while (true) {
    const completed = runtime.takeCompletedTurnResult();
    if (completed) {
      return completed;
    }
    if (!runtime.isBusy()) {
      throw new Error("Dream collector runtime ended without a turn result.");
    }
    runtime.tickThinkingSpinner();
    await runtime.poll();
    await waitForImmediate();
  }
}
