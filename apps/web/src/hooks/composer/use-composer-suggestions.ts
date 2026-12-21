import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import { mergeRecentIntoSuggestions } from "@spiritagent/api/workspace-file-reference-query";
import {
  buildSlashActions,
  buildAtReferenceMenuItems,
  currentComposerSuggestionQuery,
  normalizeMentionSearchText,
  shouldShowSuggestionMenu,
  type AtReferenceMenuItem,
  type AtReferenceMenuView,
  type ComposerSuggestionMenuState,
  COMPACT_SLASH_ALIAS,
  emptySegments,
  normalizeComposerPlain,
  segmentsToPlainText,
  skillSlashAlias,
  syncSegmentsFromExternalValue,
  type ComposerRichInputHandle,
  type RichSegment,
  type SlashAction,
} from "@spiritagent/ui/composer";
import { useWorkspaceFileIndex } from "@/hooks/use-workspace-file-index";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import { useRecentFilePool } from "@/hooks/useRecentFilePool";
import {
  isAppearanceMenuAction,
  isAppearanceOptionAction,
  isLocaleOptionAction,
  isNewThreadAction,
  isTaskMenuAction,
  isTaskOptionAction,
  type ActionPaletteItem,
} from "@/lib/action-palette";
import { sessionCandidatesFromListItems } from "@/lib/composer-session-candidates";
import { canBeginSideChat, canForkSession } from "@/lib/fork-eligibility";
import { findLastForkableAssistantMessageId } from "@/lib/fork-session-utils";
import type {
  DesktopSnapshot,
  WorkspaceFileReferenceSuggestionsResponse,
} from "@spiritagent/api/types";

const EMPTY_SLASH_SUGGESTIONS: SlashAction[] = [];
const EMPTY_AT_REFERENCE_MENU_ITEMS: AtReferenceMenuItem[] = [];
const EMPTY_SESSION_CANDIDATES: ReturnType<typeof sessionCandidatesFromListItems> = [];

export interface UseComposerSuggestionsOptions {
  runtime: DesktopRuntime;
  snapshot: DesktopSnapshot | null;
  activeSessionReadOnly: boolean;
  isPaneIsolated?: boolean;
  paneSessionId?: string;
  composerSegments: RichSegment[];
  composerText: string;
  setComposerSegments: Dispatch<SetStateAction<RichSegment[]>>;
  setComposerText: (text: string) => void;
  getLiveComposerSegments: () => RichSegment[];
  composerRichInputRef: RefObject<ComposerRichInputHandle | null>;
  resetComposerAfterSend: () => void;
  ensureConversationSurface: () => void;
  handleNewThread: () => void;
  onBeginSideChat?: () => void;
}

