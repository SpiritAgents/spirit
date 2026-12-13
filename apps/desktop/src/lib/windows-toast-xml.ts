export type WindowsToastPayload = {
  requestId?: string;
  sessionId?: string;
  title: string;
  body?: string;
  tag?: string;
  silent?: boolean;
  actions?: Array<{ type: "button"; text: string }>;
};

const TOAST_TEXT_LINE_MAX = 4;
const TOAST_ACTION_MAX = 2;

export function escapeToastXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function toastTextLines(payload: WindowsToastPayload): string[] {
  const lines: string[] = [];
  const title = payload.title?.trim();
  if (title) {
    lines.push(title);
  }
  if (payload.body) {
    for (const line of payload.body.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed) {
        lines.push(trimmed);
      }
    }
  }
  return lines.slice(0, TOAST_TEXT_LINE_MAX);
}

function parseActionIndexParam(raw: string | null): number | undefined {
  if (raw === null) {
    return undefined;
  }
  const actionIndex = Number(raw);
  if (!Number.isFinite(actionIndex) || actionIndex < 0) {
    return undefined;
  }
  return actionIndex;
}

/** Body clicks and action buttons both carry the target so either can open the owning session. */
function toastActivationArguments(
  payload: WindowsToastPayload,
  base: Record<string, string>,
): string {
  const params = new URLSearchParams(base);
  if (payload.requestId) {
    params.set("requestId", payload.requestId);
  }
  if (payload.sessionId) {
    params.set("sessionId", payload.sessionId);
  }
  return params.toString();
}

/** Build WinRT toast XML. Electron's high-level `actions` are hardcoded as foreground; approval toasts need background COM activation. */
export function buildWindowsToastXml(payload: WindowsToastPayload): string {
  const textXml = toastTextLines(payload)
    .map((line) => `<text>${escapeToastXml(line)}</text>`)
    .join("");
  const actionsXml = (payload.actions ?? [])
    .slice(0, TOAST_ACTION_MAX)
    .map((action, index) => {
      const argumentsValue = toastActivationArguments(payload, {
        type: "action",
        action: String(index),
      });
      return `<action content="${escapeToastXml(action.text)}" arguments="${escapeToastXml(argumentsValue)}" activationType="background" />`;
    })
    .join("");
  const launch = escapeToastXml(toastActivationArguments(payload, { type: "click" }));
  const audioXml = payload.silent === true ? '<audio silent="true" />' : "";
  return `<toast launch="${launch}" activationType="background"><visual><binding template="ToastGeneric">${textXml}</binding></visual><actions>${actionsXml}</actions>${audioXml}</toast>`;
}

export function shouldUseWindowsToastXml(payload: WindowsToastPayload): boolean {
  return Boolean(payload.actions && payload.actions.length > 0);
}

export type WindowsToastActivationDetails = {
  type?: string;
  actionIndex?: number;
  arguments?: string;
};

/** Normalize WinRT activation payload from `Notification.handleActivation` / `action` events. */
export function parseWindowsToastActivation(
  details: WindowsToastActivationDetails,
):
  | { kind: "click"; requestId?: string; sessionId?: string }
  | { kind: "action"; actionIndex: number; requestId?: string; sessionId?: string } {
  const rawArguments = details.arguments?.trim() ?? "";
  const params = new URLSearchParams(rawArguments.replace(/;/g, "&"));
  const requestId = params.get("requestId");
  const sessionId = params.get("sessionId");
  const target = {
    ...(requestId ? { requestId } : {}),
    ...(sessionId ? { sessionId } : {}),
  };
  if (details.type?.toLowerCase() === "action") {
    const directIndex = details.actionIndex;
    if (typeof directIndex === "number" && directIndex >= 0) {
      return { kind: "action", actionIndex: directIndex, ...target };
    }
  }

  const activationType = (params.get("type") ?? details.type ?? "click").toLowerCase();
  if (activationType !== "action") {
    return { kind: "click", ...target };
  }
  const fromDetails =
    typeof details.actionIndex === "number" && details.actionIndex >= 0
      ? details.actionIndex
      : undefined;
  const actionIndex =
    fromDetails ??
    parseActionIndexParam(params.get("action")) ??
    parseActionIndexParam(params.get("actionIndex"));
  if (actionIndex === undefined) {
    return { kind: "click", ...target };
  }
  return { kind: "action", actionIndex, ...target };
}

export function resolveNotificationActionIndex(
  event: unknown,
  legacyIndex?: number,
): number | undefined {
  if (typeof event === "object" && event !== null && "actionIndex" in event) {
    const fromEvent = (event as { actionIndex?: number }).actionIndex;
    if (typeof fromEvent === "number" && fromEvent >= 0) {
      return fromEvent;
    }
  }
  if (typeof legacyIndex === "number" && legacyIndex >= 0) {
    return legacyIndex;
  }
  return undefined;
}
