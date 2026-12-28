import i18n from "@spiritagent/i18n/host";
import type {
  ConversationMessageSnapshot,
  ModelRef,
  PaneSessionSlice,
} from "@spiritagent/api/types";
import { modelRefKey } from "@spiritagent/config";
import { resolveEffectivePaneActiveModel } from "@spiritagent/sessions/host/active-model-sync";
import { isSessionBundleBusy } from "@spiritagent/sessions/host/session-bundle";
import {
  resolveEffectivePaneWorkspaceRoot,
  resolvePaneWorkspaceProjection,
} from "@spiritagent/sessions/host/host-pane-workspace";
import { buildPaneSessionSlice } from "@spiritagent/sessions/host/pane-snapshot";
import {
  isNoWorkspaceSessionRoot,
  sameWorkspaceRoot,
} from "@spiritagent/sessions/host/service-utils";
import type { SessionBundle } from "@spiritagent/sessions/host/session-bundle";
import { normalizeWorkspaceBinding } from "@spiritagent/sessions/host/storage";

export interface PaneSessionSliceCacheEntry {
  signature: string;
  slice: PaneSessionSlice;
  activeSession?: SessionBundle["activeSession"];
  rewindableMessageIds?: SessionBundle["rewindableMessageIds"];
  timeline?: SessionBundle["messageTimeline"];
  baseGit?: SessionBundle["scopedGit"];
  pendingApproval?: unknown;
  pendingQuestions?: unknown;
  cachedTodoSnapshot?: SessionBundle["cachedTodoSnapshot"];
  archiveSubagentSessions?: SessionBundle["archiveSubagentSessions"];
  rewindWarnings?: SessionBundle["rewindWarnings"];
  subagentDesktopMessages?: ReadonlyArray<readonly [string, ConversationMessageSnapshot[]]>;
}

function sameSubagentDesktopMessages(
  cached: ReadonlyArray<readonly [string, ConversationMessageSnapshot[]]> | undefined,
  current: ReadonlyMap<string, ConversationMessageSnapshot[]>,
): boolean {
  if (!cached) {
    return current.size === 0;
  }
  if (cached.length !== current.size) {
    return false;
  }
  for (let i = 0; i < cached.length; i += 1) {
    const [sessionId, messages] = cached[i]!;
    if (current.get(sessionId) !== messages) {
      return false;
    }
  }
  return true;
}

type PaneWorkspaceState = Parameters<typeof resolvePaneWorkspaceProjection>[0]["state"];
type EffectivePaneModelState = Parameters<typeof resolveEffectivePaneActiveModel>[1];
type ConversationSnapshotView = Parameters<
  typeof buildPaneSessionSlice
>[0]["conversationSnapshotView"];
type PendingApprovalRequest = NonNullable<
  Parameters<typeof buildPaneSessionSlice>[0]["pendingApproval"]
>["request"];

export interface BuildPaneSessionsSnapshotInput {
  visiblePaneSessionIds: readonly string[];
  activeBundle: SessionBundle;
  state: PaneWorkspaceState & EffectivePaneModelState;
  isModelReady: (ref: ModelRef) => boolean;
  getBundle: (sessionId: string) => SessionBundle | undefined;
  conversationSnapshotViewFor: (bundle: SessionBundle) => ConversationSnapshotView;
  cache: Map<string, PaneSessionSliceCacheEntry>;
}

const EMPTY_PANE_SESSIONS: Record<string, PaneSessionSlice> = Object.freeze({});

/**
 * Builds per-pane slices for non-active visible split panes.
 * The foreground active session already lives in top-level `snapshot.conversation` / `activeSession`
 * and is intentionally omitted from `paneSessions` so active transcripts are never duplicated.
 * When split-pane mode has a non-active visible pane whose bundle has not loaded yet, returns
 * `EMPTY_PANE_SESSIONS` (instead of `undefined`) so the renderer still distinguishes split-pane
 * mode from single-pane mode.
 */
