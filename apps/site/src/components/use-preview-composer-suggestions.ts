import { useState, type RefObject } from "react";

import {
  atReferenceNeedle,
  buildAtReferenceMenuItems,
  buildSkillSlashSuggestions,
  codeUnitIndexToCharCount,
  currentSkillSlashQueryAtCursor,
  currentWorkspaceFileReferenceQueryFromSegments,
  type ComposerRichInputHandle,
  type ComposerSuggestionMenuState,
  type ComposerSurfaceProps,
  type RichSegment,
} from "@spiritagent/ui/composer";
import type { SessionListItem, WorkspaceExplorerEntry } from "@/types/spirit-desktop";

export function usePreviewComposerSuggestions({
  inputRef,
  segments,
  text,
  fileTree,
  sessions,
  activeSessionPath,
}: {
  inputRef: RefObject<ComposerRichInputHandle | null>;
  segments: RichSegment[];
  text: string;
  fileTree?: Record<string, WorkspaceExplorerEntry[]>;
  sessions: SessionListItem[];
  activeSessionPath: string | null;
}): Pick<ComposerSurfaceProps, "suggestionMenu" | "onSelectionChange"> {
  const [cursor, setCursor] = useState(0);
  const [inThreads, setInThreads] = useState(false);
  const [selected, setSelected] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const chars = codeUnitIndexToCharCount(text, cursor);
  const slash = currentSkillSlashQueryAtCursor(text, chars);
  const mention = currentWorkspaceFileReferenceQueryFromSegments(segments, text, chars);
  const query = slash ?? mention;
  const key = query && `${query.start}:${query.raw}`;
  const [previousKey, setPreviousKey] = useState(key);
  if (previousKey !== key) {
    setPreviousKey(key);
    setSelected(inThreads && mention ? 1 : 0);
    setDismissed(false);
    if (!mention) setInThreads(false);
  }

  function buildMenu(): ComposerSuggestionMenuState | undefined {
    if (!query || dismissed) return undefined;
    const common = {
      query: query.raw,
      onSelectedIndexChange: setSelected,
      onDismiss: () => {
        setDismissed(true);
        setInThreads(false);
      },
    };
    if (slash) {
      const items = buildSkillSlashSuggestions(slash.raw);
      return {
        ...common,
        items,
        selectedIndex: items.length ? selected : -1,
        onSelect(index) {
          const command = items[index];
          if (command) inputRef.current?.replaceSkillSlashQuery(slash, command.alias, true);
        },
      };
    }
    const needle = atReferenceNeedle(query.raw);
    const files = Object.entries(fileTree ?? {}).flatMap(([dir, entries]) =>
      entries.map(({ name, kind }) => `${dir ? dir + "/" : ""}${name}${kind === "dir" ? "/" : ""}`),
    );
    const items = buildAtReferenceMenuItems({
      view: inThreads ? "sessions" : "root",
      rawQuery: query.raw,
      fileSuggestions: files.filter((path) => path.toLowerCase().includes(needle)),
      sessions: sessions
        .filter((session) => session.path !== activeSessionPath)
        .map(({ path, displayName }) => ({ path, title: displayName })),
    });
    const back = () => {
      setInThreads(false);
      setSelected(0);
    };
    return {
      ...common,
      items,
      selectedIndex: items.length ? Math.min(selected, items.length - 1) : -1,
      onBack: inThreads ? back : undefined,
      onSelect(index) {
        const item = items[index];
        if (!item) return;
        switch (item.kind) {
          case "back":
            back();
            break;
          case "sessions-entry":
            setInThreads(true);
            setSelected(1);
            break;
          case "file":
            inputRef.current?.insertWorkspaceFileReference(item.path, query, true);
            break;
          case "session":
            inputRef.current?.insertSessionReference(
              { path: item.path, title: item.title },
              query,
              true,
            );
            break;
        }
      },
    };
  }

  const suggestionMenu = buildMenu();
  return {
    suggestionMenu,
    onSelectionChange: (offset) => {
      if (offset !== null) setCursor(offset);
    },
  };
}
