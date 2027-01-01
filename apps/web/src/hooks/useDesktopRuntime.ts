import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { SetStateAction } from "react";
import {
  DEFAULT_TRANSLUCENCY,
  parseTranslucencyPreference,
} from "@spiritagent/api/lib/translucency";
import {
  emptySegments,
  syncSegmentsFromExternalValue,
  type ComposerLocalFileAttachmentView,
  type RichSegment,
} from "@spiritagent/ui/composer";
import { emptyModelRef } from "@spiritagent/ui/model-picker";
import type { SettingsFormState } from "@/components/settings/types";
import { createComposerDraftStore, type ComposerDraftStore } from "@/hooks/composer-draft-store";
import { settingsFormStateEqual } from "@/hooks/desktop-runtime-settings";
import { useHostApi } from "@/hooks/useHostApi";
import type { HostApi } from "@/host-api";
import {
  buildPaneComposerDraftKey,
  hasMeaningfulDraftSegments,
  matchesComposerDraft,
  readComposerDraft,
  resolvePaneComposerDraft,
  writeComposerDraft,
} from "@/lib/composer-draft-store";
import { showDesktopErrorToast } from "@/lib/desktop-error-toast";
import i18n, { getStoredLanguagePreference } from "@/lib/i18n";
import { resolvePaneCanSend } from "@/lib/pane-conversation-controls";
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
  isSessionNavigationAction,
  isWebHostAuthError,
  pathsFromComposerAttachments,
  persistSessionUiDraft,
  updateConfigFromSettingsForm,
  withApi,
  type ApplySnapshotOptions,
  type BusyAction,
  type PendingSessionNavigation,
  type QuestionDraft,
  type SessionUiState,
} from "./desktop-runtime/helpers";
import type { DesktopRuntime, DesktopRuntimeCore } from "./desktop-runtime/types";
import {
  collectProtectedSessionUiKeys,
  SessionUiLruCache,
} from "./desktop-runtime/session-ui-cache";
import { useExtensionRuntime } from "./desktop-runtime/use-extension-runtime";
import { useGitRuntime } from "./desktop-runtime/use-git-runtime";
import { useLiveUpdates } from "./desktop-runtime/use-live-updates";
import { useMediaPreviewRuntime } from "./desktop-runtime/use-media-preview-runtime";
import { useProviderRuntime } from "./desktop-runtime/use-provider-runtime";
import { useRemoteControlRuntime } from "./desktop-runtime/use-remote-control-runtime";
import { useSessionAttention } from "./desktop-runtime/use-session-attention";
import { useSessionRuntime } from "./desktop-runtime/use-session-runtime";
import {
  beginWorkspaceSwitch as startWorkspaceSwitch,
  createWorkspacePreviews,
  type PendingWorkspaceSwitches,
} from "./desktop-runtime/workspace-switch";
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

function confirmedSettingsFromSnapshot(next: DesktopSnapshot): SettingsFormState {
  return {
    activeModel: next.config.activeModel,
    uiLocale: next.config.uiLocale ?? getStoredLanguagePreference(),
    translucency: parseTranslucencyPreference(next.config.translucency),
    composerPredictions: next.config.composerPredictions !== false,
    systemNotifications: next.config.systemNotifications !== false,
    trayIcon: next.config.trayIcon !== false,
    onboardingCompleted: next.config.onboardingCompleted === true,
    webHostEnabled: next.remoteControl.config.enabled,
    webHostHost: next.remoteControl.config.host,
    webHostPort: next.remoteControl.config.port,
    dreamEnabled: next.dreams.settings.enabled,
    dreamDebugMode: next.dreams.settings.debugMode,
    lspEnabled: next.lsp.userEnabled,
    commitAttributionEnabled: next.attribution.commitEnabled,
    prAttributionEnabled: next.attribution.prEnabled,
    webFetchEnabled: next.webToolExposure.webFetchEnabled,
  };
}

interface BootstrapSessionList {
  api: HostApi;
  snapshot: DesktopSnapshot;
  live?: DesktopSnapshot;
  seq?: number;
  retry?: () => void;
}

function isSessionBlocked({ conversation }: DesktopSnapshot): boolean {
  return (
    conversation.isBusy &&
    (conversation.pendingToolApproval !== undefined || conversation.pendingQuestions !== undefined)
  );
}