export function buildPaneSessionsSnapshot(
  input: BuildPaneSessionsSnapshotInput,
): Record<string, PaneSessionSlice> | undefined {
  const {
    visiblePaneSessionIds,
    activeBundle,
    state,
    getBundle,
    conversationSnapshotViewFor,
    cache,
  } = input;
  if (visiblePaneSessionIds.length === 0) {
    return undefined;
  }

  const paneSessions: Record<string, PaneSessionSlice> = {};
  let hasNonActiveVisiblePane = false;
  const globalBinding = normalizeWorkspaceBinding(state.workspaceBinding);

  for (const sessionId of visiblePaneSessionIds) {
    if (sessionId !== activeBundle.id) {
      hasNonActiveVisiblePane = true;
    }
    const bundle = getBundle(sessionId);
    if (!bundle || bundle === activeBundle) {
      continue;
    }

    const bundleRuntime = bundle.runtime;
    const pendingApproval = bundleRuntime?.currentPendingApproval();
    const pendingQuestions = bundleRuntime?.currentPendingQuestions();
    const pendingAux = bundleRuntime?.pendingAuxState();
    const busy = isSessionBundleBusy(bundle);

    const workspaceRoot = resolveEffectivePaneWorkspaceRoot(bundle, state);
    const workspaceBinding =
      bundle.workspaceBinding ?? (isNoWorkspaceSessionRoot(workspaceRoot) ? "none" : "project");
    const baseGit =
      bundle.scopedGit ??
      (sameWorkspaceRoot(workspaceRoot, state.workspaceRoot) && workspaceBinding === globalBinding
        ? state.git
        : undefined);
    const gitSelectedBranch =
      bundle.pendingGitBranch ?? baseGit?.selectedBranch ?? baseGit?.branch ?? "";

    const pendingAuxFingerprint = pendingAux
      ? `${pendingAux.kind}\u0001${pendingAux.statusText}\u0001${pendingAux.detailText ?? ""}`
      : "";
    const pendingImagePaths = bundleRuntime?.pendingImagePaths();
    const pendingMcpResources = bundleRuntime?.pendingMcpResources();
    const childSessions = bundleRuntime?.childSessions();
    const queuedTurnsFingerprint =
      bundle.queuedUserTurns.length > 0
        ? bundle.queuedUserTurns.map((turn) => `${turn.queueId}:${turn.displayText}`).join("\u0001")
        : "";
    const childSessionsFingerprint =
      childSessions && childSessions.length > 0
        ? childSessions
            .map(
              (child) =>
                `${child.sessionId}\u0002${child.parentToolCallId}\u0002${child.status}\u0002${child.title}\u0002${child.updatedAtUnixMs}\u0002${child.completedAtUnixMs ?? ""}\u0002${child.latestMessage ?? ""}\u0002${child.finalOutput ?? ""}\u0002${child.error ?? ""}\u0002${child.worktreePath ?? ""}\u0002${child.worktreeBranch ?? ""}`,
            )
            .join("\u0001")
        : "";
    let subagentProjectionsFingerprint = "";
    if (bundle.subagentConversationProjections.size > 0) {
      const parts: string[] = [];
      for (const [subagentId, projection] of bundle.subagentConversationProjections) {
        parts.push(`${subagentId}:${projection.messageTimeline.revision()}`);
      }
      subagentProjectionsFingerprint = parts.join("\u0001");
    }
    const pendingImagesFingerprint =
      pendingImagePaths && pendingImagePaths.length > 0 ? pendingImagePaths.join("\u0001") : "";
    const pendingMcpFingerprint =
      pendingMcpResources && pendingMcpResources.length > 0
        ? pendingMcpResources
            .map((resource) => `${resource.server}:${resource.uri}:${resource.readAtUnixMs}`)
            .join("\u0001")
        : "";
    const contextUsageFingerprint = bundle.contextUsage
      ? `${bundle.contextUsage.inputTokens}:${bundle.contextUsage.contextLength}:${bundle.contextUsage.percent}`
      : "";

    const activeModel = resolveEffectivePaneActiveModel(bundle, state);
    const activeApiKeyConfigured = input.isModelReady(activeModel);
    const sliceSignature = [
      sessionId,
      i18n.language ?? "",
      bundle.conversationRevision,
      bundle.messageTimeline.revision(),
      busy ? 1 : 0,
      bundle.draft ? 1 : 0,
      bundle.activeSession?.displayName ?? "",
      bundle.activeSession?.readOnly ? 1 : 0,
      pendingAuxFingerprint,
      pendingApproval?.toolCallId ?? "",
      pendingApproval?.requestId ?? "",
      pendingApproval?.subagentSessionId ?? "",
      pendingQuestions?.requestId ?? "",
      bundleRuntime?.pendingUserTurn() ?? "",
      pendingImagesFingerprint,
      pendingMcpFingerprint,
      queuedTurnsFingerprint,
      childSessionsFingerprint,
      subagentProjectionsFingerprint,
      bundle.archiveSubagentSessions.length,
      bundle.rewindableMessageIds.size,
      bundle.rewindWarnings.length,
      contextUsageFingerprint,
      bundle.lastInputTokens ?? "",
      workspaceRoot,
      workspaceBinding,
      bundle.workLocation,
      bundle.pendingGitBranch ?? "",
      baseGit?.revision ?? 0,
      gitSelectedBranch,
      bundle.approvalLevel,
      modelRefKey(activeModel),
      activeApiKeyConfigured,
    ].join("\0");

    const cached = cache.get(sessionId);
    if (
      cached &&
      cached.signature === sliceSignature &&
      cached.activeSession === bundle.activeSession &&
      cached.rewindableMessageIds === bundle.rewindableMessageIds &&
      cached.timeline === bundle.messageTimeline &&
      cached.baseGit === baseGit &&
      cached.pendingApproval === pendingApproval &&
      cached.pendingQuestions === pendingQuestions &&
      cached.slice.conversation.threadModel === bundleRuntime?.threadModel &&
      cached.slice.conversation.composerPrediction === bundleRuntime?.composerPrediction &&
      cached.cachedTodoSnapshot === bundle.cachedTodoSnapshot &&
      cached.archiveSubagentSessions === bundle.archiveSubagentSessions &&
      cached.rewindWarnings === bundle.rewindWarnings &&
      sameSubagentDesktopMessages(
        cached.subagentDesktopMessages,
        bundle.subagentDesktopMessagesBySessionId,
      )
    ) {
      paneSessions[sessionId] = cached.slice;
      continue;
    }

    const conversationView = conversationSnapshotViewFor(bundle);
    const paneWorkspace = resolvePaneWorkspaceProjection({
      bundle,
      state,
      isForegroundActive: false,
    });
    const slice = buildPaneSessionSlice({
      bundle,
      conversationSnapshotView: conversationView,
      livePendingAux: pendingAux,
      isForegroundActive: false,
      ...(paneWorkspace ? { paneWorkspace } : {}),
      paneModel: { activeModel, activeApiKeyConfigured },
      ...(pendingApproval
        ? {
            pendingApproval: {
              requestId: pendingApproval.requestId,
              toolName: pendingApproval.toolName,
              request: pendingApproval.request as PendingApprovalRequest,
              prompt: pendingApproval.prompt,
              rememberTarget: pendingApproval.rememberTarget,
              subagentSessionId: pendingApproval.subagentSessionId,
            },
          }
        : {}),
      ...(pendingQuestions ? { pendingQuestions } : {}),
      pendingImagePaths: [...(pendingImagePaths ?? [])],
      pendingMcpResources: [...(pendingMcpResources ?? [])],
      ...(bundleRuntime?.pendingUserTurn()
        ? { pendingUserTurn: bundleRuntime.pendingUserTurn() }
        : {}),
    });
    cache.set(sessionId, {
      signature: sliceSignature,
      slice,
      activeSession: bundle.activeSession,
      rewindableMessageIds: bundle.rewindableMessageIds,
      timeline: bundle.messageTimeline,
      baseGit,
      pendingApproval,
      pendingQuestions,
      cachedTodoSnapshot: bundle.cachedTodoSnapshot,
      archiveSubagentSessions: bundle.archiveSubagentSessions,
      rewindWarnings: bundle.rewindWarnings,
      ...(bundle.subagentDesktopMessagesBySessionId.size > 0
        ? {
            subagentDesktopMessages: Array.from(
              bundle.subagentDesktopMessagesBySessionId.entries(),
            ),
          }
        : {}),
    });
    paneSessions[sessionId] = slice;
  }

  // Other views may show panes this one does not, so only unloaded sessions leave the cache.
  for (const key of cache.keys()) {
    if (!getBundle(key)) {
      cache.delete(key);
    }
  }

  if (Object.keys(paneSessions).length > 0) {
    return paneSessions;
  }
  return hasNonActiveVisiblePane ? EMPTY_PANE_SESSIONS : undefined;
}
