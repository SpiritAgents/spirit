import { type RuntimeTurnResult } from "@spiritagent/agent-core";

import type { HostDreamSourceSessionRef } from "@spiritagent/automations/dreams";
import type { ModelRef } from "@spiritagent/config";

import type { DesktopToolRequest } from "@spiritagent/api/commands";
import {
  openRemoteDesktopRuntime,
  type RemoteDesktopRuntime,
} from "@spiritagent/sessions/host/remote-runtime";
import { spiritDataDir } from "@spiritagent/sessions/host/storage";

export interface CreateDreamCollectorRuntimeInput {
  /** ID of the collector's own session. */
  sessionId: string;
  title?: string;
  workspaceRoot: string;
  gitBranch: string;
  modelRef: ModelRef;
  dreamSourceSession: HostDreamSourceSessionRef;
  approvalLevel?: "default" | "bypass-approval";
}

export interface DreamCollectorRuntimeHandle {
  runtime: RemoteDesktopRuntime;
  dispose: () => Promise<void>;
}

export function buildDreamCollectorRemoteCreateInput(input: CreateDreamCollectorRuntimeInput) {
  return {
    dataDir: spiritDataDir(),
    sessionId: input.sessionId,
    ...(input.title ? { title: input.title } : {}),
    workspaceRoot: input.workspaceRoot,
    modelRef: input.modelRef,
    archive: {
      messages: [],
      assistantAux: [],
      llmHistory: [],
      subagentSessions: [],
      approvalLevel: input.approvalLevel ?? ("default" as const),
    },
    approvalLevel: input.approvalLevel ?? ("default" as const),
    sessionKind: "dream-collector" as const,
    dreamScope: {
      workspaceRoot: input.workspaceRoot,
      gitBranch: input.gitBranch,
    },
    dreamSourceSession: input.dreamSourceSession,
  };
}

const DREAM_COLLECTOR_FALLBACK_POLL_MS = 1_000;
const DREAM_COLLECTOR_UNTRACKED_POLL_MS = 25;

interface DreamCollectorActivityChannel {
  version(): number;
  isDisposed(): boolean;
  notify(): void;
  markDisposed(): void;
  waitForNextActivity(timeoutMs: number): Promise<void>;
}

function createDreamCollectorActivityChannel(): DreamCollectorActivityChannel {
  let version = 0;
  let disposed = false;
  const waiters = new Set<() => void>();

  const wakeAll = () => {
    if (waiters.size === 0) {
      return;
    }
    const pending = [...waiters];
    waiters.clear();
    for (const wake of pending) {
      wake();
    }
  };

  return {
    version: () => version,
    isDisposed: () => disposed,
    notify() {
      version += 1;
      wakeAll();
    },
    markDisposed() {
      disposed = true;
      version += 1;
      wakeAll();
    },
    waitForNextActivity(timeoutMs: number) {
      return new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timer);
          waiters.delete(finish);
          resolve();
        };
        const timer = setTimeout(finish, timeoutMs);
        timer.unref?.();
        waiters.add(finish);
      });
    },
  };
}

const runtimeActivityChannels = new WeakMap<RemoteDesktopRuntime, DreamCollectorActivityChannel>();

export async function createDreamCollectorRuntime(
  input: CreateDreamCollectorRuntimeInput,
): Promise<DreamCollectorRuntimeHandle> {
  const activityChannel = createDreamCollectorActivityChannel();
  let runtime: RemoteDesktopRuntime | undefined;
  runtime = await openRemoteDesktopRuntime({
    ...buildDreamCollectorRemoteCreateInput(input),
    onActivity: () => {
      activityChannel.notify();
    },
    onWorkspaceCapabilityTrustRequested: (requestId) => {
      void runtime
        ?.replyWorkspaceCapabilityTrust(requestId, "allowOnce")
        .catch((error: unknown) => {
          console.warn("[dream-collector] replyWorkspaceCapabilityTrust failed", error);
        });
    },
  });
  runtimeActivityChannels.set(runtime, activityChannel);

  return {
    runtime,
    // Nothing else attaches to a collector session, so it is closed rather than left running.
    dispose: async () => {
      activityChannel.markDisposed();
      await runtime.close({ closeSession: true });
    },
  };
}

export async function disposeDreamCollectorRuntime(
  handle: DreamCollectorRuntimeHandle,
): Promise<void> {
  await handle.dispose();
}

export async function submitDreamCollectorTurn(
  runtime: RemoteDesktopRuntime,
  text: string,
): Promise<RuntimeTurnResult<unknown, DesktopToolRequest>> {
  await runtime.startUserTurnStreaming(text);
  return waitForDreamCollectorTurnResult(runtime);
}

export async function resumeDreamCollectorTurn(
  runtime: RemoteDesktopRuntime,
  resume: () => Promise<void>,
): Promise<RuntimeTurnResult<unknown, DesktopToolRequest>> {
  await resume();
  return waitForDreamCollectorTurnResult(runtime);
}

function waitForDelay(timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    timer.unref?.();
  });
}

function takeCollectorResult(runtime: RemoteDesktopRuntime) {
  // Collectors have no timeline. Discard presentation batches up to the next result.
  while (runtime.drainEvents().length > 0) {
    // Each nonempty batch advances past at least one event.
  }
  return runtime.takeCompletedTurnResult();
}

async function waitForDreamCollectorTurnResult(
  runtime: RemoteDesktopRuntime,
): Promise<RuntimeTurnResult<unknown, DesktopToolRequest>> {
  const channel = runtimeActivityChannels.get(runtime);
  while (true) {
    const observedVersion = channel?.version() ?? 0;
    const completed = takeCollectorResult(runtime);
    if (completed) {
      return completed;
    }
    if (!runtime.isBusy()) {
      throw new Error("Dream collector runtime ended without a turn result.");
    }
    await runtime.poll();
    const completedAfterPoll = takeCollectorResult(runtime);
    if (completedAfterPoll) {
      return completedAfterPoll;
    }
    if (!runtime.isBusy()) {
      throw new Error("Dream collector runtime ended without a turn result.");
    }
    if (channel) {
      if (channel.isDisposed()) {
        throw new Error("Dream collector runtime ended without a turn result.");
      }
      if (channel.version() === observedVersion) {
        await channel.waitForNextActivity(DREAM_COLLECTOR_FALLBACK_POLL_MS);
      }
    } else {
      await waitForDelay(DREAM_COLLECTOR_UNTRACKED_POLL_MS);
    }
  }
}
