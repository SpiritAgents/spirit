import type { HostAutomationDefinition, HostAutomationRun } from "@spiritagent/automations";
import type { PendingQuestionsSnapshot, PendingToolApprovalSnapshot } from "@spiritagent/api/types";
import {
  approvalNotificationBody,
  formatSessionPrefixedTitle,
} from "./desktop-notification-copy.js";
import i18n from "@spiritagent/sessions/lib/i18n-host";
import { markdownToPlainText } from "@spiritagent/sessions/lib/markdown-plain-text";

export type DesktopNotificationAction =
  | { type: "button"; text: string; action: "allow" | "deny" }
  | { type: "text"; text: string; placeholder?: string; action: "reply" };

export interface DesktopNotificationContext {
  automationId?: string;
  runId?: string;
  sessionPath?: string;
  requestId?: string;
  questionToolCallId?: string;
  questionId?: string;
}

export interface DesktopNotificationPayload {
  title: string;
  body?: string;
  tag: string;
  kind: "automation" | "task-complete" | "approval" | "ask-questions";
  actions?: DesktopNotificationAction[];
  context: DesktopNotificationContext;
}

/** Taskbar / Dock attention for pending approvals and questions across all sessions. */
export interface DesktopAttentionFlags {
  needsApproval: boolean;
  needsQuestions: boolean;
  attentionBlockKey?: string;
}

export interface DesktopNotificationAdapter {
  isAway(): Promise<boolean>;
  show(payload: DesktopNotificationPayload): Promise<unknown>;
  syncAttention(flags: DesktopAttentionFlags): void;
}

let adapter: DesktopNotificationAdapter | undefined;
let notificationsEnabled: () => boolean = () => true;
const notifiedPendingIds = new Set<string>();
let lastAttentionKey: string | undefined;

export function setDesktopNotificationAdapter(next: DesktopNotificationAdapter | undefined): void {
  adapter = next;
  lastAttentionKey = undefined;
}

/** Reads the user's System Notifications setting; every host notification honors it. */
export function setDesktopNotificationsEnabledSource(source: () => boolean): void {
  notificationsEnabled = source;
}

async function notificationAdapterWhenAway(): Promise<DesktopNotificationAdapter | undefined> {
  if (!adapter || !notificationsEnabled() || !(await adapter.isAway())) {
    return undefined;
  }
  return adapter;
}

/**
 * Tracks each session's last observed activity and reports a busy → idle edge exactly once.
 * Keyed by object identity because session ids can be rekeyed while a turn runs.
 */
export function createSessionSettleTracker<Session extends object>(): (
  session: Session,
  active: boolean,
) => boolean {
  const observed = new WeakMap<Session, boolean>();
  return (session, active) => {
    const wasActive = observed.get(session);
    observed.set(session, active);
    return wasActive === true && !active;
  };
}

/** IM-style completion body: the final reply as plain text; line length and truncation are left to the system. */
function taskCompleteBody(finalReply: string): string {
  return markdownToPlainText(finalReply) || i18n.t("notification.taskComplete.fallbackBody");
}

function sessionTitle(sessionName: string): string {
  return sessionName.trim() || i18n.t("notification.defaultThreadName");
}

export async function notifySessionTaskComplete(input: {
  sessionId: string;
  sessionName: string;
  sessionPath?: string;
  finalReply: string;
}): Promise<void> {
  const target = await notificationAdapterWhenAway();
  if (!target) {
    return;
  }
  await target.show({
    title: sessionTitle(input.sessionName),
    body: taskCompleteBody(input.finalReply),
    tag: `spirit-task-complete-${input.sessionId}`,
    kind: "task-complete",
    context: input.sessionPath ? { sessionPath: input.sessionPath } : {},
  });
}

export type SessionPendingAttention = {
  sessionId: string;
  sessionName: string;
  sessionPath?: string;
  /** Identifies the pending request; a changed key is a new request. */
  key: string;
} & (
  | { kind: "approval"; approval: () => PendingToolApprovalSnapshot }
  | { kind: "ask-questions"; questions: () => PendingQuestionsSnapshot }
);

/** Keyed by the request, not the session: session ids are rekeyed when a session is first saved. */
function pendingEntryId(entry: SessionPendingAttention): string {
  return `${entry.kind}:${entry.key}`;
}

function approvalNotificationPayload(
  entry: Extract<SessionPendingAttention, { kind: "approval" }>,
): DesktopNotificationPayload {
  const approval = entry.approval();
  const body = approvalNotificationBody(approval.toolName, approval.prompt);
  const isWindows = process.platform === "win32";
  const isMac = process.platform === "darwin";
  const actions: DesktopNotificationAction[] = [
    { type: "button", text: i18n.t("app.allow"), action: "allow" },
    { type: "button", text: i18n.t("app.deny"), action: "deny" },
    ...(isMac
      ? [
          {
            type: "text" as const,
            text: i18n.t("notification.approval.reply"),
            action: "reply" as const,
          },
        ]
      : []),
  ];
  return {
    kind: "approval",
    tag: `spirit-approval-${entry.sessionId}`,
    title: formatSessionPrefixedTitle(
      sessionTitle(entry.sessionName),
      i18n.t("notification.approval.title"),
    ),
    body: isWindows ? body : `${body}\n${i18n.t("notification.approval.returnToApp")}`,
    ...(isWindows || isMac ? { actions } : {}),
    context: {
      ...(approval.requestId ? { requestId: approval.requestId } : {}),
      ...(entry.sessionPath ? { sessionPath: entry.sessionPath } : {}),
    },
  };
}

