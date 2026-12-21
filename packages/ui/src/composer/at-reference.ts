const AT_REFERENCE_EMPTY_QUERY_FILE_LIMIT = 3;

export type AtReferenceMenuView = "root" | "sessions";

export type AtReferenceMenuItem =
  | { kind: "file"; path: string }
  | { kind: "sessions-entry" }
  | { kind: "back" }
  | { kind: "session"; path: string; title: string; sessionId?: string };

export type AtReferenceSessionCandidate = {
  path: string;
  title: string;
  sessionId?: string;
};

export function atReferenceNeedle(rawQuery: string): string {
  return rawQuery.replace(/^@/u, "").trim().toLowerCase();
}

export function buildAtReferenceMenuItems(input: {
  view: AtReferenceMenuView;
  rawQuery: string;
  fileSuggestions: readonly string[];
  sessions: readonly AtReferenceSessionCandidate[];
}): AtReferenceMenuItem[] {
  const needle = atReferenceNeedle(input.rawQuery);
  const files = (paths: readonly string[]) =>
    paths.map((path): AtReferenceMenuItem => ({ kind: "file", path }));
  if (input.view === "root" && !needle) {
    return [
      ...files(input.fileSuggestions.slice(0, AT_REFERENCE_EMPTY_QUERY_FILE_LIMIT)),
      { kind: "sessions-entry" },
    ];
  }
  const sessions = input.sessions
    .filter((session) => !needle || session.title.toLowerCase().includes(needle))
    .map((session): AtReferenceMenuItem => ({ kind: "session", ...session }));
  return input.view === "sessions"
    ? [{ kind: "back" }, ...sessions]
    : [...files(input.fileSuggestions), ...sessions];
}
