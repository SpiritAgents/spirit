import type { HostApi } from "../host-api";
import { samePageView, WebPage, type PageMove } from "./web-page";
import { MANAGED_GENERATED_ASSET_PROTOCOL_PREFIX } from "@spiritagent/ui/rendering/managed-generated-asset";
import {
  PAGE_STATE_HEADER,
  PAGE_VIEW_HEADER,
  type PageState,
  type PageView,
} from "@spiritagent/api/types";
import type {
  ConversationMessageSnapshot,
  ConversationMessagesDelta,
  ConversationTailMessageAppend,
  DesktopConversationDelta,
  DesktopDreamOverviewItem,
  DesktopExtensionPageEvent,
  DesktopLiveUpdate,
  DesktopMcpServerInspection,
  DesktopExtensionSearchResult,
  DesktopSnapshot,
  DesktopWorkspaceToolsSnapshot,
  GitCommitMessageSnapshot,
  GitHistorySnapshot,
  GitWorkingTreeSnapshot,
  HostTextFileStatResult,
  LinkPreviewDocument,
  LocalFileComposerRoute,
  MarketplaceInstallCommandResult,
  MarketplaceSourceCommandResult,
  MarketplaceUpdateCommandResult,
  McpAppCallToolResponse,
  McpAppReadResourceResponse,
  ProviderAuthBeginResponse,
  ProviderAuthCancelResponse,
  ProviderAuthPollResponse,
  ProviderConnectResponse,
  ProviderDisconnectResponse,
  ProviderListCatalogResponse,
  ProviderListInstancesResponse,
  ProviderManualModelsAddResponse,
  ProviderManualModelsReplaceResponse,
  ProviderManualModelsRemoveResponse,
  ProviderModelsRefreshResponse,
  ProviderModelsUpdatePreferencesResponse,
  RequestExtensionUiGrantResponse,
  SessionListItem,
  WorkspaceContentSearchResult,
  WorkspaceExplorerListResult,
  WorkspaceFileReferenceIndexSnapshot,
  WorkspaceFileReferenceSuggestionsResponse,
  WorkspaceReadTextFileResult,
  BeginSideChatPaneSessionResponse,
  BeginSplitPaneSessionResponse,
} from "@spiritagent/api/types";

const DEFAULT_HOST_URL = import.meta.env.VITE_SPIRIT_HOST_URL?.toString().trim() || "";
const WEB_HOST_TOKEN_STORAGE_KEY = "spirit-web-host-token";
const DEVICE_APPROVAL_RETRY_MS = 1_000;

/** Requests after which the user no longer waits for an earlier navigation. */
const MOVES: ReadonlyMap<string, PageMove> = new Map([
  ["/api/bootstrap", "session"],
  ["/api/reset", "session"],
  ["/api/fork-session", "session"],
  ["/api/sessions/open", "session"],
  ["/api/sessions/delete", "session"],
  ["/api/sessions/split/visible", "panes"],
  ["/api/sessions/split/sync", "panes"],
  ["/api/sessions/split/close", "panes"],
  ["/api/subagent-viewer-target", "subagent"],
]);

const HIDDEN_STREAM_PAUSE_MS = 30_000;

/** Set when the page connects to its host. */
let page: WebPage;
let hasEventStream = false;

function webClientHost(): { kind: "web"; pageUrl: string } {
  consumeWebHostQueryToken();
  return { kind: "web", pageUrl: window.location.href };
}