export function useComposerSuggestions({
  runtime,
  snapshot,
  activeSessionReadOnly,
  isPaneIsolated = false,
  paneSessionId,
  composerSegments,
  composerText,
  setComposerSegments,
  setComposerText,
  getLiveComposerSegments,
  composerRichInputRef,
  resetComposerAfterSend,
  ensureConversationSurface,
  handleNewThread,
  onBeginSideChat,
}: UseComposerSuggestionsOptions) {
  const [composerCursorCodeUnits, setComposerCursorCodeUnits] = useState(composerText.length);
  const [slashSelection, setSlashSelection] = useState<{ queryKey: string; index: number }>({
    queryKey: "",
    index: -1,
  });
  const [fileReferenceSelection, setFileReferenceSelection] = useState<{
    queryKey: string;
    index: number;
  }>({
    queryKey: "",
    index: -1,
  });
  const [threadStart, setThreadStart] = useState<number>();
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);

  const query = useMemo(
    () => currentComposerSuggestionQuery(composerSegments, composerText, composerCursorCodeUnits),
    [composerCursorCodeUnits, composerSegments, composerText],
  );
  const queryKey = query ? `${query.start}:${query.raw}` : "";
  const activeQuery = dismissedKey === queryKey ? undefined : query;
  const slashQuery = activeQuery?.raw.startsWith("/") ? activeQuery : undefined;
  const activeFileReferenceQuery = activeQuery?.raw.startsWith("@") ? activeQuery : undefined;

  const settingsSkills = snapshot?.skillsList;
  const extensionSkillList = snapshot?.extensionSkills;
  const messages = snapshot?.conversation.messages;
  const isBusy = snapshot?.conversation.isBusy;
  const slashSuggestions = useMemo(() => {
    if (!slashQuery) {
      return EMPTY_SLASH_SUGGESTIONS;
    }
    const extensionSkills = (extensionSkillList ?? []).map((skill) => ({
      ...skill,
      enabled: true,
    }));
    const suggestions = buildSlashActions(slashQuery.raw, [
      ...(settingsSkills ?? []),
      ...extensionSkills,
    ]);
    const messageId = findLastForkableAssistantMessageId(messages ?? []);
    const showSideChat = canBeginSideChat({
      conversationBusy: isBusy === true,
      activeSessionReadOnly,
      forkBusy: runtime.busyAction === "fork",
      sideChatBusy: runtime.busyAction === "side-chat",
      hasForkableAssistantMessage: Boolean(messageId),
    });
    if (showSideChat) {
      return suggestions;
    }
    return suggestions.filter((item) => item.kind !== "side-chat");
  }, [
    activeSessionReadOnly,
    runtime.busyAction,
    slashQuery,
    isBusy,
    messages,
    settingsSkills,
    extensionSkillList,
  ]);

  if (dismissedKey !== null && dismissedKey !== queryKey) {
    setDismissedKey(null);
  }
  if (threadStart !== undefined && threadStart !== activeFileReferenceQuery?.start) {
    setThreadStart(undefined);
  }
  const fileReferenceMenuView: AtReferenceMenuView =
    threadStart === undefined ? "root" : "sessions";

  const workspaceFileIndex = useWorkspaceFileIndex({
    workspaceRoot: snapshot?.workspaceRoot ?? "",
    workspaceBinding: snapshot?.workspaceBinding ?? "project",
    primeWorkspaceFileReferenceIndex: runtime.primeWorkspaceFileReferenceIndex,
    getWorkspaceFileReferenceIndex: runtime.getWorkspaceFileReferenceIndex,
  });

  const recentFilePool = useRecentFilePool({
    workspaceRoot: snapshot?.workspaceRoot ?? "",
    statHostTextFile: runtime.statHostTextFile,
  });
  const recentFileDisplayPaths = recentFilePool.displayPaths;
  const validateRecentFilePoolEntries = recentFilePool.validateEntries;
  const workspaceFileIndexReady = workspaceFileIndex.ready;
  const searchWorkspaceFileIndex = workspaceFileIndex.search;

  const fileReferenceSuggestions = useMemo<WorkspaceFileReferenceSuggestionsResponse>(() => {
    if (!activeFileReferenceQuery) {
      return null;
    }
    const searchText = normalizeMentionSearchText(activeFileReferenceQuery.raw);
    const indexSuggestions = workspaceFileIndexReady ? searchWorkspaceFileIndex(searchText) : [];
    return {
      query: activeFileReferenceQuery,
      suggestions: mergeRecentIntoSuggestions(searchText, indexSuggestions, recentFileDisplayPaths),
    };
  }, [
    activeFileReferenceQuery,
    recentFileDisplayPaths,
    searchWorkspaceFileIndex,
    workspaceFileIndexReady,
  ]);
  const fileReferenceSuggestionQuery = fileReferenceSuggestions?.query;

  const isAtMenuOpen = Boolean(activeFileReferenceQuery);

  useEffect(() => {
    if (isAtMenuOpen) {
      validateRecentFilePoolEntries();
    }
  }, [isAtMenuOpen, validateRecentFilePoolEntries]);

  const atReferenceSessionCandidates = useMemo(
    () =>
      isAtMenuOpen
        ? sessionCandidatesFromListItems(
            runtime.sessions,
            paneSessionId?.trim() || snapshot?.activeSession?.sessionId || null,
          )
        : EMPTY_SESSION_CANDIDATES,
    [isAtMenuOpen, paneSessionId, runtime.sessions, snapshot?.activeSession?.sessionId],
  );

  const atReferenceMenuItems = useMemo((): AtReferenceMenuItem[] => {
    if (!fileReferenceSuggestions?.query) {
      return EMPTY_AT_REFERENCE_MENU_ITEMS;
    }
    return buildAtReferenceMenuItems({
      view: fileReferenceMenuView,
      rawQuery: fileReferenceSuggestions.query.raw,
      fileSuggestions: fileReferenceSuggestions.suggestions,
      sessions: atReferenceSessionCandidates,
    });
  }, [atReferenceSessionCandidates, fileReferenceMenuView, fileReferenceSuggestions]);

  const slashSelectedIndex =
    slashSuggestions.length === 0
      ? -1
      : slashSelection.queryKey !== queryKey ||
          slashSelection.index < 0 ||
          slashSelection.index >= slashSuggestions.length
        ? 0
        : slashSelection.index;

  const defaultReferenceIndex =
    fileReferenceMenuView === "sessions" && atReferenceMenuItems.length > 1 ? 1 : 0;
  const fileReferenceSelectedIndex =
    atReferenceMenuItems.length === 0
      ? -1
      : fileReferenceSelection.queryKey !== queryKey ||
          fileReferenceSelection.index < 0 ||
          fileReferenceSelection.index >= atReferenceMenuItems.length
        ? defaultReferenceIndex
        : fileReferenceSelection.index;

  const slashSelectionContextRef = useRef({
    queryKey,
    index: slashSelectedIndex,
    itemCount: slashSuggestions.length,
  });
  const fileReferenceSelectionContextRef = useRef({
    queryKey,
    index: fileReferenceSelectedIndex,
    itemCount: atReferenceMenuItems.length,
  });
  useLayoutEffect(() => {
    slashSelectionContextRef.current = {
      queryKey,
      index: slashSelectedIndex,
      itemCount: slashSuggestions.length,
    };
    fileReferenceSelectionContextRef.current = {
      queryKey,
      index: fileReferenceSelectedIndex,
      itemCount: atReferenceMenuItems.length,
    };
  }, [
    atReferenceMenuItems.length,
    queryKey,
    fileReferenceSelectedIndex,
    slashSelectedIndex,
    slashSuggestions.length,
  ]);

  const setSlashSelectedIndex = useCallback<Dispatch<SetStateAction<number>>>((next) => {
    setSlashSelection((prev) => {
      const { queryKey, index: effectiveIndex, itemCount } = slashSelectionContextRef.current;
      const base =
        prev.queryKey === queryKey && prev.index >= 0 && prev.index < itemCount
          ? prev.index
          : effectiveIndex;
      const resolved = typeof next === "function" ? next(base) : next;
      if (prev.queryKey === queryKey && prev.index === resolved) {
        return prev;
      }
      return { queryKey, index: resolved };
    });
  }, []);

  const setFileReferenceSelectedIndex = useCallback<Dispatch<SetStateAction<number>>>((next) => {
    setFileReferenceSelection((prev) => {
      const {
        queryKey,
        index: effectiveIndex,
        itemCount,
      } = fileReferenceSelectionContextRef.current;
      const base =
        prev.queryKey === queryKey && prev.index >= 0 && prev.index < itemCount
          ? prev.index
          : effectiveIndex;
      const resolved = typeof next === "function" ? next(base) : next;
      if (prev.queryKey === queryKey && prev.index === resolved) {
        return prev;
      }
      return { queryKey, index: resolved };
    });
  }, []);

  const applySlashSuggestion = useCallback(
    (replacement: string) => {
      if (slashQuery) {
        composerRichInputRef.current?.replaceSkillSlashQuery(slashQuery, replacement, true);
      } else {
        setComposerText(replacement);
      }
      setSlashSelectedIndex(-1);
      setDismissedKey(null);
      queueMicrotask(() => {
        composerRichInputRef.current?.focus();
      });
    },
    [composerRichInputRef, setComposerText, setSlashSelectedIndex, slashQuery],
  );

  const scopedPaneSessionId = isPaneIsolated && paneSessionId ? paneSessionId : undefined;

  const applyForkSlash = useCallback(() => {
    const messages = snapshot?.conversation.messages ?? [];
    const messageId = findLastForkableAssistantMessageId(messages);
    const conversationBusy = snapshot?.conversation.isBusy === true;
    const forkBusy = runtime.busyAction === "fork";
    if (
      !messageId ||
      !canForkSession({
        conversationBusy,
        activeSessionReadOnly,
        forkBusy,
        hasForkableAssistantMessage: true,
      })
    ) {
      return;
    }
    setSlashSelectedIndex(-1);
    setDismissedKey(null);
    void runtime
      .forkSession({
        messageId,
        ...(scopedPaneSessionId ? { sessionId: scopedPaneSessionId } : {}),
      })
      .then((ok) => {
        if (ok) {
          resetComposerAfterSend();
        }
      });
  }, [
    activeSessionReadOnly,
    resetComposerAfterSend,
    runtime,
    scopedPaneSessionId,
    setSlashSelectedIndex,
    snapshot?.conversation.isBusy,
    snapshot?.conversation.messages,
  ]);

  const applySideChatSlash = useCallback(() => {
    setSlashSelectedIndex(-1);
    setDismissedKey(null);
    if (slashQuery) {
      composerRichInputRef.current?.removeSkillSlashQuery(slashQuery);
    }
    onBeginSideChat?.();
  }, [composerRichInputRef, onBeginSideChat, setSlashSelectedIndex, slashQuery]);

  const applySlashSuggestionItem = useCallback(
    (suggestion: SlashAction) => {
      if (suggestion.kind === "fork") {
        applyForkSlash();
        return;
      }
      if (suggestion.kind === "side-chat") {
        applySideChatSlash();
        return;
      }
      if (suggestion.kind === "skill" || suggestion.kind === "compact") {
        setSlashSelectedIndex(-1);
        setDismissedKey(null);
        if (slashQuery) {
          composerRichInputRef.current?.removeSkillSlashQuery(slashQuery);
        }
        queueMicrotask(() => {
          composerRichInputRef.current?.insertSkillChip(
            suggestion.kind === "compact" ? COMPACT_SLASH_ALIAS : suggestion.alias,
          );
        });
        return;
      }
      applySlashSuggestion(`${suggestion.alias} `);
    },
    [
      applyForkSlash,
      applySideChatSlash,
      applySlashSuggestion,
      composerRichInputRef,
      setSlashSelectedIndex,
      slashQuery,
    ],
  );

  const prefillSkillChip = useCallback(
    (skillName: string) => {
      const alias = skillSlashAlias(skillName);
      setComposerSegments(emptySegments());
      setSlashSelectedIndex(-1);
      setDismissedKey(null);
      queueMicrotask(() => {
        composerRichInputRef.current?.insertSkillChip(alias, {
          clearText: true,
          appendTrailingSpace: true,
        });
        composerRichInputRef.current?.focus();
      });
    },
    [composerRichInputRef, setComposerSegments, setSlashSelectedIndex],
  );

  const filterActionPaletteItem = useCallback(
    (item: ActionPaletteItem) => {
      if (
        isAppearanceMenuAction(item) ||
        isAppearanceOptionAction(item) ||
        isLocaleOptionAction(item)
      ) {
        return true;
      }
      if (item.kind !== "side-chat") {
        return true;
      }
      const messageId = findLastForkableAssistantMessageId(snapshot?.conversation.messages ?? []);
      return canBeginSideChat({
        conversationBusy: snapshot?.conversation.isBusy === true,
        activeSessionReadOnly,
        forkBusy: runtime.busyAction === "fork",
        sideChatBusy: runtime.busyAction === "side-chat",
        hasForkableAssistantMessage: Boolean(messageId),
      });
    },
    [
      activeSessionReadOnly,
      runtime.busyAction,
      snapshot?.conversation.isBusy,
      snapshot?.conversation.messages,
    ],
  );

  const isActionPaletteItemDisabled = useCallback(
    (item: ActionPaletteItem) => {
      if (
        isAppearanceMenuAction(item) ||
        isAppearanceOptionAction(item) ||
        isLocaleOptionAction(item)
      ) {
        return false;
      }
      if (!runtime.busyAction) {
        return false;
      }
      if (isNewThreadAction(item)) {
        return true;
      }
      return (
        item.kind === "export-session" ||
        item.kind === "compact" ||
        item.kind === "fork" ||
        item.kind === "side-chat"
      );
    },
    [runtime.busyAction],
  );

  const runActionPaletteItem = useCallback(
    (item: ActionPaletteItem) => {
      if (
        isAppearanceMenuAction(item) ||
        isAppearanceOptionAction(item) ||
        isLocaleOptionAction(item) ||
        isTaskMenuAction(item) ||
        isTaskOptionAction(item)
      ) {
        return;
      }
      if (isNewThreadAction(item)) {
        handleNewThread();
        return;
      }
      ensureConversationSurface();
      if (item.kind === "fork") {
        applyForkSlash();
        return;
      }
      if (item.kind === "side-chat") {
        applySideChatSlash();
        return;
      }
      if (item.kind === "export-session" || item.kind === "compact") {
        void runtime.sendMessage({
          text: item.alias,
          ...(scopedPaneSessionId ? { sessionId: scopedPaneSessionId } : {}),
        });
        return;
      }
      applySlashSuggestion(`${item.alias} `);
    },
    [
      applyForkSlash,
      applySideChatSlash,
      applySlashSuggestion,
      ensureConversationSurface,
      handleNewThread,
      runtime,
      scopedPaneSessionId,
    ],
  );

  const applyFileReferenceSuggestion = useCallback(
    (path: string) => {
      const query = fileReferenceSuggestionQuery;
      if (!query) {
        return;
      }

      composerRichInputRef.current?.insertWorkspaceFileReference(path, query, true);
      // The chip counts as a reference even if the message is never sent.
      recentFilePool.recordAtReference(path);
      setFileReferenceSelectedIndex(-1);
      setThreadStart(undefined);
      setDismissedKey(null);
    },
    [
      composerRichInputRef,
      fileReferenceSuggestionQuery,
      recentFilePool,
      setFileReferenceSelectedIndex,
    ],
  );

  const applySessionReferenceSuggestion = useCallback(
    (session: { path: string; title: string; sessionId?: string }) => {
      const query = fileReferenceSuggestionQuery;
      if (!query) {
        return;
      }

      composerRichInputRef.current?.insertSessionReference(session, query, true);
      setFileReferenceSelectedIndex(-1);
      setThreadStart(undefined);
      setDismissedKey(null);
    },
    [composerRichInputRef, fileReferenceSuggestionQuery, setFileReferenceSelectedIndex],
  );

  const openAtReferenceSessions = useCallback(() => {
    setThreadStart(activeFileReferenceQuery?.start);
    // After drilling in, default to the first session; index 0 is "back"
    setFileReferenceSelectedIndex(1);
  }, [activeFileReferenceQuery?.start, setFileReferenceSelectedIndex]);

  const backAtReferenceMenu = useCallback(() => {
    setThreadStart(undefined);
    setFileReferenceSelectedIndex(0);
  }, [setFileReferenceSelectedIndex]);

  const applyAtReferenceMenuItem = useCallback(
    (item: AtReferenceMenuItem | undefined) => {
      if (!item) {
        return;
      }
      if (item.kind === "back") {
        backAtReferenceMenu();
        return;
      }
      if (item.kind === "file") {
        applyFileReferenceSuggestion(item.path);
        return;
      }
      if (item.kind === "sessions-entry") {
        openAtReferenceSessions();
        return;
      }
      applySessionReferenceSuggestion({
        path: item.path,
        title: item.title,
        sessionId: item.sessionId,
      });
    },
    [
      applyFileReferenceSuggestion,
      applySessionReferenceSuggestion,
      backAtReferenceMenu,
      openAtReferenceSessions,
    ],
  );

  const insertComposerText = useCallback(
    (text: string) => {
      const richInput = composerRichInputRef.current;
      if (richInput) {
        richInput.insertPlainTextAtCaret(text);
      } else {
        const liveSegments = getLiveComposerSegments();
        const liveText = normalizeComposerPlain(segmentsToPlainText(liveSegments));
        const selectionStart = composerCursorCodeUnits;
        const selectionEnd = selectionStart;
        const nextPlain = `${liveText.slice(0, selectionStart)}${text}${liveText.slice(selectionEnd)}`;
        setComposerSegments(syncSegmentsFromExternalValue(liveSegments, nextPlain));
        setComposerCursorCodeUnits(selectionStart + text.length);
      }
      setSlashSelectedIndex(-1);
      setFileReferenceSelectedIndex(-1);
      setThreadStart(undefined);
      setDismissedKey(null);
      queueMicrotask(() => {
        composerRichInputRef.current?.focus();
      });
    },
    [
      composerCursorCodeUnits,
      composerRichInputRef,
      getLiveComposerSegments,
      setComposerSegments,
      setFileReferenceSelectedIndex,
      setSlashSelectedIndex,
    ],
  );

  const insertMentionTrigger = useCallback(() => {
    insertComposerText("@");
  }, [insertComposerText]);

  const insertActionTrigger = useCallback(() => {
    insertComposerText("/");
  }, [insertComposerText]);

  const dismissSuggestions = useCallback(() => {
    setDismissedKey(queryKey);
    setSlashSelectedIndex(-1);
    setFileReferenceSelectedIndex(-1);
    setThreadStart(undefined);
  }, [queryKey, setFileReferenceSelectedIndex, setSlashSelectedIndex]);

  const suggestionMenu = useMemo<ComposerSuggestionMenuState | undefined>(() => {
    if (slashQuery && shouldShowSuggestionMenu(slashQuery.raw, slashSuggestions)) {
      return {
        query: slashQuery.raw,
        items: slashSuggestions,
        selectedIndex: slashSelectedIndex,
        onSelectedIndexChange: setSlashSelectedIndex,
        onSelect: (index) => {
          const suggestion = slashSuggestions[index];
          if (suggestion) applySlashSuggestionItem(suggestion);
        },
        onDismiss: dismissSuggestions,
      };
    }
    if (
      activeFileReferenceQuery &&
      shouldShowSuggestionMenu(activeFileReferenceQuery.raw, atReferenceMenuItems)
    ) {
      return {
        query: activeFileReferenceQuery.raw,
        items: atReferenceMenuItems,
        selectedIndex: fileReferenceSelectedIndex,
        onSelectedIndexChange: setFileReferenceSelectedIndex,
        onSelect: (index) => applyAtReferenceMenuItem(atReferenceMenuItems[index]),
        onBack: fileReferenceMenuView === "sessions" ? backAtReferenceMenu : undefined,
        onDismiss: dismissSuggestions,
      };
    }
    return undefined;
  }, [
    activeFileReferenceQuery,
    applyAtReferenceMenuItem,
    applySlashSuggestionItem,
    atReferenceMenuItems,
    backAtReferenceMenu,
    dismissSuggestions,
    fileReferenceMenuView,
    fileReferenceSelectedIndex,
    setFileReferenceSelectedIndex,
    setSlashSelectedIndex,
    slashQuery,
    slashSelectedIndex,
    slashSuggestions,
  ]);

  return {
    suggestionMenu,
    composerCursorCodeUnits,
    setComposerCursorCodeUnits,
    setSlashSelectedIndex,
    applyForkSlash,
    prefillSkillChip,
    runActionPaletteItem,
    isActionPaletteItemDisabled,
    filterActionPaletteItem,
    insertComposerText,
    insertMentionTrigger,
    insertActionTrigger,
    workspaceFileIndex,
    recentFilePool,
  };
}
