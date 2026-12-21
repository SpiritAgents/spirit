import type { SessionListItem } from "@spiritagent/api/types";

import type { AtReferenceSessionCandidate as Candidate } from "@spiritagent/ui/composer";

export type AtReferenceSessionCandidate = Candidate & { sessionId: string };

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
