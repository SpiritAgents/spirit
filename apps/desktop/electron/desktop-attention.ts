import { BrowserWindow, app } from "electron";

export type DesktopAttentionLevel = "none" | "informational" | "critical";

export interface DesktopAttentionRequest {
  level: DesktopAttentionLevel;
  blockKey?: string;
}

export interface DesktopAttentionStateInput {
  away: boolean;
  pendingApproval: boolean;
  pendingQuestions: boolean;
  pendingTaskComplete: boolean;
  attentionBlockKey?: string;
  attentionSuppressedForKey?: string;
}

let mainWindowRef: BrowserWindow | undefined;
let pendingApproval = false;
let pendingQuestions = false;
let pendingTaskComplete = false;
let activeAttentionLevel: DesktopAttentionLevel = "none";
let activeAttentionBlockKey: string | undefined;
let dockBounceId: number | undefined;
let attentionBlockKey: string | undefined;
/** Once the user has seen this block in the foreground, do not request taskbar attention again for the same block. */
let attentionSuppressedForKey: string | undefined;

export function resolveDesktopAttentionRequest(
  state: DesktopAttentionStateInput,
): DesktopAttentionRequest {
  if (!state.away) {
    return { level: "none" };
  }
  const hasBlockingPending = state.pendingApproval || state.pendingQuestions;
  const blockSuppressed =
    Boolean(state.attentionBlockKey) && state.attentionSuppressedForKey === state.attentionBlockKey;
  if (hasBlockingPending && !blockSuppressed) {
    return {
      level: "critical",
      ...(state.attentionBlockKey ? { blockKey: state.attentionBlockKey } : {}),
    };
  }
  if (state.pendingTaskComplete) {
    return { level: "informational" };
  }
  return { level: "none" };
}

export function registerDesktopAttention(mainWindow: BrowserWindow): void {
  mainWindowRef = mainWindow;
}

export function setDesktopAttentionPending(flags: {
  needsApproval?: boolean;
  needsQuestions?: boolean;
  needsTaskComplete?: boolean;
  attentionBlockKey?: string;
}): void {
  const prevKey = attentionBlockKey;

  if (typeof flags.needsApproval === "boolean") {
    pendingApproval = flags.needsApproval;
  }
  if (typeof flags.needsQuestions === "boolean") {
    pendingQuestions = flags.needsQuestions;
  }
  if (typeof flags.needsTaskComplete === "boolean") {
    pendingTaskComplete = flags.needsTaskComplete;
  }

  if (typeof flags.attentionBlockKey === "string" && flags.attentionBlockKey.length > 0) {
    attentionBlockKey = flags.attentionBlockKey;
  } else if (!pendingApproval && !pendingQuestions) {
    attentionBlockKey = undefined;
    attentionSuppressedForKey = undefined;
  }

  if (attentionBlockKey !== prevKey && attentionBlockKey !== undefined) {
    attentionSuppressedForKey = undefined;
  }
}

/** Sync taskbar flash or macOS Dock bounce when user is away and something needs attention. */
export function refreshDesktopAttention(away: boolean): void {
  if (!away) {
    pendingTaskComplete = false;
    if ((pendingApproval || pendingQuestions) && attentionBlockKey) {
      attentionSuppressedForKey = attentionBlockKey;
    }
  }

  const next = resolveDesktopAttentionRequest({
    away,
    pendingApproval,
    pendingQuestions,
    pendingTaskComplete,
    attentionBlockKey,
    attentionSuppressedForKey,
  });

  const levelChanged = next.level !== activeAttentionLevel;
  const blockChanged =
    next.level === "critical" &&
    next.blockKey !== undefined &&
    next.blockKey !== activeAttentionBlockKey;

  if (!levelChanged && !blockChanged) {
    return;
  }

  activeAttentionLevel = next.level;
  activeAttentionBlockKey = next.level === "critical" ? next.blockKey : undefined;

  if (process.platform === "darwin" && app.dock) {
    if (dockBounceId !== undefined) {
      app.dock.cancelBounce(dockBounceId);
      dockBounceId = undefined;
    }
    if (next.level !== "none") {
      dockBounceId = app.dock.bounce(next.level);
    }
    return;
  }

  const window =
    mainWindowRef && !mainWindowRef.isDestroyed()
      ? mainWindowRef
      : BrowserWindow.getAllWindows().find((candidate) => !candidate.isDestroyed());
  if (!window) {
    return;
  }

  if (process.platform === "win32" || process.platform === "linux") {
    const active = next.level !== "none";
    if (active && blockChanged) {
      window.flashFrame(false);
    }
    window.flashFrame(active);
  }
}
