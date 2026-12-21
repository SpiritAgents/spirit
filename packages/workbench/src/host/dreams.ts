import { createHash, randomUUID } from "node:crypto";
import path from "node:path";

import i18n from "@spiritagent/i18n/host";
import { llmMessageTextContent, normalizeStoredLlmMessage } from "@spiritagent/agent-core";
import {
  createHostDreamStore,
  DREAM_RETENTION_MS as HOST_DREAM_RETENTION_MS,
  dreamLogsDirPath,
  pruneDreamLogs,
} from "@spiritagent/automations";
import {
  type HostDreamRecord,
  type HostDreamSessionProgress,
} from "@spiritagent/automations/dreams";
import { writeJsonAtomic } from "@spiritagent/config/atomic-file";

import type { StoredSessionDocument } from "@spiritagent/api/stored-sessions";
import type {
  DesktopDreamCollectorSnapshot,
  ModelRef,
  SessionListItem,
} from "@spiritagent/api/types";
import { spiritDataDir, type DesktopConfigFile } from "@spiritagent/sessions/host/storage";
import { assertBackgroundModelReady } from "./provider-readiness.js";
import {
  deleteDaemonSession,
  listDaemonSessions,
  loadDaemonSession,
} from "@spiritagent/sessions/host/daemon-sessions";
import { createSessionId } from "@spiritagent/sessions/session-id";
import {
  createDreamCollectorRuntime,
  disposeDreamCollectorRuntime,
  resumeDreamCollectorTurn,
  submitDreamCollectorTurn,
} from "./dream-collector-runtime.js";
import { storedSessionListItem } from "@spiritagent/sessions/host/sessions";
import {
  timelinePersistedSnapshotToMessages,
  type PersistedDesktopTimelineTurnSnapshot,
} from "@spiritagent/sessions/host/chat-schema";
import { sameWorkspaceRoot } from "@spiritagent/sessions/host/service-utils";

export const DREAM_COLLECTOR_TICK_INTERVAL_MS = 30_000;
export const DREAM_COLLECTOR_MONITOR_INTERVAL_MS = 5_000;
export const DREAM_COLLECTOR_BACKOFF_MS = 60_000;

const DREAM_COLLECTOR_SOURCE_CONTEXT_MAX_CHARS = 16_000;
const DREAM_COLLECTOR_INCREMENTAL_CONTEXT_MAX_CHARS = 8_000;
const DREAM_COLLECTOR_ANCHOR_CONTEXT_MAX_CHARS = 4_000;
const DREAM_COLLECTOR_ANCHOR_MESSAGE_COUNT = 4;
const DREAM_COLLECTOR_SESSION_COOLDOWN_MS = 2 * 60 * 1000;
const DREAM_CONTEXT_MAX_CHARS = 6_000;

async function listActiveDreams(input: {
  workspaceRoot: string;
  gitBranch?: string;
}): Promise<HostDreamRecord[]> {
  const gitBranch = input.gitBranch?.trim();
  if (!gitBranch) {
    return [];
  }

  const dreamStore = createHostDreamStore({
    spiritDataDir: spiritDataDir(),
    scope: {
      workspaceRoot: input.workspaceRoot,
      gitBranch,
    },
  });
  const { records } = await dreamStore.pruneAndList({
    includeDeleted: false,
    includeExpired: false,
  });
  return records;
}

export async function buildDreamContextText(input: {
  workspaceRoot: string;
  gitBranch?: string;
}): Promise<string> {
  const dreams = await listActiveDreams(input);
  if (dreams.length === 0) {
    return "";
  }

  const rendered = dreams
    .map((dream, index) => {
      const lines = [
        `${index + 1}. [id=${dream.id}] ${dream.title}`,
        `summary: ${dream.summary}`,
        dream.tags?.length ? `tags: ${dream.tags.join(", ")}` : "",
        `updatedAtUnixMs: ${dream.updatedAtUnixMs}`,
      ].filter(Boolean);
      return lines.join("\n");
    })
    .join("\n\n");
  return truncateText(rendered, DREAM_CONTEXT_MAX_CHARS);
}

export interface RunDesktopDreamCollectorOnceInput {
  workspaceRoot: string;
  gitBranch: string;
  collectorModel: ModelRef;
  config: DesktopConfigFile;
}

export interface RunDesktopDreamCollectorOnceDeps {
  getStatus(): DesktopDreamCollectorSnapshot;
  setStatus(next: DesktopDreamCollectorSnapshot): void;
  onDreamsMutated?: () => void;
}

