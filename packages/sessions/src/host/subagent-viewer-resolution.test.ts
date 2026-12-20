import assert from "node:assert/strict";
import { test } from "vitest";

import type { ConversationMessageSnapshot } from "@spiritagent/api/types";

import type { SubagentSessionArchiveEntry } from "@spiritagent/agent-core";
import type { RemoteDesktopRuntime } from "./remote-runtime.js";
import type { SessionBundle } from "./session-bundle.js";
import {
  ensureSubagentConversationProjection,
  syncSubagentConversationProjections,
} from "./subagent-conversation-projection.js";
import { resolveSubagentViewerMessages } from "./subagent-viewer.js";
import { WORKTREE_BOOTSTRAP_TOOL_NAME } from "./worktree-bootstrap-card.js";

test("resolveSubagentViewerMessages keeps projected process rows when history has final body", () => {
  const projected: ConversationMessageSnapshot[] = [
    { id: 1, role: "user", content: "Say stop", pending: false },
    {
      id: 2,
      role: "assistant",
      content: "",
      pending: false,
      tool: {
        toolName: WORKTREE_BOOTSTRAP_TOOL_NAME,
        phase: "succeeded",
        headline: "Created Worktree",
        detailLines: [],
      },
    },
    {
      id: 3,
      role: "assistant",
      content: "",
      pending: false,
      aux: { thinking: "Need to return stop only." },
    },
  ];
  const history: ConversationMessageSnapshot[] = [
    { id: 1, role: "user", content: "Say stop", pending: false },
    { id: 4, role: "assistant", content: "stop", pending: false },
  ];

  const resolved = resolveSubagentViewerMessages({
    projected,
    historyMessages: history,
    isLiveSession: false,
    finalOutput: "stop",
  });

  assert.equal(resolved.source, "projected-enriched-with-history-body");
  assert.equal(resolved.messages.length, 4);
  assert.equal(resolved.messages[1]?.tool?.toolName, WORKTREE_BOOTSTRAP_TOOL_NAME);
  assert.equal(resolved.messages[2]?.aux?.thinking, "Need to return stop only.");
  assert.equal(resolved.messages[3]?.content, "stop");
});

test("resolveSubagentViewerMessages still prefers history when projected has no extra process metadata", () => {
  const projected: ConversationMessageSnapshot[] = [
    { id: 1, role: "user", content: "Say stop", pending: false },
    { id: 2, role: "assistant", content: "st", pending: false },
  ];
  const history: ConversationMessageSnapshot[] = [
    { id: 1, role: "user", content: "Say stop", pending: false },
    { id: 3, role: "assistant", content: "stop", pending: false },
  ];

  const resolved = resolveSubagentViewerMessages({
    projected,
    historyMessages: history,
    isLiveSession: false,
    finalOutput: "stop",
  });

  assert.equal(resolved.source, "history-longer-completed");
  assert.equal(resolved.messages.length, 2);
  assert.equal(resolved.messages[1]?.content, "stop");
});

test("reopened viewers prefer the most complete turn sequence over a longer old answer", () => {
  const first: ConversationMessageSnapshot[] = [
    { id: 1, role: "user", content: "Inspect", pending: false },
    { id: 2, role: "assistant", content: "Long initial report", pending: false },
  ];
  const newer: ConversationMessageSnapshot[] = [
    ...first,
    { id: 3, role: "user", content: "Continue", pending: false },
    { id: 4, role: "assistant", content: "Done", pending: false },
  ];
  assert.deepEqual(
    resolveSubagentViewerMessages({
      projected: newer.slice(0, -1),
      historyMessages: newer,
      isLiveSession: false,
    }).messages,
    newer,
  );
  for (const isLiveSession of [true, false]) {
    for (const [projected, historyMessages] of [
      [first, newer],
      [newer, first],
    ] as const) {
      assert.deepEqual(
        resolveSubagentViewerMessages({ projected, historyMessages, isLiveSession }).messages,
        newer,
      );
    }
  }
});

test("a reconnected child streams into the turn received while offline", () => {
  const first: ConversationMessageSnapshot[] = [
    { id: 1, role: "user", content: "Inspect", pending: false },
    { id: 2, role: "assistant", content: "Report", pending: false },
  ];
  const bundle = {
    subagentDesktopMessagesBySessionId: new Map([["child", first]]),
    subagentConversationProjections: new Map(),
  } as unknown as SessionBundle;
  const archive = (messages: ConversationMessageSnapshot[]) =>
    ({
      summary: { sessionId: "child", status: "running" },
      llmHistory: messages.map(({ role, content }) => ({ role, content })),
    }) as unknown as SubagentSessionArchiveEntry;
  ensureSubagentConversationProjection(bundle, archive(first));
  const historyMessages: ConversationMessageSnapshot[] = [
    ...first,
    { id: 3, role: "user", content: "Continue", pending: false },
  ];
  const runtime = {
    childSessionArchives: () => [archive(historyMessages)],
    drainActiveChildSessionEvents: () => [
      {
        sessionId: "child",
        parentToolCallId: "create",
        events: [
          { kind: "begin-assistant-response" },
          { kind: "assistant-chunk", text: "Working" },
        ],
      },
    ],
  } as unknown as RemoteDesktopRuntime;
  syncSubagentConversationProjections(bundle, runtime);
  const projected = bundle.subagentDesktopMessagesBySessionId.get("child");
  const { messages } = resolveSubagentViewerMessages({
    projected,
    historyMessages,
    isLiveSession: true,
  });
  assert.deepEqual(
    messages.map(({ content }) => content),
    ["Inspect", "Report", "Continue", "Working"],
  );
  assert.equal(messages.at(-1)?.pending, true);
});
