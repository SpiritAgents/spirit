import { app, BrowserWindow, Notification } from "electron";

import type {
  DesktopNotificationAction,
  DesktopNotificationContext,
  DesktopNotificationKind,
} from "../src/lib/desktop-notification-types.js";

import {
  buildWindowsToastXml,
  parseWindowsToastActivation,
  resolveNotificationActionIndex,
  shouldUseWindowsToastXml,
} from "../src/lib/windows-toast-xml.js";

const DESKTOP_APP_USER_MODEL_ID = "dev.spirit.desktop";

export type DesktopNotificationPayload = {
  title: string;
  body?: string;
  tag?: string;
  silent?: boolean;
  actions?: DesktopNotificationAction[];
  kind?: DesktopNotificationKind;
  context?: DesktopNotificationContext;
};

export type DesktopNotificationReplyPayload = {
  kind: Extract<DesktopNotificationKind, "approval" | "ask-questions">;
  text: string;
  context?: DesktopNotificationContext;
};

export type ApprovalNotificationHandler = (
  decision: "allow" | "deny",
  context: DesktopNotificationContext,
) => Promise<void>;

/** Opens what a notification refers to (a session or an extension page), recreating the window if needed. */
export type NotificationOpenHandler = (context: DesktopNotificationContext) => void | Promise<void>;

export type NotificationReplyHandler = (
  payload: DesktopNotificationReplyPayload,
) => void | Promise<void>;

let mainWindowRef: BrowserWindow | undefined;
let approvalHandler: ApprovalNotificationHandler | undefined;
let openHandler: NotificationOpenHandler | undefined;
let replyHandler: NotificationReplyHandler | undefined;
let permissionGranted = false;
let windowsActivationHandlerRegistered = false;
const approvalActionsInFlight = new Set<string>();

const activeTags = new Map<string, Notification>();

function focusMainWindow(): void {
  const window = mainWindowRef;
  if (!window || window.isDestroyed()) {
    return;
  }
  if (window.isMinimized()) {
    window.restore();
  }
  window.show();
  window.focus();
}

function openNotificationTarget(context: DesktopNotificationContext): void {
  if (!openHandler) {
    focusMainWindow();
    return;
  }
  void Promise.resolve(openHandler(context)).catch(() => undefined);
}

function approvalInFlightKey(context: DesktopNotificationContext): string {
  if (context.requestId) {
    return `request:${context.requestId}`;
  }
  if (context.sessionId) {
    return `session:${context.sessionId}`;
  }
  return "__default__";
}

function handleApprovalActionIndex(
  index: number | undefined,
  context: DesktopNotificationContext,
): void {
  if (index !== 0 && index !== 1) {
    openNotificationTarget(context);
    return;
  }
  const key = approvalInFlightKey(context);
  void (async () => {
    if (approvalActionsInFlight.has(key)) {
      return;
    }
    approvalActionsInFlight.add(key);
    try {
      await approvalHandler?.(index === 0 ? "allow" : "deny", context);
    } finally {
      approvalActionsInFlight.delete(key);
    }
  })();
}

function handleWindowsToastActivation(details: {
  type?: string;
  actionIndex?: number;
  arguments?: string;
}): void {
  const parsed = parseWindowsToastActivation(details);
  const context: DesktopNotificationContext = {
    ...(parsed.requestId ? { requestId: parsed.requestId } : {}),
    ...(parsed.sessionId ? { sessionId: parsed.sessionId } : {}),
  };
  if (parsed.kind === "action") {
    handleApprovalActionIndex(parsed.actionIndex, context);
    return;
  }
  openNotificationTarget(context);
}

function registerWindowsNotificationActivationHandler(): void {
  if (windowsActivationHandlerRegistered || process.platform !== "win32") {
    return;
  }
  const notificationWithActivation = Notification as typeof Notification & {
    handleActivation?: (
      callback: (details: { type?: string; actionIndex?: number; arguments?: string }) => void,
    ) => void;
  };
  if (typeof notificationWithActivation.handleActivation !== "function") {
    return;
  }
  windowsActivationHandlerRegistered = true;
  notificationWithActivation.handleActivation((details) => {
    handleWindowsToastActivation(details);
  });
}

