import assert from "node:assert/strict";
import { test } from "vitest";

import type { PendingQuestionsSnapshot } from "@spiritagent/api/types";
import { product } from "@spiritagent/product";
import i18n from "@spiritagent/i18n/host";
import {
  showExtensionNotification,
  createSessionSettleTracker,
  notifySessionTaskComplete,
  setDesktopNotificationAdapter,
  setDesktopNotificationsEnabledSource,
  syncSessionPendingNotifications,
  type DesktopAttentionFlags,
  type SessionPendingAttention,
} from "./desktop-notifications.js";

const extensionNotice = {
  title: "Report",
  tag: "job-1",
  page: { contributionId: "tasks", route: "job-1" },
};

test("extension notifications respect presence and keep navigation scoped to the sending extension", async () => {
  let away = false;
  const shown: unknown[] = [];
  setDesktopNotificationAdapter({
    isAway: async () => away,
    show: async (payload) => {
      shown.push(payload);
    },
    syncAttention() {},
  });
  try {
    assert.equal(await showExtensionNotification("personal/demo", extensionNotice), false);
    away = true;
    assert.equal(await showExtensionNotification("personal/demo", extensionNotice), true);
    assert.deepEqual(shown, [
      {
        kind: "extension",
        title: "Report",
        tag: "spirit-extension-personal%2Fdemo:job-1",
        context: {
          page: { extensionId: "personal/demo", contributionId: "tasks", route: "job-1" },
        },
      },
    ]);
  } finally {
    setDesktopNotificationAdapter(undefined);
  }
});

const approvalEntry = (requestId: string): SessionPendingAttention => ({
  sessionId: "/tmp/chat.json",
  sessionName: "Refactor notes",
  kind: "approval",
  key: requestId,
  requestId,
  approval: {
    prompt: {
      kind: "tool",
      request: { kind: "shell", command: "make", reason: "run the build", terminal: "zsh" },
    },
    toolName: "shell",
    workspaceRoot: "/tmp",
  },
});

const questionsEntry: SessionPendingAttention = {
  sessionId: "/tmp/other.json",
  sessionName: "Other",
  kind: "ask-questions",
  key: "questions-1:call-1",
  questions: () =>
    ({
      requestId: "questions-1",
      toolCallId: "call-1",
      toolName: "ask_questions",
      request: { questions: [{ id: "q1", title: "Which target?", options: [] }] },
    }) as unknown as PendingQuestionsSnapshot,
};

test("pending requests notify once per request across sessions and drive attention", async () => {
  let away = true;
  const shown: Array<{ kind: string; title: string; body?: string; context: unknown }> = [];
  const attention: DesktopAttentionFlags[] = [];
  const language = i18n.language;
  await i18n.changeLanguage("en-US");
  setDesktopNotificationAdapter({
    isAway: async () => away,
    show: async (payload) => {
      shown.push(payload);
    },
    syncAttention: (flags) => {
      attention.push(flags);
    },
  });
  try {
    await syncSessionPendingNotifications([approvalEntry("request-1"), questionsEntry]);
    await syncSessionPendingNotifications([approvalEntry("request-1"), questionsEntry]);
    assert.deepEqual(
      shown.map(({ kind, title, body, context }) => ({ kind, title, body, context })),
      [
        {
          kind: "approval",
          title: "Refactor notes",
          body:
            process.platform === "linux"
              ? `Allow ${product.name} to run the build?\nReturn to the app to handle approval.`
              : `Allow ${product.name} to run the build?`,
          context: { requestId: "request-1", sessionId: "/tmp/chat.json" },
        },
        {
          kind: "ask-questions",
          title: "Other",
          body: "1 question to answer",
          context: {
            requestId: "questions-1",
            questionToolCallId: "call-1",
            questionId: "q1",
            sessionId: "/tmp/other.json",
          },
        },
      ],
    );
    assert.equal(attention.length, 1);
    assert.equal(attention[0]?.needsApproval, true);
    assert.equal(attention[0]?.needsQuestions, true);

    away = false;
    await syncSessionPendingNotifications([approvalEntry("request-2")]);
    away = true;
    await syncSessionPendingNotifications([approvalEntry("request-2")]);
    assert.equal(shown.length, 2);

    await syncSessionPendingNotifications([]);
    assert.deepEqual(attention.at(-1), { needsApproval: false, needsQuestions: false });
  } finally {
    setDesktopNotificationAdapter(undefined);
    await i18n.changeLanguage(language);
  }
});

test("the system notification setting silences every host notification and clears attention", async () => {
  let enabled = false;
  const shown: unknown[] = [];
  const attention: DesktopAttentionFlags[] = [];
  setDesktopNotificationsEnabledSource(() => enabled);
  setDesktopNotificationAdapter({
    isAway: async () => true,
    show: async (payload) => {
      shown.push(payload);
    },
    syncAttention: (flags) => {
      attention.push(flags);
    },
  });
  try {
    await notifySessionTaskComplete({ sessionId: "s", sessionName: "S", finalReply: "Done" });
    await showExtensionNotification("personal/demo", extensionNotice);
    await syncSessionPendingNotifications([approvalEntry("request-3")]);
    assert.equal(shown.length, 0);
    assert.deepEqual(attention, [{ needsApproval: false, needsQuestions: false }]);

    enabled = true;
    await showExtensionNotification("personal/demo", extensionNotice);
    assert.equal(shown.length, 1);
  } finally {
    setDesktopNotificationsEnabledSource(() => true);
    setDesktopNotificationAdapter(undefined);
  }
});

test("settle tracker reports each busy → idle edge once, wherever the flip happened", () => {
  const settled = createSessionSettleTracker<{ id: string }>();
  const session = { id: "provisional" };
  assert.equal(settled(session, false), false);
  assert.equal(settled(session, true), false);
  // The id is rekeyed mid-turn (first save); the same session object keeps its history.
  session.id = "/tmp/chat.json";
  assert.equal(settled(session, true), false);
  assert.equal(settled(session, false), true);
  assert.equal(settled(session, false), false);

  // First observation already idle (the turn started and finished between observations of
  // another session) never counts as a completion.
  assert.equal(settled({ id: "other" }, false), false);
});
