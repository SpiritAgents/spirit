import assert from "node:assert/strict";
import { test } from "vitest";

import type { HostAutomationDefinition, HostAutomationRun } from "@spiritagent/automations";
import type { PendingQuestionsSnapshot } from "@spiritagent/api/types";
import { product } from "@spiritagent/product";
import i18n from "@spiritagent/sessions/lib/i18n-host";
import {
  notifyAutomationRunFinished,
  notifyAutomationTriggerError,
  createSessionSettleTracker,
  notifySessionTaskComplete,
  resetAutomationTriggerErrorNotification,
  setDesktopNotificationAdapter,
  setDesktopNotificationsEnabledSource,
  syncSessionPendingNotifications,
  type DesktopAttentionFlags,
  type SessionPendingAttention,
} from "./desktop-notifications.js";

const definition: HostAutomationDefinition = {
  id: "automation-1",
  title: "Demo",
  overview: "Run demo",
  trigger: { kind: "time", schedule: { kind: "hourly" } },
  workspaceRoot: "/tmp",
  modelRef: { providerId: "test", name: "local" },
  approvalLevel: "default",
  enabled: true,
  createdAtUnixMs: 1,
  updatedAtUnixMs: 1,
};

function run(status: HostAutomationRun["status"]): HostAutomationRun {
  return {
    id: `run-${status}`,
    automationId: definition.id,
    sessionPath: "/tmp/automation.json",
    status,
    startedAtUnixMs: 1,
  };
}

test("run notifications are emitted only while away and retain their navigation context", async () => {
  let away = false;
  const shown: unknown[] = [];
  setDesktopNotificationAdapter({
    isAway: async () => away,
    show: async (payload) => {
      shown.push(payload);
    },
    syncAttention: () => {},
  });
  try {
    await notifyAutomationRunFinished(definition, run("completed"), "Report");
    assert.equal(shown.length, 0);
    away = true;
    await notifyAutomationRunFinished(definition, run("blocked"), "");
    assert.equal(shown.length, 1);
    assert.deepEqual(shown[0], {
      title: "Demo needs attention",
      tag: "spirit-automation-automation-1",
      kind: "automation",
      context: {
        automationId: "automation-1",
        runId: "run-blocked",
        sessionPath: "/tmp/automation.json",
      },
    });
  } finally {
    setDesktopNotificationAdapter(undefined);
  }
});

test("completed runs use the automation title and the plain-text final reply", async () => {
  const shown: unknown[] = [];
  setDesktopNotificationAdapter({
    isAway: async () => true,
    show: async (payload) => {
      shown.push(payload);
    },
    syncAttention: () => {},
  });
  try {
    await notifyAutomationRunFinished(
      definition,
      run("completed"),
      "## Summary\n\n- **Built** the `demo`\n- Opened [the report](https://example.com)",
    );
    await notifyAutomationRunFinished(definition, run("completed"), "  ");
    assert.deepEqual(shown, [
      {
        title: "Demo",
        body: "Summary Built the demo Opened the report",
        tag: "spirit-automation-automation-1",
        kind: "automation",
        context: {
          automationId: "automation-1",
          runId: "run-completed",
          sessionPath: "/tmp/automation.json",
        },
      },
      {
        title: "Demo",
        body: "Task completed",
        tag: "spirit-automation-automation-1",
        kind: "automation",
        context: {
          automationId: "automation-1",
          runId: "run-completed",
          sessionPath: "/tmp/automation.json",
        },
      },
    ]);
  } finally {
    setDesktopNotificationAdapter(undefined);
  }
});

test("session completion uses the session name and the plain-text final reply", async () => {
  let away = false;
  const shown: unknown[] = [];
  setDesktopNotificationAdapter({
    isAway: async () => away,
    show: async (payload) => {
      shown.push(payload);
    },
    syncAttention: () => {},
  });
  try {
    const input = {
      sessionId: "/tmp/chat.json",
      sessionName: "Refactor notes",
      sessionPath: "/tmp/chat.json",
      finalReply: "All **tests** pass.",
    };
    await notifySessionTaskComplete(input);
    assert.equal(shown.length, 0);
    away = true;
    await notifySessionTaskComplete(input);
    await notifySessionTaskComplete({ sessionId: "draft", sessionName: " ", finalReply: "" });
    assert.deepEqual(shown, [
      {
        title: "Refactor notes",
        body: "All tests pass.",
        tag: "spirit-task-complete-/tmp/chat.json",
        kind: "task-complete",
        context: { sessionPath: "/tmp/chat.json" },
      },
      {
        title: "Thread",
        body: "Task completed",
        tag: "spirit-task-complete-draft",
        kind: "task-complete",
        context: {},
      },
    ]);
  } finally {
    setDesktopNotificationAdapter(undefined);
  }
});