function withWebClientHost<T extends Record<string, unknown>>(
  request?: T,
): T & {
  clientHost: { kind: "web"; pageUrl: string };
} {
  return { ...(request ?? ({} as T)), clientHost: webClientHost() };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDesktopConversationDeltaPayload(value: unknown): value is DesktopConversationDelta {
  if (!isPlainRecord(value)) {
    return false;
  }
  return (
    value.kind === "conversation-delta" &&
    typeof value.sessionId === "string" &&
    typeof value.baseRevision === "number" &&
    Number.isFinite(value.baseRevision) &&
    typeof value.revision === "number" &&
    Number.isFinite(value.revision) &&
    typeof value.fromIndex === "number" &&
    Number.isInteger(value.fromIndex) &&
    typeof value.totalCount === "number" &&
    Number.isInteger(value.totalCount) &&
    Array.isArray(value.tailMessages) &&
    isPlainRecord(value.conversationHead)
  );
}

function isDesktopSnapshotPayload(value: unknown): value is DesktopSnapshot {
  if (!isPlainRecord(value)) {
    return false;
  }
  return (
    typeof value.sessionListRevision === "number" &&
    Number.isFinite(value.sessionListRevision) &&
    isPlainRecord(value.conversation) &&
    Array.isArray(value.conversation.messages) &&
    (value.config === undefined || isPlainRecord(value.config))
  );
}

function applyTailAppendToMessage(
  existing: ConversationMessageSnapshot,
  append: ConversationTailMessageAppend,
): ConversationMessageSnapshot | null {
  if (existing.id !== append.messageId) {
    return null;
  }
  let nextAux = existing.aux;
  if (append.thinkingDelta !== undefined) {
    nextAux = {
      ...existing.aux,
      thinking: `${existing.aux?.thinking ?? ""}${append.thinkingDelta}`,
    };
  }
  let nextTool = existing.tool;
  if (append.toolOutputDelta !== undefined) {
    if (!existing.tool) {
      return null;
    }
    nextTool = {
      ...existing.tool,
      outputExcerpt: `${existing.tool.outputExcerpt ?? ""}${append.toolOutputDelta}`,
    };
  }
  return {
    ...existing,
    ...(append.contentDelta !== undefined
      ? { content: `${existing.content}${append.contentDelta}` }
      : {}),
    ...(nextAux !== existing.aux ? { aux: nextAux } : {}),
    ...(nextTool !== existing.tool ? { tool: nextTool } : {}),
    ...(append.pending !== undefined ? { pending: append.pending } : {}),
    ...(append.turnCompletedAt !== undefined ? { turnCompletedAt: append.turnCompletedAt } : {}),
    ...(append.canContinue !== undefined ? { canContinue: append.canContinue } : {}),
  };
}

function coalesceMessagesDelta(
  prev: ConversationMessagesDelta,
  next: ConversationMessagesDelta,
): ConversationMessagesDelta | null {
  if (prev.revision !== next.baseRevision) {
    return null;
  }

  // Case 1: Both are tailAppend targeting the same final message.
  if (prev.tailAppend && next.tailAppend) {
    if (
      prev.tailMessages.length !== 0 ||
      next.tailMessages.length !== 0 ||
      prev.totalCount !== next.totalCount ||
      prev.fromIndex !== next.fromIndex ||
      prev.tailAppend.index !== next.tailAppend.index ||
      prev.tailAppend.messageId !== next.tailAppend.messageId
    ) {
      return null;
    }
    const contentDelta =
      prev.tailAppend.contentDelta !== undefined || next.tailAppend.contentDelta !== undefined
        ? `${prev.tailAppend.contentDelta ?? ""}${next.tailAppend.contentDelta ?? ""}`
        : undefined;
    const thinkingDelta =
      prev.tailAppend.thinkingDelta !== undefined || next.tailAppend.thinkingDelta !== undefined
        ? `${prev.tailAppend.thinkingDelta ?? ""}${next.tailAppend.thinkingDelta ?? ""}`
        : undefined;
    const toolOutputDelta =
      prev.tailAppend.toolOutputDelta !== undefined || next.tailAppend.toolOutputDelta !== undefined
        ? `${prev.tailAppend.toolOutputDelta ?? ""}${next.tailAppend.toolOutputDelta ?? ""}`
        : undefined;
    const pending =
      next.tailAppend.pending !== undefined ? next.tailAppend.pending : prev.tailAppend.pending;
    const turnCompletedAt =
      next.tailAppend.turnCompletedAt !== undefined
        ? next.tailAppend.turnCompletedAt
        : prev.tailAppend.turnCompletedAt;
    const canContinue =
      next.tailAppend.canContinue !== undefined
        ? next.tailAppend.canContinue
        : prev.tailAppend.canContinue;

    return {
      baseRevision: prev.baseRevision,
      revision: next.revision,
      conversationHead: next.conversationHead,
      fromIndex: prev.fromIndex,
      tailMessages: [],
      tailAppend: {
        index: prev.tailAppend.index,
        messageId: prev.tailAppend.messageId,
        ...(contentDelta !== undefined ? { contentDelta } : {}),
        ...(thinkingDelta !== undefined ? { thinkingDelta } : {}),
        ...(toolOutputDelta !== undefined ? { toolOutputDelta } : {}),
        ...(pending !== undefined ? { pending } : {}),
        ...(turnCompletedAt !== undefined ? { turnCompletedAt } : {}),
        ...(canContinue !== undefined ? { canContinue } : {}),
      },
      totalCount: next.totalCount,
    };
  }

  // Case 2: Both are tailMessages replacements.
  if (!prev.tailAppend && !next.tailAppend) {
    if (prev.fromIndex + prev.tailMessages.length !== prev.totalCount) {
      return null;
    }
    if (next.fromIndex > prev.totalCount) {
      return null;
    }
    if (next.fromIndex <= prev.fromIndex) {
      return {
        baseRevision: prev.baseRevision,
        revision: next.revision,
        conversationHead: next.conversationHead,
        fromIndex: next.fromIndex,
        tailMessages: next.tailMessages,
        totalCount: next.totalCount,
      };
    }
    const keptPrefix = prev.tailMessages.slice(0, next.fromIndex - prev.fromIndex);
    return {
      baseRevision: prev.baseRevision,
      revision: next.revision,
      conversationHead: next.conversationHead,
      fromIndex: prev.fromIndex,
      tailMessages: [...keptPrefix, ...next.tailMessages],
      totalCount: next.totalCount,
    };
  }

  // Case 3: prev replaced tailMessages, next appends to the final replaced message.
  if (!prev.tailAppend && next.tailAppend) {
    if (
      next.tailMessages.length !== 0 ||
      next.totalCount !== prev.totalCount ||
      next.tailAppend.index !== prev.totalCount - 1 ||
      next.fromIndex !== next.tailAppend.index ||
      next.tailAppend.index < prev.fromIndex
    ) {
      return null;
    }
    const localIndex = next.tailAppend.index - prev.fromIndex;
    const existing = prev.tailMessages[localIndex];
    if (!existing) {
      return null;
    }
    const updated = applyTailAppendToMessage(existing, next.tailAppend);
    if (!updated) {
      return null;
    }
    const mergedTail = prev.tailMessages.slice();
    mergedTail[localIndex] = updated;
    return {
      baseRevision: prev.baseRevision,
      revision: next.revision,
      conversationHead: next.conversationHead,
      fromIndex: prev.fromIndex,
      tailMessages: mergedTail,
      totalCount: next.totalCount,
    };
  }

  // Case 4: prev was tailAppend and next replaces from <= prev.fromIndex (superseding prev).
  if (prev.tailAppend && !next.tailAppend && next.fromIndex <= prev.fromIndex) {
    return {
      baseRevision: prev.baseRevision,
      revision: next.revision,
      conversationHead: next.conversationHead,
      fromIndex: next.fromIndex,
      tailMessages: next.tailMessages,
      totalCount: next.totalCount,
    };
  }

  return null;
}

/**
 * Losslessly merges two consecutive same-session `DesktopConversationDelta` frames when they
 * form a contiguous revision chain so bursty NDJSON chunks trigger one React snapshot update.
 */
export function coalesceConversationDeltas(
  prev: DesktopConversationDelta,
  next: DesktopConversationDelta,
): DesktopConversationDelta | null {
  if (prev.sessionId !== next.sessionId) {
    return null;
  }
  const foreground = coalesceMessagesDelta(prev, next);
  if (!foreground) {
    return null;
  }
  let paneDeltas: Record<string, ConversationMessagesDelta> | undefined;
  if (prev.paneDeltas || next.paneDeltas) {
    paneDeltas = {};
    if (prev.paneDeltas) {
      for (const [sessionId, prevPane] of Object.entries(prev.paneDeltas)) {
        const nextPane = next.paneDeltas?.[sessionId];
        if (nextPane) {
          const mergedPane = coalesceMessagesDelta(prevPane, nextPane);
          if (!mergedPane) {
            return null;
          }
          paneDeltas[sessionId] = mergedPane;
        } else {
          paneDeltas[sessionId] = prevPane;
        }
      }
    }
    if (next.paneDeltas) {
      for (const [sessionId, nextPane] of Object.entries(next.paneDeltas)) {
        if (!prev.paneDeltas || !(sessionId in prev.paneDeltas)) {
          paneDeltas[sessionId] = nextPane;
        }
      }
    }
  }
  const snapshotRevision = next.snapshotRevision ?? prev.snapshotRevision;
  const sessionListRevision = next.sessionListRevision ?? prev.sessionListRevision;
  const git = next.git ?? prev.git;
  const workspaceContentInvalidation =
    next.workspaceContentInvalidation ?? prev.workspaceContentInvalidation;

  return {
    kind: "conversation-delta",
    sessionId: prev.sessionId,
    ...foreground,
    ...(paneDeltas ? { paneDeltas } : {}),
    ...(snapshotRevision !== undefined ? { snapshotRevision } : {}),
    ...(sessionListRevision !== undefined ? { sessionListRevision } : {}),
    ...(git !== undefined ? { git } : {}),
    ...(workspaceContentInvalidation !== undefined ? { workspaceContentInvalidation } : {}),
  };
}

export function createWebHostApi(): HostApi {
  consumeWebHostQueryToken();
  const baseUrl = DEFAULT_HOST_URL || "";
  page = new WebPage(() => {
    // The host picks a stream's tool tabs when it opens.
    if (!eventStreamController) return;
    eventStreamController.abort();
    eventStreamController = undefined;
    ensureEventStream();
  });

  type DreamListener = {
    callback: (update: DesktopLiveUpdate) => void;
    onError?: (error: unknown) => void;
  };
  const dreamListeners = new Set<DreamListener>();
  const workspaceToolTabsListeners = new Set<(snapshot: DesktopWorkspaceToolsSnapshot) => void>();
  const extensionPageEventListeners = new Set<(event: DesktopExtensionPageEvent) => void>();
  const streamHealthListeners = new Set<(healthy: boolean) => void>();
  let eventStreamHealthy = false;
  let eventStreamController: AbortController | undefined;

  const setEventStreamHealthy = (healthy: boolean) => {
    if (eventStreamHealthy === healthy) {
      return;
    }
    eventStreamHealthy = healthy;
    for (const listener of streamHealthListeners) {
      listener(healthy);
    }
  };

  const ensureEventStream = () => {
    // Before the bootstrap there is no session to stream.
    if (eventStreamController || !page.state.view.sessionId) {
      return;
    }
    const controller = new AbortController();
    eventStreamController = controller;
    void consumeEventStream(
      baseUrl,
      {
        onLiveUpdate: (update) => {
          for (const entry of dreamListeners) {
            entry.callback(update);
          }
        },
        onStreamHealthChange: setEventStreamHealthy,
        onWorkspaceToolTabs: (snapshot) => {
          for (const listener of workspaceToolTabsListeners) {
            listener(snapshot);
          }
        },
        onExtensionPageEvent: (event) => {
          for (const listener of extensionPageEventListeners) {
            listener(event);
          }
        },
        onError: (error) => {
          for (const entry of dreamListeners) {
            entry.onError?.(error);
          }
        },
      },
      controller.signal,
    ).finally(() => {
      if (eventStreamController === controller) {
        eventStreamController = undefined;
      }
    });
  };

  const stopEventStreamIfUnused = () => {
    if (
      dreamListeners.size === 0 &&
      workspaceToolTabsListeners.size === 0 &&
      extensionPageEventListeners.size === 0
    ) {
      eventStreamController?.abort();
      eventStreamController = undefined;
      setEventStreamHealthy(false);
    }
  };

  const rejectDesktopOnlyWorkspaceShellAction = () =>
    Promise.reject(
      new Error("Workspace file shell actions are only available in the Electron desktop app."),
    );

  return {
    kind: "web",
    bootstrap(request) {
      return postWithApprovalRetry<DesktopSnapshot>(
        baseUrl,
        "/api/bootstrap",
        withWebClientHost({ ...request }),
      ).then((snapshot) => {
        if (
          dreamListeners.size > 0 ||
          workspaceToolTabsListeners.size > 0 ||
          extensionPageEventListeners.size > 0
        ) {
          ensureEventStream();
        }
        return snapshot;
      });
    },
    syncLocale(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/locale", request);
    },
    commitChanges(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/git/commit", request);
    },
    updateConfig(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/config", request);
    },
    providerListCatalog(request) {
      const qs = request?.locale ? `?locale=${encodeURIComponent(request.locale)}` : "";
      return get<ProviderListCatalogResponse>(baseUrl, `/api/providers/catalog${qs}`);
    },
    providerListInstances(request) {
      const qs = request?.locale ? `?locale=${encodeURIComponent(request.locale)}` : "";
      return get<ProviderListInstancesResponse>(baseUrl, `/api/providers/instances${qs}`);
    },
    providerConnect(request) {
      return post<ProviderConnectResponse>(baseUrl, "/api/providers/connect", request);
    },
    providerDisconnect(request) {
      return post<ProviderDisconnectResponse>(baseUrl, "/api/providers/disconnect", request);
    },
    providerModelsRefresh(request) {
      return post<ProviderModelsRefreshResponse>(baseUrl, "/api/providers/models/refresh", request);
    },
    providerManualModelsAdd(request) {
      return post<ProviderManualModelsAddResponse>(
        baseUrl,
        "/api/providers/manual-models/add",
        request,
      );
    },
    providerManualModelsReplace(request) {
      return post<ProviderManualModelsReplaceResponse>(
        baseUrl,
        "/api/providers/manual-models/replace",
        request,
      );
    },
    providerManualModelsRemove(request) {
      return post<ProviderManualModelsRemoveResponse>(
        baseUrl,
        "/api/providers/manual-models/remove",
        request,
      );
    },
    providerModelsUpdatePreferences(request) {
      return post<ProviderModelsUpdatePreferencesResponse>(
        baseUrl,
        "/api/providers/models/preferences",
        request,
      );
    },
    providerAuthBegin(request) {
      return post<ProviderAuthBeginResponse>(baseUrl, "/api/providers/auth/begin", request);
    },
    providerAuthPoll(request) {
      return post<ProviderAuthPollResponse>(baseUrl, "/api/providers/auth/poll", request);
    },
    providerAuthCancel(request) {
      return post<ProviderAuthCancelResponse>(baseUrl, "/api/providers/auth/cancel", request);
    },
    async openExternalUrl(request) {
      if (typeof window !== "undefined") {
        window.open(request.url, "_blank", "noopener,noreferrer");
      }
    },
    fetchLinkPreview(request) {
      return post<LinkPreviewDocument>(baseUrl, "/api/link-preview", request);
    },
    addMcpServer(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/mcps", request);
    },
    deleteMcpServer(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/mcps/remove", request);
    },
    saveHookEntry(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/hooks", request);
    },
    deleteHookEntry(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/hooks/remove", request);
    },
    inspectMcpServer(name) {
      return post<DesktopMcpServerInspection>(baseUrl, "/api/mcps/inspect", { name });
    },
    mcpAppReadResource(request) {
      return post<McpAppReadResourceResponse>(baseUrl, "/api/mcp-apps/read-resource", request);
    },
    mcpAppCallTool(request) {
      return post<McpAppCallToolResponse>(baseUrl, "/api/mcp-apps/call-tool", request);
    },
    mcpAppUpdateModelContext(request) {
      return post<{ ok: true }>(baseUrl, "/api/mcp-apps/update-model-context", request);
    },
    importExtension(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/extensions", request);
    },
    installBuiltInExtension(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/extensions/install-built-in", request);
    },
    addMarketplaceSource(request) {
      return post<MarketplaceSourceCommandResult>(baseUrl, "/api/marketplaces/add", request);
    },
    removeMarketplaceSource(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/marketplaces/remove", request);
    },
    installMarketplaceExtension(request) {
      return post<MarketplaceInstallCommandResult>(baseUrl, "/api/extensions/install", request);
    },
    updateExtension(request) {
      return post<MarketplaceUpdateCommandResult>(baseUrl, "/api/extensions/update", request);
    },
    deleteExtension(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/extensions/remove", request);
    },
    setExtensionEnabled(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/extensions/enabled", request);
    },
    invokeExtensionAction(request) {
      return post<unknown>(baseUrl, "/api/extensions/action", request);
    },
    updateExtensionSettings(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/extensions/settings", request);
    },
    createRule(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/rules", request);
    },
    createSkill(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/skills", request);
    },
    deleteRule(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/rules/remove", request);
    },
    deleteSkill(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/skills/remove", request);
    },
    submitGitChip(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/git/chip", request);
    },
    compactHistory(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/compact", request ?? {});
    },
    submitUserTurn(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/submit", request);
    },
    setApprovalLevel(approvalLevel, sessionId) {
      return post<DesktopSnapshot>(baseUrl, "/api/approval", {
        approvalLevel,
        ...(sessionId ? { sessionId } : {}),
      });
    },
    setPendingGitBranch(branch) {
      return post<DesktopSnapshot>(baseUrl, "/api/git/pending-branch", { branch });
    },
    setWorkLocation(workLocation) {
      return post<DesktopSnapshot>(baseUrl, "/api/git/work-location", { workLocation });
    },
    checkoutGitBranch(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/git/checkout", request);
    },
    mergeWorktreeToMain() {
      return post<DesktopSnapshot>(baseUrl, "/api/git/merge-worktree");
    },
    pushGitBranch() {
      return post<DesktopSnapshot>(baseUrl, "/api/git/push");
    },
    refreshGitSnapshot() {
      return post<DesktopSnapshot | null>(baseUrl, "/api/git/refresh-snapshot", {});
    },
    readGitWorkingTree() {
      return post<GitWorkingTreeSnapshot>(baseUrl, "/api/git/working-tree", {});
    },
    readGitHistory(request = {}) {
      return post<GitHistorySnapshot>(baseUrl, "/api/git/history", request);
    },
    readGitCommitMessage(request) {
      return post<GitCommitMessageSnapshot>(baseUrl, "/api/git/commit-message", request);
    },
    abortConversation(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/abort", request ?? {});
    },
    abortShell(toolCallId) {
      return post<DesktopSnapshot>(baseUrl, "/api/abort-shell-command", { toolCallId });
    },
    moveToBackground(toolCallId) {
      return post<DesktopSnapshot>(baseUrl, "/api/background", { toolCallId });
    },
    continueAssistantCompletion(messageId) {
      return post<DesktopSnapshot>(baseUrl, "/api/continue", { messageId });
    },
    rewindAndSubmitMessage(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/rewind-submit", request);
    },
    setComposerPredictionInterest(request) {
      return post<void>(
        baseUrl,
        "/api/composer-prediction-interest",
        request,
        undefined,
        !request.active,
      );
    },
    forkSession(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/fork-session", request);
    },
    reorderQueuedUserTurn(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/queue/reorder", request);
    },
    sendQueuedUserTurnNow(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/queue/send-now", request);
    },
    removeQueuedUserTurn(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/queue/remove", request);
    },
    poll() {
      return post<DesktopSnapshot>(baseUrl, "/api/poll");
    },
    setSubagentViewerTarget(parentToolCallId) {
      return post<DesktopSnapshot>(baseUrl, "/api/subagent-viewer-target", {
        parentToolCallId,
      });
    },
    listDreamsOverview() {
      return get<DesktopDreamOverviewItem[]>(baseUrl, "/api/dreams");
    },
    subscribeDreamUpdates(callback, onError) {
      const entry: DreamListener = { callback, onError };
      dreamListeners.add(entry);
      ensureEventStream();
      return () => {
        dreamListeners.delete(entry);
        stopEventStreamIfUnused();
      };
    },
    subscribeEventStreamHealth(callback) {
      streamHealthListeners.add(callback);
      callback(eventStreamHealthy);
      return () => {
        streamHealthListeners.delete(callback);
      };
    },
    replyPendingApproval(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/approval", request);
    },
    replyPendingQuestions(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/questions", request);
    },
    replyWorkspaceCapabilityTrust(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/workspace-capability-trust", request);
    },
    resolveExtensionUi(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/extension-ui", request);
    },
    requestExtensionUiGrant(request) {
      return post<RequestExtensionUiGrantResponse>(baseUrl, "/api/extensions/ui-grant", request);
    },
    replyExtensionHostRequest(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/extensions/host-reply", request);
    },
    getWorkspaceToolTabs() {
      return get<DesktopWorkspaceToolsSnapshot>(baseUrl, "/api/workspace/tool-tabs");
    },
    syncWorkspaceToolTabs(request) {
      return post<DesktopWorkspaceToolsSnapshot>(baseUrl, "/api/workspace/tool-tabs", request);
    },
    subscribeWorkspaceToolTabsUpdates(callback) {
      workspaceToolTabsListeners.add(callback);
      ensureEventStream();
      return () => {
        workspaceToolTabsListeners.delete(callback);
        stopEventStreamIfUnused();
      };
    },
    invokeExtensionPageRequest(request) {
      return post<unknown>(baseUrl, "/api/extensions/page-request", request);
    },
    openExtensionLink(request) {
      return post<boolean>(baseUrl, "/api/extensions/open-link", request);
    },
    queryExtensionSearch(request) {
      return post<DesktopExtensionSearchResult | null>(baseUrl, "/api/extensions/search", request);
    },
    async runExtensionSearchItem(request) {
      await post<unknown>(baseUrl, "/api/extensions/search-run", request);
    },
    async setExtensionTabChrome(request) {
      await post<unknown>(baseUrl, "/api/extensions/tab-chrome", request);
    },
    subscribeExtensionPageEvents(callback) {
      extensionPageEventListeners.add(callback);
      ensureEventStream();
      return () => {
        extensionPageEventListeners.delete(callback);
        stopEventStreamIfUnused();
      };
    },
    invokeExtensionWebView() {
      const error = Object.assign(
        new Error(
          'HostCapabilityUnavailable: Native <webview> ("webViews") is physically unavailable in browsers.',
        ),
        {
          name: "HostCapabilityUnavailableError",
          code: "HOST_CAPABILITY_UNAVAILABLE",
          domainError: {
            code: "HOST_CAPABILITY_UNAVAILABLE",
            params: { capability: "webViews" },
          },
        },
      );
      return Promise.reject(error);
    },
    openPathInDefaultApp() {
      return Promise.reject(new Error("openPathInDefaultApp is not available on web host"));
    },
    resetSession() {
      return post<DesktopSnapshot>(baseUrl, "/api/reset", withWebClientHost());
    },
    listSessions() {
      return get<SessionListItem[]>(baseUrl, "/api/sessions");
    },
    openSession(sessionId) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/open", withWebClientHost({ sessionId }));
    },
    beginSplitPaneSession(request) {
      return post<BeginSplitPaneSessionResponse>(baseUrl, "/api/sessions/split/begin", request);
    },
    beginSideChatPaneSession(request) {
      return post<BeginSideChatPaneSessionResponse>(
        baseUrl,
        "/api/sessions/side-chat/begin",
        request,
      );
    },
    forkSessionIntoSideChat(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/side-chat/fork", request);
    },
    setVisiblePaneSessions(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/split/visible", request);
    },
    syncSplitPaneSessions(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/split/sync", request);
    },
    focusPaneSession(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/split/focus", request);
    },
    closeSplitPaneSession(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/split/close", request);
    },
    switchPaneWorkspace(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/split/workspace", request);
    },
    switchPaneModel(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/split/model", request);
    },
    setPanePendingGitBranch(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/split/pending-branch", request);
    },
    setPaneWorkLocation(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/split/work-location", request);
    },
    checkoutPaneGitBranch(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/split/checkout-branch", request);
    },
    deleteSession(sessionId) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/delete", { sessionId });
    },
    renameSession(sessionId, displayName) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/rename", { sessionId, displayName });
    },
    setSessionPinned(sessionId, pinned) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/pin", { sessionId, pinned });
    },
    listWorkspaceFileReferenceSuggestions(request) {
      return post<WorkspaceFileReferenceSuggestionsResponse>(
        baseUrl,
        "/api/workspace/file-reference-suggestions",
        request,
      );
    },
    primeWorkspaceFileReferenceIndex() {
      return post<void>(baseUrl, "/api/workspace/file-reference-index/prime");
    },
    getWorkspaceFileReferenceIndex() {
      return post<WorkspaceFileReferenceIndexSnapshot>(
        baseUrl,
        "/api/workspace/file-reference-index",
      );
    },
    listWorkspaceExplorerChildren(relativePath) {
      return post<WorkspaceExplorerListResult>(baseUrl, "/api/workspace/explorer", {
        relativePath,
      });
    },
    readWorkspaceTextFile(relativePath) {
      return post<WorkspaceReadTextFileResult>(baseUrl, "/api/workspace/file", {
        relativePath,
      });
    },
    searchWorkspaceContent(request) {
      return post<WorkspaceContentSearchResult>(baseUrl, "/api/workspace/search", request);
    },
    writeWorkspaceTextFile(request) {
      return post<void>(baseUrl, "/api/workspace/file/write", request);
    },
    revealWorkspaceEntry: rejectDesktopOnlyWorkspaceShellAction,
    renameWorkspaceEntry: rejectDesktopOnlyWorkspaceShellAction,
    createWorkspaceEntry: rejectDesktopOnlyWorkspaceShellAction,
    moveWorkspaceEntry: rejectDesktopOnlyWorkspaceShellAction,
    trashWorkspaceEntry: rejectDesktopOnlyWorkspaceShellAction,
    forceDeleteWorkspaceEntry: rejectDesktopOnlyWorkspaceShellAction,
    readHostTextFile(absolutePath) {
      return post<WorkspaceReadTextFileResult>(baseUrl, "/api/host/file", { absolutePath });
    },
    writeHostTextFile(request) {
      return post<void>(baseUrl, "/api/host/file/write", request);
    },
    statHostTextFile(absolutePath) {
      return post<HostTextFileStatResult>(baseUrl, "/api/host/file/stat", { absolutePath });
    },
    classifyLocalFileComposerRoute(absolutePath) {
      return post<LocalFileComposerRoute>(baseUrl, "/api/host/file/classify-composer-route", {
        absolutePath,
      });
    },
    async readLocalImagePreviewDataUrl(filePath) {
      return readGeneratedImage(baseUrl, filePath);
    },
    async readManagedImagePreviewDataUrl(reference) {
      return readGeneratedImage(baseUrl, reference);
    },
    async readLocalVideoPreviewUrl(filePath) {
      return (await fetchGeneratedMedia(baseUrl, "video", filePath))?.blob ?? null;
    },
    async readManagedVideoPreviewUrl(reference) {
      return (await fetchGeneratedMedia(baseUrl, "video", reference))?.blob ?? null;
    },
    async saveLocalImageAs(filePath) {
      const media = await fetchGeneratedMedia(baseUrl, "image", filePath);
      if (!media) return false;
      const download = document.createElement("a");
      download.download = media.basename;
      const url = URL.createObjectURL(media.blob);
      try {
        download.href = url;
        download.click();
        return true;
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 1_000);
      }
    },
  } satisfies HostApi;
}