function matchesSessionList(initial: DesktopSnapshot, live: DesktopSnapshot): boolean {
  return (
    initial.sessionListRevision !== undefined &&
    initial.sessionListRevision === live.sessionListRevision &&
    initial.snapshotEpoch === live.snapshotEpoch &&
    initial.workspaceRoot === live.workspaceRoot &&
    initial.activeSession?.sessionId === live.activeSession?.sessionId &&
    initial.activeSession?.displayName === live.activeSession?.displayName &&
    initial.conversation.isBusy === live.conversation.isBusy &&
    isSessionBlocked(initial) === isSessionBlocked(live) &&
    initial.dreams.settings.debugMode === live.dreams.settings.debugMode
  );
}

export function useDesktopRuntime(): DesktopRuntime {
  const { api, error: hostError, kind, ready: hostReady } = useHostApi();
  const [snapshot, setSnapshot] = useState<DesktopSnapshot | null>(null);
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
    uiLocale: getStoredLanguagePreference(),
    translucency: DEFAULT_TRANSLUCENCY,
    composerPredictions: true,
    systemNotifications: true,
    trayIcon: true,
    onboardingCompleted: false,
    webHostEnabled: false,
    webHostHost: "127.0.0.1",
    webHostPort: 7788,
    dreamEnabled: false,
    dreamDebugMode: false,
    lspEnabled: true,
    commitAttributionEnabled: true,
    prAttributionEnabled: true,
    webFetchEnabled: true,
  });
  const localeSwitchInFlightRef = useRef(0);
  const pendingUiLocaleRef = useRef<string | null>(null);
  const [busyAction, setBusyActionState] = useState<BusyAction>("");
  const [pendingWorkspaceSwitches, setPendingWorkspaceSwitches] =
    useState<PendingWorkspaceSwitches>(() => new Map());
  const [paneSendBusySessionId, setPaneSendBusySessionId] = useState<string | null>(null);
  const [pendingInitialSendKeys, setPendingInitialSendKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const initialSendCountsRef = useRef(new Map<string, number>());
  const [sessions, setSessionsState] = useState<SessionListItem[]>([]);
  const [sessionsLoadError, setSessionsLoadError] = useState(false);
  const sessionsRef = useRef<SessionListItem[]>(sessions);
  const { unseenCompletedSessionIds, acknowledgeSessionAttention, reconcileSessionAttention } =
    useSessionAttention();
  const sessionListRevisionRef = useRef<number | undefined>(undefined);
  const [questionDrafts, setQuestionDraftsState] = useState<Record<string, QuestionDraft>>({});
  const [composerLocalFileAttachments, setComposerLocalFileAttachmentsState] = useState<
    ComposerLocalFileAttachmentView[]
  >([]);
  const sessionNavigationGenerationRef = useRef(0);
  const busyActionRef = useRef<BusyAction>("");
  const workspaceSwitchesRef = useRef(pendingWorkspaceSwitches);
  const settingsRef = useRef(settings);
  const confirmedSettingsRef = useRef(settings);
  const snapshotRef = useRef<DesktopSnapshot | null>(null);
  const pendingNavigationPushRef = useRef<DesktopSnapshot | null>(null);
  const mountedRef = useRef(true);
  const activeApiRef = useRef<HostApi | null>(api);
  const autoBootstrapRef = useRef<{ api: HostApi; promise: Promise<boolean> } | null>(null);
  const scheduleDraftPersistRef = useRef<(() => void) | null>(null);
  const cancelScheduledDraftPersistRef = useRef<(() => void) | null>(null);
  const draftDirtySessionKeyRef = useRef<string | null>(null);
  const refreshSessionsSeqRef = useRef(0);
  const bootstrapSessionListRef = useRef<BootstrapSessionList | null>(null);
  const settingsSaveSeqRef = useRef(0);
  const settingsSaveChainRef = useRef<Promise<void>>(Promise.resolve());
  const settingsFieldSaveSeqRef = useRef<Map<keyof SettingsFormState, number>>(new Map());
  const settingsInFlightCountsRef = useRef<Map<keyof SettingsFormState, number>>(new Map());
  /** Settings patches accumulated while the Host API is not ready, persisted in one go once the api is available. */
  const pendingSettingsPatchRef = useRef<Partial<SettingsFormState>>({});
  const sessionUiCacheRef = useRef(new SessionUiLruCache<SessionUiState>());
  const pendingSessionNavigationRef = useRef<PendingSessionNavigation | null>(null);
  const pendingPaneModelSwitchesRef = useRef(new Map<string, Promise<boolean>>());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const beginInitialSend = useCallback((sessionId?: string) => {
    const key = sessionId?.trim() || "__active__";
    const nextCount = (initialSendCountsRef.current.get(key) ?? 0) + 1;
    initialSendCountsRef.current.set(key, nextCount);
    if (nextCount === 1) {
      setPendingInitialSendKeys((current) => {
        if (current.has(key)) return current;
        const next = new Set(current);
        next.add(key);
        return next;
      });
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const remaining = (initialSendCountsRef.current.get(key) ?? 0) - 1;
      if (remaining > 0) {
        initialSendCountsRef.current.set(key, remaining);
        return;
      }
      initialSendCountsRef.current.delete(key);
      if (!mountedRef.current) return;
      setPendingInitialSendKeys((current) => {
        if (!current.has(key)) return current;
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    };
  }, []);

  const isInitialSendPending = useCallback(
    (sessionId?: string) => pendingInitialSendKeys.has(sessionId?.trim() || "__active__"),
    [pendingInitialSendKeys],
  );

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
    if (!isSessionNavigationAction(resolved) && workspaceSwitchesRef.current.size === 0) {
      pendingNavigationPushRef.current = null;
    }
    busyActionRef.current = resolved;
    setBusyActionState(resolved);
  }, []);

  const updateWorkspaceSwitches = useCallback((next: PendingWorkspaceSwitches) => {
    // Live pushes can arrive before the selector renders its new selection.
    workspaceSwitchesRef.current = next;
    setPendingWorkspaceSwitches(next);
    if (!next.size && !isSessionNavigationAction(busyActionRef.current)) {
      pendingNavigationPushRef.current = null;
    }
  }, []);

  const [workspacePreview] = useState(createWorkspacePreviews);
  const beginWorkspaceSwitch = useCallback<DesktopRuntimeCore["beginWorkspaceSwitch"]>(
    (sessionId, target) =>
      startWorkspaceSwitch(
        sessionId,
        target,
        workspacePreview(snapshotRef.current, target, sessionId),
        () => workspaceSwitchesRef.current,
        updateWorkspaceSwitches,
      ),
    [updateWorkspaceSwitches, workspacePreview],
  );

  const sessionUiKey = useCallback(
    (sessionKey: string | undefined) => sessionKey?.trim() || "",
    [],
  );

  const getProtectedSessionUiKeys = useCallback(
    (extraKey?: string) =>
      collectProtectedSessionUiKeys({
        snapshot: snapshotRef.current,
        registeredPaneSessionIds: composerDraftStore.getRegisteredPaneSessionIds(),
        extraKey,
      }),
    [composerDraftStore],
  );

  const evictSessionUi = useCallback(
    (sessionId: string) => {
      const key = sessionUiKey(sessionId);
      if (!key) {
        return;
      }
      sessionUiCacheRef.current.delete(key);
      if (draftDirtySessionKeyRef.current === key) {
        draftDirtySessionKeyRef.current = null;
        cancelScheduledDraftPersistRef.current?.();
      }
      const cleared = { localFilePaths: [], composerSegments: emptySegments() };
      persistSessionUiDraft(key, cleared);
      const paneKey = buildPaneComposerDraftKey(key);
      if (paneKey) {
        writeComposerDraft(paneKey, { localFilePaths: [], segments: emptySegments() });
      }
    },
    [sessionUiKey],
  );

  const pruneSessionUiCache = useCallback(() => {
    sessionUiCacheRef.current.prune(getProtectedSessionUiKeys());
  }, [getProtectedSessionUiKeys]);

  const markCurrentSessionDraftDirty = useCallback(() => {
    const activeSession = snapshotRef.current?.activeSession;
    if (!activeSession) {
      return;
    }
    const key = sessionUiKey(activeSession.sessionId);
    if (!key) {
      return;
    }
    draftDirtySessionKeyRef.current = key;
    scheduleDraftPersistRef.current?.();
  }, [sessionUiKey]);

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
    if (workspaceSwitchesRef.current.size) updateWorkspaceSwitches(new Map());
    return next;
  }, [updateWorkspaceSwitches]);

  const clearSharedComposerDraft = useCallback<DesktopRuntime["clearSharedComposerDraft"]>(
    (inherited) => {
      const activeKey = sessionUiKey(snapshotRef.current?.activeSession?.sessionId);
      const key = inherited?.sessionId ?? activeKey;
      const cached = sessionUiCacheRef.current.peek(key);
      if (inherited) {
        // A pane may finish sending after navigation. Only consume the original
        // shared draft if neither this client nor another window edited it.
        const { draft } = inherited;
        if (!matchesComposerDraft(readComposerDraft(key), draft.segments, draft.localFilePaths))
          return;
        if (key === activeKey) {
          if (
            !matchesComposerDraft(
              draft,
              composerDraftStore.getSegments(),
              pathsFromComposerAttachments(composerLocalFileAttachments),
            )
          )
            return;
        } else if (
          cached &&
          !matchesComposerDraft(draft, cached.composerSegments, cached.localFilePaths)
        ) {
          return;
        }
      }
      const segments = emptySegments();
      if (key === activeKey) {
        setComposerSegments(segments);
        draftDirtySessionKeyRef.current = null;
        cancelScheduledDraftPersistRef.current?.();
        setComposerLocalFileAttachmentsState([]);
      }
      if (!key) return;
      const cleared = {
        composerSegments: segments,
        questionDrafts: cached?.questionDrafts ?? {},
        localFilePaths: [],
      };
      if (Object.keys(cleared.questionDrafts).length === 0) {
        sessionUiCacheRef.current.delete(key);
      } else {
        sessionUiCacheRef.current.set(key, cleared, getProtectedSessionUiKeys(key));
      }
      persistSessionUiDraft(key, cleared);
    },
    [
      composerDraftStore,
      composerLocalFileAttachments,
      getProtectedSessionUiKeys,
      sessionUiKey,
      setComposerSegments,
    ],
  );

  const stashSessionUi = useCallback(
    (targetSnapshot: Pick<DesktopSnapshot, "activeSession"> | null | undefined) => {
      const snapshotLike = targetSnapshot ?? snapshotRef.current;
      const key = sessionUiKey(snapshotLike?.activeSession?.sessionId);
      if (!key) {
        return;
      }
      const currentComposerSegments = composerDraftStore.getSegments();
      const state: SessionUiState = {
        composerSegments: currentComposerSegments,
        questionDrafts,
        localFilePaths: pathsFromComposerAttachments(composerLocalFileAttachments),
      };
      sessionUiCacheRef.current.set(key, state, getProtectedSessionUiKeys(key));
      persistSessionUiDraft(key, {
        localFilePaths: state.localFilePaths,
        composerSegments: state.composerSegments,
      });
      if (draftDirtySessionKeyRef.current === key) {
        draftDirtySessionKeyRef.current = null;
        cancelScheduledDraftPersistRef.current?.();
      }
    },
    [
      composerDraftStore,
      composerLocalFileAttachments,
      getProtectedSessionUiKeys,
      questionDrafts,
      sessionUiKey,
    ],
  );

  const restoreSessionUi = useCallback(
    (targetSnapshot: Pick<DesktopSnapshot, "activeSession"> | null | undefined) => {
      const snapshotLike = targetSnapshot ?? snapshotRef.current;
      const key = sessionUiKey(snapshotLike?.activeSession?.sessionId);
      if (!key) {
        setComposerSegments(emptySegments());
        draftDirtySessionKeyRef.current = null;
        setQuestionDraftsState({});
        setComposerLocalFileAttachmentsState([]);
        setQuestionErrorState("");
        return;
      }
      const cached = sessionUiCacheRef.current.get(key);
      if (cached) {
        setComposerSegments(cached.composerSegments);
        draftDirtySessionKeyRef.current = null;
        setQuestionDraftsState(cached.questionDrafts);
        setComposerLocalFileAttachmentsState(attachmentsFromPaths(cached.localFilePaths));
        setQuestionErrorState("");
        return;
      }
      const stored = readComposerDraft(key);
      setComposerSegments(stored?.segments ?? emptySegments());
      draftDirtySessionKeyRef.current = null;
      setQuestionDraftsState({});
      setComposerLocalFileAttachmentsState(attachmentsFromPaths(stored?.localFilePaths ?? []));
      setQuestionErrorState("");
    },
    [sessionUiKey, setComposerSegments],
  );

  const applyComposerSeed = useCallback(
    (seed: string, targetSnapshot: Pick<DesktopSnapshot, "activeSession">) => {
      const key = sessionUiKey(targetSnapshot.activeSession?.sessionId);
      if (!key) return false;
      const paneKey = buildPaneComposerDraftKey(key);
      const cached = sessionUiCacheRef.current.peek(key);
      // Reset can return the workspace's existing draft. Check both the shared
      // fallback and isolated pane before writing anything to the returned ID.
      if (
        (cached &&
          (cached.localFilePaths.length || hasMeaningfulDraftSegments(cached.composerSegments))) ||
        resolvePaneComposerDraft(paneKey, key)
      )
        return false;
      const seedSegments = syncSegmentsFromExternalValue(emptySegments(), seed);
      if (!composerDraftStore.trySeedPane(key, seedSegments)) return false;
      writeComposerDraft(paneKey, { localFilePaths: [], segments: seedSegments });
      return true;
    },
    [composerDraftStore, sessionUiKey],
  );

  const setComposerFromPlain = useCallback(
    (text: string) => {
      setComposerSegments(syncSegmentsFromExternalValue(emptySegments(), text));
    },
    [setComposerSegments],
  );

  const isDraftPersistBlocked =
    pendingWorkspaceSwitches.has(undefined) ||
    busyAction === "bootstrap" ||
    isSessionNavigationAction(busyAction);
  const activeDraftSessionKey = isDraftPersistBlocked
    ? ""
    : sessionUiKey(snapshot?.activeSession?.sessionId);

  const persistCurrentSessionDraft = useEffectEvent((key: string) => {
    const currentSegments = composerDraftStore.getSegments();
    const localFilePaths = pathsFromComposerAttachments(composerLocalFileAttachments);
    sessionUiCacheRef.current.set(
      key,
      {
        composerSegments: currentSegments,
        questionDrafts,
        localFilePaths,
      },
      getProtectedSessionUiKeys(key),
    );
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
      cancelScheduledDraftPersistRef.current = null;
      return;
    }

    let timeout: number | undefined;
    const cancelPersist = () => {
      if (timeout !== undefined) {
        window.clearTimeout(timeout);
        timeout = undefined;
      }
    };
    const schedulePersist = () => {
      cancelPersist();
      timeout = window.setTimeout(() => {
        timeout = undefined;
        if (draftDirtySessionKeyRef.current !== activeDraftSessionKey) {
          return;
        }
        persistCurrentSessionDraft(activeDraftSessionKey);
      }, COMPOSER_DRAFT_PERSIST_DEBOUNCE_MS);
    };

    scheduleDraftPersistRef.current = schedulePersist;
    cancelScheduledDraftPersistRef.current = cancelPersist;
    if (draftDirtySessionKeyRef.current === activeDraftSessionKey) {
      schedulePersist();
    }

    return () => {
      if (scheduleDraftPersistRef.current === schedulePersist) {
        scheduleDraftPersistRef.current = null;
      }
      if (cancelScheduledDraftPersistRef.current === cancelPersist) {
        cancelScheduledDraftPersistRef.current = null;
      }
      cancelPersist();
    };
  }, [activeDraftSessionKey]);

  const applySessionList = useCallback(
    (list: SessionListItem[]) => {
      reconcileSessionAttention(list);
      setSessionsLoadError(false);
      updateSessions(list);
    },
    [reconcileSessionAttention, updateSessions],
  );

  const refreshSessions = useCallback(async () => {
    if (!api || !mountedRef.current) {
      return;
    }
    const seq = ++refreshSessionsSeqRef.current;
    const startup = bootstrapSessionListRef.current;
    const live = snapshotRef.current;
    if (startup?.api === api && live && matchesSessionList(startup.snapshot, live)) {
      // Even if a title or activity flag later reverts, the host can sample
      // the intermediate state. Reuse this read only for the same live snapshot.
      startup.live = live;
      startup.seq = seq;
    }
    try {
      const list = await api.listSessions();
      if (!mountedRef.current || seq !== refreshSessionsSeqRef.current) {
        return;
      }
      if (startup?.seq === seq && startup.retry && startup.live !== snapshotRef.current) {
        startup.retry();
        return;
      }
      applySessionList(list);
    } catch {
      if (!mountedRef.current || seq !== refreshSessionsSeqRef.current) {
        return;
      }
      if (startup?.seq === seq) {
        startup.seq = undefined;
        if (startup.retry) {
          startup.retry();
          return;
        }
      }
      setSessionsLoadError(true);
      updateSessions([]);
    }
  }, [api, applySessionList, updateSessions]);

  const applySnapshot = useCallback(
    (next: DesktopSnapshot, options?: ApplySnapshotOptions) => {
      if (
        options?.navGeneration !== undefined &&
        options.navGeneration !== sessionNavigationGenerationRef.current
      ) {
        return;
      }

      if (
        (workspaceSwitchesRef.current.size > 0 && !options?.fromWorkspaceSwitch) ||
        (isSessionNavigationAction(busyActionRef.current) && options?.navGeneration === undefined)
      ) {
        // Extension warmup can finish before the navigation response reaches the
        // renderer. A later conversation delta cannot restore a dropped full push.
        const buffered = pendingNavigationPushRef.current;
        if (
          options?.fromFullPush &&
          next.snapshotRevision !== undefined &&
          (buffered?.snapshotEpoch !== next.snapshotEpoch ||
            buffered?.snapshotRevision === undefined ||
            next.snapshotRevision > buffered.snapshotRevision)
        ) {
          pendingNavigationPushRef.current = next;
        }
        return;
      }

      const pending = pendingNavigationPushRef.current;
      pendingNavigationPushRef.current = null;
      if (
        pending &&
        pending.snapshotEpoch !== undefined &&
        pending.snapshotEpoch === next.snapshotEpoch &&
        pending.snapshotRevision !== undefined &&
        next.snapshotRevision !== undefined &&
        pending.snapshotRevision > next.snapshotRevision &&
        pending.activeSession?.sessionId === next.activeSession?.sessionId &&
        pending.workspaceRoot === next.workspaceRoot &&
        pending.conversation.revision >= next.conversation.revision
      ) {
        next = pending;
      }
      const previous = snapshotRef.current;
      if (
        options?.fromLocaleCommit &&
        previous &&
        (next.snapshotEpoch !== previous.snapshotEpoch ||
          next.activeSession?.sessionId !== previous.activeSession?.sessionId ||
          (next.snapshotRevision ?? 0) < (previous.snapshotRevision ?? 0))
      ) {
        // The page moved on while the locale was prepared: only the localized parts are news.
        next = {
          ...previous,
          extensionsList: next.extensionsList,
          marketplaceCatalogs: next.marketplaceCatalogs,
          marketplaceCatalogAll: next.marketplaceCatalogAll,
        };
      }
      if (previous && next.snapshotEpoch === previous.snapshotEpoch) {
        // A thread loaded again counts its conversation from the start, so the conversation
        // revision only orders snapshots without a revision of their own.
        const isOlder =
          next.snapshotRevision !== undefined && previous.snapshotRevision !== undefined
            ? next.snapshotRevision < previous.snapshotRevision
            : next.activeSession?.sessionId === previous.activeSession?.sessionId &&
              next.conversation.revision < previous.conversation.revision;
        if (isOlder) return;
      }

      if (options?.focusSessionId && options.focusSessionId === next.activeSession?.sessionId) {
        acknowledgeSessionAttention(options.focusSessionId);
      }

      let effectiveNext = next;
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

        const confirmedFromSnapshot = confirmedSettingsFromSnapshot(next);
        confirmedSettingsRef.current = confirmedFromSnapshot;

        const nextSettings: SettingsFormState = {
          activeModel: preserveIfInFlight("activeModel", effectiveNext.config.activeModel),
          uiLocale,
          translucency,
          composerPredictions: preserveIfInFlight(
            "composerPredictions",
            next.config.composerPredictions !== false,
          ),
          systemNotifications: preserveIfInFlight(
            "systemNotifications",
            next.config.systemNotifications !== false,
          ),
          trayIcon: preserveIfInFlight("trayIcon", next.config.trayIcon !== false),
          onboardingCompleted: preserveIfInFlight(
            "onboardingCompleted",
            next.config.onboardingCompleted === true,
          ),
          webHostEnabled: preserveIfInFlight("webHostEnabled", next.remoteControl.config.enabled),
          webHostHost: preserveIfInFlight("webHostHost", next.remoteControl.config.host),
          webHostPort: preserveIfInFlight("webHostPort", next.remoteControl.config.port),
          dreamEnabled: preserveIfInFlight("dreamEnabled", next.dreams.settings.enabled),
          dreamDebugMode: preserveIfInFlight("dreamDebugMode", next.dreams.settings.debugMode),
          lspEnabled: preserveIfInFlight("lspEnabled", next.lsp.userEnabled),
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
    [acknowledgeSessionAttention, refreshSessions, setSettings, updateSessions],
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
        const payload = { ...confirmedSettingsRef.current, ...patch };
        try {
          // The form shows the thread's model; only an explicit choice also changes the default.
          const next = await api.updateConfig(
            updateConfigFromSettingsForm(payload, patch.activeModel),
          );
          releaseInFlight();
          if (!mountedRef.current) {
            return true;
          }
          confirmedSettingsRef.current = confirmedSettingsFromSnapshot(next);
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
      if (!snapshotRef.current) {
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
    [api, enqueueSerializedSettingsSave, setSettings, trackInFlightSettingsFields],
  );

  const core: DesktopRuntimeCore = useMemo(
    () => ({
      api,
      snapshot,
      snapshotRef,
      sessionsRef,
      refreshSessionsSeqRef,
      settingsRef,
      busyActionRef,
      sessionNavigationGenerationRef,
      pendingSessionNavigationRef,
      pendingPaneModelSwitchesRef,
      localeSwitchInFlightRef,
      pendingUiLocaleRef,
      setBusyAction,
      beginWorkspaceSwitch,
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
      stashSessionUi,
      restoreSessionUi,
      evictSessionUi,
      pruneSessionUiCache,
      resetComposerAfterSend: clearSharedComposerDraft,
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
      clearSharedComposerDraft,
      evictSessionUi,
      pruneSessionUiCache,
      restoreSessionUi,
      setBusyAction,
      beginWorkspaceSwitch,
      setQuestionError,
      setRuntimeError,
      setSettings,
      snapshot,
      stashSessionUi,
    ],
  );

  const workspace = useWorkspaceRuntime(core);
  const saveSettingsPatch = useCallback(
    async (patch: Partial<SettingsFormState>): Promise<boolean> => {
      setSettings({ ...settingsRef.current, ...patch });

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

  const providers = useProviderRuntime({
    api,
    snapshot,
    applySnapshot,
    setBusyAction,
    setRuntimeError,
  });
  const { refreshProviders } = providers;

  const runBootstrap = useCallback(
    async (request?: BootstrapRequest, automatic = false): Promise<boolean> => {
      if (!api) {
        return false;
      }
      const host = api;
      const previous = snapshotRef.current;
      const isStale = () => !mountedRef.current || activeApiRef.current !== host;

      setBusyAction("bootstrap");
      try {
        const locale = request?.locale ?? i18n.resolvedLanguage ?? i18n.language;
        const next = await host.bootstrap({ ...request, locale });
        if (isStale()) {
          return false;
        }
        // A live snapshot can belong to a replacement host. Its revisions are
        // independent, so the older bootstrap must not replace or mark it synced.
        const replaced = () =>
          snapshotRef.current !== previous &&
          snapshotRef.current !== null &&
          snapshotRef.current.snapshotEpoch !== next.snapshotEpoch;
        // The first full push can already populate the sidebar while bootstrap waits
        // for providers. Share only the initial load, never a later explicit bootstrap.
        const startup: BootstrapSessionList | null =
          !automatic || snapshotRef.current ? null : { api, snapshot: next };
        bootstrapSessionListRef.current = startup;
        try {
          if (!replaced()) {
            await refreshProviders(locale, () => isStale() || replaced(), {
              bootstrap: next,
              share: startup !== null,
            });
          }
        } finally {
          if (bootstrapSessionListRef.current === startup) bootstrapSessionListRef.current = null;
        }
        if (isStale()) {
          return false;
        }
        const keepLiveSnapshot = replaced();
        if (!keepLiveSnapshot) {
          applySnapshot(next, { skipSessionListRefresh: true });
        }
        restoreSessionUi(snapshotRef.current ?? next);
        if (!keepLiveSnapshot) setRuntimeError("");
        setWebHostAuthRequired(false);
        if (
          startup?.seq === refreshSessionsSeqRef.current &&
          startup.live === snapshotRef.current
        ) {
          // Keep the bootstrap attempt available if the shared read fails or goes stale.
          startup.retry = () => {
            if (!isStale()) void refreshSessions();
          };
        } else {
          void refreshSessions();
        }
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
      refreshProviders,
      refreshSessions,
      restoreSessionUi,
      setBusyAction,
      setRuntimeError,
    ],
  );

  const bootstrap = useCallback(
    async (request?: BootstrapRequest): Promise<void> => {
      await runBootstrap(request);
    },
    [runBootstrap],
  );

  const startAutoBootstrap = useEffectEvent(() => runBootstrap(undefined, true));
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

  const listDreamsOverview = useCallback(
    async () => withApi(api, Promise.resolve([]), (host) => host.listDreamsOverview()),
    [api],
  );

  const extensions = useExtensionRuntime({
    api,
    applySnapshot,
    setBusyAction,
    setRuntimeError,
  });

  const session = useSessionRuntime({
    core,
    composerDraftStore,
    pendingQuestions,
    questionDrafts,
    setApprovalGuidance,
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
    pendingWorkspaceSwitches,
    paneSendBusySessionId,
    beginInitialSend,
    isInitialSendPending,
    layoutNavigationPending: session.layoutNavigationPending,
    setLayoutNavigationPending: session.setLayoutNavigationPending,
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
    clearSharedComposerDraft,
    hostKind: kind,
    pendingQuestions,
    questionDrafts,
    questionError,
    refreshSessions,
    listDreamsOverview,
    runtimeError,
    sessions,
    sessionsLoadError,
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
    readLocalVideoPreviewUrl: media.readLocalVideoPreviewUrl,
    saveLocalImageAs: media.saveLocalImageAs,
    commitChanges: git.commitChanges,
    submitGitChip: git.submitGitChip,
    refreshProviders: providers.refreshProviders,
    providerConnect: providers.providerConnect,
    providerDisconnect: providers.providerDisconnect,
    providerModelsRefresh: providers.providerModelsRefresh,
    providerManualModelsAdd: providers.providerManualModelsAdd,
    providerManualModelsReplace: providers.providerManualModelsReplace,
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
    skipQuestions: session.skipQuestions,
    submitApproval: session.submitApproval,
    replyWorkspaceCapabilityTrust: workspace.replyWorkspaceCapabilityTrust,
    resolveExtensionUi: extensions.resolveExtensionUi,
    requestExtensionUiGrant: extensions.requestExtensionUiGrant,
    replyExtensionHostRequest: extensions.replyExtensionHostRequest,
    getWorkspaceToolTabs: extensions.getWorkspaceToolTabs,
    syncWorkspaceToolTabs: extensions.syncWorkspaceToolTabs,
    subscribeWorkspaceToolTabsUpdates: extensions.subscribeWorkspaceToolTabsUpdates,
    invokeExtensionPageRequest: extensions.invokeExtensionPageRequest,
    openExtensionLink: extensions.openExtensionLink,
    queryExtensionSearch: extensions.queryExtensionSearch,
    runExtensionSearchItem: extensions.runExtensionSearchItem,
    setExtensionTabChrome: extensions.setExtensionTabChrome,
    subscribeExtensionPageEvents: extensions.subscribeExtensionPageEvents,
    invokeExtensionWebView: extensions.invokeExtensionWebView,
    subscribeExtensionWebViewEvents: extensions.subscribeExtensionWebViewEvents,
    submitQuestions: session.submitQuestions,
  };
}
