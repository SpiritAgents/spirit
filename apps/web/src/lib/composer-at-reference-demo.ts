import type { SessionListItem } from "@spiritagent/api/types";

export const AT_REFERENCE_EMPTY_QUERY_FILE_LIMIT = 3;

export type AtReferenceMenuView = "root" | "sessions";

export type AtReferenceMenuItem =
  | { kind: "file"; path: string }
  | { kind: "sessions-entry" }
  | { kind: "back" }
  | { kind: "session"; path: string; title: string; sessionId?: string };

export type AtReferenceSessionCandidate = {
  /** Absolute transcript.jsonl path used in the chip wire. */
  path: string;
  title: string;
  /** Exposed to the model for continuation; also used to exclude the active session. */
  sessionId: string;
};

export function atReferenceNeedle(rawQuery: string): string {
  return rawQuery.replace(/^@/u, "").trim().toLowerCase();
}

export function sessionCandidateFromListItem(
  session: SessionListItem,
): AtReferenceSessionCandidate | null {
  const transcriptPath = session.transcriptPath?.trim();
  if (!transcriptPath) {
    return null;
  }
  return {
    path: transcriptPath.replace(/\\/gu, "/"),
    title: session.displayName.trim() || session.sessionId,
    sessionId: session.sessionId,
  };
}

export function sessionCandidatesFromListItems(
  sessions: readonly SessionListItem[],
  excludeSessionId?: string | null,
): AtReferenceSessionCandidate[] {
  const excluded = excludeSessionId?.trim() ?? "";
  const out: AtReferenceSessionCandidate[] = [];
  for (const session of sessions) {
    if (excluded && session.sessionId === excluded) {
      continue;
    }
    const candidate = sessionCandidateFromListItem(session);
    if (candidate) {
      out.push(candidate);
    }
  }
  return out;
}

export function filterSessionCandidatesByNeedle(
  sessions: readonly AtReferenceSessionCandidate[],
  needle: string,
): AtReferenceSessionCandidate[] {
  if (!needle) {
    return [...sessions];
  }
  return sessions.filter((session) => session.title.toLowerCase().includes(needle));
}

export function buildAtReferenceMenuItems(input: {
  view: AtReferenceMenuView;
  rawQuery: string;
  fileSuggestions: readonly string[];
  sessions: readonly AtReferenceSessionCandidate[];
}): AtReferenceMenuItem[] {
  const needle = atReferenceNeedle(input.rawQuery);
  const matchedSessions = filterSessionCandidatesByNeedle(input.sessions, needle).map(
    (session) => ({
      kind: "session" as const,
      path: session.path,
      title: session.title,
      sessionId: session.sessionId,
    }),
  );

  if (input.view === "sessions") {
    return [{ kind: "back" }, ...matchedSessions];
  }

  if (!needle) {
    const items: AtReferenceMenuItem[] = [];
    for (const path of input.fileSuggestions) {
      if (items.length >= AT_REFERENCE_EMPTY_QUERY_FILE_LIMIT) {
        break;
      }
      items.push({ kind: "file", path });
    }
    return [...items, { kind: "sessions-entry" }];
  }

  const files = input.fileSuggestions.map((path): AtReferenceMenuItem => ({ kind: "file", path }));
  return [...files, ...matchedSessions];
}