test("trigger errors dedupe, allow changed errors, and reset after recovery", async () => {
  const shown: unknown[] = [];
  setDesktopNotificationAdapter({
    isAway: async () => true,
    show: async (payload) => {
      shown.push(payload);
    },
    syncAttention: () => {},
  });
  try {
    await notifyAutomationTriggerError(definition, "offline");
    await notifyAutomationTriggerError(definition, "offline");
    assert.equal(shown.length, 1);
    await notifyAutomationTriggerError(definition, "denied");
    assert.equal(shown.length, 2);
    await notifyAutomationTriggerError(definition, undefined);
    assert.equal(shown.length, 2);
    await notifyAutomationTriggerError(definition, "offline");
    assert.equal(shown.length, 3);
  } finally {
    resetAutomationTriggerErrorNotification(definition.id);
    setDesktopNotificationAdapter(undefined);
  }
});

test("trigger errors first seen while present notify after the user goes away", async () => {
  let away = false;
  const shown: unknown[] = [];
  setDesktopNotificationAdapter({
    isAway: async () => away,
    show: async (payload) => {
      shown.push(payload);
    },
    syncAttention: () => {},
  });
  try {
    await notifyAutomationTriggerError(definition, "offline");
    assert.equal(shown.length, 0);
    away = true;
    await notifyAutomationTriggerError(definition, "offline");
    assert.equal(shown.length, 1);
    await notifyAutomationTriggerError(definition, "offline");
    assert.equal(shown.length, 1);
  } finally {
    resetAutomationTriggerErrorNotification(definition.id);
    setDesktopNotificationAdapter(undefined);
  }
});

const approvalEntry = (requestId: string): SessionPendingAttention => ({
  sessionId: "/tmp/chat.json",
  sessionName: "Refactor notes",
  sessionPath: "/tmp/chat.json",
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
  sessionPath: "/tmp/other.json",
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
  await i18n.changeLanguage("en");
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
          context: { requestId: "request-1", sessionPath: "/tmp/chat.json" },
        },
        {
          kind: "ask-questions",
          title: "Other",
          body: "1 question to answer",
          context: {
            requestId: "questions-1",
            questionToolCallId: "call-1",
            questionId: "q1",
            sessionPath: "/tmp/other.json",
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
    await notifyAutomationRunFinished(definition, run("completed"), "Done");
    await notifyAutomationTriggerError(definition, "offline");
    await syncSessionPendingNotifications([approvalEntry("request-3")]);
    assert.equal(shown.length, 0);
    assert.deepEqual(attention, [{ needsApproval: false, needsQuestions: false }]);

    enabled = true;
    await notifyAutomationTriggerError(definition, "offline");
    assert.equal(shown.length, 1);
  } finally {
    resetAutomationTriggerErrorNotification(definition.id);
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

test("question counts use the locale's plural forms", async () => {
  const language = i18n.language;
  try {
    await i18n.changeLanguage("en");
    assert.equal(
      i18n.t("notification.askQuestions.nQuestions", { count: 1 }),
      "1 question to answer",
    );
    assert.equal(
      i18n.t("notification.askQuestions.nQuestions", { count: 3 }),
      "3 questions to answer",
    );
    await i18n.changeLanguage("ru");
    assert.equal(
      i18n.t("notification.askQuestions.nQuestions", { count: 1 }),
      "1 вопрос для ответа",
    );
    assert.equal(
      i18n.t("notification.askQuestions.nQuestions", { count: 3 }),
      "3 вопроса для ответа",
    );
    assert.equal(
      i18n.t("notification.askQuestions.nQuestions", { count: 5 }),
      "5 вопросов для ответа",
    );
  } finally {
    await i18n.changeLanguage(language);
  }
});