function askQuestionsNotificationPayload(
  entry: Extract<SessionPendingAttention, { kind: "ask-questions" }>,
): DesktopNotificationPayload {
  const pending = entry.questions();
  const questionCount = pending.request.questions.length;
  const detail =
    pending.request.title?.trim() ||
    (questionCount > 0
      ? i18n.t("notification.askQuestions.nQuestions", { count: questionCount })
      : i18n.t("notification.askQuestions.fallback"));
  const singleQuestion = questionCount === 1 ? pending.request.questions[0] : undefined;
  return {
    kind: "ask-questions",
    tag: `spirit-ask-${pending.toolCallId}`,
    title: formatSessionPrefixedTitle(
      sessionTitle(entry.sessionName),
      i18n.t("notification.askQuestions.title"),
    ),
    body: detail,
    ...(singleQuestion && process.platform === "darwin"
      ? {
          actions: [
            {
              type: "text" as const,
              text: i18n.t("notification.askQuestions.reply"),
              placeholder: singleQuestion.title,
              action: "reply" as const,
            },
          ],
        }
      : {}),
    context: {
      ...(pending.requestId ? { requestId: pending.requestId } : {}),
      questionToolCallId: pending.toolCallId,
      ...(singleQuestion ? { questionId: singleQuestion.id } : {}),
      ...(entry.sessionPath ? { sessionPath: entry.sessionPath } : {}),
    },
  };
}

function syncAttention(entries: readonly SessionPendingAttention[]): void {
  const flags: DesktopAttentionFlags = {
    needsApproval: entries.some((entry) => entry.kind === "approval"),
    needsQuestions: entries.some((entry) => entry.kind === "ask-questions"),
  };
  const blockKey = entries
    .map((entry) => pendingEntryId(entry))
    .sort()
    .join("|");
  if (blockKey) {
    flags.attentionBlockKey = blockKey;
  }
  if (!adapter || blockKey === lastAttentionKey) {
    return;
  }
  lastAttentionKey = blockKey;
  adapter.syncAttention(flags);
}

/**
 * Called with every session's current pending approval / questions. Requests seen for the first
 * time notify while the user is away; requests first seen while present never notify later.
 */
export async function syncSessionPendingNotifications(
  entries: readonly SessionPendingAttention[],
): Promise<void> {
  const enabled = notificationsEnabled();
  syncAttention(enabled ? entries : []);
  const fresh = entries.filter((entry) => !notifiedPendingIds.has(pendingEntryId(entry)));
  notifiedPendingIds.clear();
  for (const entry of entries) {
    notifiedPendingIds.add(pendingEntryId(entry));
  }
  if (fresh.length === 0) {
    return;
  }
  const target = await notificationAdapterWhenAway();
  if (!target) {
    return;
  }
  for (const entry of fresh) {
    await target.show(
      entry.kind === "approval"
        ? approvalNotificationPayload(entry)
        : askQuestionsNotificationPayload(entry),
    );
  }
}

const notifiedTriggerErrors = new Map<string, string>();

export async function notifyAutomationRunFinished(
  definition: HostAutomationDefinition,
  run: HostAutomationRun,
  finalReply: string,
): Promise<void> {
  const target = await notificationAdapterWhenAway();
  if (!target) {
    return;
  }
  const context = {
    automationId: definition.id,
    runId: run.id,
    sessionPath: run.sessionPath,
  };
  const tag = `spirit-automation-${definition.id}`;
  if (run.status === "completed") {
    await target.show({
      title: definition.title,
      body: taskCompleteBody(finalReply),
      tag,
      kind: "automation",
      context,
    });
    return;
  }
  const titleKey =
    run.status === "blocked"
      ? "notification.automation.blockedTitle"
      : "notification.automation.failedTitle";
  await target.show({
    title: i18n.t(titleKey, { title: definition.title }),
    ...(run.error ? { body: run.error } : {}),
    tag,
    kind: "automation",
    context,
  });
}

export async function notifyAutomationTriggerError(
  definition: HostAutomationDefinition,
  error: string | undefined,
): Promise<void> {
  const normalized = error?.trim() || undefined;
  if (!normalized) {
    notifiedTriggerErrors.delete(definition.id);
    return;
  }
  if (notifiedTriggerErrors.get(definition.id) === normalized) {
    return;
  }
  const target = await notificationAdapterWhenAway();
  if (!target) {
    return;
  }
  notifiedTriggerErrors.set(definition.id, normalized);
  await target.show({
    title: i18n.t("notification.automation.triggerErrorTitle", { title: definition.title }),
    body: normalized,
    tag: `spirit-automation-${definition.id}`,
    kind: "automation",
    context: { automationId: definition.id },
  });
}

export function resetAutomationTriggerErrorNotification(automationId: string): void {
  notifiedTriggerErrors.delete(automationId);
}
