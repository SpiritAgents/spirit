import { describe, expect, it } from "vitest";

import { diffLiveSnapshots } from "./live-update.js";
import type {
  ConversationMessageSnapshot,
  ConversationSnapshot,
  DesktopGitSnapshot,
  DesktopSnapshot,
  PaneSessionSlice,
} from "./types.js";

function makeMessage(
  overrides: Partial<ConversationMessageSnapshot> &
    Pick<ConversationMessageSnapshot, "id" | "role">,
): ConversationMessageSnapshot {
  return {
    content: "",
    pending: false,
    ...overrides,
  };
}

function makeConversation(overrides: Partial<ConversationSnapshot> = {}): ConversationSnapshot {
  return {
    revision: 1,
    messages: [],
    approvalLevel: "default",
    pendingImagePaths: [],
    pendingMcpResources: [],
    isBusy: false,
    ...overrides,
  };
}

function makeGit(branch = "main", hasChanges = false): DesktopGitSnapshot {
  return {
    revision: 1,
    isRepository: true,
    hasChanges,
    branch,
    branches: [branch],
    aheadCount: 0,
    behindCount: 0,
    needsPush: false,
  };
}

function makeSnapshot(overrides: Partial<DesktopSnapshot> = {}): DesktopSnapshot {
  const base = {
    sessionListRevision: 1,
    workspaceRoot: "/repo",
    userHomeDirectory: "/home/user",
    workspaceBinding: "project",
    availableWorkspaces: [],
    git: makeGit(),
    runtimeReady: true,
    activeSession: {
      sessionId: "sess-1",
      displayName: "Main Session",
    },
    conversation: makeConversation({
      revision: 1,
      messages: [
        makeMessage({ id: 1, role: "user", content: "Hello" }),
        makeMessage({ id: 2, role: "assistant", content: "Hi", pending: true }),
      ],
    }),
  } as unknown as DesktopSnapshot;

  return {
    ...base,
    ...overrides,
  };
}

