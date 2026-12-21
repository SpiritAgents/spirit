import type { PendingWorkspaceFile } from "@spiritagent/agent-core";
import type { SubagentSessionStatus } from "@spiritagent/agent-core";

import i18n from "@spiritagent/i18n/host";
import { phaseToVerbContext } from "../lib/tool-verb-context.js";
import type { ToolBlockSnapshot } from "@spiritagent/api/types";
import type { DesktopMessageTimeline } from "./message-timeline.js";

export const WORKTREE_BOOTSTRAP_TOOL_NAME = "worktree_bootstrap";

export type WorktreeBootstrapPhase = "running" | "succeeded" | "failed";

export interface PendingWorktreeBootstrap {
  toolCallId: string;
  userPrompt: string;
  displayText: string;
  explicitWorkspaceFiles?: PendingWorkspaceFile[];
  userMessageId: number;
  /** Stored timeline turns before the user message; the daemon rewinds the timeline to them. */
  timelineTurnsBeforeTurn: number;
  phase: WorktreeBootstrapPhase;
  error?: string;
}

export function worktreeBootstrapToolCallId(sessionId: string): string {
  return `worktree-bootstrap:${sessionId}`;
}

export function currentWorktreeBootstrapLocale(): string {
  return i18n.language ?? "";
}

export function buildWorktreeBootstrapToolSnapshot(
  phase: WorktreeBootstrapPhase,
): ToolBlockSnapshot {
  const toolPhase: ToolBlockSnapshot["phase"] =
    phase === "running" ? "running" : phase === "succeeded" ? "succeeded" : "failed";
  const verbContext = phaseToVerbContext(toolPhase);
  return {
    toolCallId: undefined,
    toolName: WORKTREE_BOOTSTRAP_TOOL_NAME,
    phase: toolPhase,
    headline: i18n.t("tool.create", verbContext ? { context: verbContext } : {}),
    headlineDetail: i18n.t("composer.workLocationWorktree"),
    detailLines: [],
  };
}

export function isWorktreeBootstrapInFlight(
  pending: PendingWorktreeBootstrap | undefined,
): boolean {
  return pending?.phase === "running";
}

/** Whether the Subagent session has worktree delegation enabled (only such sessions should show the worktree bootstrap card). */
export function isWorktreeSubagentSession(summary: {
  status: SubagentSessionStatus;
  worktreePath?: string;
}): boolean {
  return summary.status === "bootstrapping" || Boolean(summary.worktreePath?.trim());
}

/** @returns Whether the timeline was mutated (false when an identical card is already present). */
export function upsertWorktreeBootstrapCardInTimeline(
  timeline: DesktopMessageTimeline,
  sessionId: string,
  phase: WorktreeBootstrapPhase,
): boolean {
  const toolCallId = worktreeBootstrapToolCallId(sessionId);
  const snapshot = buildWorktreeBootstrapToolSnapshot(phase);
  const existing = timeline.findToolSnapshot(toolCallId);
  if (
    existing &&
    existing.toolName === snapshot.toolName &&
    existing.phase === snapshot.phase &&
    existing.headline === snapshot.headline &&
    existing.headlineDetail === snapshot.headlineDetail &&
    existing.detailLines.length === 0
  ) {
    return false;
  }
  snapshot.toolCallId = toolCallId;
  timeline.upsertToolMessage(toolCallId, snapshot);
  return true;
}

export function resolveWorktreeBootstrapCardPhaseFromSubagentStatus(
  status: "bootstrapping" | "running" | "completed" | "failed" | "blocked",
): WorktreeBootstrapPhase | undefined {
  if (status === "bootstrapping") {
    return "running";
  }
  if (status === "failed") {
    return "failed";
  }
  if (status === "running" || status === "blocked" || status === "completed") {
    return "succeeded";
  }
  return undefined;
}
