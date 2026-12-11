/** Builder for Composer @ reference menu (files + session drill-in). */

import type { SessionListItem } from "@spiritagent/api/types";

export const AT_REFERENCE_EMPTY_QUERY_FILE_LIMIT = 3;

export type AtReferenceMenuView = "root" | "sessions";

export type AtReferenceMenuItem =
  | { kind: "file"; path: string }
  | { kind: "plan"; path: string }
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

export function sessionCandidatesFromListItems(
  sessions: readonly SessionListItem[],
  excludeSessionId?: string | null,
): AtReferenceSessionCandidate[] {
  const excluded = excludeSessionId?.trim() ?? "";
  const out: AtReferenceSessionCandidate[] = [];
  for (const session of sessions) {
    const sessionId = session.sessionId;
    if (excluded && sessionId === excluded) {
      continue;
    }
    const transcriptPath = session.transcriptPath?.trim();
    if (!transcriptPath) {
      continue;
    }
    const title = session.displayName.trim() || sessionId;
    out.push({
      path: transcriptPath.replace(/\\/gu, "/"),
      title,
      sessionId,
    });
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
  /** Absolute path of the session Plan file; surfaced as a dedicated row for the user. */
  planPath?: string | null;
  /** Localized display label for the Plan row, matched alongside "plan" when filtering. */
  planLabel?: string;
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

  const planPath = input.planPath?.trim() ? input.planPath.replace(/\\/gu, "/") : null;

  if (!needle) {
    const items: AtReferenceMenuItem[] = [];
    if (planPath) {
      items.push({ kind: "plan", path: planPath });
    }
    for (const path of input.fileSuggestions) {
      if (items.length >= AT_REFERENCE_EMPTY_QUERY_FILE_LIMIT) {
        break;
      }
      items.push({ kind: "file", path });
    }
    return [...items, { kind: "sessions-entry" }];
  }

  const files = input.fileSuggestions.map((path): AtReferenceMenuItem =>
    planPath && path.replace(/\\/gu, "/").toLowerCase() === planPath.toLowerCase()
      ? { kind: "plan", path: planPath }
      : { kind: "file", path },
  );
  const localizedPlanNeedle = input.planLabel?.trim().toLowerCase() ?? "";
  const planMatchesNeedle =
    Boolean(planPath) &&
    ("plan".includes(needle) ||
      (localizedPlanNeedle.length > 0 && localizedPlanNeedle.includes(needle)));
  const alreadyHasPlan = files.some((item) => item.kind === "plan");
  if (planPath && planMatchesNeedle && !alreadyHasPlan) {
    return [{ kind: "plan", path: planPath }, ...files, ...matchedSessions];
  }
  return [...files, ...matchedSessions];
}