async function fetchGeneratedMedia(baseUrl: string, kind: "image" | "video", reference: string) {
  const prefix = `${MANAGED_GENERATED_ASSET_PROTOCOL_PREFIX}${kind}/`;
  const path = reference.trim().replaceAll("\\", "/");
  const segments = path.split("/");
  const basename = path.toLowerCase().startsWith(prefix)
    ? path.slice(prefix.length)
    : /^(?:[a-z]:)?\//iu.test(path) && segments.at(-2) === `generated-${kind}s`
      ? segments.at(-1)
      : undefined;
  if (!basename || !/^[a-z0-9_-]+\.[a-z0-9]+$/iu.test(basename)) return null;
  const params = new URLSearchParams({ kind, basename });
  const response = await fetch(`${baseUrl}/api/generated-media?${params}`, {
    headers: authHeaders(),
    redirect: "error",
  });
  if (!response.ok || !response.headers.get("content-type")?.startsWith(`${kind}/`)) return null;
  return { basename, blob: await response.blob() };
}

async function readGeneratedImage(baseUrl: string, reference: string): Promise<string | null> {
  const media = await fetchGeneratedMedia(baseUrl, "image", reference);
  if (!media) return null;
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(typeof reader.result === "string" ? reader.result : null);
    reader.readAsDataURL(media.blob);
  });
}

