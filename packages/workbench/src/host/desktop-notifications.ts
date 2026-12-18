import type { SpiritNotification } from "@spiritagent/extension-sdk";
import type { PendingQuestionsSnapshot } from "@spiritagent/api/types";
import {
  approvalNotificationBody,
  type ApprovalNotificationInput,
} from "./desktop-notification-copy.js";
import i18n from "@spiritagent/i18n/host";
import { markdownToPlainText } from "@spiritagent/api/lib/markdown-plain-text";

export type DesktopNotificationAction =
  | { type: "button"; text: string; action: "allow" | "deny" }
  | { type: "text"; text: string; placeholder?: string; action: "reply" };

export interface DesktopNotificationContext {
  page?: { extensionId: string; contributionId: string; route?: string };
  sessionId?: string;
  requestId?: string;
  questionToolCallId?: string;
  questionId?: string;
}

export interface DesktopNotificationPayload {
  title: string;
  body?: string;
  tag: string;
  kind: "extension" | "task-complete" | "approval" | "ask-questions";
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
    context: { sessionId: input.sessionId },
  });
}

export type SessionPendingAttention = {
  sessionId: string;
  sessionName: string;
  /** Identifies the pending request; a changed key is a new request. */
  key: string;
} & (
  | { kind: "approval"; requestId?: string; approval: ApprovalNotificationInput }
  | { kind: "ask-questions"; questions: () => PendingQuestionsSnapshot }
);

/** Keyed by the request, not the session: session ids are rekeyed when a session is first saved. */
function pendingEntryId(entry: SessionPendingAttention): string {
  return `${entry.kind}:${entry.key}`;
}

function approvalNotificationPayload(
  entry: Extract<SessionPendingAttention, { kind: "approval" }>,
): DesktopNotificationPayload {
  const body = approvalNotificationBody(entry.approval);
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
    title: sessionTitle(entry.sessionName),
    // Without notification actions (Linux) the question can only be answered in the app.
    ...(isWindows || isMac
      ? { body, actions }
      : { body: `${body}\n${i18n.t("notification.approval.returnToApp")}` }),
    context: {
      ...(entry.requestId ? { requestId: entry.requestId } : {}),
      sessionId: entry.sessionId,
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
    title: sessionTitle(entry.sessionName),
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
      sessionId: entry.sessionId,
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

export async function showExtensionNotification(
  extensionId: string,
  notification: SpiritNotification,
): Promise<boolean> {
  const target = await notificationAdapterWhenAway();
  if (!target) return false;
  const { title, body, tag, page, sessionId } = notification;
  const shown = await target.show({
    title,
    ...(body !== undefined ? { body } : {}),
    tag: `spirit-extension-${encodeURIComponent(extensionId)}:${tag}`,
    kind: "extension",
    context: {
      ...(sessionId ? { sessionId } : {}),
      ...(page
        ? {
            page: {
              contributionId: page.contributionId,
              ...(page.route !== undefined ? { route: page.route } : {}),
              extensionId,
            },
          }
        : {}),
    },
  });
  return shown !== false;
}