/** Register early in `app.whenReady()` so toast button clicks are not missed. */
export function registerWindowsToastActivationHandler(): void {
  if (process.platform === "win32") {
    app.setAppUserModelId(DESKTOP_APP_USER_MODEL_ID);
    registerWindowsNotificationActivationHandler();
  }
}

async function ensureNotificationPermission(): Promise<boolean> {
  if (!Notification.isSupported()) {
    return false;
  }
  if (process.platform !== "darwin") {
    return true;
  }
  if (permissionGranted) {
    return true;
  }
  const notificationWithPermission = Notification as typeof Notification & {
    requestPermission?: () => Promise<"granted" | "denied" | "default">;
  };
  if (typeof notificationWithPermission.requestPermission === "function") {
    try {
      const status = await notificationWithPermission.requestPermission();
      if (status === "denied") {
        return false;
      }
      if (status === "granted") {
        permissionGranted = true;
      }
    } catch {
      // ignore permission errors
    }
  }
  return true;
}

export function registerDesktopNotifications(mainWindow: BrowserWindow): void {
  mainWindowRef = mainWindow;
  registerWindowsToastActivationHandler();
}

export function setApprovalNotificationHandler(
  handler: ApprovalNotificationHandler | undefined,
): void {
  approvalHandler = handler;
}

export function setNotificationOpenHandler(handler: NotificationOpenHandler | undefined): void {
  openHandler = handler;
}

export function setNotificationReplyHandler(handler: NotificationReplyHandler | undefined): void {
  replyHandler = handler;
}

export async function showDesktopNotification(
  payload: DesktopNotificationPayload,
): Promise<boolean> {
  if (!(await ensureNotificationPermission())) {
    return false;
  }

  const tag = payload.tag?.trim() || undefined;
  if (tag) {
    const previous = activeTags.get(tag);
    if (previous) {
      previous.close();
      activeTags.delete(tag);
    }
  }

  const textAction = payload.actions?.find((action) => action.type === "text");
  const buttonActions = payload.actions?.filter((action) => action.type === "button") ?? [];
  const replyKind =
    payload.kind === "approval" || payload.kind === "ask-questions" ? payload.kind : undefined;
  const windowsToastPayload = {
    requestId: payload.context?.requestId,
    sessionId: payload.context?.sessionId,
    title: payload.title,
    body: payload.body,
    tag,
    silent: payload.silent === true,
    actions: buttonActions.map((action) => ({ type: "button" as const, text: action.text })),
  };
  const useWindowsToastXml =
    process.platform === "win32" && shouldUseWindowsToastXml(windowsToastPayload);

  const notification = useWindowsToastXml
    ? new Notification({
        toastXml: buildWindowsToastXml(windowsToastPayload),
        silent: payload.silent === true,
        ...(tag ? { tag } : {}),
      })
    : new Notification({
        title: payload.title,
        body: payload.body,
        silent: payload.silent === true,
        ...(tag ? { tag } : {}),
        ...(buttonActions.length > 0
          ? {
              actions: buttonActions.map((action) => ({
                type: "button" as const,
                text: action.text,
              })),
            }
          : {}),
        ...(textAction && replyKind && process.platform === "darwin"
          ? { hasReply: true, replyPlaceholder: textAction.placeholder ?? textAction.text }
          : {}),
      });

  notification.on("click", () => {
    openNotificationTarget(payload.context ?? {});
  });

  if (payload.kind === "approval" && buttonActions.length > 0) {
    notification.on("action", (event, legacyIndex) => {
      handleApprovalActionIndex(
        resolveNotificationActionIndex(event, legacyIndex),
        payload.context ?? {},
      );
    });
  }

  if (replyKind && textAction) {
    notification.on("reply", (_event, reply) => {
      void Promise.resolve(
        replyHandler?.({
          kind: replyKind,
          text: reply,
          context: payload.context,
        }),
      ).catch(() => undefined);
    });
  }

  notification.on("close", () => {
    if (tag) {
      activeTags.delete(tag);
    }
  });

  notification.show();
  if (tag) {
    activeTags.set(tag, notification);
  }
  return true;
}