async function get<T>(baseUrl: string, path: string): Promise<T> {
  return request<T>(baseUrl, path, {});
}

async function post<T>(
  baseUrl: string,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
  keepalive = false,
): Promise<T> {
  return request<T>(baseUrl, path, {
    method: "POST",
    ...(keepalive ? { keepalive } : {}),
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
}

async function request<T>(
  baseUrl: string,
  path: string,
  init: RequestInit & { headers?: Record<string, string> },
): Promise<T> {
  const sentFrom = page;
  const sent = page.beginRequest(MOVES.get(path));
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { ...init.headers, ...pageHeaders(sent.state), ...authHeaders() },
  });
  if (!response.ok) {
    throw await responseError(response);
  }

  const answered = response.headers.get(PAGE_VIEW_HEADER);
  const result = (await response.json()) as T;
  if (!answered || sentFrom !== page) {
    return result;
  }
  const view = JSON.parse(decodeURIComponent(answered)) as PageView;
  const { revision } = page.state;
  page.applyAnswer(sent, view);
  if (page.state.revision !== revision) {
    syncPageView(baseUrl);
  }
  if (!samePageView(view, page.state.view)) {
    return withCurrentSnapshot(baseUrl, result);
  }
  const snapshot = isPlainRecord(result) && "snapshot" in result ? result.snapshot : result;
  if (isDesktopSnapshotPayload(snapshot)) {
    page.noteSnapshot(snapshot);
  }
  return result;
}

