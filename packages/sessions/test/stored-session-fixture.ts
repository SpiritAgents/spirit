import type { StoredSessionDocument } from "@spiritagent/api/stored-sessions";
import type { ConversationMessageSnapshot } from "@spiritagent/api/types";

import { normalizeTimelineSnapshotForPersistence } from "../src/host/chat-schema.js";
import { DesktopMessageTimeline } from "../src/host/message-timeline.js";

export const FIXTURE_SESSION_ID = "11111111-1111-4111-8111-111111111111";

export function buildTimelineFromUserMessage(content: string) {
  let nextMessageId = 1;
  const timeline = new DesktopMessageTimeline({
    allocateMessageId: () => nextMessageId++,
  });
  timeline.beginUserTurn(content);
  return normalizeTimelineSnapshotForPersistence(timeline.snapshot());
}

/** A stored session as `session.loadStored` returns it. */
export function buildStoredSessionDocument(
  overrides: Partial<StoredSessionDocument> & { userContent?: string } = {},
): StoredSessionDocument & { initialized: boolean } {
  const { userContent, ...fields } = overrides;
  return {
    initialized: true,
    sessionId: FIXTURE_SESSION_ID,
    kind: "default",
    displayName: userContent ?? "hello",
    workspaceRoot: "D:/Spirit/repo",
    modifiedAtUnixMs: 1,
    transcriptPath: "",
    approvalLevel: "default",
    llmHistory: [],
    subagentSessions: [],
    childSessions: [],
    desktopMessageTimeline: buildTimelineFromUserMessage(userContent ?? "hello"),
    desktopMessageTimelineRevision: 1,
    subagentDesktopTimelines: {},
    rewindableMessageIds: [],
    ...fields,
  };
}

export function createTimelineStub(messages: ConversationMessageSnapshot[]) {
  return { toMessages: () => messages, snapshot: () => [] };
}