describe("diffLiveSnapshots", () => {
  it("returns undefined when active session changes or structural top-level fields diverge", () => {
    const prev = makeSnapshot();
    const switched = makeSnapshot({
      activeSession: { sessionId: "sess-2", displayName: "Other" },
    });
    expect(diffLiveSnapshots(prev, switched)).toBeUndefined();

    const workspaceChanged = makeSnapshot({ workspaceRoot: "/other-repo" });
    expect(diffLiveSnapshots(prev, workspaceChanged)).toBeUndefined();
  });

  it("emits tailAppend delta for streaming content, thinking, and tool output suffixes", () => {
    const prevMsg = makeMessage({
      id: 2,
      role: "assistant",
      content: "Hello",
      aux: { thinking: "Step 1" },
      tool: {
        toolName: "run_shell",
        phase: "running",
        headline: "Run shell",
        detailLines: [],
        outputExcerpt: "line 1\n",
      },
      pending: true,
    });
    const nextMsg = makeMessage({
      id: 2,
      role: "assistant",
      content: "Hello world",
      aux: { thinking: "Step 1\nStep 2" },
      tool: {
        toolName: "run_shell",
        phase: "running",
        headline: "Run shell",
        detailLines: [],
        outputExcerpt: "line 1\nline 2\n",
      },
      pending: false,
      turnCompletedAt: "2026-12-11T12:00:00Z",
    });

    const userMsg = makeMessage({ id: 1, role: "user", content: "Go" });
    const prev = makeSnapshot({
      conversation: makeConversation({ revision: 3, messages: [userMsg, prevMsg], isBusy: true }),
    });
    const next = makeSnapshot({
      conversation: makeConversation({ revision: 4, messages: [userMsg, nextMsg], isBusy: false }),
    });

    const delta = diffLiveSnapshots(prev, next);
    expect(delta).toBeDefined();
    expect(delta?.kind).toBe("conversation-delta");
    expect(delta?.sessionId).toBe("sess-1");
    expect(delta?.baseRevision).toBe(3);
    expect(delta?.revision).toBe(4);
    expect(delta?.fromIndex).toBe(1);
    expect(delta?.tailMessages).toEqual([]);
    expect(delta?.tailAppend).toEqual({
      index: 1,
      messageId: 2,
      contentDelta: " world",
      thinkingDelta: "\nStep 2",
      toolOutputDelta: "line 2\n",
      pending: false,
      turnCompletedAt: "2026-12-11T12:00:00Z",
    });
    expect(delta?.totalCount).toBe(2);
  });

  it("falls back to tailMessages replacement when content is rewritten or optional fields are cleared", () => {
    const userMsg = makeMessage({ id: 1, role: "user", content: "Go" });
    const prev = makeSnapshot({
      conversation: makeConversation({
        revision: 1,
        messages: [
          userMsg,
          makeMessage({
            id: 2,
            role: "assistant",
            content: "Draft answer",
            canContinue: true,
          }),
        ],
      }),
    });

    const rewritten = makeSnapshot({
      conversation: makeConversation({
        revision: 2,
        messages: [
          userMsg,
          makeMessage({
            id: 2,
            role: "assistant",
            content: "Replaced answer",
            canContinue: true,
          }),
        ],
      }),
    });
    const rewriteDelta = diffLiveSnapshots(prev, rewritten);
    expect(rewriteDelta?.tailAppend).toBeUndefined();
    expect(rewriteDelta?.fromIndex).toBe(1);
    expect(rewriteDelta?.tailMessages).toHaveLength(1);
    expect(rewriteDelta?.tailMessages[0]?.content).toBe("Replaced answer");

    const clearedFlag = makeSnapshot({
      conversation: makeConversation({
        revision: 3,
        messages: [
          userMsg,
          makeMessage({
            id: 2,
            role: "assistant",
            content: "Draft answer extended",
          }),
        ],
      }),
    });
    const clearedDelta = diffLiveSnapshots(prev, clearedFlag);
    expect(clearedDelta?.tailAppend).toBeUndefined();
    expect(clearedDelta?.tailMessages[0]?.content).toBe("Draft answer extended");
  });

  it("appends new messages without resending unchanged prefix messages", () => {
    const m1 = makeMessage({ id: 1, role: "user", content: "First" });
    const m2 = makeMessage({ id: 2, role: "assistant", content: "Reply" });
    const m3 = makeMessage({ id: 3, role: "user", content: "Follow-up" });

    const prev = makeSnapshot({
      conversation: makeConversation({ revision: 5, messages: [m1, m2] }),
    });
    const next = makeSnapshot({
      conversation: makeConversation({ revision: 6, messages: [m1, m2, m3] }),
    });

    const delta = diffLiveSnapshots(prev, next);
    expect(delta?.fromIndex).toBe(2);
    expect(delta?.tailMessages).toEqual([m3]);
    expect(delta?.totalCount).toBe(3);
  });

  it("piggybacks snapshotRevision, sessionListRevision, git, and workspaceContentInvalidation on the delta", () => {
    const prev = makeSnapshot({ snapshotEpoch: "epoch-1", snapshotRevision: 1 });
    const updatedGit = makeGit("feat/test", true);
    const invalidation = {
      revision: 9,
      reason: "agent-file-change" as const,
      paths: ["src/index.ts"],
    };
    const next = makeSnapshot({
      snapshotEpoch: "epoch-1",
      snapshotRevision: 2,
      sessionListRevision: 4,
      git: updatedGit,
      workspaceContentInvalidation: invalidation,
    });

    const delta = diffLiveSnapshots(prev, next);
    expect(delta).toBeDefined();
    expect(delta?.snapshotRevision).toBe(2);
    expect(delta?.sessionListRevision).toBe(4);
    expect(delta?.git).toEqual(updatedGit);
    expect(delta?.workspaceContentInvalidation).toEqual(invalidation);

    const epochChanged = makeSnapshot({ snapshotEpoch: "epoch-2", snapshotRevision: 1 });
    expect(diffLiveSnapshots(prev, epochChanged)).toBeUndefined();
  });

  it("diffs split-pane conversations incrementally and falls back when pane set or metadata changes", () => {
    const paneMsg1 = makeMessage({ id: 10, role: "assistant", content: "Pane" });
    const paneMsg2 = makeMessage({ id: 10, role: "assistant", content: "Pane update" });
    const prevPane: PaneSessionSlice = {
      conversation: makeConversation({ revision: 1, messages: [paneMsg1] }),
      isForegroundActive: false,
      workspaceRoot: "/repo",
    };
    const nextPane: PaneSessionSlice = {
      conversation: makeConversation({ revision: 2, messages: [paneMsg2] }),
      isForegroundActive: false,
      workspaceRoot: "/repo",
    };

    const prev = makeSnapshot({ paneSessions: { "pane-1": prevPane } });
    const next = makeSnapshot({ paneSessions: { "pane-1": nextPane } });

    const delta = diffLiveSnapshots(prev, next);
    expect(delta?.paneDeltas?.["pane-1"]?.tailAppend).toEqual({
      index: 0,
      messageId: 10,
      contentDelta: " update",
    });

    const paneMetaChanged = makeSnapshot({
      paneSessions: {
        "pane-1": { ...nextPane, workspaceRoot: "/other" },
      },
    });
    expect(diffLiveSnapshots(prev, paneMetaChanged)).toBeUndefined();

    const paneAdded = makeSnapshot({
      paneSessions: {
        "pane-1": prevPane,
        "pane-2": prevPane,
      },
    });
    expect(diffLiveSnapshots(prev, paneAdded)).toBeUndefined();

    // Structurally identical cloned pane conversation omits paneDeltas completely.
    const clonedUnchangedPane = makeSnapshot({
      paneSessions: {
        "pane-1": {
          ...prevPane,
          conversation: makeConversation({
            revision: 1,
            messages: [{ ...paneMsg1 }],
          }),
        },
      },
    });
    const unchangedDelta = diffLiveSnapshots(prev, clonedUnchangedPane);
    expect(unchangedDelta).toBeDefined();
    expect(unchangedDelta?.paneDeltas).toBeUndefined();

    // Head-only change on a pane conversation still produces a pane delta with empty tailMessages.
    const headOnlyPane = makeSnapshot({
      paneSessions: {
        "pane-1": {
          ...prevPane,
          conversation: makeConversation({
            revision: 2,
            isBusy: true,
            messages: [{ ...paneMsg1 }],
          }),
        },
      },
    });
    const headOnlyDelta = diffLiveSnapshots(prev, headOnlyPane);
    expect(headOnlyDelta?.paneDeltas?.["pane-1"]?.fromIndex).toBe(1);
    expect(headOnlyDelta?.paneDeltas?.["pane-1"]?.tailMessages).toEqual([]);
    expect(headOnlyDelta?.paneDeltas?.["pane-1"]?.conversationHead.isBusy).toBe(true);
  });
});
