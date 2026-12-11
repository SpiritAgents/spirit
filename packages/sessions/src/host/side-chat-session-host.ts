import i18n from "@spiritagent/i18n/host";
import type {
  BeginSideChatPaneSessionRequest,
  BeginSideChatPaneSessionResponse,
  DesktopSnapshot,
  ForkSessionIntoSideChatRequest,
} from "@spiritagent/api/types";
import type { RemoteDesktopRuntime } from "./remote-runtime.js";
import type { SessionBundle } from "./session-bundle.js";
import { resolveForkAnchorIndex, truncateMessagesThroughIndex } from "./fork-session.js";
import { importForkedSession, sourceArchiveForFork } from "./fork-session-host.js";
import { ensureStoredSessionBundleRegistered } from "./session-activation.js";
import { deleteSideChatSession, releaseSessionBundle } from "./session-release.js";
import type { SessionSplitHostContext } from "./session-split.js";

export interface SideChatSessionHostContext extends SessionSplitHostContext {
  requireRuntime(): RemoteDesktopRuntime;
  currentRuntime(): RemoteDesktopRuntime | undefined;
  isBundleConversationBusy(bundle: SessionBundle): boolean;
  isBundleReadOnly(bundle: SessionBundle): boolean;
}

/** Gives a split pane an empty side chat, replacing the one it showed before. */
export async function beginSideChatPaneSessionCommand(
  ctx: SessionSplitHostContext,
  request: BeginSideChatPaneSessionRequest,
): Promise<BeginSideChatPaneSessionResponse> {
  return ctx.runSerialized(async () => {
    await ctx.ensureInitialized(undefined, { fastPath: true });
    const paneId = request.paneId.trim();
    if (!paneId) {
      throw new Error("Side-chat pane id is required.");
    }

    const state = ctx.requireState();
    const registry = ctx.sessionRegistry();
    const previous = registry.findPaneSideChat(paneId);
    if (previous && !previous.draft) {
      registry.remove(previous.id);
      await deleteSideChatSession(previous);
    }
    const bundle = registry.beginPaneSession(state.workspaceRoot, paneId, "side-chat");
    bundle.activeModel = state.config.activeModel;
    await ctx.prepareNewSessionBundle(bundle);
    return { sessionId: bundle.id };
  });
}

/** Fills a pane's empty side chat with a copy of the source session up to a message. */
export async function forkSessionIntoSideChatCommand(
  ctx: SideChatSessionHostContext,
  request: ForkSessionIntoSideChatRequest,
): Promise<DesktopSnapshot> {
  return ctx.runSerialized(async () => {
    await ctx.ensureInitialized(undefined, { fastPath: true });
    ctx.clearSubagentViewerTarget();

    const sourceSessionId = request.sourceSessionId.trim();
    const targetPaneId = request.targetPaneId.trim();
    if (!sourceSessionId || !targetPaneId) {
      throw new Error(i18n.t("error.hostNotInitialized"));
    }
    if (!Number.isFinite(request.messageId)) {
      throw new Error(i18n.t("error.invalidMessageId"));
    }

    const registry = ctx.sessionRegistry();
    const sourceBundle = registry.get(sourceSessionId);
    if (!sourceBundle?.activeSession) {
      throw new Error(i18n.t("error.hostNotInitialized"));
    }
    if (ctx.isBundleReadOnly(sourceBundle)) {
      throw new Error(i18n.t("error.forkReadOnlySession"));
    }
    if (ctx.isBundleConversationBusy(sourceBundle)) {
      throw new Error(i18n.t("error.runtimeBusy"));
    }

    const targetBundle = registry.findPaneSideChat(targetPaneId);
    if (!targetBundle?.draft) {
      throw new Error("Side-chat session not found.");
    }

    const sourceMessages = sourceBundle.messageTimeline.toMessages();
    const anchorIndex = resolveForkAnchorIndex(
      sourceMessages,
      request.messageId,
      request.listIndex,
    );
    if (
      anchorIndex === null ||
      truncateMessagesThroughIndex(sourceMessages, anchorIndex).length === 0
    ) {
      throw new Error(i18n.t("error.forkInvalidAnchor"));
    }

    await ctx.runSessionEndForBundle?.(sourceBundle, "switch");
    await ctx.persistSessionBundle(sourceBundle);

    const runtime =
      sourceBundle.runtime ??
      (registry.getActive() === sourceBundle ? ctx.currentRuntime() : undefined);
    // The copy takes over the draft's session ID, so the pane keeps showing the same session.
    const wasActive = registry.getActive() === targetBundle;
    registry.remove(targetBundle.id);
    await releaseSessionBundle(targetBundle);
    await importForkedSession(ctx, {
      sourceBundle,
      sourceArchive: sourceArchiveForFork(sourceBundle, runtime),
      anchorIndex,
      title: sourceBundle.activeSession.displayName.trim(),
      kind: "side-chat",
      clientState: { paneId: targetPaneId },
      sessionId: targetBundle.id,
    });
    const sideChat = await ensureStoredSessionBundleRegistered(ctx, targetBundle.id);
    if (!sideChat) {
      throw new Error("Side-chat session not found.");
    }
    sideChat.activeModel = sourceBundle.activeModel;
    if (wasActive) {
      registry.activate(sideChat);
      ctx.syncActiveRuntimePointer();
    }
    await ctx.refreshTodoSnapshotForBundle(sideChat);

    ctx.setLastRuntimeError("");
    return ctx.buildSnapshot();
  });
}