export interface RunDesktopDreamCollectorOnceResult {
  didMutateDreams: boolean;
}

export async function runDesktopDreamCollectorOnce(
  input: RunDesktopDreamCollectorOnceInput,
  deps: RunDesktopDreamCollectorOnceDeps,
): Promise<RunDesktopDreamCollectorOnceResult> {
  const runId = randomUUID();
  const startedAtUnixMs = Date.now();
  const scope = {
    workspaceRoot: input.workspaceRoot,
    gitBranch: input.gitBranch,
  };
  let sourceSession: SessionListItem | undefined;
  let sourceContextMode: DreamCollectorSourceContextMode | undefined;
  let pendingCount = 0;
  let toolCalls: DesktopDreamCollectorRunLog["toolCalls"] = [];
  let blockedToolName: string | undefined;
  let didMutateDreams = false;
  const markDreamsMutated = () => {
    if (!didMutateDreams) {
      didMutateDreams = true;
      deps.onDreamsMutated?.();
    }
  };
  try {
    const now = Date.now();
    const cutoffUnixMs = now - HOST_DREAM_RETENTION_MS;
    const storedSessions = (await listDaemonSessions())
      .map(storedSessionListItem)
      .filter((session) => sameWorkspaceRoot(session.workspaceRoot, input.workspaceRoot))
      .filter((session) => session.gitBranch === input.gitBranch)
      .filter((session) => session.modifiedAtUnixMs >= cutoffUnixMs)
      .sort((left, right) => left.modifiedAtUnixMs - right.modifiedAtUnixMs);

    const dreamStore = createHostDreamStore({ spiritDataDir: spiritDataDir(), scope });
    const { prunedCount, sessionProgress: sessionProgressList } =
      await dreamStore.pruneAndListSessionProgress(now);
    if (prunedCount > 0) {
      markDreamsMutated();
    }
    const sessionProgressMap = new Map(
      sessionProgressList.map((entry) => [entry.sessionId, entry]),
    );
    const pendingSessions = storedSessions.filter((session) =>
      shouldQueueDreamCollectorSession(session, sessionProgressMap.get(session.sessionId), now),
    );
    pendingCount = pendingSessions.length;
    if (pendingSessions.length === 0) {
      deps.setStatus(
        clearDreamCollectorIssue({
          ...deps.getStatus(),
          state: "idle",
          pendingCount: 0,
        }),
      );
      return { didMutateDreams };
    }

    sourceSession = pendingSessions[0]!;
    deps.setStatus(
      clearDreamCollectorIssue({
        ...deps.getStatus(),
        state: "running",
        pendingCount: pendingSessions.length,
      }),
    );

    await assertBackgroundModelReady({
      config: input.config,
      modelRef: input.collectorModel,
      missingModelMessage: i18n.t("error.dreamCollectorApiKeyMissing"),
      missingCredentialMessage: i18n.t("error.dreamCollectorApiKeyMissing"),
    });
    const archive = await loadDaemonSession(sourceSession.sessionId);
    const sessionProgress = sessionProgressMap.get(sourceSession.sessionId);
    const sourceContext = buildDreamCollectorSourceContext(archive, sessionProgress);
    sourceContextMode = sourceContext.mode;
    if (!sourceContext.shouldRunCollector) {
      await dreamStore.upsertSessionProgress({
        sessionId: sourceSession.sessionId,
        ...(sourceSession.displayName ? { displayName: sourceSession.displayName } : {}),
        lastProcessedSavedAtUnixMs: sourceSession.modifiedAtUnixMs,
        lastProcessedMessageCount: sourceContext.processedMessageCount,
        lastProcessedPrefixHash: sourceContext.prefixHash,
        lastRunAtUnixMs: Date.now(),
        cooldownUntilUnixMs: Date.now() + DREAM_COLLECTOR_SESSION_COOLDOWN_MS,
      });
      deps.setStatus(
        clearDreamCollectorIssue({
          ...deps.getStatus(),
          state: "idle",
          pendingCount: Math.max(0, pendingSessions.length - 1),
        }),
      );
      return { didMutateDreams };
    }
    const collectorSessionId = createSessionId();
    const collectorHandle = await createDreamCollectorRuntime({
      sessionId: collectorSessionId,
      title: i18n.t("error.dreamSessionDisplayName", { name: sourceSession.displayName }),
      workspaceRoot: input.workspaceRoot,
      gitBranch: input.gitBranch,
      modelRef: input.collectorModel,
      dreamSourceSession: {
        sessionId: sourceSession.sessionId,
        displayName: sourceSession.displayName,
        savedAtUnixMs: sourceSession.modifiedAtUnixMs,
      },
      approvalLevel: "default",
    });
    const runtime = collectorHandle.runtime;
    try {
      let result;
      try {
        result = await submitDreamCollectorTurn(
          runtime,
          buildDreamCollectorPrompt({ sourceSession, scope, sourceContext }),
        );
        for (let guard = 0; guard < 4; guard += 1) {
          toolCalls = result.toolExecutions.map((execution) => ({
            toolName: execution.toolName,
            failed: execution.failed,
          }));
          if (toolCalls.length > 0) {
            markDreamsMutated();
          }
          if (result.kind === "requires-approval") {
            const requestId = result.approval.requestId;
            blockedToolName = result.approval.toolName;
            const deniedToolName = result.approval.toolName;
            result = await resumeDreamCollectorTurn(runtime, () =>
              runtime.continuePendingApproval(
                {
                  kind: "deny",
                  resultText: `[dream collector policy] denied non-dream tool: ${deniedToolName}`,
                },
                requestId,
              ),
            );
            continue;
          }
          if (result.kind === "requires-questions") {
            const requestId = result.questions.requestId;
            blockedToolName = result.questions.toolName;
            result = await resumeDreamCollectorTurn(runtime, () =>
              runtime.continuePendingQuestions({ status: "skipped" }, requestId),
            );
            continue;
          }
          break;
        }
      } catch (turnError) {
        // Conservatively refresh runtime if a started collector turn throws mid-flight,
        // since daemon-side dream tools may have already written to the store.
        markDreamsMutated();
        throw turnError;
      }
      toolCalls = result.toolExecutions.map((execution) => ({
        toolName: execution.toolName,
        failed: execution.failed,
      }));
      if (toolCalls.length > 0) {
        markDreamsMutated();
      }
      if (result.kind !== "completed") {
        throw new Error(
          result.kind === "failed"
            ? result.error
            : i18n.t("error.dreamCollectorIncomplete", { kind: result.kind }),
        );
      }
      markDreamsMutated();
      await dreamStore.upsertSessionProgress({
        sessionId: sourceSession.sessionId,
        ...(sourceSession.displayName ? { displayName: sourceSession.displayName } : {}),
        lastProcessedSavedAtUnixMs: sourceSession.modifiedAtUnixMs,
        lastProcessedMessageCount: sourceContext.processedMessageCount,
        lastProcessedPrefixHash: sourceContext.prefixHash,
        lastRunAtUnixMs: Date.now(),
        cooldownUntilUnixMs: Date.now() + DREAM_COLLECTOR_SESSION_COOLDOWN_MS,
      });
      deps.setStatus(
        clearDreamCollectorIssue({
          ...deps.getStatus(),
          state: "idle",
          lastSuccessAtUnixMs: Date.now(),
          pendingCount: Math.max(0, pendingSessions.length - 1),
          processedCount: deps.getStatus().processedCount + 1,
        }),
      );
      await writeDreamCollectorRunLog({
        runId,
        startedAtUnixMs,
        finishedAtUnixMs: Date.now(),
        workspaceRoot: input.workspaceRoot,
        gitBranch: input.gitBranch,
        collectorModel: input.collectorModel.name,
        sourceSessionId: sourceSession.sessionId,
        decision: "processed",
        ...(sourceContextMode ? { sourceContextMode } : {}),
        pendingCount,
        resultSummary: truncateText(result.assistantText, 1_000),
        toolCalls,
        ...(blockedToolName ? { blockedToolName } : {}),
      });
      return { didMutateDreams };
    } finally {
      await disposeDreamCollectorRuntime(collectorHandle);
      // Debug mode keeps collector sessions so they can be inspected from the session list.
      if (!input.config.dreams.debugMode) {
        await deleteDaemonSession(collectorSessionId);
      }
    }
  } catch (error) {
    await writeDreamCollectorRunLog({
      runId,
      startedAtUnixMs,
      finishedAtUnixMs: Date.now(),
      workspaceRoot: input.workspaceRoot,
      gitBranch: input.gitBranch,
      collectorModel: input.collectorModel.name,
      ...(sourceSession ? { sourceSessionId: sourceSession.sessionId } : {}),
      decision: "failed",
      ...(sourceContextMode ? { sourceContextMode } : {}),
      pendingCount,
      error: error instanceof Error ? error.message : String(error),
      toolCalls,
      ...(blockedToolName ? { blockedToolName } : {}),
    });
    throw error;
  }
}