/** Replaces a snapshot of a view the page left while the request was running. */
async function withCurrentSnapshot<T>(baseUrl: string, result: T): Promise<T> {
  if (isDesktopSnapshotPayload(result)) {
    return post<T>(baseUrl, "/api/poll");
  }
  if (isPlainRecord(result) && isDesktopSnapshotPayload(result.snapshot)) {
    return { ...result, snapshot: await post<DesktopSnapshot>(baseUrl, "/api/poll") };
  }
  return result;
}

function pageHeaders(state: PageState): Record<string, string> {
  return { [PAGE_STATE_HEADER]: encodeURIComponent(JSON.stringify(state)) };
}

let pageViewSync: Promise<void> | undefined;

/** Tells the host's stream of this page what the page shows now. */
function syncPageView(baseUrl: string): void {
  if (!hasEventStream || pageViewSync) {
    return;
  }
  const { revision } = page.state;
  let failed = false;
  pageViewSync = post<unknown>(baseUrl, "/api/page-view")
    .then(
      () => {},
      () => {
        failed = true;
      },
    )
    .finally(() => {
      pageViewSync = undefined;
      // A failed update is repeated when the stream sends its next outdated frame or delta.
      if (!failed && page.state.revision !== revision) {
        syncPageView(baseUrl);
      }
    });
}

