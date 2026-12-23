import { useMemo } from "react";

import type { SessionListItem } from "@spiritagent/api/types";
import { normalizeMentionSearchText } from "@spiritagent/ui/composer";

import { sessionWorkspaceLabel } from "@/components/thread-sidebar/session-grouping";

import { PICKER_PREVIEW_LIMIT, type PickerMode } from "./use-picker-files";

export type PickerThreadSource = {
  /** Threads of every workspace, most recently active first. */
  sessions: readonly SessionListItem[];
  userHomeDirectory: string | null;
};

export function usePickerThreads(
  { sessions, userHomeDirectory }: PickerThreadSource,
  mode: PickerMode,
  query: string,
) {
  // Prepare each title once per session list, so a keystroke only compares strings.
  const threads = useMemo(() => {
    if (mode === "off") return [];
    const listed = mode === "preview" ? sessions.slice(0, PICKER_PREVIEW_LIMIT) : sessions;
    return listed.map((session) => {
      const label = session.displayName.trim() || session.sessionId;
      return {
        value: `thread:${session.sessionId}`,
        label,
        sessionId: session.sessionId,
        workspace: sessionWorkspaceLabel(session, userHomeDirectory),
        searchText: normalizeMentionSearchText(label),
      };
    });
  }, [mode, sessions, userHomeDirectory]);

  const needle = normalizeMentionSearchText(query.trim());
  return useMemo(
    () => (needle ? threads.filter((thread) => thread.searchText.includes(needle)) : threads),
    [needle, threads],
  );
}
