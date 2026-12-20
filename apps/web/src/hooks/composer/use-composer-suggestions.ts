import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
  type SetStateAction,
} from "react";
import {
  codeUnitIndexToCharCount,
  mergeRecentIntoSuggestions,
} from "@spiritagent/api/workspace-file-reference-query";
import {
  buildSkillSlashSuggestions,
  COMPACT_SLASH_ALIAS,
  currentSkillSlashQueryAtCursor,
  emptySegments,
  normalizeComposerPlain,
  segmentsToPlainText,
  skillSlashAlias,
  skillSlashQueryKey,
  syncSegmentsFromExternalValue,
  type ComposerRichInputHandle,
  type RichSegment,
  type SkillSlashSuggestion,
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
import {
  atReferenceNeedle,
  buildAtReferenceMenuItems,
  sessionCandidatesFromListItems,
  type AtReferenceMenuItem,
  type AtReferenceMenuView,
} from "@/lib/composer-at-reference-demo";
import { currentWorkspaceFileReferenceQueryFromSegments } from "@/lib/composer-file-reference-query";
import { canBeginSideChat, canForkSession } from "@/lib/fork-eligibility";
import { findLastForkableAssistantMessageId } from "@/lib/fork-session-utils";
import type {
  DesktopSnapshot,
  WorkspaceFileReferenceSuggestionsResponse,
} from "@spiritagent/api/types";

const EMPTY_SLASH_SUGGESTIONS: SkillSlashSuggestion[] = [];
const EMPTY_AT_REFERENCE_MENU_ITEMS: AtReferenceMenuItem[] = [];
const EMPTY_SESSION_CANDIDATES: ReturnType<typeof sessionCandidatesFromListItems> = [];
const SURROGATE_CHAR_RE = /[\uD800-\uDFFF]/;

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
  const [composerCursorCodeUnits, setComposerCursorCodeUnits] = useState(0);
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
  const [fileReferenceMenuView, setFileReferenceMenuView] = useState<AtReferenceMenuView>("root");
  const [dismissedFileReferenceKey, setDismissedFileReferenceKey] = useState<string | null>(null);
  const [dismissedSlashQueryKey, setDismissedSlashQueryKey] = useState<string | null>(null);

  const composerCursorChars = useMemo(() => {
    if (
      Number.isInteger(composerCursorCodeUnits) &&
      (composerCursorCodeUnits <= 0 || !SURROGATE_CHAR_RE.test(composerText))
    ) {
      return Math.max(0, Math.min(composerCursorCodeUnits, composerText.length));
    }
    return codeUnitIndexToCharCount(composerText, composerCursorCodeUnits);
  }, [composerCursorCodeUnits, composerText]);

  const rawSlashQuery = useMemo(
    () => currentSkillSlashQueryAtCursor(composerText, composerCursorChars),
    [composerCursorChars, composerText],
  );
  const slashQuery = useMemo(() => {
    if (!rawSlashQuery) {
      return undefined;
    }
    if (dismissedSlashQueryKey === skillSlashQueryKey(rawSlashQuery)) {
      return undefined;
    }
    return rawSlashQuery;
  }, [dismissedSlashQueryKey, rawSlashQuery]);

  const slashSuggestions = useMemo(() => {
    if (!slashQuery) {
      return EMPTY_SLASH_SUGGESTIONS;
    }
    const settingsSkills = snapshot?.skillsList ?? [];
    const extensionSkills = (snapshot?.extensionSkills ?? []).map((skill) => ({
      ...skill,
      enabled: true,
    }));
    const suggestions = buildSkillSlashSuggestions(slashQuery.raw, [
      ...settingsSkills,
      ...extensionSkills,
    ]);
    const messageId = findLastForkableAssistantMessageId(snapshot?.conversation.messages ?? []);
    const showSideChat = canBeginSideChat({
      conversationBusy: snapshot?.conversation.isBusy === true,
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
    snapshot?.conversation.isBusy,
    snapshot?.conversation.messages,
    snapshot?.skillsList,
    snapshot?.extensionSkills,
  ]);

  const fileReferenceQuery = useMemo(
    () =>
      currentWorkspaceFileReferenceQueryFromSegments(
        composerSegments,
        composerText,
        composerCursorChars,
      ),
    [composerCursorChars, composerSegments, composerText],
  );

  if (!fileReferenceQuery && dismissedFileReferenceKey !== null) {
    setDismissedFileReferenceKey(null);
  }
  if (!fileReferenceQuery && fileReferenceMenuView !== "root") {
    setFileReferenceMenuView("root");
  }
  if (!rawSlashQuery && dismissedSlashQueryKey !== null) {
    setDismissedSlashQueryKey(null);
  }

  const fileReferenceQueryKey = useMemo(
    () =>
      fileReferenceQuery
        ? `${fileReferenceQuery.start}\u0000${fileReferenceQuery.end}\u0000${fileReferenceQuery.raw}`
        : "",
    [fileReferenceQuery],
  );

  const activeFileReferenceQuery = useMemo(() => {
    if (!fileReferenceQuery) {
      return undefined;
    }
    if (dismissedFileReferenceKey === fileReferenceQueryKey) {
      return undefined;
    }
    return fileReferenceQuery;
  }, [dismissedFileReferenceKey, fileReferenceQuery, fileReferenceQueryKey]);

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
    const indexSuggestions = workspaceFileIndexReady
      ? searchWorkspaceFileIndex(activeFileReferenceQuery.raw)
      : [];
    return {
      query: activeFileReferenceQuery,
      suggestions: mergeRecentIntoSuggestions(
        activeFileReferenceQuery.raw,
        indexSuggestions,
        recentFileDisplayPaths,
      ),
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

  const currentSlashQueryKey = rawSlashQuery ? skillSlashQueryKey(rawSlashQuery) : "";
  const slashSelectedIndex =
    slashSuggestions.length === 0
      ? -1
      : slashSelection.queryKey !== currentSlashQueryKey ||
          slashSelection.index < 0 ||
          slashSelection.index >= slashSuggestions.length
        ? 0
        : slashSelection.index;

  const fileReferenceSelectedIndex =
    atReferenceMenuItems.length === 0
      ? -1
      : fileReferenceSelection.queryKey !== fileReferenceQueryKey ||
          fileReferenceSelection.index < 0 ||
          fileReferenceSelection.index >= atReferenceMenuItems.length
        ? 0
        : fileReferenceSelection.index;

  const slashSelectionContextRef = useRef({
    queryKey: currentSlashQueryKey,
    index: slashSelectedIndex,
    itemCount: slashSuggestions.length,
  });
  const fileReferenceSelectionContextRef = useRef({
    queryKey: fileReferenceQueryKey,
    index: fileReferenceSelectedIndex,
    itemCount: atReferenceMenuItems.length,
  });
  useLayoutEffect(() => {
    slashSelectionContextRef.current = {
      queryKey: currentSlashQueryKey,
      index: slashSelectedIndex,
      itemCount: slashSuggestions.length,
    };
    fileReferenceSelectionContextRef.current = {
      queryKey: fileReferenceQueryKey,
      index: fileReferenceSelectedIndex,
      itemCount: atReferenceMenuItems.length,
    };
  }, [
    atReferenceMenuItems.length,
    currentSlashQueryKey,
    fileReferenceQueryKey,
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
      setDismissedSlashQueryKey(null);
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
    setDismissedSlashQueryKey(null);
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
    setDismissedSlashQueryKey(null);
    if (slashQuery) {
      composerRichInputRef.current?.removeSkillSlashQuery(slashQuery);
    }
    onBeginSideChat?.();
  }, [composerRichInputRef, onBeginSideChat, setSlashSelectedIndex, slashQuery]);

  const applySlashSuggestionItem = useCallback(
    (suggestion: SkillSlashSuggestion) => {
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
        setDismissedSlashQueryKey(null);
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
      setDismissedSlashQueryKey(null);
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
      setFileReferenceMenuView("root");
      setDismissedFileReferenceKey(null);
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
      setFileReferenceMenuView("root");
      setDismissedFileReferenceKey(null);
    },
    [composerRichInputRef, fileReferenceSuggestionQuery, setFileReferenceSelectedIndex],
  );

  const openAtReferenceSessions = useCallback(() => {
    setFileReferenceMenuView("sessions");
    // After drilling in, default to the first session; index 0 is "back"
    setFileReferenceSelectedIndex(1);
  }, [setFileReferenceSelectedIndex]);

  const backAtReferenceMenu = useCallback(() => {
    setFileReferenceMenuView("root");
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
      setFileReferenceMenuView("root");
      setDismissedFileReferenceKey(null);
      setDismissedSlashQueryKey(null);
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

  const insertCommandTriggerFromPalette = useCallback(() => {
    insertComposerText("/");
  }, [insertComposerText]);

  const handleComposerSuggestionKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
      if (
        event.nativeEvent.isComposing ||
        event.keyCode === 229 ||
        event.nativeEvent.keyCode === 229
      ) {
        return;
      }

      if (slashQuery) {
        if (event.key === "Escape") {
          event.preventDefault();
          setDismissedSlashQueryKey(skillSlashQueryKey(slashQuery));
          setSlashSelectedIndex(-1);
          return;
        }

        if (slashSuggestions.length > 0) {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setSlashSelectedIndex((current) =>
              current < 0 ? 0 : (current + 1) % slashSuggestions.length,
            );
            return;
          }

          if (event.key === "ArrowUp") {
            event.preventDefault();
            setSlashSelectedIndex((current) =>
              current <= 0 ? slashSuggestions.length - 1 : current - 1,
            );
            return;
          }

          if (event.key === "Tab" && !event.shiftKey) {
            event.preventDefault();
            const selected = slashSuggestions[slashSelectedIndex] ?? slashSuggestions[0];
            if (selected) {
              applySlashSuggestionItem(selected);
            }
            return;
          }

          if (event.key === "Enter" && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
            event.preventDefault();
            const selected = slashSuggestions[slashSelectedIndex] ?? slashSuggestions[0];
            if (selected) {
              applySlashSuggestionItem(selected);
            }
            return;
          }
        }
      }

      const atReferenceActive = Boolean(fileReferenceSuggestionQuery);
      if (!atReferenceActive) {
        return;
      }

      const rawQuery = fileReferenceSuggestionQuery?.raw ?? "";
      const needle = atReferenceNeedle(rawQuery);
      const menuItems = atReferenceMenuItems;

      if (fileReferenceMenuView === "sessions") {
        if (event.key === "Escape") {
          event.preventDefault();
          backAtReferenceMenu();
          return;
        }
        if (event.key === "Backspace" && needle.length === 0) {
          event.preventDefault();
          backAtReferenceMenu();
          return;
        }
      }

      if (menuItems.length > 0) {
        if (event.key === "ArrowDown") {
          event.preventDefault();
          setFileReferenceSelectedIndex((current) =>
            current < 0 ? 0 : (current + 1) % menuItems.length,
          );
          return;
        }

        if (event.key === "ArrowUp") {
          event.preventDefault();
          setFileReferenceSelectedIndex((current) =>
            current <= 0 ? menuItems.length - 1 : current - 1,
          );
          return;
        }

        if (event.key === "Escape") {
          event.preventDefault();
          setDismissedFileReferenceKey(fileReferenceQueryKey);
          setFileReferenceSelectedIndex(-1);
          setFileReferenceMenuView("root");
          return;
        }

        if (event.key === "Tab" && !event.shiftKey) {
          event.preventDefault();
          applyAtReferenceMenuItem(menuItems[fileReferenceSelectedIndex] ?? menuItems[0]);
          return;
        }

        if (event.key === "Enter" && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
          event.preventDefault();
          applyAtReferenceMenuItem(menuItems[fileReferenceSelectedIndex] ?? menuItems[0]);
        }
        return;
      }

      if (fileReferenceMenuView === "root" && event.key === "Escape") {
        event.preventDefault();
        setDismissedFileReferenceKey(fileReferenceQueryKey);
        setFileReferenceSelectedIndex(-1);
        setFileReferenceMenuView("root");
      }
    },
    [
      applyAtReferenceMenuItem,
      applySlashSuggestionItem,
      atReferenceMenuItems,
      backAtReferenceMenu,
      fileReferenceMenuView,
      fileReferenceQueryKey,
      fileReferenceSelectedIndex,
      fileReferenceSuggestionQuery,
      setFileReferenceSelectedIndex,
      setSlashSelectedIndex,
      slashQuery,
      slashSelectedIndex,
      slashSuggestions,
    ],
  );

  const dismissFileReferenceSuggestions = useCallback(() => {
    setDismissedFileReferenceKey(fileReferenceQueryKey);
    setFileReferenceSelectedIndex(-1);
    setFileReferenceMenuView("root");
  }, [fileReferenceQueryKey, setFileReferenceSelectedIndex]);

  const dismissSlashSuggestions = useCallback(() => {
    if (!slashQuery) {
      setSlashSelectedIndex(-1);
      return;
    }
    setDismissedSlashQueryKey(skillSlashQueryKey(slashQuery));
    setSlashSelectedIndex(-1);
  }, [setSlashSelectedIndex, slashQuery]);

  return {
    composerCursorCodeUnits,
    setComposerCursorCodeUnits,
    slashSelectedIndex,
    setSlashSelectedIndex,
    fileReferenceSuggestions,
    fileReferenceSelectedIndex,
    setFileReferenceSelectedIndex,
    fileReferenceMenuView,
    atReferenceMenuItems,
    activeFileReferenceQuery,
    slashQuery,
    slashSuggestions,
    applyForkSlash,
    applySlashSuggestionItem,
    prefillSkillChip,
    runActionPaletteItem,
    isActionPaletteItemDisabled,
    filterActionPaletteItem,
    applyFileReferenceSuggestion,
    applySessionReferenceSuggestion,
    openAtReferenceSessions,
    backAtReferenceMenu,
    insertComposerText,
    insertMentionTrigger,
    insertCommandTriggerFromPalette,
    handleComposerSuggestionKeyDown,
    workspaceFileIndex,
    recentFilePool,
    dismissFileReferenceSuggestions,
    dismissSlashSuggestions,
  };
}