type DreamCollectorSourceContextMode = "full" | "incremental";

interface DreamCollectorNormalizedMessage {
  role: "user" | "assistant";
  rendered: string;
}

interface DreamCollectorSourceContext {
  mode: DreamCollectorSourceContextMode;
  rendered: string;
  prefixHash: string;
  processedMessageCount: number;
  shouldRunCollector: boolean;
}

function buildDreamCollectorSourceContext(
  archive: DreamCollectorSourceArchive,
  progress?: HostDreamSessionProgress,
): DreamCollectorSourceContext {
  const normalizedMessages = normalizeDreamCollectorMessages(archive);
  const processedMessageCount = normalizedMessages.length;
  const prefixHash = hashDreamCollectorMessages(normalizedMessages);
  if (!progress) {
    return {
      mode: "full",
      rendered: renderDreamCollectorFullContext(normalizedMessages),
      prefixHash,
      processedMessageCount,
      shouldRunCollector: true,
    };
  }

  const needsFullRebuild =
    progress.lastProcessedMessageCount > processedMessageCount ||
    hashDreamCollectorMessages(
      normalizedMessages.slice(
        0,
        Math.min(progress.lastProcessedMessageCount, processedMessageCount),
      ),
    ) !== progress.lastProcessedPrefixHash;
  if (needsFullRebuild) {
    return {
      mode: "full",
      rendered: renderDreamCollectorFullContext(normalizedMessages),
      prefixHash,
      processedMessageCount,
      shouldRunCollector: true,
    };
  }

  const newMessages = normalizedMessages.slice(progress.lastProcessedMessageCount);
  if (newMessages.length === 0) {
    return {
      mode: "incremental",
      rendered: "",
      prefixHash,
      processedMessageCount,
      shouldRunCollector: false,
    };
  }

  const anchorMessages = normalizedMessages.slice(
    Math.max(0, progress.lastProcessedMessageCount - DREAM_COLLECTOR_ANCHOR_MESSAGE_COUNT),
    progress.lastProcessedMessageCount,
  );
  return {
    mode: "incremental",
    rendered: renderDreamCollectorIncrementalContext(anchorMessages, newMessages),
    prefixHash,
    processedMessageCount,
    shouldRunCollector: true,
  };
}

