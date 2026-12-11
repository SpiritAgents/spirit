import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SetStateAction } from "react";
import {
  DEFAULT_TRANSLUCENCY,
  parseTranslucencyPreference,
} from "@spiritagent/api/lib/translucency";
import {
  buildPostSendComposerSegments,
  emptySegments,
  isAgentModeChipKind,
  syncSegmentsFromExternalValue,
  type ComposerLocalFileAttachmentView,
  type DesktopAgentMode,
  type RichSegment,
} from "@spiritagent/ui/composer";
import { emptyModelRef, modelRefsEqual } from "@spiritagent/ui/model-picker";
import { setWebClientViewingSessionId } from "@/adapters/web";
import type { SettingsFormState } from "@/components/settings/types";
import { createComposerDraftStore, type ComposerDraftStore } from "@/hooks/composer-draft-store";
import { settingsFormStateEqual } from "@/hooks/desktop-runtime-settings";
import { useHostApi } from "@/hooks/useHostApi";
import {
  buildPaneComposerDraftKey,
  readComposerDraft,
  writeComposerDraft,
} from "@/lib/composer-draft-store";
import i18n, { getStoredLanguagePreference } from "@/lib/i18n";
import { resolvePaneCanSend } from "@/lib/pane-conversation-controls";
import { resolvePaneDesktopSnapshot } from "@/lib/pane-desktop-snapshot";
import { patchActiveSessionSnapshotInList } from "@/lib/session-list-active-snapshot";
import type {
  BootstrapRequest,
  DesktopSnapshot,
  ModelRef,
  SessionListItem,
} from "@spiritagent/api/types";
import {
  attachmentsFromPaths,
  COMPOSER_DRAFT_PERSIST_DEBOUNCE_MS,
  describeError,
  emptyQuestionDraft,
  isRemoteWebHostClient,
  isWebHostAuthError,
  pathsFromComposerAttachments,
  persistSessionUiDraft,
  updateConfigFromSettingsForm,
  type ApplySnapshotOptions,
  type BusyAction,
  type PendingSessionNavigation,
  type QuestionDraft,
  type SessionUiState,
} from "./desktop-runtime/helpers";
import type { DesktopRuntime, DesktopRuntimeCore } from "./desktop-runtime/types";
import { useAutomationRuntime } from "./desktop-runtime/use-automation-runtime";
import { useExtensionRuntime } from "./desktop-runtime/use-extension-runtime";
import { useGitRuntime } from "./desktop-runtime/use-git-runtime";
import { useLiveUpdates } from "./desktop-runtime/use-live-updates";
import { useMediaPreviewRuntime } from "./desktop-runtime/use-media-preview-runtime";
import { useProviderRuntime } from "./desktop-runtime/use-provider-runtime";
import { useRemoteControlRuntime } from "./desktop-runtime/use-remote-control-runtime";
import { useSessionRuntime } from "./desktop-runtime/use-session-runtime";
import { useWorkspaceRuntime } from "./desktop-runtime/use-workspace-runtime";

export type {
  BusyAction,
  CheckoutGitBranchResult,
  DesktopRuntime,
  DesktopRuntimeSummary,
  QuestionDraft,
} from "./desktop-runtime/types";