async function postWithApprovalRetry<T>(baseUrl: string, path: string, body?: unknown): Promise<T> {
  for (;;) {
    try {
      return await post<T>(baseUrl, path, body);
    } catch (error) {
      if (!isResponseErrorWithCode(error, "DEVICE_APPROVAL_REQUIRED")) throw error;
      await new Promise((resolve) => setTimeout(resolve, DEVICE_APPROVAL_RETRY_MS));
    }
  }
}

function authHeaders(): Record<string, string> {
  const token = readWebHostToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

function readWebHostToken(): string | undefined {
  try {
    return localStorage.getItem(WEB_HOST_TOKEN_STORAGE_KEY)?.trim() || undefined;
  } catch {
    return undefined;
  }
}

function storeWebHostToken(token: string): void {
  try {
    localStorage.setItem(WEB_HOST_TOKEN_STORAGE_KEY, token);
  } catch {
    /* storage unavailable */
  }
}

function clearWebHostToken(): void {
  try {
    localStorage.removeItem(WEB_HOST_TOKEN_STORAGE_KEY);
  } catch {
    /* storage unavailable */
  }
}

export function extractWebHostPairingToken(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return null;
  }
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith("?")) {
    try {
      const parsed = new URL(
        trimmed.startsWith("?") ? `http://localhost/${trimmed}` : trimmed,
        typeof window !== "undefined" ? window.location.href : "http://localhost/",
      );
      return parsed.searchParams.get("token")?.trim() || null;
    } catch {
      return null;
    }
  }
  if (trimmed.includes("token=")) {
    const queryPart = trimmed.includes("?") ? trimmed.slice(trimmed.indexOf("?") + 1) : trimmed;
    const hashIndex = queryPart.indexOf("#");
    const params = new URLSearchParams(hashIndex >= 0 ? queryPart.slice(0, hashIndex) : queryPart);
    return params.get("token")?.trim() || null;
  }
  return /\s/.test(trimmed) ? null : trimmed;
}

