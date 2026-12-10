import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { SetStateAction } from "react";
import { applyConversationDelta } from "@/lib/live-update";
import { createComposerDraftStore, type ComposerDraftStore } from "@/hooks/composer-draft-store";
import { settingsFormStateEqual } from "@/hooks/desktop-runtime-settings";
import { runTaskByKey } from "@/lib/task-run-service";
import { resolvePaneCanSend } from "@/lib/pane-conversation-controls";
import i18n, { getStoredLanguagePreference, registerLocaleSwitchParticipant } from "@/lib/i18n";
import { DEFAULT_TRANSLUCENCY, parseTranslucencyPreference } from "@/lib/translucency";

import type { SettingsFormState } from "@/components/settings/types";
import { useHostApi } from "@/hooks/useHostApi";
import {
  emptyModelRef,
  modelRefsEqual,
  type ModelEffortSelection,
  type ModelServiceTier,
} from "@spiritagent/ui/model-picker";
import {
  buildNeutralPickerModels,
  toProviderEntryMetas,
  toProviderPickerCatalogRows,
} from "@/lib/provider-model-profiles";
import type {
  ModelRef,
  ProviderAuthBeginRequest,
  ProviderAuthCancelRequest,
  ProviderAuthPollRequest,
  ProviderConnectRequest,
  ProviderContributionSummaryDto,
  ProviderDisconnectRequest,
  ProviderInspectedInstanceDto,
  ProviderModelsAddRequest,
  ProviderModelsRefreshRequest,
} from "@/types";
import {
  buildPaneComposerDraftKey,
  readComposerDraft,
  writeComposerDraft,
} from "@/lib/composer-draft-store";
import {
  composerAttachmentViewFromPath,
  type ComposerLocalFileAttachmentView,
} from "@spiritagent/ui/composer";
import { isCompactSlashComposerRequest, isExportSessionSlashInput } from "@spiritagent/ui/composer";
import type { DesktopAgentMode } from "@spiritagent/ui/composer";
import type { RichSegment } from "@spiritagent/ui/composer";
import { emptySegments, syncSegmentsFromExternalValue } from "@spiritagent/ui/composer";
import { isAgentModeChipKind } from "@spiritagent/ui/composer";
import { buildPostSendComposerSegments } from "@spiritagent/ui/composer";
import { isSubagentToolCallPending } from "@/lib/subagent-viewer-pending";
import { resolveWorkspaceDisplayLabel } from "@/lib/workspace-display-label";
import {
  beginDoodleNavigation,
  cancelDoodleNavigation,
  commitDoodleNavigation,
} from "@/lib/doodle";
import { resolveWorkspaceGroupingRoot } from "@/lib/workspace-grouping";
import { patchActiveSessionSnapshotInList } from "@/lib/session-list-active-snapshot";
import { resolvePaneDesktopSnapshot } from "@/lib/pane-desktop-snapshot";
import { getWebClientViewingSessionId, setWebClientViewingSessionId } from "@/adapters/web";
import { useDesktopNotifyRefresh } from "@/hooks/useDesktopNotifyRefresh";
import type {
  AddMcpServerRequest,
  AskQuestionsAnswer,
  AskQuestionsQuestionSpec,
  AskQuestionsRequest,
  AskQuestionsResult,
  BootstrapRequest,
  CommitChangesRequest,
  CreateRuleRequest,
  CreateSkillRequest,
  DeleteRuleRequest,
  DeleteExtensionRequest,
  DeleteMcpServerRequest,
  DeleteHookEntryRequest,
  DeleteSkillRequest,
  DesktopApprovalDecision,
  DesktopAutomationDetail,
  DesktopAutomationListItem,
  DesktopCreateAutomationRequest,
  ResolveAutomationTriggerMenuRequest,
  CancelAutomationTriggerMenuRequest,
  ValidateAutomationTriggerRequest,
  DesktopResolveTaskForRunResult,
  DesktopTaskMenuItem,
  DesktopDreamOverviewItem,
  DesktopUpdateAutomationRequest,
  DesktopMcpServerInspection,
  DesktopSnapshot,
  AddMarketplaceSourceRequest,
  RemoveMarketplaceSourceRequest,
  DesktopMarketplaceInstallResult,
  DesktopMarketplaceUpdateResult,
  ImportExtensionRequest,
  InstallBuiltInExtensionRequest,
  InstallMarketplaceExtensionRequest,
  UpdateExtensionRequest,
  InvokeExtensionActionRequest,
  SaveHookEntryRequest,
  SetExtensionEnabledRequest,
  UpdateExtensionSettingsRequest,
  QueryWorkspaceFileReferenceSuggestionsRequest,
  RewindAndSubmitMessageRequest,
  ForkSessionRequest,
  SessionListItem,
  SubmitGitChipRequest,
  SubmitUserTurnRequest,
  AbortConversationRequest,
  BeginSplitPaneSessionResponse,
  BeginSideChatPaneSessionResponse,
  ForkSessionIntoSideChatRequest,
  UpdateConfigRequest,
  WorkspaceExplorerListResult,
  WorkspaceFileReferenceSuggestionsResponse,
  HostTextFileStatResult,
  WorkspaceReadTextFileResult,
  WriteHostTextFileRequest,
  WriteWorkspaceTextFileRequest,
  GitHistorySnapshot,
  GitCommitMessageSnapshot,
  GitWorkingTreeSnapshot,
  ReadGitHistoryRequest,
  ReadGitCommitMessageRequest,
  ApprovalLevel,
  LocalFileComposerRoute,
  WorkLocationKind,
  WorkspaceCapabilityTrustDecision,
} from "@/types";

type BusyAction =
  | ""
  | "bootstrap"
  | "send"
  | "continue"
  | "rewind"
  | "fork"
  | "side-chat"
  | "approve"
  | "workspaceTrust"
  | "questions"
  | "reset"
  | "session"
  | "session-mutation"
  | "models"
  | "modelsPreview"
  | "mcps"
  | "hooks"
  | "skills"
  | "rules"
  | "extensions"
  | "extensionsImport"
  | "git"
  | "remoteControl"
  | "automation";

const DREAM_IDLE_POLL_INTERVAL_MS = 30_000;
const GIT_STATE_POLL_INTERVAL_MS = 5_000;
/** Snapshot poll interval while a remote Web client is busy; turn advancement is driven by the host pump, poll only fetches snapshots. */
const WEB_BUSY_POLL_INTERVAL_MS = 150;
const COMPOSER_DRAFT_PERSIST_DEBOUNCE_MS = 400;

type SessionUiState = {
  composerSegments: RichSegment[];
  questionDrafts: Record<string, QuestionDraft>;
  localFilePaths: string[];
  agentModeChipDismissed: boolean;
};

function pathsFromComposerAttachments(
  attachments: readonly ComposerLocalFileAttachmentView[],
): string[] {
  return attachments.map((attachment) => attachment.path);
}

function attachmentsFromPaths(paths: readonly string[]): ComposerLocalFileAttachmentView[] {
  return paths.map((filePath) => composerAttachmentViewFromPath(filePath));
}

function persistSessionUiDraft(
  sessionKey: string,
  state: Pick<SessionUiState, "localFilePaths" | "composerSegments">,
): void {
  writeComposerDraft(sessionKey, {
    localFilePaths: state.localFilePaths,
    segments: state.composerSegments,
  });
}

export interface QuestionDraft {
  selectedOptionIds: string[];
  customText: string;
}

function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
}

export type CheckoutGitBranchResult =
  | { ok: true }
  | { ok: false; reason: "local-changes" }
  | { ok: false; reason: "error" };

function isCheckoutBlockedByLocalChanges(error: unknown): boolean {
  if (typeof error === "object" && error !== null) {
    const code = (error as { code?: unknown }).code;
    if (code === "GIT_CHECKOUT_LOCAL_CHANGES") {
      return true;
    }
  }

  const message = describeError(error);
  return (
    /local changes to the following files would be overwritten by checkout/i.test(message) ||
    /please commit your changes or stash them before you switch branches/i.test(message) ||
    message.includes(i18n.t("error.uncommittedChangesBlockCheckout"))
  );
}

