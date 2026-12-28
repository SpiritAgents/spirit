import assert from "node:assert/strict";
import { test } from "vitest";
import i18n from "@spiritagent/i18n/host";

import type { ConversationMessageSnapshot } from "@spiritagent/api/types";

import type { SubagentSessionArchiveEntry } from "@spiritagent/agent-core";
import type { RemoteDesktopRuntime } from "./remote-runtime.js";
import type { SessionBundle } from "./session-bundle.js";
import {
  ensureSubagentConversationProjection,
  syncSubagentConversationProjections,
} from "./subagent-conversation-projection.js";
import { buildSubagentViewerSnapshot, resolveSubagentViewerMessages } from "./subagent-viewer.js";
import { DesktopMessageTimeline } from "./message-timeline.js";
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

test("buildSubagentViewerSnapshot memoizes unchanged inputs and invalidates on updates", () => {
  let nextId = 1;
  const timeline = DesktopMessageTimeline.fromMessages(
    [
      { id: 1, role: "user", content: "Explore", pending: false },
      {
        id: 2,
        role: "assistant",
        content: "",
        pending: false,
        tool: {
          toolCallId: "parent-call-1",
          toolName: "subagent",
          phase: "succeeded",
          headline: "Explore",
          headlineDetail: "Inspect repo",
          detailLines: [],
        },
      },
    ],
    { allocateMessageId: () => nextId++ },
  );
  const entry = {
    summary: {
      sessionId: "sub-1",
      parentToolCallId: "parent-call-1",
      title: "Explore",
      status: "completed" as const,
      finalOutput: "Done.",
    },
    llmHistory: [
      { role: "user" as const, content: "Inspect repo" },
      { role: "assistant" as const, content: "Done." },
    ],
  } as unknown as SubagentSessionArchiveEntry;
  const bundle = {
    id: "parent-1",
    conversationRevision: 1,
    runtime: undefined,
    archiveSubagentSessions: [entry],
    storedChildSessions: [],
    subagentDesktopMessagesBySessionId: new Map(),
    subagentConversationProjections: new Map(),
    messageTimeline: timeline,
    toolExecutor: undefined,
  } as unknown as SessionBundle;

  const first = buildSubagentViewerSnapshot(bundle, "parent-call-1");
  const second = buildSubagentViewerSnapshot(bundle, "parent-call-1");
  assert.ok(first);
  assert.equal(second, first);

  // Changing projected messages invalidates the viewer snapshot cache.
  bundle.subagentDesktopMessagesBySessionId.set("sub-1", [
    { id: 1, role: "user", content: "Inspect repo", pending: false },
    { id: 2, role: "assistant", content: "Updated answer.", pending: false },
  ]);
  const afterProjected = buildSubagentViewerSnapshot(bundle, "parent-call-1");
  assert.ok(afterProjected);
  assert.notEqual(afterProjected, first);
  assert.equal(afterProjected.messages.at(-1)?.content, "Updated answer.");

  // Changing conversationRevision invalidates cache as well.
  bundle.conversationRevision = 2;
  const afterRevision = buildSubagentViewerSnapshot(bundle, "parent-call-1");
  assert.ok(afterRevision);
  assert.notEqual(afterRevision, afterProjected);

  // Replacing messageTimeline (even at the same revision counter) invalidates cached promptText.
  let replacementId = 1;
  bundle.messageTimeline = DesktopMessageTimeline.fromMessages(
    [
      { id: 1, role: "user", content: "Explore", pending: false },
      {
        id: 2,
        role: "assistant",
        content: "",
        pending: false,
        tool: {
          toolCallId: "parent-call-1",
          toolName: "subagent",
          phase: "succeeded",
          headline: "Explore",
          headlineDetail: "Updated restored prompt",
          detailLines: [],
        },
      },
    ],
    { allocateMessageId: () => replacementId++ },
  );
  const afterTimelineReplace = buildSubagentViewerSnapshot(bundle, "parent-call-1");
  assert.ok(afterTimelineReplace);
  assert.notEqual(afterTimelineReplace, afterRevision);
  assert.equal(afterTimelineReplace.promptText, "Updated restored prompt");

  // Bumping toolExecutor.mcpCatalogRevision() invalidates both viewer and history caches.
  let catalogRevision = 1;
  bundle.toolExecutor = {
    mcpCatalogRevision: () => catalogRevision,
    mcpToolDisplayTitles: () => undefined,
  } as never;
  const withExecutorRev1 = buildSubagentViewerSnapshot(bundle, "parent-call-1");
  catalogRevision = 2;
  const withExecutorRev2 = buildSubagentViewerSnapshot(bundle, "parent-call-1");
  assert.ok(withExecutorRev1 && withExecutorRev2);
  assert.notEqual(withExecutorRev2, withExecutorRev1);
});

test("buildSubagentViewerSnapshot invalidates viewer and history caches when i18n.language changes", async () => {
  let nextId = 1;
  const timeline = DesktopMessageTimeline.fromMessages(
    [
      { id: 1, role: "user", content: "Inspect", pending: false },
      {
        id: 2,
        role: "assistant",
        content: "",
        pending: false,
        tool: {
          toolCallId: "parent-call-locale",
          toolName: "subagent",
          phase: "succeeded",
          headline: "Inspect",
          headlineDetail: "Inspect repo",
          detailLines: [],
        },
      },
    ],
    { allocateMessageId: () => nextId++ },
  );
  const entry = {
    summary: {
      sessionId: "sub-locale",
      parentToolCallId: "parent-call-locale",
      title: "Inspect",
      status: "completed" as const,
      finalOutput: "Done.",
    },
    llmHistory: [
      { role: "user" as const, content: "Inspect repo" },
      {
        role: "assistant" as const,
        content: "",
        toolCalls: [{ id: "tc-1", name: "read_file", argumentsJson: '{"path":"a.ts"}' }],
      },
      { role: "tool" as const, toolCallId: "tc-1", content: "ok" },
      { role: "assistant" as const, content: "Done." },
    ],
  } as unknown as SubagentSessionArchiveEntry;
  const bundle = {
    id: "parent-locale",
    conversationRevision: 1,
    runtime: undefined,
    archiveSubagentSessions: [entry],
    storedChildSessions: [],
    subagentDesktopMessagesBySessionId: new Map(),
    subagentConversationProjections: new Map(),
    messageTimeline: timeline,
    toolExecutor: undefined,
  } as unknown as SessionBundle;

  const originalLanguage = i18n.language;
  try {
    await i18n.changeLanguage("en-US");
    const enSnap1 = buildSubagentViewerSnapshot(bundle, "parent-call-locale");
    const enSnap2 = buildSubagentViewerSnapshot(bundle, "parent-call-locale");
    assert.ok(enSnap1);
    assert.equal(enSnap2, enSnap1);

    await i18n.changeLanguage("zh-Hans-CN");
    const zhSnap = buildSubagentViewerSnapshot(bundle, "parent-call-locale");
    assert.ok(zhSnap);
    assert.notEqual(zhSnap, enSnap1);
  } finally {
    await i18n.changeLanguage(originalLanguage);
  }
});