export function applyWebHostPairingToken(rawInput: string): boolean {
  const token = extractWebHostPairingToken(rawInput);
  if (!token) {
    return false;
  }
  storeWebHostToken(token);
  return true;
}

function consumeWebHostQueryToken(): void {
  if (typeof window === "undefined") {
    return;
  }
  const url = new URL(window.location.href);
  if (!url.searchParams.has("token")) {
    return;
  }
  const token = url.searchParams.get("token")?.trim();
  if (token) {
    storeWebHostToken(token);
  } else {
    clearWebHostToken();
  }
  url.searchParams.delete("token");
  window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
}

/** Resolves when the page is visible, or right away when `signal` aborts. */
async function waitUntilVisible(signal: AbortSignal): Promise<void> {
  if (document.visibilityState !== "hidden" || signal.aborted) return;
  await new Promise<void>((resolve) => {
    const settle = () => {
      if (document.visibilityState === "hidden" && !signal.aborted) return;
      document.removeEventListener("visibilitychange", settle);
      signal.removeEventListener("abort", settle);
      resolve();
    };
    document.addEventListener("visibilitychange", settle);
    signal.addEventListener("abort", settle);
  });
}

/**
 * One connection of the event stream. It pauses once the page has been hidden for a while:
 * browsers allow about six HTTP/1.1 connections to a host for all their tabs together, so
 * background tabs must not keep theirs.
 */
class StreamConnection {
  private readonly controller = new AbortController();
  private timer: ReturnType<typeof setTimeout> | undefined;
  isPaused = false;