export function useDesktopRuntime(): DesktopRuntime {
  const { api, error: hostError, kind, ready: hostReady } = useHostApi();
  const [snapshot, setSnapshot] = useState<DesktopSnapshot | null>(null);
  const [webViewingSessionId, setWebViewingSessionId] = useState("");
  const [runtimeError, setRuntimeError] = useState("");
  const [webHostAuthRequired, setWebHostAuthRequired] = useState(false);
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
  const localeSwitchInFlightRef = useRef(0);
  const pendingUiLocaleRef = useRef<string | null>(null);
  const [busyAction, setBusyAction] = useState<BusyAction>("");
  const [paneWorkspaceBusySessionId, setPaneWorkspaceBusySessionId] = useState<string | null>(null);
  const [paneSendBusySessionId, setPaneSendBusySessionId] = useState<string | null>(null);
  const [sessions, setSessions] = useState<SessionListItem[]>([]);
  const sessionsRef = useRef<SessionListItem[]>(sessions);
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
  const busyActionRef = useRef<BusyAction>("");
  const paneWorkspaceBusySessionIdRef = useRef<string | null>(null);
  const settingsRef = useRef(settings);
  const snapshotRef = useRef<DesktopSnapshot | null>(null);
  const webViewingSessionIdRef = useRef("");
  const translucencySaveSeqRef = useRef(0);
  const translucencyInFlightRef = useRef(0);
  /** Settings patches accumulated while the Host API is not ready, persisted in one go once the api is available. */
  const pendingSettingsPatchRef = useRef<Partial<SettingsFormState>>({});
  const sessionUiCacheRef = useRef(new Map<string, SessionUiState>());
  const pendingSessionNavigationRef = useRef<PendingSessionNavigation | null>(null);

  const syncWebViewingSessionId = useCallback((sessionId: string | undefined) => {
    const trimmed = sessionId?.trim();
    if (!trimmed) {
      return;
    }
    webViewingSessionIdRef.current = trimmed;
    setWebClientViewingSessionId(trimmed);
    setWebViewingSessionId(trimmed);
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
      if (snapshotLike?.activeSession?.readOnly || !key) {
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
    (next: DesktopSnapshot, options?: ApplySnapshotOptions) => {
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
      const next: SettingsFormState = {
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

  const core: DesktopRuntimeCore = useMemo(
    () => ({
      api,
      snapshot,
      snapshotRef,
      sessionsRef,
      settingsRef,
      busyActionRef,
      paneWorkspaceBusySessionIdRef,
      agentModeChipDismissedRef,
      webViewingSessionId,
      webViewingSessionIdRef,
      sessionNavigationGenerationRef,
      pendingSessionNavigationRef,
      localeSwitchInFlightRef,
      pendingUiLocaleRef,
      setBusyAction,
      setPaneWorkspaceBusySessionId,
      setPaneSendBusySessionId,
      setRuntimeError,
      setWebHostAuthRequired,
      setQuestionError,
      setSettings,
      applySnapshot,
      applySessionList,
      refreshSessions,
      acknowledgeSessionAttention,
      syncWebViewingSessionId,
      stashSessionUi,
      restoreSessionUi,
      resetComposerAfterSend,
      applyComposerSeed,
    }),
    [
      acknowledgeSessionAttention,
      api,
      applyComposerSeed,
      applySessionList,
      applySnapshot,
      refreshSessions,
      resetComposerAfterSend,
      restoreSessionUi,
      snapshot,
      stashSessionUi,
      syncWebViewingSessionId,
      webViewingSessionId,
    ],
  );

  const providers = useProviderRuntime({
    api,
    snapshot,
    applySnapshot,
    setBusyAction,
    setRuntimeError,
  });
  const { refreshProviders } = providers;

  const bootstrap = useCallback(
    async (request?: BootstrapRequest) => {
      if (!api) {
        return;
      }

      setBusyAction("bootstrap");
      try {
        const locale = request?.locale ?? i18n.resolvedLanguage ?? i18n.language;
        const next = await api.bootstrap({ ...request, locale });
        await refreshProviders(locale);
        if (isRemoteWebHostClient(api.kind)) {
          syncWebViewingSessionId(next.activeSession?.sessionId);
        }
        applySnapshot(next);
        restoreSessionUi(next);
        setRuntimeError("");
        setWebHostAuthRequired(false);
        void refreshSessions();
      } catch (error) {
        if (isRemoteWebHostClient(api.kind) && isWebHostAuthError(error)) {
          setWebHostAuthRequired(true);
          setRuntimeError("");
        } else {
          setWebHostAuthRequired(false);
          setRuntimeError(describeError(error));
        }
      } finally {
        setBusyAction("");
      }
    },
    [
      api,
      applySnapshot,
      refreshProviders,
      refreshSessions,
      restoreSessionUi,
      syncWebViewingSessionId,
    ],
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

  const git = useGitRuntime({
    api,
    snapshot,
    applySnapshot,
    refreshSessions,
    setBusyAction,
    setRuntimeError,
  });

  const media = useMediaPreviewRuntime({
    api,
    setRuntimeError,
  });

  const remoteControl = useRemoteControlRuntime({
    api,
    setBusyAction,
    setRuntimeError,
  });

  const automations = useAutomationRuntime({
    api,
    workspaceRoot: snapshot?.workspaceRoot,
    applySnapshot,
    setBusyAction,
    setRuntimeError,
  });

  const extensions = useExtensionRuntime({
    api,
    applySnapshot,
    setBusyAction,
    setRuntimeError,
  });

  const workspace = useWorkspaceRuntime(core);

  const session = useSessionRuntime({
    core,
    composerDraftStore,
    pendingQuestions,
    questionDrafts,
    setApprovalGuidance,
    setAgentModeChipDismissed,
  });

  useLiveUpdates({
    core,
    commitLocaleProviderState: providers.commitLocaleProviderState,
  });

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

  return {
    apiReady: hostReady,
    hostConnectionError: hostError,
    busyAction,
    paneWorkspaceBusySessionId,
    paneSendBusySessionId,
    layoutNavigationPending: session.layoutNavigationPending,
    setLayoutNavigationPending: session.setLayoutNavigationPending,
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
    listDreamsOverview: automations.listDreamsOverview,
    resolveAutomationTriggerMenu: automations.resolveAutomationTriggerMenu,
    cancelAutomationTriggerMenu: automations.cancelAutomationTriggerMenu,
    validateAutomationTrigger: automations.validateAutomationTrigger,
    listAutomations: automations.listAutomations,
    resolveTaskForRun: automations.resolveTaskForRun,
    resolveTaskByLabel: automations.resolveTaskByLabel,
    getAutomation: automations.getAutomation,
    createAutomation: automations.createAutomation,
    updateAutomation: automations.updateAutomation,
    deleteAutomation: automations.deleteAutomation,
    setAutomationEnabled: automations.setAutomationEnabled,
    runtimeError,
    sessions,
    taskMenuItems: automations.taskMenuItems,
    unseenCompletedSessionIds,
    settings,
    snapshot,
    providerCatalog: providers.providerCatalog,
    providerInstances: providers.providerInstances,
    pickerModels: providers.pickerModels,
    pickerProviders: providers.pickerProviders,
    pickerProviderCatalog: providers.pickerProviderCatalog,
    summary,
    webHostAuthRequired,
    approvalGuidance,
    setActiveModel,
    setModelEffort: providers.setModelEffort,
    setModelMode: providers.setModelMode,
    setModelThinkingEnabled: providers.setModelThinkingEnabled,
    setModelServiceTier: providers.setModelServiceTier,
    setApprovalGuidance,
    setAgentModeChipDismissed,
    setComposerLocalFileAttachments,
    setQuestionDrafts,
    setSettings,
    updateQuestionDraft,
    bootstrap,
    switchWorkspaceRoot: workspace.switchWorkspaceRoot,
    switchToNoWorkspaceBinding: workspace.switchToNoWorkspaceBinding,
    switchPaneWorkspace: workspace.switchPaneWorkspace,
    switchPaneModel: workspace.switchPaneModel,
    setPanePendingGitBranch: workspace.setPanePendingGitBranch,
    setPaneWorkLocation: workspace.setPaneWorkLocation,
    switchPaneToNoWorkspaceBinding: workspace.switchPaneToNoWorkspaceBinding,
    rememberWorkspaceRoot: workspace.rememberWorkspaceRoot,
    pickWorkspaceDirectory: media.pickWorkspaceDirectory,
    pickLocalFile: media.pickLocalFile,
    getPathForDroppedFile: media.getPathForDroppedFile,
    classifyLocalFileComposerRoute: media.classifyLocalFileComposerRoute,
    ingestClipboardImage: media.ingestClipboardImage,
    readLocalImagePreviewDataUrl: media.readLocalImagePreviewDataUrl,
    readManagedImagePreviewDataUrl: media.readManagedImagePreviewDataUrl,
    readLocalVideoPreviewUrl: media.readLocalVideoPreviewUrl,
    readManagedVideoPreviewUrl: media.readManagedVideoPreviewUrl,
    saveLocalImageAs: media.saveLocalImageAs,
    commitChanges: git.commitChanges,
    submitGitChip: git.submitGitChip,
    refreshProviders: providers.refreshProviders,
    providerConnect: providers.providerConnect,
    providerDisconnect: providers.providerDisconnect,
    providerModelsRefresh: providers.providerModelsRefresh,
    providerModelsAdd: providers.providerModelsAdd,
    providerAuthBegin: providers.providerAuthBegin,
    providerAuthPoll: providers.providerAuthPoll,
    providerAuthCancel: providers.providerAuthCancel,
    openExternalUrl: media.openExternalUrl,
    fetchLinkPreview: media.fetchLinkPreview,
    addMcpServer: extensions.addMcpServer,
    importExtension: extensions.importExtension,
    installBuiltInExtension: extensions.installBuiltInExtension,
    addMarketplaceSource: extensions.addMarketplaceSource,
    removeMarketplaceSource: extensions.removeMarketplaceSource,
    installMarketplaceExtension: extensions.installMarketplaceExtension,
    updateExtension: extensions.updateExtension,
    createSkill: extensions.createSkill,
    createRule: extensions.createRule,
    deleteExtension: extensions.deleteExtension,
    setExtensionEnabled: extensions.setExtensionEnabled,
    invokeExtensionAction: extensions.invokeExtensionAction,
    updateExtensionSettings: extensions.updateExtensionSettings,
    deleteMcpServer: extensions.deleteMcpServer,
    saveHookEntry: extensions.saveHookEntry,
    deleteHookEntry: extensions.deleteHookEntry,
    deleteSkill: extensions.deleteSkill,
    deleteRule: extensions.deleteRule,
    inspectMcpServer: extensions.inspectMcpServer,
    mcpAppReadResource: extensions.mcpAppReadResource,
    mcpAppCallTool: extensions.mcpAppCallTool,
    mcpAppUpdateModelContext: extensions.mcpAppUpdateModelContext,
    abortConversation: session.abortConversation,
    abortShell: session.abortShell,
    moveToBackground: session.moveToBackground,
    setLoopEnabled: session.setLoopEnabled,
    setSubagentViewerTarget: session.setSubagentViewerTarget,
    setApprovalLevel: session.setApprovalLevel,
    setPendingGitBranch: git.setPendingGitBranch,
    setWorkLocation: git.setWorkLocation,
    checkoutGitBranch: git.checkoutGitBranch,
    checkoutPaneGitBranch: git.checkoutPaneGitBranch,
    mergeWorktreeToMain: git.mergeWorktreeToMain,
    pushGitBranch: git.pushGitBranch,
    continueAssistantCompletion: session.continueAssistantCompletion,
    openSession: session.openSession,
    navigationDoodleVariant: session.navigationDoodleVariant,
    beginSplitPaneSession: session.beginSplitPaneSession,
    beginSideChatPaneSession: session.beginSideChatPaneSession,
    forkSessionIntoSideChat: session.forkSessionIntoSideChat,
    setVisiblePaneSessions: session.setVisiblePaneSessions,
    syncSplitPaneSessions: session.syncSplitPaneSessions,
    focusPaneSession: session.focusPaneSession,
    closeSplitPaneSession: session.closeSplitPaneSession,
    deleteSession: session.deleteSession,
    renameSession: session.renameSession,
    setSessionPinned: session.setSessionPinned,
    removeWorkspace: workspace.removeWorkspace,
    listWorkspaceFileReferenceSuggestions: workspace.listWorkspaceFileReferenceSuggestions,
    primeWorkspaceFileReferenceIndex: workspace.primeWorkspaceFileReferenceIndex,
    getWorkspaceFileReferenceIndex: workspace.getWorkspaceFileReferenceIndex,
    listWorkspaceExplorerChildren: workspace.listWorkspaceExplorerChildren,
    readGitWorkingTree: git.readGitWorkingTree,
    readGitHistory: git.readGitHistory,
    readGitCommitMessage: git.readGitCommitMessage,
    readWorkspaceTextFile: workspace.readWorkspaceTextFile,
    searchWorkspaceContent: workspace.searchWorkspaceContent,
    writeWorkspaceTextFile: workspace.writeWorkspaceTextFile,
    readHostTextFile: workspace.readHostTextFile,
    writeHostTextFile: workspace.writeHostTextFile,
    statHostTextFile: workspace.statHostTextFile,
    resetSession: session.resetSession,
    rewindAndSubmitMessage: session.rewindAndSubmitMessage,
    forkSession: session.forkSession,
    reorderQueuedUserTurn: session.reorderQueuedUserTurn,
    sendQueuedUserTurnNow: session.sendQueuedUserTurnNow,
    removeQueuedUserTurn: session.removeQueuedUserTurn,
    saveSettingsPatch,
    revokeRemoteControlDevice: remoteControl.revokeRemoteControlDevice,
    pairRemoteControl: remoteControl.pairRemoteControl,
    approveRemoteControlPairing: remoteControl.approveRemoteControlPairing,
    rejectRemoteControlPairing: remoteControl.rejectRemoteControlPairing,
    cancelRemoteControlPairing: remoteControl.cancelRemoteControlPairing,
    sendMessage: session.sendMessage,
    submitStartImplementing: session.submitStartImplementing,
    skipQuestions: session.skipQuestions,
    submitApproval: session.submitApproval,
    replyWorkspaceCapabilityTrust: workspace.replyWorkspaceCapabilityTrust,
    resolveExtensionUi: extensions.resolveExtensionUi,
    requestExtensionUiGrant: extensions.requestExtensionUiGrant,
    replyExtensionHostRequest: extensions.replyExtensionHostRequest,
    getWorkspaceToolTabs: extensions.getWorkspaceToolTabs,
    syncWorkspaceToolTabs: extensions.syncWorkspaceToolTabs,
    subscribeWorkspaceToolTabsUpdates: extensions.subscribeWorkspaceToolTabsUpdates,
    invokeExtensionTabRequest: extensions.invokeExtensionTabRequest,
    invokeExtensionViewRequest: extensions.invokeExtensionViewRequest,
    openExtensionLink: extensions.openExtensionLink,
    setExtensionTabChrome: extensions.setExtensionTabChrome,
    subscribeExtensionTabEvents: extensions.subscribeExtensionTabEvents,
    invokeExtensionWebView: extensions.invokeExtensionWebView,
    subscribeExtensionWebViewEvents: extensions.subscribeExtensionWebViewEvents,
    submitQuestions: session.submitQuestions,
  };
}