type DreamCollectorSourceArchive = Pick<
  StoredSessionDocument,
  "llmHistory" | "desktopMessageTimeline"
>;

function normalizeDreamCollectorMessages(
  archive: DreamCollectorSourceArchive,
): DreamCollectorNormalizedMessage[] {
  const source =
    archive.llmHistory.length > 0
      ? archive.llmHistory.map((message) => {
          const normalized = normalizeStoredLlmMessage(message);
          return {
            role: normalized.role,
            content: llmMessageTextContent(normalized.content),
          };
        })
      : timelinePersistedSnapshotToMessages(
          archive.desktopMessageTimeline as PersistedDesktopTimelineTurnSnapshot[],
        ).map((message) => ({
          role: message.role,
          content: message.content,
        }));
  return source
    .filter(
      (message): message is { role: "user" | "assistant"; content: string } =>
        message.role === "user" || message.role === "assistant",
    )
    .filter((message) => message.content.trim().length > 0)
    .map((message) => ({
      role: message.role,
      rendered: `${message.role.toUpperCase()}:\n${message.content.trim()}`,
    }));
}

function hashDreamCollectorMessages(messages: DreamCollectorNormalizedMessage[]): string {
  return createHash("sha256")
    .update(messages.map((message) => message.rendered).join("\n\n"), "utf8")
    .digest("hex")
    .slice(0, 32);
}

function renderDreamCollectorFullContext(messages: DreamCollectorNormalizedMessage[]): string {
  return truncateText(
    messages.map((message) => message.rendered).join("\n\n") || "(empty session)",
    DREAM_COLLECTOR_SOURCE_CONTEXT_MAX_CHARS,
  );
}

function renderDreamCollectorIncrementalContext(
  anchorMessages: DreamCollectorNormalizedMessage[],
  newMessages: DreamCollectorNormalizedMessage[],
): string {
  const anchorText = truncateText(
    anchorMessages.map((message) => message.rendered).join("\n\n") || "(no prior anchor)",
    DREAM_COLLECTOR_ANCHOR_CONTEXT_MAX_CHARS,
  );
  const deltaText = truncateText(
    newMessages.map((message) => message.rendered).join("\n\n") || "(no delta)",
    DREAM_COLLECTOR_INCREMENTAL_CONTEXT_MAX_CHARS,
  );
  return ["[recent_anchor]", anchorText, "", "[new_delta]", deltaText].join("\n");
}