  constructor(private readonly owner: AbortSignal) {
    owner.addEventListener("abort", this.end);
    document.addEventListener("visibilitychange", this.updateTimer);
    this.updateTimer();
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  readonly end = () => {
    clearTimeout(this.timer);
    this.owner.removeEventListener("abort", this.end);
    document.removeEventListener("visibilitychange", this.updateTimer);
    this.controller.abort();
  };

  private readonly updateTimer = () => {
    clearTimeout(this.timer);
    if (document.visibilityState === "hidden") {
      this.timer = setTimeout(() => {
        this.isPaused = true;
        this.end();
      }, HIDDEN_STREAM_PAUSE_MS);
    }
  };
}

async function consumeEventStream(
  baseUrl: string,
  handlers: {
    onLiveUpdate: (update: DesktopLiveUpdate) => void;
    onStreamHealthChange: (healthy: boolean) => void;
    onWorkspaceToolTabs: (snapshot: DesktopWorkspaceToolsSnapshot) => void;
    onExtensionPageEvent: (event: DesktopExtensionPageEvent) => void;
    onError?: (error: unknown) => void;
  },
  signal: AbortSignal,
): Promise<void> {
  let retryDelayMs = 250;

  while (!signal.aborted) {
    await waitUntilVisible(signal);
    if (signal.aborted) return;
    const connection = new StreamConnection(signal);
    try {
      const response = await fetch(`${baseUrl}/api/events`, {
        headers: { ...pageHeaders(page.state), ...authHeaders() },
        signal: connection.signal,
      });
      if (!response.ok) {
        throw await responseError(response);
      }
      if (!response.body) {
        throw new Error("Web Host update stream is unavailable.");
      }
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      const pendingLineChunks: string[] = [];
      let lastEventSeq: number | undefined;
      /** Page revision of the last full snapshot; deltas continue from that snapshot. */
      let streamedRevision: number | undefined;
      hasEventStream = true;
      handlers.onStreamHealthChange(true);
      try {
        while (!connection.signal.aborted) {
          const { value, done } = await reader.read();
          if (done) {
            break;
          }

          let pendingDelta: DesktopConversationDelta | null = null;
          const flushPendingDelta = () => {
            if (pendingDelta !== null) {
              const toEmit = pendingDelta;
              pendingDelta = null;
              handlers.onLiveUpdate(toEmit);
            }
          };

          const processLine = (line: string) => {
            const trimmed = line.trim();
            if (!trimmed) {
              return;
            }
            const parsed = JSON.parse(trimmed) as Record<string, unknown> | null;
            if (!parsed) {
              return;
            }
            if (parsed.kind === "workspace-tool-tabs" && parsed.snapshot) {
              flushPendingDelta();
              handlers.onWorkspaceToolTabs(parsed.snapshot as DesktopWorkspaceToolsSnapshot);
              return;
            }
            if (parsed.kind === "extension-page-event" && parsed.event) {
              flushPendingDelta();
              handlers.onExtensionPageEvent(parsed.event as DesktopExtensionPageEvent);
              return;
            }

            const seq = typeof parsed.seq === "number" ? parsed.seq : undefined;
            const hasSeqGap =
              seq !== undefined && lastEventSeq !== undefined && seq !== lastEventSeq + 1;
            lastEventSeq = seq ?? lastEventSeq;

            if (!hasSeqGap && isDesktopConversationDeltaPayload(parsed)) {
              if (streamedRevision !== page.state.revision) {
                syncPageView(baseUrl);
                return;
              }
              if (parsed.totalCount > 0) page.noteStored();
              if (pendingDelta !== null) {
                const merged = coalesceConversationDeltas(pendingDelta, parsed);
                if (merged !== null) {
                  pendingDelta = merged;
                  return;
                }
                flushPendingDelta();
              }
              pendingDelta = parsed;
              return;
            }
            if (
              !hasSeqGap &&
              parsed.kind === "full" &&
              isDesktopSnapshotPayload(parsed.snapshot) &&
              isPlainRecord(parsed.page)
            ) {
              const { revision, view } = parsed.page as unknown as Pick<
                PageState,
                "revision" | "view"
              >;
              pendingDelta = null;
              retryDelayMs = 250;
              streamedRevision = revision;
              if (page.acceptStreamed(revision, view)) {
                page.noteSnapshot(parsed.snapshot);
                handlers.onLiveUpdate({ kind: "full", snapshot: parsed.snapshot });
              } else {
                syncPageView(baseUrl);
              }
              return;
            }

            flushPendingDelta();
            // The next connection starts with a full snapshot.
            connection.end();
          };

          let lineStart = 0;
          let newlineIdx = value.indexOf("\n", lineStart);
          if (newlineIdx === -1) {
            if (value.length > 0) {
              pendingLineChunks.push(value);
            }
          } else {
            while (newlineIdx !== -1 && !connection.signal.aborted) {
              const segment = value.slice(lineStart, newlineIdx);
              let line: string;
              if (pendingLineChunks.length > 0) {
                pendingLineChunks.push(segment);
                line = pendingLineChunks.join("");
                pendingLineChunks.length = 0;
              } else {
                line = segment;
              }
              processLine(line);
              lineStart = newlineIdx + 1;
              newlineIdx = value.indexOf("\n", lineStart);
            }
            if (lineStart < value.length) {
              pendingLineChunks.push(value.slice(lineStart));
            }
          }
          flushPendingDelta();
        }
      } finally {
        hasEventStream = false;
        if (!connection.isPaused) handlers.onStreamHealthChange(false);
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
    } catch (error) {
      if (connection.isPaused) {
        continue;
      }
      handlers.onStreamHealthChange(false);
      if (signal.aborted) {
        return;
      }
      if (isResponseErrorWithStatus(error, 401)) {
        handlers.onError?.(error);
        return;
      }
      if (isResponseErrorWithCode(error, "DEVICE_APPROVAL_REQUIRED")) {
        retryDelayMs = DEVICE_APPROVAL_RETRY_MS;
      }
      if (!isResponseErrorWithCode(error, "DEVICE_APPROVAL_REQUIRED")) {
        console.error("[web-host] update stream failed", error);
      }
    } finally {
      connection.end();
    }
    const delayMs = retryDelayMs;
    retryDelayMs = Math.min(retryDelayMs * 2, 5_000);
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, delayMs);
      signal.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
    });
  }
}

async function responseError(response: Response): Promise<Error> {
  if (response.status === 401) {
    clearWebHostToken();
  }
  const text = await response.text();
  try {
    const parsed = JSON.parse(text) as { error?: string; code?: string };
    const error = new Error(parsed.error ?? text) as Error & {
      code?: string;
      status?: number;
    };
    error.code = parsed.code;
    error.status = response.status;
    return error;
  } catch {
    const error = new Error(text) as Error & { status?: number };
    error.status = response.status;
    return error;
  }
}

function isResponseErrorWithStatus(error: unknown, status: number): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    (error as { status?: unknown }).status === status
  );
}

function isResponseErrorWithCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === code
  );
}
