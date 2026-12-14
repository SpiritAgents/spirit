import type { PaneSessionSlice } from "@spiritagent/api/types";
import { modelRefKey } from "@spiritagent/config";
import {
  resolveEffectivePaneActiveModel,
  resolvePaneModelProjection,
} from "@spiritagent/sessions/host/active-model-sync";
import { isSessionBundleBusy } from "@spiritagent/sessions/host/direct-media-turn";
import { resolvePaneWorkspaceProjection } from "@spiritagent/sessions/host/host-pane-workspace";
import { buildPaneSessionSlice } from "@spiritagent/sessions/host/pane-snapshot";
import type { SessionBundle } from "@spiritagent/sessions/host/session-bundle";

export interface PaneSessionSliceCacheEntry {
  signature: string;
  slice: PaneSessionSlice;
}

type PaneWorkspaceState = Parameters<typeof resolvePaneWorkspaceProjection>[0]["state"];
type PaneModelState = Parameters<typeof resolvePaneModelProjection>[0]["state"];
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
  state: PaneWorkspaceState & PaneModelState & EffectivePaneModelState;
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
    const conversationView = conversationSnapshotViewFor(bundle);
    const paneWorkspace = resolvePaneWorkspaceProjection({
      bundle,
      state,
      isForegroundActive: false,
    });
    const paneModel = resolvePaneModelProjection({
      bundle,
      state,
      isForegroundActive: false,
    });
    const busy = isSessionBundleBusy(bundle);
    const sliceSignature = [
      sessionId,
      bundle.conversationRevision,
      bundle.messageTimeline.revision(),
      busy ? 1 : 0,
      bundle.draft ? 1 : 0,
      bundle.activeSession?.displayName ?? "",
      pendingApproval?.toolCallId ?? "",
      pendingApproval?.requestId ?? "",
      pendingQuestions?.requestId ?? "",
      pendingQuestions ? JSON.stringify(pendingQuestions.request) : "",
      bundleRuntime?.pendingUserTurn() ?? "",
      bundleRuntime?.pendingImagePaths()?.length ?? 0,
      paneWorkspace?.workspaceRoot ?? "",
      paneWorkspace?.workspaceBinding ?? "",
      paneWorkspace?.git?.revision ?? 0,
      paneWorkspace?.git?.selectedBranch ?? paneWorkspace?.git?.branch ?? "",
      bundle.loopEnabled ? 1 : 0,
      bundle.approvalLevel,
      paneModel?.activeModel
        ? modelRefKey(paneModel.activeModel)
        : modelRefKey(resolveEffectivePaneActiveModel(bundle, state)),
    ].join("\0");

    const cached = cache.get(sessionId);
    if (!busy && cached?.signature === sliceSignature) {
      paneSessions[sessionId] = cached.slice;
      continue;
    }

    const slice = buildPaneSessionSlice({
      bundle,
      conversationSnapshotView: conversationView,
      livePendingAux: pendingAux,
      isForegroundActive: false,
      ...(paneWorkspace ? { paneWorkspace } : {}),
      ...(paneModel ? { paneModel } : {}),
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
      pendingImagePaths: [...(bundleRuntime?.pendingImagePaths() ?? [])],
      pendingMcpResources: [...(bundleRuntime?.pendingMcpResources() ?? [])],
      ...(bundleRuntime?.pendingUserTurn()
        ? { pendingUserTurn: bundleRuntime.pendingUserTurn() }
        : {}),
    });
    cache.set(sessionId, { signature: sliceSignature, slice });
    paneSessions[sessionId] = slice;
  }

  for (const key of cache.keys()) {
    if (!paneSessions[key]) {
      cache.delete(key);
    }
  }

  if (Object.keys(paneSessions).length > 0) {
    return paneSessions;
  }
  return hasNonActiveVisiblePane ? EMPTY_PANE_SESSIONS : undefined;
}
