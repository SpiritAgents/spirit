import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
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
import { emptyModelRef } from "@spiritagent/ui/model-picker";
import { setWebClientViewingSessionId } from "@/adapters/web";
import type { SettingsFormState } from "@/components/settings/types";
import { createComposerDraftStore, type ComposerDraftStore } from "@/hooks/composer-draft-store";
import { settingsFormStateEqual } from "@/hooks/desktop-runtime-settings";
import { useHostApi } from "@/hooks/useHostApi";
import type { HostApi } from "@/host-api";
import {
  buildPaneComposerDraftKey,
  readComposerDraft,
  writeComposerDraft,
} from "@/lib/composer-draft-store";
import { showDesktopErrorToast } from "@/lib/desktop-error-toast";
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

function copySettingsField<K extends keyof SettingsFormState>(
  target: SettingsFormState,
  source: SettingsFormState,
  key: K,
): void {
  target[key] = source[key];
}

function confirmedSettingsFromSnapshot(
  effectiveNext: DesktopSnapshot,
  next: DesktopSnapshot,
): SettingsFormState {
  return {
    activeModel: effectiveNext.config.activeModel,
    imageGenerationModel: effectiveNext.config.imageGenerationModel,
    videoGenerationModel: effectiveNext.config.videoGenerationModel,
    secondaryLanguageModel: effectiveNext.config.secondaryLanguageModel,
    uiLocale: next.config.uiLocale ?? getStoredLanguagePreference(),
    translucency: parseTranslucencyPreference(next.config.translucency),
    systemNotifications: next.config.systemNotifications !== false,
    trayIcon: next.config.trayIcon !== false,
    onboardingCompleted: next.config.onboardingCompleted === true,
    agentMode: (effectiveNext.config.agentMode ?? "agent") as DesktopAgentMode,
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
}

export function useDesktopRuntime(): DesktopRuntime {
  const { api, error: hostError, kind, ready: hostReady } = useHostApi();
  const [snapshot, setSnapshot] = useState<DesktopSnapshot | null>(null);
  const [webViewingSessionId, setWebViewingSessionId] = useState("");
  const [runtimeError, setRuntimeErrorState] = useState("");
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
  const [questionError, setQuestionErrorState] = useState("");
  const [settings, setSettingsState] = useState<SettingsFormState>({
    activeModel: emptyModelRef(),
    imageGenerationModel: undefined,
    videoGenerationModel: undefined,
    secondaryLanguageModel: undefined,
    uiLocale: getStoredLanguagePreference(),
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
  const [busyAction, setBusyActionState] = useState<BusyAction>("");
  const [paneWorkspaceBusySessionId, setPaneWorkspaceBusySessionIdState] = useState<string | null>(
    null,
  );
  const [paneSendBusySessionId, setPaneSendBusySessionId] = useState<string | null>(null);
  const [sessions, setSessionsState] = useState<SessionListItem[]>([]);
  const [sessionsLoadError, setSessionsLoadError] = useState(false);
  const sessionsRef = useRef<SessionListItem[]>(sessions);
  const [unseenCompletedSessionIds, setUnseenCompletedSessionIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const sessionsBusySnapshotRef = useRef<Map<string, boolean>>(new Map());
  const sessionListRevisionRef = useRef<number | undefined>(undefined);
  const [questionDrafts, setQuestionDraftsState] = useState<Record<string, QuestionDraft>>({});
  const [composerLocalFileAttachments, setComposerLocalFileAttachmentsState] = useState<
    ComposerLocalFileAttachmentView[]
  >([]);
  const [agentModeChipDismissed, setAgentModeChipDismissedState] = useState(false);
  const agentModeChipDismissedRef = useRef(false);
  const sessionNavigationGenerationRef = useRef(0);
  const busyActionRef = useRef<BusyAction>("");
  const paneWorkspaceBusySessionIdRef = useRef<string | null>(null);
  const settingsRef = useRef(settings);
  const confirmedSettingsRef = useRef(settings);
  const snapshotRef = useRef<DesktopSnapshot | null>(null);
  const webViewingSessionIdRef = useRef("");
  const mountedRef = useRef(true);
  const activeApiRef = useRef<HostApi | null>(api);
  const autoBootstrapRef = useRef<{ api: HostApi; promise: Promise<boolean> } | null>(null);
  const scheduleDraftPersistRef = useRef<(() => void) | null>(null);
  const draftDirtySessionKeyRef = useRef<string | null>(null);
  const refreshSessionsSeqRef = useRef(0);
  const settingsSaveSeqRef = useRef(0);
  const settingsSaveChainRef = useRef<Promise<void>>(Promise.resolve());
  const settingsFieldSaveSeqRef = useRef<Map<keyof SettingsFormState, number>>(new Map());
  const settingsInFlightCountsRef = useRef<Map<keyof SettingsFormState, number>>(new Map());
  /** Settings patches accumulated while the Host API is not ready, persisted in one go once the api is available. */
  const pendingSettingsPatchRef = useRef<Partial<SettingsFormState>>({});
  const sessionUiCacheRef = useRef(new Map<string, SessionUiState>());
  const pendingSessionNavigationRef = useRef<PendingSessionNavigation | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const setRuntimeError = useCallback((message: string) => {
    setRuntimeErrorState(message);
    if (message.trim()) {
      showDesktopErrorToast(message, "desktop-runtime-error");
    }
  }, []);

  const setQuestionError = useCallback((message: string) => {
    setQuestionErrorState(message);
    if (message.trim()) {
      showDesktopErrorToast(message, "question-error");
    }
  }, []);

  const setBusyAction = useCallback((next: SetStateAction<BusyAction>) => {
    const resolved = typeof next === "function" ? next(busyActionRef.current) : next;
    busyActionRef.current = resolved;
    setBusyActionState(resolved);
  }, []);

  const setPaneWorkspaceBusySessionId = useCallback((next: SetStateAction<string | null>) => {
    const resolved =
      typeof next === "function" ? next(paneWorkspaceBusySessionIdRef.current) : next;
    paneWorkspaceBusySessionIdRef.current = resolved;
    setPaneWorkspaceBusySessionIdState(resolved);
  }, []);

  const setAgentModeChipDismissedInternal = useCallback((next: SetStateAction<boolean>) => {
    const resolved = typeof next === "function" ? next(agentModeChipDismissedRef.current) : next;
    agentModeChipDismissedRef.current = resolved;
    setAgentModeChipDismissedState(resolved);
  }, []);

  const sessionUiKey = useCallback(
    (sessionKey: string | undefined) => sessionKey?.trim() || "",
    [],
  );

  const markCurrentSessionDraftDirty = useCallback(() => {
    const activeSession = snapshotRef.current?.activeSession;
    if (!activeSession || activeSession.readOnly) {
      return;
    }
    const key = sessionUiKey(activeSession.sessionId);
    if (!key) {
      return;
    }
    draftDirtySessionKeyRef.current = key;
    scheduleDraftPersistRef.current?.();
  }, [sessionUiKey]);

  const setAgentModeChipDismissed = useCallback(
    (next: SetStateAction<boolean>) => {
      setAgentModeChipDismissedInternal(next);
      markCurrentSessionDraftDirty();
    },
    [markCurrentSessionDraftDirty, setAgentModeChipDismissedInternal],
  );

  const setSettings = useCallback((next: SetStateAction<SettingsFormState>) => {
    const resolved = typeof next === "function" ? next(settingsRef.current) : next;
    if (resolved === settingsRef.current) {
      return;
    }
    settingsRef.current = resolved;
    setSettingsState(resolved);
  }, []);

  const updateSessions = useCallback((next: SetStateAction<SessionListItem[]>) => {
    const resolved = typeof next === "function" ? next(sessionsRef.current) : next;
    if (resolved === sessionsRef.current) {
      return;
    }
    sessionsRef.current = resolved;
    setSessionsState(resolved);
  }, []);

  const setQuestionDrafts = useCallback(
    (next: SetStateAction<Record<string, QuestionDraft>>) => {
      setQuestionDraftsState(next);
      markCurrentSessionDraftDirty();
    },
    [markCurrentSessionDraftDirty],
  );

  const setComposerLocalFileAttachments = useCallback(
    (next: SetStateAction<ComposerLocalFileAttachmentView[]>) => {
      setComposerLocalFileAttachmentsState(next);
      markCurrentSessionDraftDirty();
    },
    [markCurrentSessionDraftDirty],
  );

  const advanceSessionNavigationGeneration = useCallback(() => {
    const next = sessionNavigationGenerationRef.current + 1;
    sessionNavigationGenerationRef.current = next;
    return next;
  }, []);

  const syncWebViewingSessionId = useCallback(
    (sessionId: string | undefined, options?: { allowClear?: boolean }) => {
      const trimmed = sessionId?.trim() ?? "";
      if (!trimmed && !options?.allowClear) {
        return;
      }
      webViewingSessionIdRef.current = trimmed;
      setWebClientViewingSessionId(trimmed);
      setWebViewingSessionId(trimmed);
    },
    [],
  );

  const resetComposerAfterSend = useCallback(
    (agentMode: DesktopAgentMode, options?: { loopEnabled?: boolean }) => {
      const loopEnabled =
        options?.loopEnabled ?? snapshotRef.current?.conversation.loopEnabled === true;
      const segments = buildPostSendComposerSegments(agentMode, loopEnabled);
      const key = sessionUiKey(snapshotRef.current?.activeSession?.sessionId);

      setComposerSegments(segments);
      draftDirtySessionKeyRef.current = null;
      setComposerLocalFileAttachmentsState([]);
      setAgentModeChipDismissedInternal(false);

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
    [sessionUiKey, setAgentModeChipDismissedInternal, setComposerSegments],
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
      if (draftDirtySessionKeyRef.current === key) {
        draftDirtySessionKeyRef.current = null;
      }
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
        draftDirtySessionKeyRef.current = null;
        setQuestionDraftsState({});
        setComposerLocalFileAttachmentsState([]);
        setAgentModeChipDismissedInternal(false);
        setQuestionErrorState("");
        return;
      }
      const cached = sessionUiCacheRef.current.get(key);
      if (cached) {
        setComposerSegments(cached.composerSegments);
        draftDirtySessionKeyRef.current = null;
        setQuestionDraftsState(cached.questionDrafts);
        setComposerLocalFileAttachmentsState(attachmentsFromPaths(cached.localFilePaths));
        setAgentModeChipDismissedInternal(cached.agentModeChipDismissed ?? false);
        setQuestionErrorState("");
        return;
      }
      const stored = readComposerDraft(key);
      setComposerSegments(stored?.segments ?? emptySegments());
      draftDirtySessionKeyRef.current = null;
      setQuestionDraftsState({});
      setComposerLocalFileAttachmentsState(attachmentsFromPaths(stored?.localFilePaths ?? []));
      setAgentModeChipDismissedInternal(false);
      setQuestionErrorState("");
    },
    [sessionUiKey, setAgentModeChipDismissedInternal, setComposerSegments],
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
      draftDirtySessionKeyRef.current = null;
      setComposerLocalFileAttachmentsState([]);
      setAgentModeChipDismissedInternal(false);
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
    [sessionUiKey, setAgentModeChipDismissedInternal, setComposerSegments],
  );

  const setComposerFromPlain = useCallback(
    (text: string) => {
      setComposerSegments(syncSegmentsFromExternalValue(emptySegments(), text));
    },
    [setComposerSegments],
  );

  const isDraftPersistBlocked =
    busyAction === "bootstrap" ||
    busyAction === "session" ||
    busyAction === "session-mutation" ||
    busyAction === "fork" ||
    busyAction === "reset" ||
    snapshot?.activeSession?.readOnly === true;
  const activeDraftSessionKey = isDraftPersistBlocked
    ? ""
    : sessionUiKey(snapshot?.activeSession?.sessionId);

  const persistCurrentSessionDraft = useEffectEvent((key: string) => {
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
    if (draftDirtySessionKeyRef.current === key) {
      draftDirtySessionKeyRef.current = null;
    }
  });

  useEffect(() => {
    return composerDraftStore.subscribe(markCurrentSessionDraftDirty);
  }, [composerDraftStore, markCurrentSessionDraftDirty]);

  useEffect(() => {
    if (!activeDraftSessionKey) {
      scheduleDraftPersistRef.current = null;
      return;
    }

    let timeout: number | undefined;
    const schedulePersist = () => {
      if (timeout !== undefined) {
        window.clearTimeout(timeout);
      }
      timeout = window.setTimeout(() => {
        timeout = undefined;
        persistCurrentSessionDraft(activeDraftSessionKey);
      }, COMPOSER_DRAFT_PERSIST_DEBOUNCE_MS);
    };

    scheduleDraftPersistRef.current = schedulePersist;
    if (draftDirtySessionKeyRef.current === activeDraftSessionKey) {
      schedulePersist();
    }

    return () => {
      if (scheduleDraftPersistRef.current === schedulePersist) {
        scheduleDraftPersistRef.current = null;
      }
      if (timeout !== undefined) {
        window.clearTimeout(timeout);
      }
    };
  }, [activeDraftSessionKey]);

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

  const applySessionList = useCallback(
    (list: SessionListItem[]) => {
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

      setSessionsLoadError(false);
      updateSessions(list);
    },
    [updateSessions],
  );

  const refreshSessions = useCallback(async () => {
    if (!api || !mountedRef.current) {
      return;
    }
    const seq = ++refreshSessionsSeqRef.current;
    try {
      const list = await api.listSessions();
      if (!mountedRef.current || seq !== refreshSessionsSeqRef.current) {
        return;
      }
      applySessionList(list);
    } catch {
      if (!mountedRef.current || seq !== refreshSessionsSeqRef.current) {
        return;
      }
      sessionsBusySnapshotRef.current = new Map();
      setSessionsLoadError(true);
      updateSessions([]);
    }
  }, [api, applySessionList, updateSessions]);

  const applySnapshot = useCallback(
    (next: DesktopSnapshot, options?: ApplySnapshotOptions) => {
      if (paneWorkspaceBusySessionIdRef.current && !options?.fromPaneWorkspaceSwitch) {
        return;
      }

      if (
        options?.navGeneration === undefined &&
        (busyActionRef.current === "session" ||
          busyActionRef.current === "session-mutation" ||
          busyActionRef.current === "fork" ||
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

      const previous = snapshotRef.current;
      if (
        previous &&
        !options?.fromLocaleCommit &&
        next.snapshotEpoch === previous.snapshotEpoch &&
        next.snapshotRevision !== undefined &&
        previous.snapshotRevision !== undefined &&
        next.snapshotRevision < previous.snapshotRevision
      ) {
        return;
      }
      if (
        previous &&
        next.activeSession?.sessionId === previous.activeSession?.sessionId &&
        next.conversation.revision < previous.conversation.revision
      ) {
        return;
      }

      let effectiveNext = next;
      if (isRemoteWebHostClient(api?.kind)) {
        const viewingSessionId = webViewingSessionIdRef.current.trim();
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
      if (!options?.fromLocaleCommit && localeSwitchInFlightRef.current > 0 && previous) {
        effectiveNext = {
          ...effectiveNext,
          extensionsList: previous.extensionsList,
          marketplaceCatalogs: previous.marketplaceCatalogs,
          marketplaceCatalogAll: previous.marketplaceCatalogAll,
        };
      }
      // A live push can follow the navigation response before React commits. It must
      // compare against the accepted foreground session and revision immediately.
      snapshotRef.current = effectiveNext;
      setSnapshot(effectiveNext);
      updateSessions((current) => {
        const patched = patchActiveSessionSnapshotInList(current, effectiveNext);
        return patched ?? current;
      });
      const nextRuntimeError = effectiveNext.runtimeError ?? "";
      const prevSnapshotRuntimeError = previous?.runtimeError ?? "";
      setRuntimeErrorState(nextRuntimeError);
      if (nextRuntimeError.trim() && nextRuntimeError !== prevSnapshotRuntimeError) {
        showDesktopErrorToast(nextRuntimeError, "desktop-runtime-error");
      }
      setSettings((current) => {
        const isFieldInFlight = (field: keyof SettingsFormState): boolean =>
          (settingsInFlightCountsRef.current.get(field) ?? 0) > 0;
        const preserveIfInFlight = <K extends keyof SettingsFormState>(
          field: K,
          incoming: SettingsFormState[K],
        ): SettingsFormState[K] => (isFieldInFlight(field) ? current[field] : incoming);
        const configAgentMode = (effectiveNext.config.agentMode ?? "agent") as DesktopAgentMode;
        // While a turn is in flight, poll may still carry the old config.agentMode; do not overwrite the optimistic agentMode set by saveSettingsPatch after the user dismissed the Chip.
        const turnInFlight =
          effectiveNext.conversation.isBusy === true || busyActionRef.current === "send";
        const chipDismissed = agentModeChipDismissedRef.current;
        let agentMode: DesktopAgentMode =
          (turnInFlight || isFieldInFlight("agentMode")) && current.agentMode !== configAgentMode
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
        const translucency = preserveIfInFlight("translucency", snapshotTranslucency);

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
        } else if (isFieldInFlight("uiLocale")) {
          uiLocale = current.uiLocale;
        }

        const confirmedFromSnapshot = confirmedSettingsFromSnapshot(effectiveNext, next);
        confirmedSettingsRef.current = confirmedFromSnapshot;

        const nextSettings: SettingsFormState = {
          activeModel: preserveIfInFlight("activeModel", effectiveNext.config.activeModel),
          imageGenerationModel: preserveIfInFlight(
            "imageGenerationModel",
            effectiveNext.config.imageGenerationModel,
          ),
          videoGenerationModel: preserveIfInFlight(
            "videoGenerationModel",
            effectiveNext.config.videoGenerationModel,
          ),
          secondaryLanguageModel: preserveIfInFlight(
            "secondaryLanguageModel",
            effectiveNext.config.secondaryLanguageModel,
          ),
          uiLocale,
          translucency,
          systemNotifications: preserveIfInFlight(
            "systemNotifications",
            next.config.systemNotifications !== false,
          ),
          trayIcon: preserveIfInFlight("trayIcon", next.config.trayIcon !== false),
          onboardingCompleted: preserveIfInFlight(
            "onboardingCompleted",
            next.config.onboardingCompleted === true,
          ),
          agentMode,
          webHostEnabled: preserveIfInFlight("webHostEnabled", next.remoteControl.config.enabled),
          webHostHost: preserveIfInFlight("webHostHost", next.remoteControl.config.host),
          webHostPort: preserveIfInFlight("webHostPort", next.remoteControl.config.port),
          dreamEnabled: preserveIfInFlight("dreamEnabled", next.dreams.settings.enabled),
          dreamDebugMode: preserveIfInFlight("dreamDebugMode", next.dreams.settings.debugMode),
          lspEnabled: preserveIfInFlight("lspEnabled", next.lsp.userEnabled),
          codeCompletionEnabled: preserveIfInFlight(
            "codeCompletionEnabled",
            next.codeCompletion.userEnabled,
          ),
          commitAttributionEnabled: preserveIfInFlight(
            "commitAttributionEnabled",
            next.attribution.commitEnabled,
          ),
          prAttributionEnabled: preserveIfInFlight(
            "prAttributionEnabled",
            next.attribution.prEnabled,
          ),
          webFetchEnabled: preserveIfInFlight(
            "webFetchEnabled",
            next.webToolExposure.webFetchEnabled,
          ),
        };
        return settingsFormStateEqual(current, nextSettings) ? current : nextSettings;
      });
      const nextSessionListRevision = effectiveNext.sessionListRevision;
      const shouldRefreshForRevision =
        !options?.skipSessionListRefresh &&
        nextSessionListRevision !== undefined &&
        sessionListRevisionRef.current !== nextSessionListRevision;
      if (nextSessionListRevision !== undefined) {
        sessionListRevisionRef.current = nextSessionListRevision;
      }
      if (shouldRefreshForRevision) {
        void refreshSessions();
      }
    },
    [api?.kind, refreshSessions, setSettings, updateSessions],
  );

  const pendingQuestions = snapshot?.conversation.pendingQuestions ?? null;
  const pendingQuestionsKey = pendingQuestions
    ? `${pendingQuestions.requestId ?? ""}::${pendingQuestions.toolCallId}`
    : null;
  const [prevPendingQuestionsKey, setPrevPendingQuestionsKey] = useState<string | null>(
    pendingQuestionsKey,
  );

  if (prevPendingQuestionsKey !== pendingQuestionsKey) {
    setPrevPendingQuestionsKey(pendingQuestionsKey);
    if (questionError) {
      setQuestionErrorState("");
    }
  }

  if (!pendingQuestions) {
    if (Object.keys(questionDrafts).length > 0) {
      setQuestionDraftsState({});
    }
  } else {
    const next: Record<string, QuestionDraft> = {};
    for (const question of pendingQuestions.request.questions) {
      next[question.id] = questionDrafts[question.id] ?? emptyQuestionDraft();
    }
    const keys = Object.keys(next);
    const changed =
      keys.length !== Object.keys(questionDrafts).length ||
      keys.some((key) => questionDrafts[key] !== next[key]);
    if (changed) {
      setQuestionDraftsState(next);
    }
  }

  const updateQuestionDraft = useCallback(
    (questionId: string, updater: (draft: QuestionDraft) => QuestionDraft) => {
      setQuestionErrorState("");
      setQuestionDrafts((current) => ({
        ...current,
        [questionId]: updater(current[questionId] ?? emptyQuestionDraft()),
      }));
    },
    [setQuestionDrafts],
  );

  const trackInFlightSettingsFields = useCallback(
    (fields: readonly (keyof SettingsFormState)[], saveSeq: number) => {
      for (const field of fields) {
        settingsFieldSaveSeqRef.current.set(field, saveSeq);
        settingsInFlightCountsRef.current.set(
          field,
          (settingsInFlightCountsRef.current.get(field) ?? 0) + 1,
        );
      }
      let released = false;
      return () => {
        if (released) {
          return;
        }
        released = true;
        for (const field of fields) {
          const nextCount = (settingsInFlightCountsRef.current.get(field) ?? 0) - 1;
          if (nextCount > 0) {
            settingsInFlightCountsRef.current.set(field, nextCount);
          } else {
            settingsInFlightCountsRef.current.delete(field);
          }
        }
      };
    },
    [],
  );

  const rollbackSettingsFields = useCallback(
    (saveSeq: number, fields: readonly (keyof SettingsFormState)[]) => {
      const fieldsToRestore = fields.filter(
        (field) => settingsFieldSaveSeqRef.current.get(field) === saveSeq,
      );
      if (fieldsToRestore.length === 0) {
        return false;
      }
      const confirmed = confirmedSettingsRef.current;
      const restore = (current: SettingsFormState): SettingsFormState => {
        const next = { ...current };
        for (const field of fieldsToRestore) {
          copySettingsField(next, confirmed, field);
        }
        return next;
      };
      setSettings(restore);
      return true;
    },
    [setSettings],
  );

  const enqueueSerializedSettingsSave = useCallback(
    (
      patch: Partial<SettingsFormState>,
      trackedFields: readonly (keyof SettingsFormState)[],
      saveSeq: number,
      releaseInFlight: () => void,
    ): Promise<boolean> => {
      if (!api) {
        releaseInFlight();
        return Promise.resolve(true);
      }

      const runSave = settingsSaveChainRef.current.then(async (): Promise<boolean> => {
        if (!mountedRef.current) {
          releaseInFlight();
          return true;
        }
        const base = confirmedSettingsRef.current;
        const nextActiveModel = patch.activeModel ?? base.activeModel;
        const payload: SettingsFormState = {
          ...base,
          ...patch,
          activeModel: nextActiveModel,
        };
        try {
          const next = await api.updateConfig(
            updateConfigFromSettingsForm(payload, {
              enabled: payload.webHostEnabled,
              host: payload.webHostHost,
              port: payload.webHostPort,
            }),
          );
          releaseInFlight();
          if (!mountedRef.current) {
            return true;
          }
          confirmedSettingsRef.current = confirmedSettingsFromSnapshot(next, next);
          if (saveSeq === settingsSaveSeqRef.current) {
            applySnapshot(next);
            setRuntimeError("");
          }
          return true;
        } catch (error) {
          releaseInFlight();
          if (mountedRef.current) {
            const rolledBack = rollbackSettingsFields(saveSeq, trackedFields);
            if (rolledBack || saveSeq === settingsSaveSeqRef.current) {
              setRuntimeError(describeError(error));
            }
          }
          return false;
        } finally {
          releaseInFlight();
        }
      });

      settingsSaveChainRef.current = runSave.then(
        () => undefined,
        () => undefined,
      );
      return runSave;
    },
    [api, applySnapshot, rollbackSettingsFields, setRuntimeError],
  );

  const setActiveModel = useCallback(
    (modelRef: ModelRef) => {
      const currentSnapshot = snapshotRef.current ?? snapshot;
      if (!currentSnapshot) {
        return;
      }
      const prev = settingsRef.current;
      const next: SettingsFormState = {
        ...prev,
        activeModel: modelRef,
      };
      setSettings(next);

      if (!api) {
        return;
      }

      const trackedFields: (keyof SettingsFormState)[] = ["activeModel"];
      const saveSeq = ++settingsSaveSeqRef.current;
      const releaseInFlight = trackInFlightSettingsFields(trackedFields, saveSeq);
      void enqueueSerializedSettingsSave(
        { activeModel: modelRef },
        trackedFields,
        saveSeq,
        releaseInFlight,
      );
    },
    [api, enqueueSerializedSettingsSave, setSettings, snapshot, trackInFlightSettingsFields],
  );

  const saveSettingsPatch = useCallback(
    async (patch: Partial<SettingsFormState>): Promise<boolean> => {
      const prev = settingsRef.current;
      const nextActiveModel = patch.activeModel ?? prev.activeModel;
      const s = {
        ...prev,
        ...patch,
        activeModel: nextActiveModel,
      };
      setSettings(s);

      if (!api) {
        pendingSettingsPatchRef.current = { ...pendingSettingsPatchRef.current, ...patch };
        return true;
      }

      const trackedFields = Object.keys(patch) as (keyof SettingsFormState)[];
      const saveSeq = ++settingsSaveSeqRef.current;
      const releaseInFlight = trackInFlightSettingsFields(trackedFields, saveSeq);
      return enqueueSerializedSettingsSave(patch, trackedFields, saveSeq, releaseInFlight);
    },
    [api, enqueueSerializedSettingsSave, setSettings, trackInFlightSettingsFields],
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
      advanceSessionNavigationGeneration,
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
      advanceSessionNavigationGeneration,
      api,
      applyComposerSeed,
      applySessionList,
      applySnapshot,
      refreshSessions,
      resetComposerAfterSend,
      restoreSessionUi,
      setBusyAction,
      setPaneWorkspaceBusySessionId,
      setQuestionError,
      setRuntimeError,
      setSettings,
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
  const { markProviderSnapshotSynced, refreshProviders } = providers;

  const runBootstrap = useCallback(
    async (request?: BootstrapRequest): Promise<boolean> => {
      if (!api) {
        return false;
      }
      const host = api;
      const isStale = () => !mountedRef.current || activeApiRef.current !== host;

      setBusyAction("bootstrap");
      try {
        const locale = request?.locale ?? i18n.resolvedLanguage ?? i18n.language;
        const next = await host.bootstrap({ ...request, locale });
        if (isStale()) {
          return false;
        }
        if (isRemoteWebHostClient(host.kind)) {
          syncWebViewingSessionId(next.activeSession?.sessionId);
        }
        await refreshProviders(locale, isStale);
        if (isStale()) {
          return false;
        }
        markProviderSnapshotSynced(host, next);
        applySnapshot(next, { skipSessionListRefresh: true });
        restoreSessionUi(snapshotRef.current ?? next);
        setRuntimeError("");
        setWebHostAuthRequired(false);
        void refreshSessions();
        return true;
      } catch (error) {
        if (isStale()) {
          return false;
        }
        if (isRemoteWebHostClient(host.kind) && isWebHostAuthError(error)) {
          setWebHostAuthRequired(true);
          setRuntimeError("");
        } else {
          setWebHostAuthRequired(false);
          setRuntimeError(describeError(error));
        }
        return false;
      } finally {
        if (!isStale()) {
          setBusyAction("");
        }
      }
    },
    [
      api,
      applySnapshot,
      markProviderSnapshotSynced,
      refreshProviders,
      refreshSessions,
      restoreSessionUi,
      setBusyAction,
      setRuntimeError,
      syncWebViewingSessionId,
    ],
  );

  const bootstrap = useCallback(
    async (request?: BootstrapRequest): Promise<void> => {
      await runBootstrap(request);
    },
    [runBootstrap],
  );

  const startAutoBootstrap = useEffectEvent(() => runBootstrap());
  const flushPendingSettingsPatch = useEffectEvent(async () => {
    const pending = pendingSettingsPatchRef.current;
    if (Object.keys(pending).length === 0) {
      return;
    }
    pendingSettingsPatchRef.current = {};
    await saveSettingsPatch(pending);
  });

  useEffect(() => {
    activeApiRef.current = api;
    if (!api) {
      return () => {
        if (activeApiRef.current === api) {
          activeApiRef.current = null;
        }
      };
    }

    let cancelled = false;
    let bootstrapPromise: Promise<boolean>;
    if (autoBootstrapRef.current?.api === api) {
      bootstrapPromise = autoBootstrapRef.current.promise;
    } else {
      sessionListRevisionRef.current = undefined;
      bootstrapPromise = startAutoBootstrap();
      autoBootstrapRef.current = { api, promise: bootstrapPromise };
    }

    void bootstrapPromise.then((ok) => {
      if (cancelled || !ok) {
        return;
      }
      void flushPendingSettingsPatch();
    });

    return () => {
      cancelled = true;
      if (activeApiRef.current === api) {
        activeApiRef.current = null;
      }
    };
  }, [api]);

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

  const hasBusySession = useMemo(
    () =>
      snapshot?.conversation.isBusy === true ||
      sessions.some((sessionItem) => sessionItem.isBusy === true),
    [sessions, snapshot?.conversation.isBusy],
  );

  useLiveUpdates({
    core,
    hasBusySession,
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
    sessionsLoadError,
    taskMenuItems: automations.taskMenuItems,
    unseenCompletedSessionIds,
    settings,
    snapshot,
    providerCatalog: providers.providerCatalog,
    providerInstances: providers.providerInstances,
    providerInstancesLoaded: providers.providerInstancesLoaded,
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
    providerManualModelsAdd: providers.providerManualModelsAdd,
    providerManualModelsRemove: providers.providerManualModelsRemove,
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