function shouldQueueDreamCollectorSession(
  session: SessionListItem,
  progress: HostDreamSessionProgress | undefined,
  nowUnixMs: number,
): boolean {
  if (!progress) {
    return true;
  }
  if (session.modifiedAtUnixMs <= progress.lastProcessedSavedAtUnixMs) {
    return false;
  }
  if (progress.cooldownUntilUnixMs !== undefined && nowUnixMs < progress.cooldownUntilUnixMs) {
    return false;
  }
  return true;
}

function buildDreamCollectorPrompt(input: {
  sourceSession: SessionListItem;
  scope: { workspaceRoot: string; gitBranch: string };
  sourceContext: DreamCollectorSourceContext;
}): string {
  const modeBlock =
    input.sourceContext.mode === "incremental"
      ? [
          "This is the new content of the same session since the last dream collection. Prefer updating existing dreams; do not re-summarize old content.",
          "[source_session_incremental_context]",
        ]
      : [
          "This is the complete summary context currently available for this session.",
          "[source_session_full_context]",
        ];
  return [
    "Collect the dream summary for this source session.",
    "You must call dream_list first to inspect existing dreams in the current scope.",
    "If the source session continues an existing thread of work, call dream_update; if it is a new thread, call dream_record; if an existing dream is misleading or outdated, call dream_delete.",
    "If you write tags, keep only the 2 to 4 most essential short tags; prefer short lowercase/kebab-case words and do not enumerate every subtopic.",
    "If the source session has no recent work worth distilling, you may skip writing a dream, but do not perform any non-dream-maintenance operations.",
    "",
    `[scope] workspace=${input.scope.workspaceRoot}`,
    `[scope] branch=${input.scope.gitBranch}`,
    `[source_session] id=${input.sourceSession.sessionId}`,
    `[source_session] title=${input.sourceSession.displayName}`,
    `[source_session] modifiedAtUnixMs=${input.sourceSession.modifiedAtUnixMs}`,
    `[source_session] mode=${input.sourceContext.mode}`,
    "",
    ...modeBlock,
    input.sourceContext.rendered,
  ].join("\n");
}

interface DesktopDreamCollectorRunLog {
  runId: string;
  startedAtUnixMs: number;
  finishedAtUnixMs: number;
  workspaceRoot: string;
  gitBranch: string;
  collectorModel: string;
  sourceSessionId?: string;
  decision: "no-pending" | "processed" | "failed";
  sourceContextMode?: DreamCollectorSourceContextMode;
  pendingCount: number;
  resultSummary?: string;
  error?: string;
  blockedToolName?: string;
  toolCalls: Array<{
    toolName: string;
    failed: boolean;
  }>;
}

async function writeDreamCollectorRunLog(log: DesktopDreamCollectorRunLog): Promise<void> {
  const dataDir = spiritDataDir();
  const logsDir = dreamLogsDirPath(dataDir);
  const fileName = `${log.startedAtUnixMs}-${log.runId}.json`;
  await writeJsonAtomic(path.join(logsDir, fileName), log);
  await pruneDreamLogs(dataDir, { nowUnixMs: log.finishedAtUnixMs }).catch((error: unknown) => {
    console.warn("[dream-collector] pruneDreamLogs failed", error);
  });
}

export function emptyDreamCollectorSnapshot(
  state: DesktopDreamCollectorSnapshot["state"],
): DesktopDreamCollectorSnapshot {
  return {
    state,
    pendingCount: 0,
    processedCount: 0,
  };
}

export function clearDreamCollectorIssue(
  snapshot: DesktopDreamCollectorSnapshot,
): DesktopDreamCollectorSnapshot {
  const { lastError: _lastError, backoffUntilUnixMs: _backoffUntilUnixMs, ...clean } = snapshot;
  return clean;
}

function truncateText(value: string, maxChars: number): string {
  if (value.length <= maxChars) {
    return value;
  }
  let codePointCount = 0;
  let offset = 0;
  while (offset < value.length && codePointCount < maxChars) {
    const code = value.charCodeAt(offset);
    if (
      code >= 0xd800 &&
      code <= 0xdbff &&
      offset + 1 < value.length &&
      value.charCodeAt(offset + 1) >= 0xdc00 &&
      value.charCodeAt(offset + 1) <= 0xdfff
    ) {
      offset += 2;
    } else {
      offset += 1;
    }
    codePointCount += 1;
  }
  if (offset >= value.length) {
    return value;
  }
  return `${value.slice(0, offset)}...<truncated>`;
}