function sanitizeGitErrorMessage(error: unknown): string {
  return describeError(error)
    .replace(/^Error invoking remote method 'desktop:invoke': Error: /u, "")
    .replace(/^Error invoking remote method 'desktop:invoke': /u, "");
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function updateConfigFromSettingsForm(
  s: SettingsFormState,
  webHost: NonNullable<UpdateConfigRequest["webHost"]>,
): UpdateConfigRequest {
  return {
    activeModel: s.activeModel,
    imageGenerationModel: s.imageGenerationModel,
    videoGenerationModel: s.videoGenerationModel,
    secondaryLanguageModel: s.secondaryLanguageModel,
    apiBase: s.apiBase,
    translucency: s.translucency,
    systemNotifications: s.systemNotifications,
    trayIcon: s.trayIcon,
    onboardingCompleted: s.onboardingCompleted,
    agentMode: s.agentMode,
    webHost,
    dreams: {
      enabled: s.dreamEnabled,
      clearCollectorModel: true,
      debugMode: s.dreamDebugMode,
    },
    agents: {
      lsp: {
        enabled: s.lspEnabled,
      },
      codeCompletion: {
        enabled: s.codeCompletionEnabled,
      },
      attribution: {
        commit: {
          enabled: s.commitAttributionEnabled,
        },
        pr: {
          enabled: s.prAttributionEnabled,
        },
      },
      webFetch: {
        enabled: s.webFetchEnabled,
      },
    },
    ...(s.uiLocale.trim() ? { uiLocale: s.uiLocale.trim() } : { uiLocale: undefined }),
    ...(s.apiKey.trim() ? { apiKey: s.apiKey.trim() } : undefined),
  };
}

function buildAskQuestionsAnswer(
  question: AskQuestionsQuestionSpec,
  draft: QuestionDraft,
): AskQuestionsAnswer {
  const validOptionIds = new Set(question.options.map((option) => option.id));
  const selectedOptionIds = Array.from(new Set(draft.selectedOptionIds)).filter((id) =>
    validOptionIds.has(id),
  );
  const customText = draft.customText.trim();

  return {
    questionId: question.id,
    selectedOptionIds,
    ...(customText ? { customText } : {}),
  };
}

function buildAskQuestionsResult(
  request: AskQuestionsRequest,
  drafts: Record<string, QuestionDraft>,
): { result?: AskQuestionsResult; error?: string } {
  const answers = request.questions.map((question) =>
    buildAskQuestionsAnswer(question, drafts[question.id] ?? emptyQuestionDraft()),
  );

  return {
    result: {
      status: "answered",
      answers,
    },
  };
}

function emptyQuestionDraft(): QuestionDraft {
  return {
    selectedOptionIds: [],
    customText: "",
  };
}

function shouldRefreshDreamSessions(prev: DesktopSnapshot, next: DesktopSnapshot): boolean {
  if (!next.dreams.settings.debugMode) {
    return false;
  }

  return (
    prev.dreams.collector.state !== next.dreams.collector.state ||
    prev.dreams.collector.processedCount !== next.dreams.collector.processedCount ||
    prev.dreams.collector.lastSuccessAtUnixMs !== next.dreams.collector.lastSuccessAtUnixMs
  );
}

function isRemoteWebHostClient(apiKind: string | null | undefined): boolean {
  if (apiKind === "web") {
    return true;
  }
  return typeof window !== "undefined" && !window.spiritDesktop;
}

function webPollRequestForSnapshot(
  apiKind: string | null | undefined,
  snapshot: DesktopSnapshot | null | undefined,
  viewingSessionId?: string,
): import("../types").PollRequest | undefined {
  if (!isRemoteWebHostClient(apiKind)) {
    return undefined;
  }
  const sessionId =
    viewingSessionId?.trim() ??
    getWebClientViewingSessionId().trim() ??
    snapshot?.activeSession?.sessionId?.trim();
  return sessionId ? { sessionId } : undefined;
}

function snapshotIncludesWorkspaceDoodleVariants(
  snapshot:
    | Pick<DesktopSnapshot, "workspaceRoot" | "workspaceBinding" | "availableWorkspaces">
    | null
    | undefined,
): boolean {
  return (
    resolveWorkspaceDisplayLabel(
      snapshot?.workspaceRoot ?? "",
      snapshot?.workspaceBinding ?? "project",
      snapshot?.availableWorkspaces ?? [],
    ) !== null
  );
}

export function useDesktopRuntime() {
  const { api, error: hostError, kind, ready: hostReady } = useHostApi();
  const [snapshot, setSnapshot] = useState<DesktopSnapshot | null>(null);
  const [webViewingSessionId, setWebViewingSessionId] = useState("");
  const [runtimeError, setRuntimeError] = useState("");
  const [webHostPairingRequired, setWebHostPairingRequired] = useState(false);
  const [composerDraftStore] = useState<ComposerDraftStore>(() => createComposerDraftStore());
  const setComposerSegments = useCallback(
    (next: SetStateAction<RichSegment[]>) => {
      composerDraftStore.setSegments(next);
    },
    [composerDraftStore],
  );
  const getComposerSegments = useCallback(
    () => composerDraftStore.getSegments(),
    [composerDraftStore],
  );
  const [approvalGuidance, setApprovalGuidance] = useState("");
  const [questionError, setQuestionError] = useState("");
  const [settings, setSettings] = useState<SettingsFormState>({
    activeModel: emptyModelRef(),
    imageGenerationModel: undefined,
    videoGenerationModel: undefined,
    secondaryLanguageModel: undefined,
    apiBase: "",
    uiLocale: getStoredLanguagePreference(),
    apiKey: "",
    translucency: DEFAULT_TRANSLUCENCY,
    systemNotifications: true,
    trayIcon: true,
    onboardingCompleted: false,
    agentMode: "agent",
    webHostEnabled: false,
    webHostHost: "127.0.0.1",
    webHostPort: 7788,
    dreamEnabled: false,
    dreamDebugMode: false,
    lspEnabled: true,
    codeCompletionEnabled: true,
    commitAttributionEnabled: true,
    prAttributionEnabled: true,
    webFetchEnabled: true,
  });
  const [providerCatalog, setProviderCatalog] = useState<ProviderContributionSummaryDto[]>([]);
  const [providerInstances, setProviderInstances] = useState<ProviderInspectedInstanceDto[]>([]);
  const providerFetchSeqRef = useRef(0);
  const localeSwitchInFlightRef = useRef(0);
  const pendingUiLocaleRef = useRef<string | null>(null);
  const [busyAction, setBusyAction] = useState<BusyAction>("");
  const [paneWorkspaceBusySessionId, setPaneWorkspaceBusySessionId] = useState<string | null>(null);
  const [paneSendBusySessionId, setPaneSendBusySessionId] = useState<string | null>(null);
  const [layoutNavigationPending, setLayoutNavigationPendingState] = useState(false);
  const [sessions, setSessions] = useState<SessionListItem[]>([]);
  const sessionsRef = useRef<SessionListItem[]>(sessions);
  const [taskMenuItems, setTaskMenuItems] = useState<DesktopTaskMenuItem[]>([]);
  const [unseenCompletedSessionIds, setUnseenCompletedSessionIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const sessionsBusySnapshotRef = useRef<Map<string, boolean>>(new Map());
  const sessionListRevisionRef = useRef<number | undefined>(undefined);
  const [questionDrafts, setQuestionDrafts] = useState<Record<string, QuestionDraft>>({});
  const [composerLocalFileAttachments, setComposerLocalFileAttachments] = useState<
    ComposerLocalFileAttachmentView[]
  >([]);
  const [agentModeChipDismissed, setAgentModeChipDismissed] = useState(false);
  const agentModeChipDismissedRef = useRef(false);
  const appliedConversationRevisionRef = useRef(0);
  const appliedSessionIdRef = useRef("");
  const sessionNavigationGenerationRef = useRef(0);
  const [navigationDoodleVariant, setNavigationDoodleVariant] = useState<
    import("@/lib/doodle").DoodleVariantId | null
  >(null);
  const busyActionRef = useRef<BusyAction>("");
  const paneWorkspaceBusySessionIdRef = useRef<string | null>(null);
  const settingsRef = useRef(settings);
  const snapshotRef = useRef<DesktopSnapshot | null>(null);
  const webViewingSessionIdRef = useRef("");
  const webEventStreamHealthyRef = useRef(false);

  const syncWebViewingSessionId = useCallback((sessionId: string | undefined) => {
    const trimmed = sessionId?.trim();
    if (!trimmed) {
      return;
    }
    webViewingSessionIdRef.current = trimmed;
    setWebClientViewingSessionId(trimmed);
    setWebViewingSessionId(trimmed);
  }, []);
  const translucencySaveSeqRef = useRef(0);
  const translucencyInFlightRef = useRef(0);
  /** Settings patches accumulated while the Host API is not ready, persisted in one go once the api is available. */
  const pendingSettingsPatchRef = useRef<Partial<SettingsFormState>>({});
  const sessionUiCacheRef = useRef(new Map<string, SessionUiState>());
  const pendingSessionNavigationRef = useRef<{
    kind: "reset" | "open";
    promise: Promise<boolean>;
  } | null>(null);

  const advanceSessionNavigationGeneration = useCallback(() => {
    const next = sessionNavigationGenerationRef.current + 1;
    sessionNavigationGenerationRef.current = next;
    return next;
  }, []);

  const beginNavigationDoodle = useCallback((navGeneration: number) => {
    const variant = beginDoodleNavigation(navGeneration, {
      includeWorkspaceVariants: snapshotIncludesWorkspaceDoodleVariants(snapshotRef.current),
    });
    setNavigationDoodleVariant(variant);
    return variant;
  }, []);

  const finishNavigationDoodle = useCallback((navGeneration: number) => {
    cancelDoodleNavigation(navGeneration);
    setNavigationDoodleVariant(null);
  }, []);

  const sessionUiKey = useCallback(
    (sessionKey: string | undefined) => sessionKey?.trim() || "",
    [],
  );

  const resetComposerAfterSend = useCallback(
    (agentMode: DesktopAgentMode, options?: { loopEnabled?: boolean }) => {
      const loopEnabled =
        options?.loopEnabled ?? snapshotRef.current?.conversation.loopEnabled === true;
      const segments = buildPostSendComposerSegments(agentMode, loopEnabled);
      const key = sessionUiKey(snapshotRef.current?.activeSession?.sessionId);

      setComposerSegments(segments);
      setComposerLocalFileAttachments([]);
      setAgentModeChipDismissed(false);

      if (!key) {
        return;
      }

      const cached = sessionUiCacheRef.current.get(key);
      sessionUiCacheRef.current.set(key, {
        composerSegments: segments,
        questionDrafts: cached?.questionDrafts ?? {},
        localFilePaths: [],
        agentModeChipDismissed: false,
      });
      persistSessionUiDraft(key, {
        localFilePaths: [],
        composerSegments: segments,
      });
    },
    [sessionUiKey, setComposerSegments],
  );

  const stashSessionUi = useCallback(
    (targetSnapshot: Pick<DesktopSnapshot, "activeSession"> | null | undefined) => {
      const snapshotLike = targetSnapshot ?? snapshotRef.current;
      if (snapshotLike?.activeSession?.readOnly) {
        return;
      }
      const key = sessionUiKey(snapshotLike?.activeSession?.sessionId);
      if (!key) {
        return;
      }
      const currentComposerSegments = composerDraftStore.getSegments();
      const state: SessionUiState = {
        composerSegments: currentComposerSegments,
        questionDrafts,
        localFilePaths: pathsFromComposerAttachments(composerLocalFileAttachments),
        agentModeChipDismissed,
      };
      sessionUiCacheRef.current.set(key, state);
      persistSessionUiDraft(key, {
        localFilePaths: state.localFilePaths,
        composerSegments: state.composerSegments,
      });
    },
    [
      agentModeChipDismissed,
      composerDraftStore,
      composerLocalFileAttachments,
      questionDrafts,
      sessionUiKey,
    ],
  );

  const restoreSessionUi = useCallback(
    (targetSnapshot: Pick<DesktopSnapshot, "activeSession"> | null | undefined) => {
      const snapshotLike = targetSnapshot ?? snapshotRef.current;
      const key = sessionUiKey(snapshotLike?.activeSession?.sessionId);
      if (snapshotLike?.activeSession?.readOnly) {
        setComposerSegments(emptySegments());
        setQuestionDrafts({});
        setComposerLocalFileAttachments([]);
        setAgentModeChipDismissed(false);
        setQuestionError("");
        return;
      }
      if (!key) {
        setComposerSegments(emptySegments());
        setQuestionDrafts({});
        setComposerLocalFileAttachments([]);
        setAgentModeChipDismissed(false);
        setQuestionError("");
        return;
      }
      const cached = sessionUiCacheRef.current.get(key);
      if (cached) {
        setComposerSegments(cached.composerSegments);
        setQuestionDrafts(cached.questionDrafts);
        setComposerLocalFileAttachments(attachmentsFromPaths(cached.localFilePaths));
        setAgentModeChipDismissed(cached.agentModeChipDismissed ?? false);
        setQuestionError("");
        return;
      }
      const stored = readComposerDraft(key);
      setComposerSegments(stored?.segments ?? emptySegments());
      setQuestionDrafts({});
      setComposerLocalFileAttachments(attachmentsFromPaths(stored?.localFilePaths ?? []));
      setAgentModeChipDismissed(false);
      setQuestionError("");
    },
    [sessionUiKey, setComposerSegments],
  );

  const applyComposerSeed = useCallback(
    (seed: string, targetSnapshot: Pick<DesktopSnapshot, "activeSession">) => {
      const key = sessionUiKey(targetSnapshot.activeSession?.sessionId);
      const seedSegments = syncSegmentsFromExternalValue(emptySegments(), seed);
      const seedPayload = {
        localFilePaths: [] as string[],
        composerSegments: seedSegments,
      };
      setComposerSegments(seedSegments);
      setComposerLocalFileAttachments([]);
      setAgentModeChipDismissed(false);
      if (!key || targetSnapshot.activeSession?.readOnly) {
        return;
      }
      sessionUiCacheRef.current.set(key, {
        composerSegments: seedSegments,
        questionDrafts: {},
        localFilePaths: [],
        agentModeChipDismissed: false,
      });
      persistSessionUiDraft(key, seedPayload);
      const paneDraftKey = targetSnapshot.activeSession?.sessionId
        ? buildPaneComposerDraftKey(targetSnapshot.activeSession.sessionId)
        : "";
      if (paneDraftKey) {
        writeComposerDraft(paneDraftKey, {
          localFilePaths: seedPayload.localFilePaths,
          segments: seedSegments,
        });
      }
    },
    [sessionUiKey, setComposerSegments],
  );

  const setComposerFromPlain = useCallback(
    (text: string) => {
      setComposerSegments(syncSegmentsFromExternalValue(emptySegments(), text));
    },
    [setComposerSegments],
  );

  useEffect(() => {
    agentModeChipDismissedRef.current = agentModeChipDismissed;
  }, [agentModeChipDismissed]);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  useEffect(() => {
    busyActionRef.current = busyAction;
  }, [busyAction]);

  useEffect(() => {
    paneWorkspaceBusySessionIdRef.current = paneWorkspaceBusySessionId;
  }, [paneWorkspaceBusySessionId]);

  useEffect(() => {
    sessionsRef.current = sessions;
  }, [sessions]);

  useEffect(() => {
    snapshotRef.current = snapshot;
  }, [snapshot]);

  useEffect(() => {
    if (
      busyAction === "bootstrap" ||
      busyAction === "session" ||
      busyAction === "session-mutation" ||
      busyAction === "reset" ||
      snapshot?.activeSession?.readOnly
    ) {
      return;
    }
    const key = sessionUiKey(snapshot?.activeSession?.sessionId);
    if (!key) {
      return;
    }

    let timeout: number | undefined;
    const schedulePersist = () => {
      if (timeout !== undefined) {
        window.clearTimeout(timeout);
      }
      timeout = window.setTimeout(() => {
        timeout = undefined;
        const currentSegments = composerDraftStore.getSegments();
        const localFilePaths = pathsFromComposerAttachments(composerLocalFileAttachments);
        sessionUiCacheRef.current.set(key, {
          composerSegments: currentSegments,
          questionDrafts,
          localFilePaths,
          agentModeChipDismissed,
        });
        persistSessionUiDraft(key, {
          localFilePaths,
          composerSegments: currentSegments,
        });
      }, COMPOSER_DRAFT_PERSIST_DEBOUNCE_MS);
    };

    schedulePersist();
    const unsubscribeDraft = composerDraftStore.subscribe(schedulePersist);

    return () => {
      unsubscribeDraft();
      if (timeout !== undefined) {
        window.clearTimeout(timeout);
      }
    };
  }, [
    agentModeChipDismissed,
    busyAction,
    composerDraftStore,
    composerLocalFileAttachments,
    questionDrafts,
    sessionUiKey,
    snapshot?.activeSession?.readOnly,
    snapshot?.activeSession?.sessionId,
  ]);

  const applySnapshot = useCallback(
    (
      next: DesktopSnapshot,
      options?: {
        navGeneration?: number;
        fromPaneWorkspaceSwitch?: boolean;
        fromLocaleCommit?: boolean;
        committedUiLocale?: string;
      },
    ) => {
      if (paneWorkspaceBusySessionIdRef.current && !options?.fromPaneWorkspaceSwitch) {
        return;
      }

      if (
        options?.navGeneration === undefined &&
        (busyActionRef.current === "session" ||
          busyActionRef.current === "session-mutation" ||
          busyActionRef.current === "reset")
      ) {
        return;
      }

      if (
        options?.navGeneration !== undefined &&
        options.navGeneration !== sessionNavigationGenerationRef.current
      ) {
        return;
      }

      const revision = next.conversation.revision ?? 0;
      const sameSession = (next.activeSession?.sessionId ?? "") === appliedSessionIdRef.current;
      if (sameSession && revision < appliedConversationRevisionRef.current) {
        return;
      }

      if (!sameSession) {
        appliedConversationRevisionRef.current = 0;
      }

      let effectiveNext = next;
      if (isRemoteWebHostClient(api?.kind)) {
        const viewingSessionId =
          webViewingSessionIdRef.current.trim() || webViewingSessionId.trim();
        const incomingSessionId = next.activeSession?.sessionId?.trim() ?? "";
        if (viewingSessionId && incomingSessionId && viewingSessionId !== incomingSessionId) {
          const projected = resolvePaneDesktopSnapshot(next, viewingSessionId);
          if (projected) {
            effectiveNext = projected;
          }
        }
      }
      // While a locale transition is preparing on the host, keep extension and marketplace
      // projections pinned to the previous locale until the atomic commit frame lands.
      if (
        !options?.fromLocaleCommit &&
        localeSwitchInFlightRef.current > 0 &&
        snapshotRef.current
      ) {
        const previous = snapshotRef.current;
        effectiveNext = {
          ...effectiveNext,
          extensionsList: previous.extensionsList,
          marketplaceCatalogs: previous.marketplaceCatalogs,
          marketplaceCatalogAll: previous.marketplaceCatalogAll,
        };
      }
      appliedSessionIdRef.current = effectiveNext.activeSession?.sessionId ?? "";
      appliedConversationRevisionRef.current = effectiveNext.conversation.revision ?? revision;
      setSnapshot(effectiveNext);
      setSessions((current) => {
        const patched = patchActiveSessionSnapshotInList(current, effectiveNext);
        return patched ?? current;
      });
      setRuntimeError(effectiveNext.runtimeError ?? "");
      setSettings((current) => {
        const activeModelProfile = effectiveNext.config.models.find((model) =>
          modelRefsEqual(model.ref, effectiveNext.config.activeModel),
        );
        const configAgentMode = (effectiveNext.config.agentMode ?? "agent") as DesktopAgentMode;
        // While a turn is in flight, poll may still carry the old config.agentMode; do not overwrite the optimistic agentMode set by saveSettingsPatch after the user dismissed the Chip.
        const turnInFlight =
          effectiveNext.conversation.isBusy === true || busyActionRef.current === "send";
        const chipDismissed = agentModeChipDismissedRef.current;
        let agentMode: DesktopAgentMode =
          turnInFlight && current.agentMode !== configAgentMode
            ? current.agentMode
            : configAgentMode;
        // After saveSettingsPatch's optimistic update, while the poll snapshot has not caught up, do not overwrite the local chip mode.
        if (
          !chipDismissed &&
          isAgentModeChipKind(current.agentMode) &&
          current.agentMode !== configAgentMode
        ) {
          agentMode = current.agentMode;
        }
        // After the user removed the chip with Backspace, poll must not set settings.agentMode back to ask/plan (otherwise the agentMode effect would re-insert the chip).
        if (chipDismissed && isAgentModeChipKind(agentMode)) {
          agentMode = "agent";
        }

        const snapshotTranslucency = parseTranslucencyPreference(next.config.translucency);
        const translucency =
          translucencyInFlightRef.current > 0 && current.translucency !== snapshotTranslucency
            ? current.translucency
            : snapshotTranslucency;

        const snapshotUiLocale = next.config.uiLocale ?? getStoredLanguagePreference();
        let uiLocale = snapshotUiLocale;
        if (options?.committedUiLocale) {
          pendingUiLocaleRef.current = options.committedUiLocale;
          uiLocale = options.committedUiLocale;
        } else if (pendingUiLocaleRef.current) {
          if (next.config.uiLocale === pendingUiLocaleRef.current) {
            pendingUiLocaleRef.current = null;
          } else {
            uiLocale = pendingUiLocaleRef.current;
          }
        }

        const nextSettings: SettingsFormState = {
          activeModel: effectiveNext.config.activeModel,
          imageGenerationModel: effectiveNext.config.imageGenerationModel,
          videoGenerationModel: effectiveNext.config.videoGenerationModel,
          secondaryLanguageModel: effectiveNext.config.secondaryLanguageModel,
          apiBase: activeModelProfile?.apiBase ?? current.apiBase,
          uiLocale,
          apiKey: current.apiKey,
          translucency,
          systemNotifications: next.config.systemNotifications !== false,
          trayIcon: next.config.trayIcon !== false,
          onboardingCompleted: next.config.onboardingCompleted === true,
          agentMode,
          webHostEnabled: next.remoteControl.config.enabled,
          webHostHost: next.remoteControl.config.host,
          webHostPort: next.remoteControl.config.port,
          dreamEnabled: next.dreams.settings.enabled,
          dreamDebugMode: next.dreams.settings.debugMode,
          lspEnabled: next.lsp.userEnabled,
          codeCompletionEnabled: next.codeCompletion.userEnabled,
          commitAttributionEnabled: next.attribution.commitEnabled,
          prAttributionEnabled: next.attribution.prEnabled,
          webFetchEnabled: next.webToolExposure.webFetchEnabled,
        };
        return settingsFormStateEqual(current, nextSettings) ? current : nextSettings;
      });
    },
    [api?.kind, webViewingSessionId],
  );

  const acknowledgeSessionAttention = useCallback((sessionId: string) => {
    setUnseenCompletedSessionIds((current) => {
      if (!current.has(sessionId)) {
        return current;
      }
      const next = new Set(current);
      next.delete(sessionId);
      return next;
    });
  }, []);

  const applySessionList = useCallback((list: SessionListItem[]) => {
    const prev = sessionsBusySnapshotRef.current;
    const nextBusy = new Map<string, boolean>();
    const newlyCompleted: string[] = [];

    for (const session of list) {
      const wasBusy = prev.get(session.sessionId) === true;
      const nowBusy = session.isBusy === true;
      nextBusy.set(session.sessionId, nowBusy);
      if (wasBusy && !nowBusy && !session.isActive && !session.isBlocked) {
        newlyCompleted.push(session.sessionId);
      }
    }
    sessionsBusySnapshotRef.current = nextBusy;

    if (newlyCompleted.length > 0) {
      setUnseenCompletedSessionIds((current) => {
        const next = new Set(current);
        for (const sessionId of newlyCompleted) {
          next.add(sessionId);
        }
        return next;
      });
    }

    setSessions(list);
  }, []);

  const refreshSessions = useCallback(async () => {
    if (!api) {
      return;
    }
    try {
      const list = await api.listSessions();
      applySessionList(list);
    } catch {
      sessionsBusySnapshotRef.current = new Map();
      setSessions([]);
    }
  }, [api, applySessionList]);

  const listDreamsOverview = useCallback(async (): Promise<DesktopDreamOverviewItem[]> => {
    if (!api) {
      return [];
    }
    return api.listDreamsOverview();
  }, [api]);

  const resolveAutomationTriggerMenu = useCallback(
    async (request: ResolveAutomationTriggerMenuRequest) => {
      if (!api) {
        throw new Error("Desktop host is not ready.");
      }
      return api.resolveAutomationTriggerMenu(request);
    },
    [api],
  );
  const cancelAutomationTriggerMenu = useCallback(
    async (request: CancelAutomationTriggerMenuRequest) => {
      if (!api) {
        return;
      }
      return api.cancelAutomationTriggerMenu(request);
    },
    [api],
  );
  const validateAutomationTrigger = useCallback(
    async (request: ValidateAutomationTriggerRequest) => {
      if (!api) {
        throw new Error("Desktop host is not ready.");
      }
      try {
        const result = await api.validateAutomationTrigger(request);
        setRuntimeError("");
        return result;
      } catch (error) {
        const message = describeError(error);
        setRuntimeError(message);
        throw new Error(message, { cause: error });
      }
    },
    [api],
  );

  const listAutomations = useCallback(async (): Promise<DesktopAutomationListItem[]> => {
    if (!api) {
      return [];
    }
    return api.listAutomations();
  }, [api]);

  const resolveTaskForRun = useCallback(
    async (key: string): Promise<DesktopResolveTaskForRunResult> => {
      if (!api) {
        return { status: "unsupported" };
      }
      return api.resolveTaskForRun(key);
    },
    [api],
  );

  const resolveTaskByLabel = useCallback(
    async (label: string): Promise<DesktopResolveTaskForRunResult> => {
      if (!api) {
        return { status: "unsupported" };
      }
      return api.resolveTaskByLabel(label);
    },
    [api],
  );
  const getAutomation = useCallback(
    async (automationId: string): Promise<DesktopAutomationDetail | undefined> => {
      if (!api) {
        return undefined;
      }
      return api.getAutomation(automationId);
    },
    [api],
  );

  const createAutomation = useCallback(
    async (request: DesktopCreateAutomationRequest) => {
      if (!api) {
        return;
      }
      setBusyAction("automation");
      try {
        const next = await api.createAutomation(request);
        applySnapshot(next);
        setRuntimeError("");
      } catch (error) {
        setRuntimeError(describeError(error));
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot],
  );

  const updateAutomation = useCallback(
    async (automationId: string, patch: DesktopUpdateAutomationRequest) => {
      if (!api) {
        return;
      }
      setBusyAction("automation");
      try {
        const next = await api.updateAutomation(automationId, patch);
        applySnapshot(next);
        setRuntimeError("");
      } catch (error) {
        setRuntimeError(describeError(error));
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot],
  );

  const deleteAutomation = useCallback(
    async (automationId: string) => {
      if (!api) {
        return;
      }
      setBusyAction("automation");
      try {
        const next = await api.deleteAutomation(automationId);
        applySnapshot(next);
        setRuntimeError("");
      } catch (error) {
        setRuntimeError(describeError(error));
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot],
  );

  const setAutomationEnabled = useCallback(
    async (automationId: string, enabled: boolean) => {
      if (!api) {
        return;
      }
      setBusyAction("automation");
      try {
        const next = await api.setAutomationEnabled(automationId, enabled);
        applySnapshot(next);
        setRuntimeError("");
      } catch (error) {
        setRuntimeError(describeError(error));
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot],
  );

  const bootstrap = useCallback(
    async (request?: BootstrapRequest) => {
      if (!api) {
        return;
      }

      setBusyAction("bootstrap");
      try {
        const locale = request?.locale ?? i18n.resolvedLanguage ?? i18n.language;
        const next = await api.bootstrap({ ...request, locale });
        const fetchSeq = ++providerFetchSeqRef.current;
        const [catalogResult, instancesResult] = await Promise.all([
          api.providerListCatalog?.({ locale }).catch(() => null) ?? Promise.resolve(null),
          api.providerListInstances?.({ locale }).catch(() => null) ?? Promise.resolve(null),
        ]);
        if (isRemoteWebHostClient(api.kind)) {
          syncWebViewingSessionId(next.activeSession?.sessionId);
        }
        if (fetchSeq === providerFetchSeqRef.current) {
          if (catalogResult?.items) {
            setProviderCatalog(catalogResult.items);
          }
          if (instancesResult?.instances) {
            setProviderInstances(instancesResult.instances);
          }
        }
        applySnapshot(next);
        restoreSessionUi(next);
        setRuntimeError("");
        setWebHostPairingRequired(false);
        void refreshSessions();
      } catch (error) {
        setWebHostPairingRequired(errorCode(error) === "TOKEN_REQUIRED");
        setRuntimeError(describeError(error));
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, refreshSessions, restoreSessionUi, syncWebViewingSessionId],
  );

  const switchWorkspaceRoot = useCallback(
    async (workspaceRoot: string): Promise<boolean> => {
      if (!api) {
        return false;
      }

      setBusyAction("bootstrap");
      try {
        stashSessionUi(snapshotRef.current);
        const locale = i18n.resolvedLanguage ?? i18n.language;
        const next = await api.bootstrap({ workspaceRoot, workspaceBinding: "project", locale });
        applySnapshot(next);
        restoreSessionUi(next);
        setQuestionError("");
        setRuntimeError("");
        void refreshSessions();
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, refreshSessions, restoreSessionUi, stashSessionUi],
  );

  const switchToNoWorkspaceBinding = useCallback(async (): Promise<boolean> => {
    if (!api) {
      return false;
    }

    setBusyAction("bootstrap");
    try {
      stashSessionUi(snapshotRef.current);
      const locale = i18n.resolvedLanguage ?? i18n.language;
      const next = await api.bootstrap({ workspaceBinding: "none", locale });
      applySnapshot(next);
      restoreSessionUi(next);
      setQuestionError("");
      setRuntimeError("");
      void refreshSessions();
      return true;
    } catch (error) {
      setRuntimeError(describeError(error));
      return false;
    } finally {
      setBusyAction("");
    }
  }, [api, applySnapshot, refreshSessions, restoreSessionUi, stashSessionUi]);

  const switchPaneWorkspace = useCallback(
    async (sessionId: string, workspaceRoot: string): Promise<boolean> => {
      if (!api?.switchPaneWorkspace) {
        return false;
      }

      setPaneWorkspaceBusySessionId(sessionId);
      try {
        const next = await api.switchPaneWorkspace({
          sessionId,
          workspaceRoot,
          workspaceBinding: "project",
        });
        applySnapshot(next, { fromPaneWorkspaceSwitch: true });
        setQuestionError("");
        setRuntimeError("");
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      } finally {
        setPaneWorkspaceBusySessionId(null);
      }
    },
    [api, applySnapshot],
  );

  const switchPaneModel = useCallback(
    async (sessionId: string, modelRef: ModelRef): Promise<boolean> => {
      if (!api?.switchPaneModel) {
        return false;
      }

      try {
        const next = await api.switchPaneModel({ sessionId, modelRef });
        applySnapshot(next);
        setQuestionError("");
        setRuntimeError("");
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      }
    },
    [api, applySnapshot],
  );

  const setPanePendingGitBranch = useCallback(
    async (sessionId: string, branch: string): Promise<boolean> => {
      if (!api?.setPanePendingGitBranch) {
        return false;
      }

      try {
        const next = await api.setPanePendingGitBranch({ sessionId, branch });
        applySnapshot(next);
        setRuntimeError("");
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      }
    },
    [api, applySnapshot],
  );

  const setPaneWorkLocation = useCallback(
    async (sessionId: string, workLocation: WorkLocationKind): Promise<boolean> => {
      if (!api?.setPaneWorkLocation) {
        return false;
      }

      try {
        const next = await api.setPaneWorkLocation({ sessionId, workLocation });
        applySnapshot(next);
        setRuntimeError("");
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      }
    },
    [api, applySnapshot],
  );

  const switchPaneToNoWorkspaceBinding = useCallback(
    async (sessionId: string): Promise<boolean> => {
      if (!api?.switchPaneWorkspace) {
        return false;
      }

      setPaneWorkspaceBusySessionId(sessionId);
      try {
        const next = await api.switchPaneWorkspace({
          sessionId,
          workspaceBinding: "none",
        });
        applySnapshot(next, { fromPaneWorkspaceSwitch: true });
        setQuestionError("");
        setRuntimeError("");
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      } finally {
        setPaneWorkspaceBusySessionId(null);
      }
    },
    [api, applySnapshot],
  );

  const rememberWorkspaceRoot = useCallback(
    async (workspaceRoot: string): Promise<boolean> => {
      if (!api?.rememberWorkspaceRoot) {
        setRuntimeError(i18n.t("error.hostNotSupportAddWorkspace"));
        return false;
      }

      setBusyAction("bootstrap");
      try {
        const next = await api.rememberWorkspaceRoot({ workspaceRoot });
        applySnapshot(next);
        setRuntimeError("");
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot],
  );

  const pickWorkspaceDirectory = useCallback(async (): Promise<string | null> => {
    if (!api?.pickWorkspaceDirectory) {
      setRuntimeError(i18n.t("error.hostNotSupportPickWorkspace"));
      return null;
    }

    try {
      return await api.pickWorkspaceDirectory();
    } catch (error) {
      setRuntimeError(describeError(error));
      return null;
    }
  }, [api]);

  const pickLocalFile = useCallback(async (): Promise<string[] | null> => {
    if (!api?.pickLocalFile) {
      setRuntimeError(i18n.t("error.hostNotSupportPickFile"));
      return null;
    }

    try {
      return await api.pickLocalFile();
    } catch (error) {
      setRuntimeError(describeError(error));
      return null;
    }
  }, [api]);

  const classifyLocalFileComposerRoute = useCallback(
    async (absolutePath: string): Promise<LocalFileComposerRoute> => {
      if (!api) {
        return "reference";
      }
      try {
        return await api.classifyLocalFileComposerRoute(absolutePath);
      } catch (error) {
        setRuntimeError(describeError(error));
        return "reference";
      }
    },
    [api],
  );

  const getPathForDroppedFile = useCallback(
    (file: File): string | null => {
      if (!api?.getPathForDroppedFile) {
        return null;
      }
      try {
        const path = api.getPathForDroppedFile(file);
        return path.trim() ? path : null;
      } catch {
        return null;
      }
    },
    [api],
  );

  const ingestClipboardImage = useCallback(async (): Promise<string | null> => {
    if (!api?.ingestClipboardImage) {
      return null;
    }

    try {
      return await api.ingestClipboardImage();
    } catch (error) {
      setRuntimeError(describeError(error));
      return null;
    }
  }, [api]);

  const readLocalImagePreviewDataUrl = useCallback(
    async (filePath: string): Promise<string | null> => {
      if (!api?.readLocalImagePreviewDataUrl) {
        return null;
      }

      try {
        return await api.readLocalImagePreviewDataUrl(filePath);
      } catch {
        return null;
      }
    },
    [api],
  );

  const readManagedImagePreviewDataUrl = useCallback(
    async (reference: string): Promise<string | null> => {
      if (!api?.readManagedImagePreviewDataUrl) {
        return null;
      }

      try {
        return await api.readManagedImagePreviewDataUrl(reference);
      } catch {
        return null;
      }
    },
    [api],
  );

  const saveLocalImageAs = useCallback(
    async (filePath: string): Promise<boolean> => {
      if (!api?.saveLocalImageAs) {
        setRuntimeError(i18n.t("error.hostNotSupportSaveImage"));
        return false;
      }

      try {
        return await api.saveLocalImageAs(filePath);
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      }
    },
    [api],
  );

  const readLocalVideoPreviewUrl = useCallback(
    async (filePath: string): Promise<string | null> => {
      if (!api?.readLocalVideoPreviewUrl) {
        return null;
      }

      try {
        return await api.readLocalVideoPreviewUrl(filePath);
      } catch {
        return null;
      }
    },
    [api],
  );

  const readManagedVideoPreviewUrl = useCallback(
    async (reference: string): Promise<string | null> => {
      if (!api?.readManagedVideoPreviewUrl) {
        return null;
      }

      try {
        return await api.readManagedVideoPreviewUrl(reference);
      } catch {
        return null;
      }
    },
    [api],
  );

  const commitChanges = useCallback(
    async (request: CommitChangesRequest): Promise<boolean> => {
      if (!api) {
        return false;
      }

      setBusyAction("git");
      try {
        const next = await api.commitChanges(request);
        applySnapshot(next);
        setRuntimeError("");
        void refreshSessions();
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, refreshSessions],
  );

  const pairWebHost = useCallback(
    async (code: string): Promise<boolean> => {
      if (!api?.pairWebHost) {
        setRuntimeError(i18n.t("error.hostNotSupportWebPair"));
        return false;
      }

      setBusyAction("bootstrap");
      try {
        await api.pairWebHost(code);
        setWebHostPairingRequired(false);
        setRuntimeError("");
        await bootstrap();
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      } finally {
        setBusyAction("");
      }
    },
    [api, bootstrap],
  );

  useEffect(() => {
    if (api && hostReady) {
      queueMicrotask(() => void refreshSessions());
    }
  }, [api, hostReady, refreshSessions]);

  useEffect(() => {
    const revision = snapshot?.sessionListRevision;
    if (revision === undefined || sessionListRevisionRef.current === revision) {
      return;
    }
    sessionListRevisionRef.current = revision;
    queueMicrotask(() => void refreshSessions());
  }, [refreshSessions, snapshot?.sessionListRevision]);

  const pendingQuestions = snapshot?.conversation.pendingQuestions ?? null;

  if (!pendingQuestions) {
    if (questionError) {
      setQuestionError("");
    }
    if (Object.keys(questionDrafts).length > 0) {
      setQuestionDrafts({});
    }
  } else {
    if (questionError) {
      setQuestionError("");
    }
    const next: Record<string, QuestionDraft> = {};
    for (const question of pendingQuestions.request.questions) {
      next[question.id] = questionDrafts[question.id] ?? emptyQuestionDraft();
    }
    const keys = Object.keys(next);
    const changed =
      keys.length !== Object.keys(questionDrafts).length ||
      keys.some((key) => questionDrafts[key] !== next[key]);
    if (changed) {
      setQuestionDrafts(next);
    }
  }

  const subscribeWebEventStreamHealth = useCallback(
    (onStoreChange: () => void) => {
      if (!api || !isRemoteWebHostClient(api.kind) || !api.subscribeEventStreamHealth) {
        webEventStreamHealthyRef.current = false;
        return () => {};
      }
      return api.subscribeEventStreamHealth((healthy) => {
        if (webEventStreamHealthyRef.current !== healthy) {
          webEventStreamHealthyRef.current = healthy;
          onStoreChange();
        }
      });
    },
    [api],
  );
  const getWebEventStreamHealthy = useCallback(
    () =>
      Boolean(
        api &&
        isRemoteWebHostClient(api.kind) &&
        api.subscribeEventStreamHealth &&
        webEventStreamHealthyRef.current,
      ),
    [api],
  );
  const webEventStreamHealthy = useSyncExternalStore(
    subscribeWebEventStreamHealth,
    getWebEventStreamHealthy,
    () => false,
  );

  /**
   * Remote Web clients only: fallback poll loop while busy when the `/api/events` stream is
   * disconnected/unhealthy. While the event stream is healthy, live updates arrive directly as
   * deltas without redundant polling.
   * Under Electron, streaming updates all go through host-throttled pushes (subscribeDreamUpdates), with no poll loop.
   */
  useEffect(() => {
    if (
      !api ||
      !isRemoteWebHostClient(api.kind) ||
      snapshot?.conversation.isBusy !== true ||
      webEventStreamHealthy
    ) {
      return;
    }

    let cancelled = false;

    void (async () => {
      try {
        while (true) {
          if (cancelled) {
            break;
          }
          const pollRequest = webPollRequestForSnapshot(
            api.kind,
            snapshotRef.current,
            webViewingSessionIdRef.current,
          );
          const next = await api.poll(pollRequest);
          if (cancelled) {
            break;
          }
          applySnapshot(next);
          if (next.conversation.isBusy !== true) {
            const sessionItems = await api.listSessions();
            if (cancelled) {
              break;
            }
            applySessionList(sessionItems);
            const stillBusy = sessionItems.some((session) => session.isBusy === true);
            if (!stillBusy) {
              break;
            }
          }
          await new Promise((resolve) => setTimeout(resolve, WEB_BUSY_POLL_INTERVAL_MS));
        }
      } catch (error) {
        if (!cancelled) {
          setRuntimeError(describeError(error));
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [api, applySessionList, applySnapshot, snapshot?.conversation.isBusy, webEventStreamHealthy]);

  useEffect(() => {
    if (!api?.subscribeDreamUpdates) {
      return;
    }

    // A delta that cannot be applied (stale base revision after renderer-side skips, fresh
    // bootstrap still in flight, …) must trigger exactly one full-snapshot resync.
    let resyncInFlight = false;
    const resyncFromFullSnapshot = () => {
      if (resyncInFlight) {
        return;
      }
      resyncInFlight = true;
      void api
        .poll()
        .then((full) => {
          applySnapshot(full);
        })
        .catch(() => {
          // The next delta failure retries the resync.
        })
        .finally(() => {
          resyncInFlight = false;
        });
    };

    return api.subscribeDreamUpdates(
      (update) => {
        let next: DesktopSnapshot | undefined;
        if (update.kind === "conversation-delta") {
          next = applyConversationDelta(snapshotRef.current ?? undefined, update);
          if (!next) {
            resyncFromFullSnapshot();
            return;
          }
        } else {
          next = update.snapshot;
        }
        const previous = snapshotRef.current;
        const prevSessionId = previous?.activeSession?.sessionId;
        const nextSessionId = next.activeSession?.sessionId;
        const blockForegroundSwap =
          api.kind === "electron" &&
          Boolean(prevSessionId) &&
          Boolean(nextSessionId) &&
          prevSessionId !== nextSessionId &&
          busyActionRef.current !== "session" &&
          busyActionRef.current !== "session-mutation";
        if (blockForegroundSwap && previous) {
          applySnapshot({
            ...next,
            activeSession: previous.activeSession!,
            conversation: previous.conversation,
          });
        } else {
          applySnapshot(next);
        }
        const needRefreshSessions = previous ? shouldRefreshDreamSessions(previous, next) : false;
        if (needRefreshSessions) {
          void refreshSessions();
        }
      },
      (error) => {
        setWebHostPairingRequired(true);
        setRuntimeError(describeError(error));
      },
    );
  }, [api, applySnapshot, refreshSessions]);

  useEffect(() => {
    if (!api?.subscribeAutomationsUpdates) {
      return;
    }

    return api.subscribeAutomationsUpdates((next) => {
      applySnapshot(next);
      void refreshSessions();
    });
  }, [api, applySnapshot, refreshSessions]);

  useEffect(() => {
    const workspaceRoot = snapshot?.workspaceRoot;
    if (!api || workspaceRoot === undefined) {
      return;
    }
    let cancelled = false;
    // Armed only at workspace activation or a trust allow, so this consumes an empty list
    // on watcher-driven updates and never re-triggers on tasks.json edits.
    const consumeFolderOpenTriggers = async () => {
      if (!api.consumeFolderOpenTaskTriggers) {
        return;
      }
      let keys: string[] = [];
      try {
        keys = await api.consumeFolderOpenTaskTriggers();
      } catch {
        return;
      }
      if (cancelled) {
        return;
      }
      for (const key of keys) {
        void runTaskByKey(key, { trigger: "folderOpen" });
      }
    };
    api
      .listTaskMenuItems()
      .then((items) => {
        if (!cancelled) {
          setTaskMenuItems(items);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setTaskMenuItems([]);
        }
      });
    void consumeFolderOpenTriggers();
    if (!api.subscribeTasksUpdates) {
      return () => {
        cancelled = true;
      };
    }
    const unsubscribe = api.subscribeTasksUpdates((items) => {
      setTaskMenuItems(items);
      void consumeFolderOpenTriggers();
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [api, snapshot?.workspaceRoot]);

  useEffect(() => {
    if (!api || !snapshot || snapshot.conversation.isBusy || !snapshot.dreams.settings.enabled) {
      return;
    }
    if (api.subscribeDreamUpdates) {
      return;
    }

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const pollDreams = async () => {
      try {
        const pollRequest = webPollRequestForSnapshot(
          api.kind,
          snapshotRef.current,
          webViewingSessionIdRef.current,
        );
        const next = await api.poll(pollRequest);
        if (cancelled) {
          return;
        }
        const needRefreshSessions = shouldRefreshDreamSessions(snapshot, next);
        applySnapshot(next);
        if (needRefreshSessions) {
          void refreshSessions();
        }
      } catch (error) {
        if (!cancelled) {
          setRuntimeError(describeError(error));
        }
      } finally {
        if (!cancelled) {
          timer = setTimeout(pollDreams, DREAM_IDLE_POLL_INTERVAL_MS);
        }
      }
    };

    timer = setTimeout(pollDreams, DREAM_IDLE_POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      if (timer) {
        clearTimeout(timer);
      }
    };
  }, [api, applySnapshot, refreshSessions, snapshot]);

  const workspaceBinding = snapshot?.workspaceBinding;
  const gitIsRepository = snapshot?.git.isRepository;
  const gitWorkspaceRoot = snapshot?.workspaceRoot;
  useEffect(() => {
    if (!api?.refreshGitSnapshot || gitWorkspaceRoot === undefined) {
      return;
    }
    if (workspaceBinding !== "project" || !gitIsRepository) {
      return;
    }

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight = false;

    const tick = async () => {
      if (cancelled) {
        return;
      }
      if (inFlight) {
        timer = setTimeout(tick, GIT_STATE_POLL_INTERVAL_MS);
        return;
      }
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        timer = setTimeout(tick, GIT_STATE_POLL_INTERVAL_MS);
        return;
      }

      inFlight = true;
      try {
        const next = await api.refreshGitSnapshot();
        if (!cancelled && next) {
          applySnapshot(next);
        }
      } catch {
        // Background polling failures do not interrupt the main flow; Git APIs triggered by user actions still surface errors.
      } finally {
        inFlight = false;
        if (!cancelled) {
          timer = setTimeout(tick, GIT_STATE_POLL_INTERVAL_MS);
        }
      }
    };

    timer = setTimeout(tick, GIT_STATE_POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      if (timer) {
        clearTimeout(timer);
      }
    };
  }, [api, applySnapshot, workspaceBinding, gitIsRepository, gitWorkspaceRoot]);

  const updateQuestionDraft = useCallback(
    (questionId: string, updater: (draft: QuestionDraft) => QuestionDraft) => {
      setQuestionError("");
      setQuestionDrafts((current) => ({
        ...current,
        [questionId]: updater(current[questionId] ?? emptyQuestionDraft()),
      }));
    },
    [],
  );

  const setActiveModel = useCallback(
    (modelRef: ModelRef) => {
      if (!snapshot) {
        return;
      }

      const model = snapshot.config.models.find((item) => modelRefsEqual(item.ref, modelRef));
      const current = settingsRef.current;
      const next: typeof settings = {
        ...current,
        activeModel: modelRef,
        apiBase: model?.apiBase ?? current.apiBase,
      };
      settingsRef.current = next;
      setSettings(next);

      if (!api) {
        return;
      }

      void (async () => {
        try {
          const res = await api.updateConfig(
            updateConfigFromSettingsForm(next, {
              enabled: next.webHostEnabled,
              host: next.webHostHost,
              port: next.webHostPort,
            }),
          );
          applySnapshot(res);
          setRuntimeError("");
          setSettings((c) => ({ ...c, apiKey: "" }));
        } catch (error) {
          setRuntimeError(describeError(error));
        }
      })();
    },
    [api, applySnapshot, snapshot],
  );

  const refreshProviders = useCallback(
    async (localeOverride?: string) => {
      if (!api) {
        return;
      }
      const fetchSeq = ++providerFetchSeqRef.current;
      const locale = localeOverride ?? i18n.resolvedLanguage ?? i18n.language;
      const [catalogResult, instancesResult] = await Promise.all([
        api.providerListCatalog?.({ locale }).catch(() => null),
        api.providerListInstances?.({ locale }).catch(() => null),
      ]);
      if (fetchSeq !== providerFetchSeqRef.current) {
        return;
      }
      if (catalogResult?.items) {
        setProviderCatalog(catalogResult.items);
      }
      if (instancesResult?.instances) {
        setProviderInstances(instancesResult.instances);
      }
    },
    [api],
  );

  const extensionSignature = useMemo(
    () =>
      (snapshot?.extensionsList ?? [])
        .map((ext) => `${ext.id}:${ext.enabled ? 1 : 0}:${ext.version}`)
        .join("|"),
    [snapshot?.extensionsList],
  );
  const providerConfigSignature = useMemo(() => {
    const providers = (snapshot?.config.providers ?? [])
      .map(
        (entry) =>
          `${entry.id}:${entry.label ?? ""}:${entry.enabled === false ? 0 : 1}:${JSON.stringify(entry.config ?? {})}`,
      )
      .join("|");
    const models = (snapshot?.config.models ?? [])
      .map(
        (model) =>
          `${model.providerId}/${model.name}:${model.effort ?? ""}:${model.reasoningMode ?? ""}:${model.thinkingEnabled ?? ""}:${model.serviceTier ?? ""}`,
      )
      .join("|");
    return `${providers}#${models}`;
  }, [snapshot?.config.models, snapshot?.config.providers]);
  const providerRefreshKey = `${snapshot ? "1" : "0"}:${extensionSignature}:${providerConfigSignature}`;

  useEffect(() => {
    if (!api) {
      return;
    }
    let cancelled = false;
    const syncKey = providerRefreshKey;
    const loadProviders = async (localeOverride?: string) => {
      if (!syncKey) {
        return;
      }
      const fetchSeq = ++providerFetchSeqRef.current;
      const locale = localeOverride ?? i18n.resolvedLanguage ?? i18n.language;
      const [catalogResult, instancesResult] = await Promise.all([
        api.providerListCatalog?.({ locale }).catch(() => null),
        api.providerListInstances?.({ locale }).catch(() => null),
      ]);
      if (cancelled || fetchSeq !== providerFetchSeqRef.current) {
        return;
      }
      if (catalogResult?.items) {
        setProviderCatalog(catalogResult.items);
      }
      if (instancesResult?.instances) {
        setProviderInstances(instancesResult.instances);
      }
    };
    void loadProviders();
    return () => {
      cancelled = true;
    };
  }, [api, providerRefreshKey]);

  useEffect(() => {
    if (!api) {
      return;
    }
    return registerLocaleSwitchParticipant({
      async prepare(locale, preference) {
        localeSwitchInFlightRef.current += 1;
        let released = false;
        const release = () => {
          if (released) return;
          released = true;
          localeSwitchInFlightRef.current = Math.max(0, localeSwitchInFlightRef.current - 1);
        };
        try {
          const [nextSnapshot, catalogResult, instancesResult] = await Promise.all([
            api.syncLocale?.({ locale }).catch(() => null) ?? Promise.resolve(null),
            api.providerListCatalog?.({ locale }).catch(() => null) ?? Promise.resolve(null),
            api.providerListInstances?.({ locale }).catch(() => null) ?? Promise.resolve(null),
          ]);
          return {
            commit() {
              release();
              if (nextSnapshot) {
                applySnapshot(nextSnapshot, {
                  fromLocaleCommit: true,
                  committedUiLocale: preference,
                });
              } else {
                pendingUiLocaleRef.current = preference;
                setSettings((current) => {
                  const updated = { ...current, uiLocale: preference };
                  settingsRef.current = updated;
                  return updated;
                });
              }
              // Invalidate any in-flight provider fetch started before this locale commit.
              providerFetchSeqRef.current += 1;
              if (catalogResult?.items) {
                setProviderCatalog(catalogResult.items);
              }
              if (instancesResult?.instances) {
                setProviderInstances(instancesResult.instances);
              }
            },
            cancel() {
              release();
            },
          };
        } catch (error) {
          release();
          throw error;
        }
      },
    });
  }, [api, applySnapshot]);

  const providerConnect = useCallback(
    async (request: ProviderConnectRequest) => {
      if (!api?.providerConnect) {
        throw new Error(i18n.t("error.hostNotReady"));
      }
      setBusyAction("models");
      try {
        const res = await api.providerConnect(request);
        await refreshProviders();
        const nextSnap = await api.poll().catch(() => null);
        if (nextSnap) {
          applySnapshot(nextSnap);
        }
        setRuntimeError("");
        return res;
      } catch (error) {
        const message = describeError(error);
        setRuntimeError(message);
        throw new Error(message, { cause: error });
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, refreshProviders],
  );

  const providerDisconnect = useCallback(
    async (request: ProviderDisconnectRequest) => {
      if (!api?.providerDisconnect) {
        throw new Error(i18n.t("error.hostNotReady"));
      }
      setBusyAction("models");
      try {
        const res = await api.providerDisconnect(request);
        await refreshProviders();
        const nextSnap = await api.poll().catch(() => null);
        if (nextSnap) {
          applySnapshot(nextSnap);
        }
        setRuntimeError("");
        return res;
      } catch (error) {
        const message = describeError(error);
        setRuntimeError(message);
        throw new Error(message, { cause: error });
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, refreshProviders],
  );

  const providerModelsRefresh = useCallback(
    async (request: ProviderModelsRefreshRequest) => {
      if (!api?.providerModelsRefresh) {
        throw new Error(i18n.t("error.hostNotReady"));
      }
      setBusyAction("modelsPreview");
      try {
        const res = await api.providerModelsRefresh(request);
        await refreshProviders();
        setRuntimeError("");
        return res;
      } catch (error) {
        const message = describeError(error);
        setRuntimeError(message);
        throw new Error(message, { cause: error });
      } finally {
        setBusyAction("");
      }
    },
    [api, refreshProviders],
  );

  const providerModelsAdd = useCallback(
    async (request: ProviderModelsAddRequest) => {
      if (!api?.providerModelsAdd) {
        throw new Error(i18n.t("error.hostNotReady"));
      }
      setBusyAction("models");
      try {
        const res = await api.providerModelsAdd(request);
        await refreshProviders();
        const nextSnap = await api.poll().catch(() => null);
        if (nextSnap) {
          applySnapshot(nextSnap);
        }
        setRuntimeError("");
        return res;
      } catch (error) {
        const message = describeError(error);
        setRuntimeError(message);
        throw new Error(message, { cause: error });
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, refreshProviders],
  );

  const providerAuthBegin = useCallback(
    async (request: ProviderAuthBeginRequest) => {
      if (!api?.providerAuthBegin) {
        throw new Error(i18n.t("error.hostNotReady"));
      }
      return api.providerAuthBegin(request);
    },
    [api],
  );

  const providerAuthPoll = useCallback(
    async (request: ProviderAuthPollRequest) => {
      if (!api?.providerAuthPoll) {
        throw new Error(i18n.t("error.hostNotReady"));
      }
      return api.providerAuthPoll(request);
    },
    [api],
  );

  const providerAuthCancel = useCallback(
    async (request: ProviderAuthCancelRequest) => {
      if (!api?.providerAuthCancel) {
        return { ok: true as const };
      }
      return api.providerAuthCancel(request);
    },
    [api],
  );

  const openExternalUrl = useCallback(
    async (url: string) => {
      if (api?.openExternalUrl) {
        await api.openExternalUrl({ url });
        return;
      }
      if (typeof window !== "undefined") {
        window.open(url, "_blank", "noopener,noreferrer");
      }
    },
    [api],
  );

  const fetchLinkPreview = useCallback(
    (request: import("@spiritagent/api/types").LinkPreviewRequest) => {
      if (!api) {
        return Promise.reject(new Error("Host API is unavailable."));
      }
      return api.fetchLinkPreview(request);
    },
    [api],
  );

  const createSkill = useCallback(
    async (request: CreateSkillRequest) => {
      if (!api) {
        return;
      }

      setBusyAction("skills");
      try {
        const next = await api.createSkill(request);
        applySnapshot(next);
        setRuntimeError("");
      } catch (error) {
        const message = describeError(error);
        setRuntimeError(message);
        throw new Error(message, { cause: error });
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot],
  );

  const deleteSkill = useCallback(
    async (request: DeleteSkillRequest) => {
      if (!api) {
        return;
      }

      setBusyAction("skills");
      try {
        const next = await api.deleteSkill(request);
        applySnapshot(next);
        setRuntimeError("");
      } catch (error) {
        const message = describeError(error);
        setRuntimeError(message);
        throw new Error(message, { cause: error });
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot],
  );

  const createRule = useCallback(
    async (request: CreateRuleRequest) => {
      if (!api) {
        return;
      }

      setBusyAction("rules");
      try {
        const next = await api.createRule(request);
        applySnapshot(next);
        setRuntimeError("");
      } catch (error) {
        const message = describeError(error);
        setRuntimeError(message);
        throw new Error(message, { cause: error });
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot],
  );

  const deleteRule = useCallback(
    async (request: DeleteRuleRequest) => {
      if (!api) {
        return;
      }

      setBusyAction("rules");
      try {
        const next = await api.deleteRule(request);
        applySnapshot(next);
        setRuntimeError("");
      } catch (error) {
        const message = describeError(error);
        setRuntimeError(message);
        throw new Error(message, { cause: error });
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot],
  );

  const addMcpServer = useCallback(
    async (request: AddMcpServerRequest) => {
      if (!api) {
        return;
      }

      setBusyAction("mcps");
      try {
        const next = await api.addMcpServer(request);
        applySnapshot(next);
        setRuntimeError("");
      } catch (error) {
        const message = describeError(error);
        setRuntimeError(message);
        throw new Error(message, { cause: error });
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot],
  );

  const deleteMcpServer = useCallback(
    async (request: DeleteMcpServerRequest) => {
      if (!api) {
        return;
      }

      setBusyAction("mcps");
      try {
        const next = await api.deleteMcpServer(request);
        applySnapshot(next);
        setRuntimeError("");
      } catch (error) {
        const message = describeError(error);
        setRuntimeError(message);
        throw new Error(message, { cause: error });
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot],
  );

  const saveHookEntry = useCallback(
    async (request: SaveHookEntryRequest) => {
      if (!api) {
        return;
      }

      setBusyAction("hooks");
      try {
        const next = await api.saveHookEntry(request);
        applySnapshot(next);
        setRuntimeError("");
      } catch (error) {
        const message = describeError(error);
        setRuntimeError(message);
        throw new Error(message, { cause: error });
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot],
  );

  const deleteHookEntry = useCallback(
    async (request: DeleteHookEntryRequest) => {
      if (!api) {
        return;
      }

      setBusyAction("hooks");
      try {
        const next = await api.deleteHookEntry(request);
        applySnapshot(next);
        setRuntimeError("");
      } catch (error) {
        const message = describeError(error);
        setRuntimeError(message);
        throw new Error(message, { cause: error });
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot],
  );

  const inspectMcpServer = useCallback(
    async (name: string): Promise<DesktopMcpServerInspection> => {
      if (!api) {
        throw new Error(i18n.t("error.hostNotReady"));
      }
      return api.inspectMcpServer(name);
    },
    [api],
  );

  const mcpAppReadResource = useCallback(
    async (
      request: import("@spiritagent/api/types").McpAppReadResourceRequest,
    ): Promise<import("@spiritagent/api/types").McpAppReadResourceResponse> => {
      if (!api) {
        throw new Error(i18n.t("error.hostNotReady"));
      }
      return api.mcpAppReadResource(request);
    },
    [api],
  );

  const mcpAppCallTool = useCallback(
    async (
      request: import("@spiritagent/api/types").McpAppCallToolRequest,
    ): Promise<import("@spiritagent/api/types").McpAppCallToolResponse> => {
      if (!api) {
        throw new Error(i18n.t("error.hostNotReady"));
      }
      return api.mcpAppCallTool(request);
    },
    [api],
  );

  const mcpAppUpdateModelContext = useCallback(
    async (
      request: import("@spiritagent/api/types").McpAppUpdateModelContextRequest,
    ): Promise<{ ok: true }> => {
      if (!api) {
        throw new Error(i18n.t("error.hostNotReady"));
      }
      return api.mcpAppUpdateModelContext(request);
    },
    [api],
  );

  const importExtension = useCallback(
    async (request: ImportExtensionRequest) => {
      if (!api) {
        return;
      }

      setBusyAction("extensionsImport");
      try {
        const next = await api.importExtension(request);
        applySnapshot(next);
        setRuntimeError("");
      } catch (error) {
        const message = describeError(error);
        setRuntimeError(message);
        throw new Error(message, { cause: error });
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot],
  );

  const installBuiltInExtension = useCallback(
    async (request: InstallBuiltInExtensionRequest) => {
      if (!api) {
        return;
      }

      setBusyAction("extensions");
      try {
        const next = await api.installBuiltInExtension(request);
        applySnapshot(next);
        setRuntimeError("");
      } catch (error) {
        const message = describeError(error);
        setRuntimeError(message);
        throw new Error(message, { cause: error });
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot],
  );

  const addMarketplaceSource = useCallback(
    async (request: AddMarketplaceSourceRequest): Promise<{ sourceId: string }> => {
      if (!api) {
        throw new Error("runtime not ready");
      }

      setBusyAction("extensions");
      try {
        const result = await api.addMarketplaceSource(request);
        applySnapshot(result.snapshot);
        setRuntimeError("");
        return { sourceId: result.sourceId ?? "" };
      } catch (error) {
        const message = describeError(error);
        setRuntimeError(message);
        throw new Error(message, { cause: error });
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot],
  );

  const removeMarketplaceSource = useCallback(
    async (request: RemoveMarketplaceSourceRequest) => {
      if (!api) {
        throw new Error("runtime not ready");
      }

      setBusyAction("extensions");
      try {
        const next = await api.removeMarketplaceSource(request);
        applySnapshot(next);
        setRuntimeError("");
      } catch (error) {
        const message = describeError(error);
        setRuntimeError(message);
        throw new Error(message, { cause: error });
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot],
  );

  const installMarketplaceExtension = useCallback(
    async (
      request: InstallMarketplaceExtensionRequest,
    ): Promise<DesktopMarketplaceInstallResult> => {
      if (!api) {
        throw new Error("runtime not ready");
      }

      setBusyAction("extensions");
      try {
        const result = await api.installMarketplaceExtension(request);
        applySnapshot(result.snapshot);
        setRuntimeError("");
        return { status: "installed" };
      } catch (error) {
        const message = describeError(error);
        setRuntimeError(message);
        throw new Error(message, { cause: error });
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot],
  );

  const updateExtension = useCallback(
    async (request: UpdateExtensionRequest): Promise<DesktopMarketplaceUpdateResult> => {
      if (!api) {
        throw new Error("runtime not ready");
      }

      setBusyAction("extensions");
      try {
        const result = await api.updateExtension(request);
        if (result.status === "updated") {
          applySnapshot(result.snapshot);
          setRuntimeError("");
          return { status: "updated" };
        }
        return { status: "up-to-date" };
      } catch (error) {
        const message = describeError(error);
        setRuntimeError(message);
        throw new Error(message, { cause: error });
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot],
  );

  const deleteExtension = useCallback(
    async (request: DeleteExtensionRequest) => {
      if (!api) {
        return;
      }

      setBusyAction("extensions");
      try {
        const next = await api.deleteExtension(request);
        applySnapshot(next);
        setRuntimeError("");
      } catch (error) {
        const message = describeError(error);
        setRuntimeError(message);
        throw new Error(message, { cause: error });
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot],
  );

  const setExtensionEnabled = useCallback(
    async (request: SetExtensionEnabledRequest) => {
      if (!api) {
        return;
      }

      setBusyAction("extensions");
      try {
        const next = await api.setExtensionEnabled(request);
        applySnapshot(next);
        setRuntimeError("");
      } catch (error) {
        const message = describeError(error);
        setRuntimeError(message);
        throw new Error(message, { cause: error });
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot],
  );

  const invokeExtensionAction = useCallback(
    async (request: InvokeExtensionActionRequest) => {
      if (!api) {
        return;
      }

      setBusyAction("extensions");
      try {
        const result = await api.invokeExtensionAction(request);
        setRuntimeError("");
        return result;
      } catch (error) {
        const message = describeError(error);
        setRuntimeError(message);
        throw new Error(message, { cause: error });
      } finally {
        setBusyAction("");
      }
    },
    [api],
  );

  const updateExtensionSettings = useCallback(
    async (request: UpdateExtensionSettingsRequest) => {
      if (!api) {
        return;
      }

      setBusyAction("extensions");
      try {
        const next = await api.updateExtensionSettings(request);
        applySnapshot(next);
        setRuntimeError("");
      } catch (error) {
        const message = describeError(error);
        setRuntimeError(message);
        throw new Error(message, { cause: error });
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot],
  );

  const saveSettingsPatch = useCallback(
    async (patch: Partial<SettingsFormState>) => {
      const translucencyPatch = patch.translucency !== undefined;
      let translucencySeq = 0;
      if (translucencyPatch) {
        translucencySaveSeqRef.current += 1;
        translucencySeq = translucencySaveSeqRef.current;
        translucencyInFlightRef.current += 1;
      }

      const prev = settingsRef.current;
      const nextActiveModel = patch.activeModel ?? prev.activeModel;
      const resolvedApiBase =
        patch.apiBase ??
        (patch.activeModel !== undefined
          ? (snapshotRef.current?.config.models.find((model) =>
              modelRefsEqual(model.ref, nextActiveModel),
            )?.apiBase ?? prev.apiBase)
          : prev.apiBase);
      const s = {
        ...prev,
        ...patch,
        activeModel: nextActiveModel,
        apiBase: resolvedApiBase,
      };
      settingsRef.current = s;
      setSettings(s);

      if (!api) {
        pendingSettingsPatchRef.current = { ...pendingSettingsPatchRef.current, ...patch };
        if (translucencyPatch) {
          translucencyInFlightRef.current -= 1;
        }
        return;
      }

      try {
        const next = await api.updateConfig(
          updateConfigFromSettingsForm(s, {
            enabled: s.webHostEnabled,
            host: s.webHostHost,
            port: s.webHostPort,
          }),
        );
        const staleTranslucencySave =
          translucencyPatch && translucencySeq < translucencySaveSeqRef.current;
        if (!staleTranslucencySave) {
          applySnapshot(next);
        }
        setRuntimeError("");
        setSettings((current) => ({
          ...current,
          apiKey: "",
        }));
      } catch (error) {
        setRuntimeError(describeError(error));
      } finally {
        if (translucencyPatch) {
          translucencyInFlightRef.current -= 1;
        }
      }
    },
    [api, applySnapshot],
  );

  useEffect(() => {
    if (!api || snapshot) {
      return;
    }

    void (async () => {
      await bootstrap();
      const pending = pendingSettingsPatchRef.current;
      if (Object.keys(pending).length === 0) {
        return;
      }
      pendingSettingsPatchRef.current = {};
      await saveSettingsPatch(pending);
    })();
  }, [api, bootstrap, saveSettingsPatch, snapshot]);

  const pickerModels = useMemo(
    () => buildNeutralPickerModels(providerInstances),
    [providerInstances],
  );
  const pickerProviders = useMemo(
    () => toProviderEntryMetas(providerInstances, providerCatalog),
    [providerCatalog, providerInstances],
  );
  const pickerProviderCatalog = useMemo(
    () => toProviderPickerCatalogRows(providerCatalog),
    [providerCatalog],
  );

  const updateModelKnob = useCallback(
    async (
      modelRef: ModelRef,
      patch: {
        effort?: ModelEffortSelection;
        mode?: string;
        thinkingEnabled?: boolean;
        serviceTier?: ModelServiceTier | null;
      },
    ): Promise<boolean> => {
      if (!api || !snapshot) {
        return false;
      }

      const inspectedInstance = providerInstances.find((inst) => inst.id === modelRef.providerId);
      const inspectedModel = inspectedInstance?.models.find((m) => m.name === modelRef.name);
      if (!inspectedInstance || !inspectedModel || !api.providerModelsUpdate) {
        return false;
      }

      try {
        const nextSelection = { ...inspectedModel.selection };
        if ("effort" in patch) {
          if (patch.effort === undefined || patch.effort === "default") {
            delete nextSelection.effort;
          } else {
            nextSelection.effort = patch.effort;
          }
        }
        if ("mode" in patch) {
          if (patch.mode === undefined) {
            delete nextSelection.mode;
          } else {
            nextSelection.mode = patch.mode;
          }
        }
        if ("thinkingEnabled" in patch) {
          if (patch.thinkingEnabled === undefined) {
            delete nextSelection.thinkingEnabled;
          } else {
            nextSelection.thinkingEnabled = patch.thinkingEnabled;
          }
        }
        if ("serviceTier" in patch) {
          if (patch.serviceTier === null || patch.serviceTier === undefined) {
            delete nextSelection.serviceTier;
          } else {
            nextSelection.serviceTier = patch.serviceTier;
          }
        }
        await api.providerModelsUpdate({
          instanceId: inspectedInstance.id,
          model: nextSelection,
        });
        await refreshProviders();
        const nextSnap = await api.poll().catch(() => null);
        if (nextSnap) {
          applySnapshot(nextSnap);
        }
        setRuntimeError("");
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      }
    },
    [api, applySnapshot, providerInstances, refreshProviders, snapshot],
  );

  const setModelEffort = useCallback(
    async (modelRef: ModelRef, effort: ModelEffortSelection): Promise<boolean> => {
      return updateModelKnob(modelRef, { effort });
    },
    [updateModelKnob],
  );

  const setModelMode = useCallback(
    async (modelRef: ModelRef, mode: string | undefined): Promise<boolean> => {
      return updateModelKnob(modelRef, { mode });
    },
    [updateModelKnob],
  );

  const setModelThinkingEnabled = useCallback(
    async (modelRef: ModelRef, enabled: boolean | undefined): Promise<boolean> => {
      return updateModelKnob(modelRef, { thinkingEnabled: enabled });
    },
    [updateModelKnob],
  );

  const setModelServiceTier = useCallback(
    async (modelRef: ModelRef, serviceTier: ModelServiceTier | undefined): Promise<boolean> => {
      return updateModelKnob(modelRef, { serviceTier: serviceTier ?? null });
    },
    [updateModelKnob],
  );

  const revokeRemoteControlDevice = useCallback(
    async (deviceId: string) => {
      if (!api?.revokeRemoteControlDevice) {
        return;
      }
      setBusyAction("remoteControl");
      try {
        await api.revokeRemoteControlDevice(deviceId);
        setRuntimeError("");
      } catch (error) {
        setRuntimeError(describeError(error));
      } finally {
        setBusyAction("");
      }
    },
    [api],
  );

  const pairRemoteControl = useCallback(
    async (request: { name?: string; origin: string; output?: "svg" | "terminal" }) => {
      if (!api?.pairRemoteControl) throw new Error("Remote Control pairing is unavailable.");
      setBusyAction("remoteControl");
      try {
        return await api.pairRemoteControl(request);
      } catch (error) {
        setRuntimeError(describeError(error));
        throw error;
      } finally {
        setBusyAction("");
      }
    },
    [api],
  );

  const approveRemoteControlPairing = useCallback(
    async (pairingId: string) => {
      if (!api?.approveRemoteControlPairing) throw new Error("Remote Control is unavailable.");
      try {
        return await api.approveRemoteControlPairing(pairingId);
      } catch (error) {
        setRuntimeError(describeError(error));
        throw error;
      }
    },
    [api],
  );

  const rejectRemoteControlPairing = useCallback(
    async (pairingId: string) => {
      if (!api?.rejectRemoteControlPairing) throw new Error("Remote Control is unavailable.");
      try {
        return await api.rejectRemoteControlPairing(pairingId);
      } catch (error) {
        setRuntimeError(describeError(error));
        throw error;
      }
    },
    [api],
  );

  const cancelRemoteControlPairing = useCallback(
    async (pairingId: string) => {
      if (!api?.cancelRemoteControlPairing) return;
      try {
        await api.cancelRemoteControlPairing(pairingId);
      } catch (error) {
        setRuntimeError(describeError(error));
      }
    },
    [api],
  );

  const sendMessage = useCallback(
    async (request: SubmitUserTurnRequest = { text: composerDraftStore.getPlainText() }) => {
      if (!api) {
        return false;
      }

      const localFilePaths = request.localFilePaths ?? [];
      const referencedWorkspaceFilePaths = request.referencedWorkspaceFilePaths ?? [];
      const skillChipAliases = request.skillChipAliases ?? [];
      const hasLocalFiles = localFilePaths.length > 0;
      const hasReferencedPaths = referencedWorkspaceFilePaths.length > 0;
      const text = request.text.trim();
      if (!text && !hasLocalFiles && !hasReferencedPaths) {
        return false;
      }

      // If a session reset (Cmd+N / New Thread) or session open is still completing on the host,
      // wait for it to settle before reading snapshot/targetSessionId so messages typed in the
      // new-thread screen never leak into the previous historical session.
      let waitedForReset = false;
      while (pendingSessionNavigationRef.current) {
        const pending = pendingSessionNavigationRef.current;
        if (pending.kind === "reset") {
          waitedForReset = true;
        }
        await pending.promise;
      }

      if (isExportSessionSlashInput(text)) {
        if (hasLocalFiles) {
          setRuntimeError(i18n.t("error.attachmentsNotSupportedWithSlash"));
          return false;
        }
        if (!api.exportSession) {
          setRuntimeError(i18n.t("error.hostNotSupportExportSession"));
          return false;
        }

        setBusyAction("send");
        try {
          const next = await api.exportSession();
          applySnapshot(next);
          resetComposerAfterSend(settingsRef.current.agentMode);
          setRuntimeError("");
          void refreshSessions();
          return true;
        } catch (error) {
          setRuntimeError(describeError(error));
          return false;
        } finally {
          setBusyAction("");
        }
      }
      if (isCompactSlashComposerRequest(text, skillChipAliases)) {
        if (hasLocalFiles) {
          setRuntimeError(i18n.t("error.attachmentsNotSupportedWithSlash"));
          return false;
        }

        setBusyAction("send");
        try {
          const next = await api.compactHistory();
          applySnapshot(next);
          resetComposerAfterSend(settingsRef.current.agentMode);
          setRuntimeError("");
          void refreshSessions();
          return true;
        } catch (error) {
          setRuntimeError(describeError(error));
          return false;
        } finally {
          setBusyAction("");
        }
      }
      const targetSessionId = waitedForReset
        ? isRemoteWebHostClient(api.kind)
          ? webViewingSessionIdRef.current.trim() || webViewingSessionId.trim()
          : undefined
        : (request.sessionId?.trim() ??
          (isRemoteWebHostClient(api.kind)
            ? webViewingSessionIdRef.current.trim() || webViewingSessionId.trim()
            : undefined));
      if (isRemoteWebHostClient(api.kind) && !targetSessionId) {
        return false;
      }
      const latestSnapshot = snapshotRef.current ?? snapshot;
      const effectiveSnapshot =
        targetSessionId && latestSnapshot
          ? resolvePaneDesktopSnapshot(latestSnapshot, targetSessionId)
          : latestSnapshot;

      if (effectiveSnapshot?.activeSession?.readOnly) {
        setRuntimeError(i18n.t("error.readonlySessionSend"));
        return false;
      }

      const canEnqueueWhileBusy =
        effectiveSnapshot?.conversation.isBusy === true &&
        !effectiveSnapshot.conversation.pendingToolApproval &&
        !effectiveSnapshot.conversation.pendingQuestions;
      if (effectiveSnapshot?.conversation.isBusy && !canEnqueueWhileBusy) {
        setRuntimeError(i18n.t("error.pendingApprovalSend"));
        return false;
      }

      const paneSendKey = targetSessionId ? targetSessionId : null;
      if (paneSendKey) {
        setPaneSendBusySessionId(paneSendKey);
      } else {
        setBusyAction("send");
      }
      try {
        if (hasLocalFiles && skillChipAliases.length > 0) {
          setRuntimeError(i18n.t("error.attachmentsNotSupportedWithSlash"));
          return false;
        }
        const next = await api.submitUserTurn({
          text: request.text,
          ...(hasLocalFiles ? { localFilePaths } : {}),
          ...(hasReferencedPaths ? { referencedWorkspaceFilePaths } : {}),
          ...(skillChipAliases.length > 0 ? { skillChipAliases } : {}),
          ...(request.chipNavigateMeta?.length
            ? { chipNavigateMeta: request.chipNavigateMeta }
            : {}),
          ...(targetSessionId ? { sessionId: targetSessionId } : {}),
        });
        if (isRemoteWebHostClient(api.kind)) {
          syncWebViewingSessionId(next.activeSession?.sessionId ?? targetSessionId);
        }
        applySnapshot(next);
        if (!targetSessionId) {
          resetComposerAfterSend(settingsRef.current.agentMode, {
            loopEnabled: next.conversation.loopEnabled === true,
          });
        }
        setRuntimeError("");
        void refreshSessions();
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      } finally {
        if (paneSendKey) {
          setPaneSendBusySessionId(null);
        } else {
          setBusyAction("");
        }
      }
    },
    [
      api,
      applySnapshot,
      composerDraftStore,
      resetComposerAfterSend,
      refreshSessions,
      snapshot,
      syncWebViewingSessionId,
      webViewingSessionId,
    ],
  );

  const submitGitChip = useCallback(
    async (request: SubmitGitChipRequest): Promise<boolean> => {
      if (!api) {
        return false;
      }

      try {
        setBusyAction("send");
        const next = await api.submitGitChip(request);
        applySnapshot(next);
        setRuntimeError("");
        void refreshSessions();
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, refreshSessions],
  );

  const submitStartImplementing = useCallback(async (): Promise<boolean> => {
    if (!api) {
      return false;
    }

    try {
      // Host switches to agent before the turn; exit chip mode locally so applySnapshot
      // turn-in-flight / chip-preserve guards do not keep plan across the busy window.
      agentModeChipDismissedRef.current = true;
      setAgentModeChipDismissed(true);
      const prevSettings = settingsRef.current;
      const agentSettings = { ...prevSettings, agentMode: "agent" as DesktopAgentMode };
      settingsRef.current = agentSettings;
      setSettings(agentSettings);
      setBusyAction("send");
      const next = await api.submitStartImplementing();
      applySnapshot(next);
      resetComposerAfterSend("agent");
      setRuntimeError("");
      void refreshSessions();
      return true;
    } catch (error) {
      setRuntimeError(describeError(error));
      return false;
    } finally {
      setBusyAction("");
    }
  }, [api, applySnapshot, resetComposerAfterSend, refreshSessions]);

  const abortConversation = useCallback(
    async (request?: AbortConversationRequest): Promise<boolean> => {
      if (!api) {
        return false;
      }

      try {
        const next = await api.abortConversation(request);
        applySnapshot(next);
        setRuntimeError("");
        const targetSessionId = request?.sessionId?.trim();
        const targetBusy = targetSessionId
          ? resolvePaneDesktopSnapshot(next, targetSessionId)?.conversation.isBusy === true
          : next.conversation.isBusy;
        if (!targetBusy) {
          void refreshSessions();
        }
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      }
    },
    [api, applySnapshot, refreshSessions],
  );

  const abortShell = useCallback(
    async (toolCallId: string): Promise<boolean> => {
      if (!api?.abortShell) {
        return false;
      }

      const trimmed = toolCallId.trim();
      if (!trimmed) {
        return false;
      }

      try {
        const next = await api.abortShell(trimmed);
        applySnapshot(next);
        setRuntimeError("");
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      }
    },
    [api, applySnapshot],
  );

  const moveToBackground = useCallback(
    async (toolCallId: string): Promise<boolean> => {
      if (!api?.moveToBackground) {
        return false;
      }
      const trimmed = toolCallId.trim();
      if (!trimmed) {
        return false;
      }
      try {
        const next = await api.moveToBackground(trimmed);
        applySnapshot(next);
        setRuntimeError("");
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      }
    },
    [api, applySnapshot],
  );

  const setLoopEnabled = useCallback(
    async (enabled: boolean): Promise<boolean> => {
      if (!api) {
        return false;
      }

      try {
        const next = await api.setLoopEnabled(enabled);
        applySnapshot(next);
        setRuntimeError("");
        void refreshSessions();
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      }
    },
    [api, applySnapshot, refreshSessions],
  );

  const setSubagentViewerTarget = useCallback(
    async (parentToolCallId: string | null): Promise<boolean> => {
      if (!api?.setSubagentViewerTarget) {
        return false;
      }

      try {
        const next = await api.setSubagentViewerTarget(parentToolCallId);
        applySnapshot(next);
        setRuntimeError("");
        if (!parentToolCallId?.trim()) {
          return true;
        }
        const trimmed = parentToolCallId.trim();
        return (
          Boolean(next.subagentViewer) ||
          isSubagentToolCallPending(next.conversation.messages, trimmed)
        );
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      }
    },
    [api, applySnapshot],
  );

  const setApprovalLevel = useCallback(
    async (approvalLevel: ApprovalLevel): Promise<boolean> => {
      if (!api) {
        return false;
      }

      try {
        const next = await api.setApprovalLevel(approvalLevel);
        applySnapshot(next);
        setRuntimeError("");
        void refreshSessions();
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      }
    },
    [api, applySnapshot, refreshSessions],
  );

  const setPendingGitBranch = useCallback(
    async (branch: string): Promise<boolean> => {
      if (!api) {
        return false;
      }

      try {
        const next = await api.setPendingGitBranch(branch);
        applySnapshot(next);
        setRuntimeError("");
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      }
    },
    [api, applySnapshot],
  );

  const setWorkLocation = useCallback(
    async (workLocation: WorkLocationKind): Promise<boolean> => {
      if (!api) {
        return false;
      }

      try {
        const next = await api.setWorkLocation(workLocation);
        applySnapshot(next);
        setRuntimeError("");
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      }
    },
    [api, applySnapshot],
  );

  const checkoutGitBranch = useCallback(
    async (
      branch: string,
      options?: { discardLocalChanges?: boolean },
    ): Promise<CheckoutGitBranchResult> => {
      if (!api) {
        return { ok: false, reason: "error" };
      }

      setBusyAction("git");
      try {
        const next = await api.checkoutGitBranch({
          branch,
          discardLocalChanges: options?.discardLocalChanges === true,
        });
        applySnapshot(next);
        setRuntimeError("");
        void refreshSessions();
        return { ok: true };
      } catch (error) {
        if (isCheckoutBlockedByLocalChanges(error)) {
          return { ok: false, reason: "local-changes" };
        }
        setRuntimeError(sanitizeGitErrorMessage(error));
        return { ok: false, reason: "error" };
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, refreshSessions],
  );

  const checkoutPaneGitBranch = useCallback(
    async (
      sessionId: string,
      branch: string,
      options?: { discardLocalChanges?: boolean },
    ): Promise<CheckoutGitBranchResult> => {
      if (!api?.checkoutPaneGitBranch) {
        return { ok: false, reason: "error" };
      }

      setBusyAction("git");
      try {
        const next = await api.checkoutPaneGitBranch({
          sessionId,
          branch,
          discardLocalChanges: options?.discardLocalChanges === true,
        });
        applySnapshot(next);
        setRuntimeError("");
        void refreshSessions();
        return { ok: true };
      } catch (error) {
        if (isCheckoutBlockedByLocalChanges(error)) {
          return { ok: false, reason: "local-changes" };
        }
        setRuntimeError(sanitizeGitErrorMessage(error));
        return { ok: false, reason: "error" };
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, refreshSessions],
  );

  const mergeWorktreeToMain = useCallback(async (): Promise<boolean> => {
    if (!api) {
      return false;
    }

    setBusyAction("git");
    try {
      const next = await api.mergeWorktreeToMain();
      applySnapshot(next);
      setRuntimeError("");
      void refreshSessions();
      return true;
    } catch (error) {
      setRuntimeError(sanitizeGitErrorMessage(error));
      return false;
    } finally {
      setBusyAction("");
    }
  }, [api, applySnapshot, refreshSessions]);

  const pushGitBranch = useCallback(async (): Promise<boolean> => {
    if (!api) {
      return false;
    }

    setBusyAction("git");
    try {
      const next = await api.pushGitBranch();
      applySnapshot(next);
      setRuntimeError("");
      void refreshSessions();
      return true;
    } catch (error) {
      setRuntimeError(sanitizeGitErrorMessage(error));
      return false;
    } finally {
      setBusyAction("");
    }
  }, [api, applySnapshot, refreshSessions]);

  const continueAssistantCompletion = useCallback(
    async (messageId: number): Promise<boolean> => {
      if (!api) {
        return false;
      }

      setBusyAction("continue");
      try {
        const next = await api.continueAssistantCompletion(messageId);
        applySnapshot(next);
        setRuntimeError("");
        if (!next.conversation.isBusy) {
          void refreshSessions();
        }
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, refreshSessions],
  );

  const reorderQueuedUserTurn = useCallback(
    async (queueId: string): Promise<boolean> => {
      if (!api) {
        return false;
      }
      setBusyAction("send");
      try {
        const next = await api.reorderQueuedUserTurn({ queueId });
        applySnapshot(next);
        setRuntimeError("");
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot],
  );

  const sendQueuedUserTurnNow = useCallback(
    async (queueId: string): Promise<boolean> => {
      if (!api) {
        return false;
      }
      setBusyAction("send");
      try {
        const next = await api.sendQueuedUserTurnNow({ queueId });
        applySnapshot(next);
        setRuntimeError("");
        void refreshSessions();
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, refreshSessions],
  );

  const removeQueuedUserTurn = useCallback(
    async (queueId: string): Promise<boolean> => {
      if (!api) {
        return false;
      }
      setBusyAction("send");
      try {
        const next = await api.removeQueuedUserTurn({ queueId });
        applySnapshot(next);
        setRuntimeError("");
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot],
  );

  const rewindAndSubmitMessage = useCallback(
    async (request: RewindAndSubmitMessageRequest): Promise<boolean> => {
      if (!api) {
        return false;
      }

      setBusyAction("rewind");
      try {
        const next = await api.rewindAndSubmitMessage(request);
        applySnapshot(next);
        resetComposerAfterSend(settingsRef.current.agentMode);
        setQuestionError("");
        setRuntimeError("");
        void refreshSessions();
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, resetComposerAfterSend, refreshSessions],
  );

  const forkSession = useCallback(
    async (request: ForkSessionRequest): Promise<boolean> => {
      if (!api) {
        return false;
      }

      setBusyAction("fork");
      try {
        const next = await api.forkSession(request);
        applySnapshot(next);
        resetComposerAfterSend(settingsRef.current.agentMode);
        setQuestionError("");
        setRuntimeError("");
        void refreshSessions();
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, resetComposerAfterSend, refreshSessions],
  );

  const beginSideChatPaneSession = useCallback(
    async (paneId: string): Promise<BeginSideChatPaneSessionResponse> => {
      if (!api?.beginSideChatPaneSession) {
        throw new Error("Host does not support side-chat pane sessions.");
      }
      const response = await api.beginSideChatPaneSession({ paneId });
      setRuntimeError("");
      return response;
    },
    [api],
  );

  const forkSessionIntoSideChat = useCallback(
    async (request: ForkSessionIntoSideChatRequest): Promise<boolean> => {
      if (!api?.forkSessionIntoSideChat) {
        return false;
      }

      setBusyAction("side-chat");
      try {
        const next = await api.forkSessionIntoSideChat(request);
        applySnapshot(next);
        setRuntimeError("");
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot],
  );

  const submitApproval = useCallback(
    async (decision: DesktopApprovalDecision, sessionId?: string, requestId?: string) => {
      if (!api) {
        return;
      }

      if (decision.kind === "guidance" && !decision.userMessage.trim()) {
        setRuntimeError(i18n.t("error.enterGuidance"));
        return;
      }

      setBusyAction("approve");
      try {
        const next = await api.replyPendingApproval({
          decision,
          ...(requestId ? { requestId } : {}),
          ...(sessionId?.trim() ? { sessionId: sessionId.trim() } : {}),
        });
        applySnapshot(next);
        setApprovalGuidance("");
        setRuntimeError("");
      } catch (error) {
        setRuntimeError(describeError(error));
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot],
  );

  const resolveExtensionUi = useCallback(
    async (requestId: string, result: unknown) => {
      if (!api) {
        return;
      }
      try {
        const next = await api.resolveExtensionUi({ requestId, result });
        applySnapshot(next);
      } catch (error) {
        setRuntimeError(describeError(error));
      }
    },
    [api, applySnapshot],
  );

  const requestExtensionUiGrant = useMemo(() => {
    const fn = api?.requestExtensionUiGrant;
    if (!fn) {
      return undefined;
    }
    return (request: import("../types").RequestExtensionUiGrantRequest) => fn(request);
  }, [api]);

  const replyExtensionHostRequest = useCallback(
    async (request: import("../types").ReplyExtensionHostRequest) => {
      if (!api?.replyExtensionHostRequest) {
        return;
      }
      try {
        const next = await api.replyExtensionHostRequest(request);
        applySnapshot(next);
      } catch (error) {
        setRuntimeError(describeError(error));
      }
    },
    [api, applySnapshot],
  );

  const getWorkspaceToolTabs = useCallback(async () => {
    if (!api) {
      throw new Error("Desktop host is unavailable.");
    }
    return api.getWorkspaceToolTabs();
  }, [api]);

  const syncWorkspaceToolTabs = useCallback(
    async (request: {
      expectedRevision: number;
      tabs: import("../types").DesktopWorkspaceToolTab[];
      activeTabId: string;
    }) => {
      if (!api) {
        throw new Error("Desktop host is unavailable.");
      }
      return api.syncWorkspaceToolTabs(request);
    },
    [api],
  );

  const subscribeWorkspaceToolTabsUpdates = useCallback(
    (callback: (snapshot: import("../types").DesktopWorkspaceToolsSnapshot) => void) =>
      api?.subscribeWorkspaceToolTabsUpdates?.(callback) ?? (() => {}),
    [api],
  );

  const invokeExtensionViewRequest = useCallback(
    (request: import("../types").DesktopExtensionViewRequest) => {
      if (!api) return Promise.reject(new Error("Desktop host is unavailable."));
      return api.invokeExtensionViewRequest(request);
    },
    [api],
  );
  const openExtensionLink = useCallback(
    (request: import("../types").DesktopExtensionOpenLinkRequest) =>
      api?.openExtensionLink(request) ?? Promise.resolve(false),
    [api],
  );

  const invokeExtensionTabRequest = useCallback(
    async (request: {
      extensionId: string;
      contributionId: string;
      instanceId: string;
      method: string;
      params?: unknown;
    }) => {
      if (!api) {
        throw new Error("Desktop host is unavailable.");
      }
      return api.invokeExtensionTabRequest(request);
    },
    [api],
  );

  const setExtensionTabChrome = useCallback(
    async (request: {
      extensionId: string;
      instanceId: string;
      patch: import("../types").DesktopExtensionTabChromePatch;
    }) => {
      if (!api) {
        throw new Error("Desktop host is unavailable.");
      }
      return api.setExtensionTabChrome(request);
    },
    [api],
  );

  const subscribeExtensionTabEvents = useCallback(
    (callback: (event: import("../types").DesktopExtensionTabEvent) => void) =>
      api?.subscribeExtensionTabEvents?.(callback) ?? (() => {}),
    [api],
  );

  const invokeExtensionWebView = useCallback(
    async (request: import("../types").DesktopExtensionWebViewRequest) => {
      if (!api) {
        throw new Error("Desktop host is unavailable.");
      }
      return api.invokeExtensionWebView(request);
    },
    [api],
  );

  const subscribeExtensionWebViewEvents = useCallback(
    (callback: (event: import("../types").DesktopExtensionWebViewEvent) => void) =>
      api?.subscribeExtensionWebViewEvents?.(callback) ?? (() => {}),
    [api],
  );

  const replyWorkspaceCapabilityTrust = useCallback(
    async (decision: WorkspaceCapabilityTrustDecision) => {
      if (!api) {
        return;
      }

      setBusyAction("workspaceTrust");
      try {
        const next = await api.replyWorkspaceCapabilityTrust({ decision });
        applySnapshot(next);
        setRuntimeError("");
      } catch (error) {
        setRuntimeError(describeError(error));
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot],
  );

  const submitQuestions = useCallback(
    async (
      sessionId?: string,
      questionsSource?: typeof pendingQuestions,
      draftsSource?: Record<string, QuestionDraft>,
    ) => {
      const effectiveQuestions = questionsSource ?? pendingQuestions;
      if (!api || !effectiveQuestions) {
        return;
      }

      const built = buildAskQuestionsResult(
        effectiveQuestions.request,
        draftsSource ?? questionDrafts,
      );
      if (!built.result) {
        setQuestionError(built.error ?? i18n.t("error.completeQuestionnaire"));
        return;
      }

      setBusyAction("questions");
      try {
        const next = await api.replyPendingQuestions({
          result: built.result,
          ...(effectiveQuestions.requestId ? { requestId: effectiveQuestions.requestId } : {}),
          ...(sessionId?.trim() ? { sessionId: sessionId.trim() } : {}),
        });
        applySnapshot(next);
        setQuestionError("");
        setRuntimeError("");
      } catch (error) {
        setRuntimeError(describeError(error));
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, pendingQuestions, questionDrafts],
  );

  const skipQuestions = useCallback(
    async (sessionId?: string, questionsSource?: typeof pendingQuestions) => {
      const effectiveQuestions = questionsSource ?? pendingQuestions;
      if (!api || !effectiveQuestions) {
        return;
      }

      setBusyAction("questions");
      try {
        const next = await api.replyPendingQuestions({
          result: { status: "skipped" },
          ...(effectiveQuestions.requestId ? { requestId: effectiveQuestions.requestId } : {}),
          ...(sessionId?.trim() ? { sessionId: sessionId.trim() } : {}),
        });
        applySnapshot(next);
        setQuestionError("");
        setRuntimeError("");
      } catch (error) {
        setRuntimeError(describeError(error));
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, pendingQuestions],
  );

  const openSession = useCallback(
    async (sessionId: string): Promise<boolean> => {
      if (!api) {
        return false;
      }
      acknowledgeSessionAttention(sessionId);
      const navGeneration = sessionNavigationGenerationRef.current + 1;
      sessionNavigationGenerationRef.current = navGeneration;
      busyActionRef.current = "session";
      setBusyAction("session");
      const run = (async () => {
        try {
          stashSessionUi(snapshotRef.current);
          const next = await api.openSession(sessionId);
          if (navGeneration !== sessionNavigationGenerationRef.current) {
            return false;
          }
          if (isRemoteWebHostClient(api.kind)) {
            syncWebViewingSessionId(next.activeSession?.sessionId ?? sessionId);
          }
          applySnapshot(next, { navGeneration });
          restoreSessionUi(next);
          setRuntimeError("");
          void refreshSessions();
          return true;
        } catch (error) {
          setRuntimeError(describeError(error));
          return false;
        } finally {
          if (navGeneration === sessionNavigationGenerationRef.current) {
            busyActionRef.current = "";
            setBusyAction("");
          }
        }
      })();
      pendingSessionNavigationRef.current = { kind: "open", promise: run };
      return run.finally(() => {
        if (pendingSessionNavigationRef.current?.promise === run) {
          pendingSessionNavigationRef.current = null;
        }
      });
    },
    [
      acknowledgeSessionAttention,
      api,
      applySnapshot,
      refreshSessions,
      restoreSessionUi,
      stashSessionUi,
      syncWebViewingSessionId,
    ],
  );

  const setLayoutNavigationPending = useCallback((pending: boolean) => {
    setLayoutNavigationPendingState((current) => (current === pending ? current : pending));
  }, []);

  const beginSplitPaneSession = useCallback(
    async (
      paneId: string,
      options?: { deferSnapshot?: boolean },
    ): Promise<BeginSplitPaneSessionResponse> => {
      if (!api?.beginSplitPaneSession) {
        throw new Error("Host does not support split pane sessions.");
      }
      const response = await api.beginSplitPaneSession({
        paneId,
        deferSnapshot: options?.deferSnapshot,
      });
      if (response.snapshot) {
        applySnapshot(response.snapshot);
      }
      setRuntimeError("");
      void refreshSessions();
      return response;
    },
    [api, applySnapshot, refreshSessions],
  );

  const setVisiblePaneSessions = useCallback(
    async (sessionIds: string[]) => {
      if (!api?.setVisiblePaneSessions) {
        return;
      }
      const next = await api.setVisiblePaneSessions({ sessionIds });
      const navGeneration =
        busyActionRef.current === "session" ? sessionNavigationGenerationRef.current : undefined;
      applySnapshot(next, navGeneration !== undefined ? { navGeneration } : undefined);
    },
    [api, applySnapshot],
  );

  const syncSplitPaneSessions = useCallback(
    async (sessionIds: string[], focusSessionId?: string) => {
      if (!api?.syncSplitPaneSessions) {
        return;
      }
      const next = await api.syncSplitPaneSessions({ sessionIds, focusSessionId });
      applySnapshot(next);
    },
    [api, applySnapshot],
  );

  const focusPaneSession = useCallback(
    async (sessionId: string) => {
      if (!api?.focusPaneSession) {
        return;
      }
      acknowledgeSessionAttention(sessionId);
      const next = await api.focusPaneSession({ sessionId });
      applySnapshot(next);
    },
    [acknowledgeSessionAttention, api, applySnapshot],
  );

  const closeSplitPaneSession = useCallback(
    async (sessionId: string) => {
      if (!api?.closeSplitPaneSession) {
        return;
      }
      const next = await api.closeSplitPaneSession({ sessionId });
      applySnapshot(next);
      void refreshSessions();
    },
    [api, applySnapshot, refreshSessions],
  );

  const deleteSession = useCallback(
    async (sessionId: string) => {
      if (!api) {
        return;
      }
      acknowledgeSessionAttention(sessionId);
      const navGeneration = sessionNavigationGenerationRef.current + 1;
      sessionNavigationGenerationRef.current = navGeneration;
      setBusyAction("session-mutation");
      try {
        const next = await api.deleteSession(sessionId);
        if (navGeneration !== sessionNavigationGenerationRef.current) {
          return;
        }
        applySnapshot(next, { navGeneration });
        restoreSessionUi(next);
        setRuntimeError("");
        void refreshSessions();
      } catch (error) {
        setRuntimeError(describeError(error));
        throw error;
      } finally {
        if (navGeneration === sessionNavigationGenerationRef.current) {
          setBusyAction("");
        }
      }
    },
    [acknowledgeSessionAttention, api, applySnapshot, refreshSessions, restoreSessionUi],
  );

  const renameSession = useCallback(
    async (sessionId: string, displayName: string) => {
      if (!api) {
        return;
      }
      setBusyAction("session-mutation");
      try {
        const next = await api.renameSession(sessionId, displayName);
        applySnapshot(next);
        setRuntimeError("");
        void refreshSessions();
      } catch (error) {
        setRuntimeError(describeError(error));
        throw error;
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, refreshSessions],
  );

  const setSessionPinned = useCallback(
    async (sessionId: string, pinned: boolean) => {
      if (!api) {
        return;
      }
      setBusyAction("session-mutation");
      try {
        const next = await api.setSessionPinned(sessionId, pinned);
        applySnapshot(next);
        setRuntimeError("");
        void refreshSessions();
      } catch (error) {
        setRuntimeError(describeError(error));
        throw error;
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, refreshSessions],
  );

  const removeWorkspace = useCallback(
    async (workspacePath: string) => {
      if (!api?.forgetWorkspace) {
        return;
      }
      const normalizedTarget = workspacePath.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
      const workspaceSessions = sessionsRef.current.filter((s) => {
        const rawRoot = (s.workspaceRoot ?? "").trim();
        if (!rawRoot) {
          return false;
        }
        const groupingRoot = resolveWorkspaceGroupingRoot(rawRoot)
          .replace(/\\/g, "/")
          .replace(/\/+$/, "")
          .toLowerCase();
        return groupingRoot === normalizedTarget;
      });
      setBusyAction("session-mutation");
      try {
        for (const session of workspaceSessions) {
          acknowledgeSessionAttention(session.sessionId);
          await api.deleteSession(session.sessionId);
        }
        const next = await api.forgetWorkspace({ workspaceRoot: workspacePath });
        applySnapshot(next);
        restoreSessionUi(next);
        setRuntimeError("");
        void refreshSessions();
      } catch (error) {
        setRuntimeError(describeError(error));
      } finally {
        setBusyAction("");
      }
    },
    [acknowledgeSessionAttention, api, applySnapshot, refreshSessions, restoreSessionUi],
  );

  const listWorkspaceFileReferenceSuggestions = useCallback(
    async (
      request: QueryWorkspaceFileReferenceSuggestionsRequest,
    ): Promise<WorkspaceFileReferenceSuggestionsResponse> => {
      if (!api) {
        return null;
      }
      return api.listWorkspaceFileReferenceSuggestions(request);
    },
    [api],
  );

  const primeWorkspaceFileReferenceIndex = useCallback(async (): Promise<void> => {
    if (!api) {
      return;
    }
    await api.primeWorkspaceFileReferenceIndex();
  }, [api]);

  const getWorkspaceFileReferenceIndex = useCallback(async () => {
    if (!api) {
      return { ready: false, files: [] };
    }
    return api.getWorkspaceFileReferenceIndex();
  }, [api]);

  const listWorkspaceExplorerChildren = useCallback(
    async (relativePath: string): Promise<WorkspaceExplorerListResult> => {
      if (!api) {
        return { entries: [] };
      }
      return api.listWorkspaceExplorerChildren(relativePath);
    },
    [api],
  );

  const readGitWorkingTree = useCallback(async (): Promise<GitWorkingTreeSnapshot> => {
    if (!api) {
      return { isRepository: false, changes: [] };
    }
    return api.readGitWorkingTree();
  }, [api]);

  const readGitHistory = useCallback(
    async (request: ReadGitHistoryRequest = {}): Promise<GitHistorySnapshot> => {
      if (!api) {
        return { isRepository: false, commits: [], rows: [], hasMore: false, logCommits: [] };
      }
      return api.readGitHistory(request);
    },
    [api],
  );

  const readGitCommitMessage = useCallback(
    async (request: ReadGitCommitMessageRequest): Promise<GitCommitMessageSnapshot> => {
      if (!api) {
        return {
          isRepository: false,
          oid: "",
          subject: "",
          author: "",
          authoredAt: "",
          fullMessage: "",
        };
      }
      return api.readGitCommitMessage(request);
    },
    [api],
  );

  const readWorkspaceTextFile = useCallback(
    async (
      relativePath: string,
      options?: import("@/types").ReadWorkspaceTextFileOptions,
    ): Promise<WorkspaceReadTextFileResult> => {
      if (!api) {
        throw new Error(i18n.t("error.hostNotReady"));
      }
      return api.readWorkspaceTextFile(relativePath, options);
    },
    [api],
  );

  const searchWorkspaceContent = useCallback(
    async (
      request: import("@/types").WorkspaceContentSearchRequest,
    ): Promise<import("@/types").WorkspaceContentSearchResult> => {
      if (!api) {
        throw new Error(i18n.t("error.hostNotReady"));
      }
      return api.searchWorkspaceContent(request);
    },
    [api],
  );

  const writeWorkspaceTextFile = useCallback(
    async (request: WriteWorkspaceTextFileRequest): Promise<void> => {
      if (!api) {
        throw new Error(i18n.t("error.hostNotReady"));
      }
      return api.writeWorkspaceTextFile(request);
    },
    [api],
  );

  const readHostTextFile = useCallback(
    async (absolutePath: string): Promise<WorkspaceReadTextFileResult> => {
      if (!api) {
        throw new Error(i18n.t("error.hostNotReady"));
      }
      return api.readHostTextFile(absolutePath);
    },
    [api],
  );

  const writeHostTextFile = useCallback(
    async (request: WriteHostTextFileRequest): Promise<void> => {
      if (!api) {
        throw new Error(i18n.t("error.hostNotReady"));
      }
      return api.writeHostTextFile(request);
    },
    [api],
  );

  const statHostTextFile = useCallback(
    async (absolutePath: string): Promise<HostTextFileStatResult> => {
      if (!api) {
        throw new Error(i18n.t("error.hostNotReady"));
      }
      return api.statHostTextFile(absolutePath);
    },
    [api],
  );

  const resetSession = useCallback(
    async (options?: { composerSeed?: string }): Promise<boolean> => {
      if (!api) {
        return false;
      }

      const navGeneration = advanceSessionNavigationGeneration();
      beginNavigationDoodle(navGeneration);
      busyActionRef.current = "reset";
      setBusyAction("reset");
      const run = (async () => {
        try {
          stashSessionUi(snapshotRef.current);
          const next = await api.resetSession();
          if (navGeneration !== sessionNavigationGenerationRef.current) {
            finishNavigationDoodle(navGeneration);
            return false;
          }
          if (isRemoteWebHostClient(api.kind)) {
            syncWebViewingSessionId(next.activeSession?.sessionId);
          }
          applySnapshot(next, { navGeneration });
          restoreSessionUi(next);
          commitDoodleNavigation(navGeneration, next.activeSession?.sessionId ?? "");
          setNavigationDoodleVariant(null);
          if (options?.composerSeed !== undefined) {
            applyComposerSeed(options.composerSeed, next);
          }
          setRuntimeError("");
          void refreshSessions();
          return true;
        } catch (error) {
          finishNavigationDoodle(navGeneration);
          setRuntimeError(describeError(error));
          return false;
        } finally {
          if (navGeneration === sessionNavigationGenerationRef.current) {
            busyActionRef.current = "";
            setBusyAction("");
          }
        }
      })();
      pendingSessionNavigationRef.current = { kind: "reset", promise: run };
      return run.finally(() => {
        if (pendingSessionNavigationRef.current?.promise === run) {
          pendingSessionNavigationRef.current = null;
        }
      });
    },
    [
      api,
      advanceSessionNavigationGeneration,
      applyComposerSeed,
      applySnapshot,
      beginNavigationDoodle,
      finishNavigationDoodle,
      refreshSessions,
      restoreSessionUi,
      stashSessionUi,
      syncWebViewingSessionId,
    ],
  );

  const summary = useMemo(() => {
    const canEnqueueWhileBusy =
      !!snapshot?.runtimeReady &&
      !!snapshot.conversation.isBusy &&
      !snapshot.conversation.pendingToolApproval &&
      !snapshot.conversation.pendingQuestions;
    return {
      canSend: resolvePaneCanSend(snapshot),
      canEnqueueWhileBusy,
      canInterrupt: canEnqueueWhileBusy,
      hostStatus: hostError
        ? hostError
        : hostReady
          ? kind === "electron"
            ? "Electron Desktop"
            : "localhost Web Host"
          : i18n.t("common.connectingHost"),
    };
  }, [hostError, hostReady, kind, snapshot]);

  const refreshFromHostPoll = useCallback(async () => {
    if (!api) {
      return;
    }
    try {
      const pollRequest = webPollRequestForSnapshot(
        api.kind,
        snapshotRef.current,
        webViewingSessionIdRef.current,
      );
      const next = await api.poll(pollRequest);
      applySnapshot(next);
      void refreshSessions();
    } catch {
      // ignore poll errors from notification refresh
    }
  }, [api, applySnapshot, refreshSessions]);

  useDesktopNotifyRefresh(refreshFromHostPoll);

  return {
    apiReady: hostReady,
    hostConnectionError: hostError,
    busyAction,
    paneWorkspaceBusySessionId,
    paneSendBusySessionId,
    layoutNavigationPending,
    setLayoutNavigationPending,
    agentModeChipDismissed,
    composerDraftStore,
    getComposerSegments,
    get composer() {
      return composerDraftStore.getPlainText();
    },
    get composerSegments() {
      return composerDraftStore.getSegments();
    },
    composerLocalFileAttachments,
    setComposerSegments,
    setComposerFromPlain,
    resetComposerAfterSend,
    hostKind: kind,
    viewingSessionId: isRemoteWebHostClient(kind)
      ? webViewingSessionId || snapshot?.activeSession?.sessionId || null
      : (snapshot?.activeSession?.sessionId ?? null),
    pendingQuestions,
    questionDrafts,
    questionError,
    refreshSessions,
    listDreamsOverview,
    resolveAutomationTriggerMenu,
    cancelAutomationTriggerMenu,
    validateAutomationTrigger,
    listAutomations,
    resolveTaskForRun,
    resolveTaskByLabel,
    getAutomation,
    createAutomation,
    updateAutomation,
    deleteAutomation,
    setAutomationEnabled,
    runtimeError,
    sessions,
    taskMenuItems,
    unseenCompletedSessionIds,
    settings,
    snapshot,
    providerCatalog,
    providerInstances,
    pickerModels,
    pickerProviders,
    pickerProviderCatalog,
    summary,
    webHostPairingRequired,
    approvalGuidance,
    setActiveModel,
    setModelEffort,
    setModelMode,
    setModelThinkingEnabled,
    setModelServiceTier,
    setApprovalGuidance,
    setAgentModeChipDismissed,
    setComposerLocalFileAttachments,
    setQuestionDrafts,
    setSettings,
    updateQuestionDraft,
    bootstrap,
    switchWorkspaceRoot,
    switchToNoWorkspaceBinding,
    switchPaneWorkspace,
    switchPaneModel,
    setPanePendingGitBranch,
    setPaneWorkLocation,
    switchPaneToNoWorkspaceBinding,
    rememberWorkspaceRoot,
    pickWorkspaceDirectory,
    pickLocalFile,
    getPathForDroppedFile,
    classifyLocalFileComposerRoute,
    ingestClipboardImage,
    readLocalImagePreviewDataUrl,
    readManagedImagePreviewDataUrl,
    readLocalVideoPreviewUrl,
    readManagedVideoPreviewUrl,
    saveLocalImageAs,
    commitChanges,
    submitGitChip,
    refreshProviders,
    providerConnect,
    providerDisconnect,
    providerModelsRefresh,
    providerModelsAdd,
    providerAuthBegin,
    providerAuthPoll,
    providerAuthCancel,
    openExternalUrl,
    fetchLinkPreview,
    addMcpServer,
    importExtension,
    installBuiltInExtension,
    addMarketplaceSource,
    removeMarketplaceSource,
    installMarketplaceExtension,
    updateExtension,
    createSkill,
    createRule,
    deleteExtension,
    setExtensionEnabled,
    invokeExtensionAction,
    updateExtensionSettings,
    deleteMcpServer,
    saveHookEntry,
    deleteHookEntry,
    deleteSkill,
    deleteRule,
    inspectMcpServer,
    mcpAppReadResource,
    mcpAppCallTool,
    mcpAppUpdateModelContext,
    abortConversation,
    abortShell,
    moveToBackground,
    setLoopEnabled,
    setSubagentViewerTarget,
    setApprovalLevel,
    setPendingGitBranch,
    setWorkLocation,
    checkoutGitBranch,
    checkoutPaneGitBranch,
    mergeWorktreeToMain,
    pushGitBranch,
    continueAssistantCompletion,
    openSession,
    navigationDoodleVariant,
    beginSplitPaneSession,
    beginSideChatPaneSession,
    forkSessionIntoSideChat,
    setVisiblePaneSessions,
    syncSplitPaneSessions,
    focusPaneSession,
    closeSplitPaneSession,
    deleteSession,
    renameSession,
    setSessionPinned,
    removeWorkspace,
    listWorkspaceFileReferenceSuggestions,
    primeWorkspaceFileReferenceIndex,
    getWorkspaceFileReferenceIndex,
    listWorkspaceExplorerChildren,
    readGitWorkingTree,
    readGitHistory,
    readGitCommitMessage,

    readWorkspaceTextFile,
    searchWorkspaceContent,
    writeWorkspaceTextFile,
    readHostTextFile,
    writeHostTextFile,
    statHostTextFile,
    pairWebHost,
    resetSession,
    rewindAndSubmitMessage,
    forkSession,
    reorderQueuedUserTurn,
    sendQueuedUserTurnNow,
    removeQueuedUserTurn,
    saveSettingsPatch,
    revokeRemoteControlDevice,
    pairRemoteControl,
    approveRemoteControlPairing,
    rejectRemoteControlPairing,
    cancelRemoteControlPairing,
    sendMessage,
    submitStartImplementing,
    skipQuestions,
    submitApproval,
    replyWorkspaceCapabilityTrust,
    resolveExtensionUi,
    requestExtensionUiGrant,
    replyExtensionHostRequest,
    getWorkspaceToolTabs,
    syncWorkspaceToolTabs,
    subscribeWorkspaceToolTabsUpdates,
    invokeExtensionTabRequest,
    invokeExtensionViewRequest,
    openExtensionLink,
    setExtensionTabChrome,
    subscribeExtensionTabEvents,
    invokeExtensionWebView,
    subscribeExtensionWebViewEvents,
    submitQuestions,
  };
}
