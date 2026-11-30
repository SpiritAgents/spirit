import { normalizeTimelineSnapshotForPersistence } from "../../../../packages/sessions/dist/host/chat-schema.js";
import { DesktopMessageTimeline } from "../../../../packages/sessions/dist/host/message-timeline.js";

export const FIXTURE_SESSION_ID = "11111111-1111-4111-8111-111111111111";

export function buildTimelineFromUserMessage(content) {
  let nextMessageId = 1;
  const timeline = new DesktopMessageTimeline({
    allocateMessageId: () => nextMessageId++,
  });
  timeline.beginUserTurn(content);
  return normalizeTimelineSnapshotForPersistence(timeline.snapshot());
}

/** A stored session as `session.loadStored` returns it. */
export function buildStoredSessionDocument(overrides = {}) {
  const { userContent, ...fields } = overrides;
  return {
    sessionId: FIXTURE_SESSION_ID,
    kind: "default",
    displayName: userContent ?? "hello",
    workspaceRoot: "D:/Spirit/repo",
    modifiedAtUnixMs: 1,
    transcriptPath: "",
    loopEnabled: false,
    approvalLevel: "default",
    llmHistory: [],
    subagentSessions: [],
    desktopMessageTimeline: buildTimelineFromUserMessage(userContent ?? "hello"),
    desktopMessageTimelineRevision: 1,
    subagentDesktopTimelines: {},
    rewindableMessageIds: [],
    ...fields,
  };
}

export function createTimelineStub(messages) {
  return { toMessages: () => messages, snapshot: () => [] };
}
