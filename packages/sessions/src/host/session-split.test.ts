import assert from "node:assert/strict";
import { afterEach, describe, it, vi } from "vitest";

import type { StoredSessionDocument } from "@spiritagent/api/stored-sessions";
import type { ConversationMessageSnapshot, DesktopSnapshot } from "@spiritagent/api/types";

const daemonMocks = vi.hoisted(() => ({
  loadDaemonSession: vi.fn<(sessionId: string) => Promise<StoredSessionDocument>>(),
  resolveStoredSessionWorkspaceRoot:
    vi.fn<(input: { workspaceRoot: string; gitBranch?: string }) => Promise<string>>(),
}));

vi.mock("./daemon-sessions.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./daemon-sessions.js")>();
  return {
    ...actual,
    loadDaemonSession: daemonMocks.loadDaemonSession,
  };
});

vi.mock("./resolve-session-workspace-root.js", () => ({
  resolveStoredSessionWorkspaceRoot: daemonMocks.resolveStoredSessionWorkspaceRoot,
}));

import { DesktopMessageTimeline } from "./message-timeline.js";
import { SessionRegistry } from "./session-registry.js";
import { setVisiblePaneSessionsCommand, type SessionSplitHostContext } from "./session-split.js";

function makeStoredDoc(sessionId: string, workspaceRoot: string): StoredSessionDocument {
  return {
    sessionId,
    displayName: `Session ${sessionId}`,
    kind: "default",
    workspaceRoot,
    modifiedAtUnixMs: Date.now(),
    transcriptPath: "",
    approvalLevel: "default",
    desktopMessageTimeline: [],
    desktopMessageTimelineRevision: 0,
    subagentDesktopTimelines: {},
    llmHistory: [],
    subagentSessions: [],
    childSessions: [],
    rewindableMessageIds: [],
  };
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("session-split parallel pane restore (SESS-25)", () => {
  it("prefetches uncached pane sessions concurrently, registers deterministically, and isolates partial failures", async () => {
    const registry = new SessionRegistry();
    let visible: string[] = [];
    const preparedDraftIds: string[] = [];
    const registeredOrder: string[] = [];
    const originalRegisterRestored = registry.registerRestored.bind(registry);
    registry.registerRestored = ((...args: Parameters<SessionRegistry["registerRestored"]>) => {
      registeredOrder.push(args[1].activeSession.sessionId);
      return originalRegisterRestored(...args);
    }) as SessionRegistry["registerRestored"];

    let inFlight = 0;
    let maxInFlight = 0;
    const resolvers: Array<() => void> = [];
    const ids = ["pane-a", "pane-missing", "pane-transient", "pane-b"];

    daemonMocks.loadDaemonSession.mockImplementation(async (sessionId) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise<void>((resolve) => {
        resolvers.push(() => {
          inFlight -= 1;
          resolve();
        });
        if (resolvers.length === ids.length) {
          // Resolve in reverse order to verify deterministic registration order.
          for (const fn of [...resolvers].reverse()) fn();
        }
      });
      if (sessionId === "pane-missing") {
        const err = new Error("Session not found");
        (err as Error & { domainError?: { code: string } }).domainError = {
          code: "session_not_found",
        };
        throw err;
      }
      if (sessionId === "pane-transient") {
        throw new Error("temporary network timeout");
      }
      return makeStoredDoc(sessionId, `/ws/${sessionId}`);
    });
    daemonMocks.resolveStoredSessionWorkspaceRoot.mockImplementation(
      async ({ workspaceRoot }) => workspaceRoot,
    );

    const ctx = {
      runSerialized: async <T>(work: () => Promise<T>) => work(),
      ensureInitialized: async () => {},
      requireState: () => ({
        workspaceRoot: "/ws/default",
        workspaceBinding: "project" as const,
        config: {} as never,
        git: {} as never,
      }),
      isInitialized: () => true,
      currentWorkspaceRoot: () => "/ws/default",
      currentRuntime: () => undefined,
      sessionRegistry: () => registry,
      prepareNewSessionBundle: async (bundle: { id: string }) => {
        preparedDraftIds.push(bundle.id);
      },
      createMessageTimelineFromMessages: (messages: ConversationMessageSnapshot[]) => {
        let nextId = 1;
        return DesktopMessageTimeline.fromMessages(messages, { allocateMessageId: () => nextId++ });
      },
      syncActiveRuntimePointer: () => {},
      buildSnapshot: () => ({}) as DesktopSnapshot,
      visiblePaneSessionIds: () => visible,
      setVisiblePaneSessionIds: (next: readonly string[]) => {
        visible = [...next];
      },
    } as unknown as SessionSplitHostContext;

    await setVisiblePaneSessionsCommand(ctx, { sessionIds: ids });

    assert.equal(maxInFlight, 4);
    assert.deepEqual(registeredOrder, ["pane-a", "pane-b"]);
    assert.deepEqual(preparedDraftIds, ["pane-missing"]);
    assert.ok(registry.get("pane-a"));
    assert.ok(registry.get("pane-b"));
    assert.ok(registry.get("pane-missing")?.draft);
    assert.equal(registry.get("pane-transient"), undefined);
  });
});
