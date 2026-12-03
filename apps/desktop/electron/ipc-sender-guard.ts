import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type {
  IpcMain,
  IpcMainEvent,
  IpcMainInvokeEvent,
  WebContents,
  WebFrameMain,
} from "electron";

export interface TrustedIpcSenderFrameLike {
  url: string;
  parent: unknown;
}

export interface TrustedIpcSenderLike {
  mainFrame?: TrustedIpcSenderFrameLike | null;
  isDestroyed?: () => boolean;
  getType?: () => string;
}

export interface TrustedIpcEventLike {
  sender: TrustedIpcSenderLike;
  senderFrame: TrustedIpcSenderFrameLike | null | undefined;
}

export interface TrustedIpcSenderOptions {
  devServerUrl?: string;
  rendererDistDir: string;
  isMainWindowWebContents: (sender: TrustedIpcSenderLike) => boolean;
}

function canonicalPathForComparison(filePath: string): string {
  const resolved = path.resolve(filePath);
  let canonical = resolved;
  try {
    canonical = realpathSync.native(resolved);
  } catch {
    canonical = resolved;
  }
  return process.platform === "win32" ? canonical.toLowerCase() : canonical;
}

function isTrustedRendererUrl(frameUrl: string, options: TrustedIpcSenderOptions): boolean {
  const trimmed = frameUrl.trim();
  if (!trimmed) {
    return false;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (options.devServerUrl) {
    let expected: URL;
    try {
      expected = new URL(options.devServerUrl);
    } catch {
      return false;
    }
    if (expected.protocol !== "http:" && expected.protocol !== "https:") {
      return false;
    }
    return parsed.protocol === expected.protocol && parsed.origin === expected.origin;
  }

  if (parsed.protocol !== "file:") {
    return false;
  }
  let frameFilePath: string;
  try {
    frameFilePath = fileURLToPath(parsed);
  } catch {
    return false;
  }
  const expectedIndexPath = path.join(options.rendererDistDir, "index.html");
  return (
    canonicalPathForComparison(frameFilePath) === canonicalPathForComparison(expectedIndexPath)
  );
}

/**
 * Verifies that an IPC message originated from the top-level main frame of a live
 * Spirit Desktop BrowserWindow loaded from the trusted renderer origin/entry file.
 */
export function isTrustedIpcSenderFrame(
  event: TrustedIpcEventLike,
  options: TrustedIpcSenderOptions,
): boolean {
  const sender = event.sender;
  const senderFrame = event.senderFrame;
  if (!sender || !senderFrame) {
    return false;
  }
  if (sender.isDestroyed?.() === true) {
    return false;
  }
  const senderType = sender.getType?.();
  if (senderType !== undefined && senderType !== "window") {
    return false;
  }
  if (!options.isMainWindowWebContents(sender)) {
    return false;
  }
  // Reject any subframe / iframe (including sandboxed MCP App and extension iframes).
  if (senderFrame.parent !== null) {
    return false;
  }
  if (sender.mainFrame !== undefined && sender.mainFrame !== senderFrame) {
    return false;
  }
  return isTrustedRendererUrl(senderFrame.url, options);
}

export function createTrustedIpcRegistrar(
  ipc: Pick<IpcMain, "handle" | "on">,
  options: TrustedIpcSenderOptions,
  logger: Pick<Console, "warn"> = console,
) {
  function handle<TArgs extends unknown[], TResult>(
    channel: string,
    listener: (event: IpcMainInvokeEvent, ...args: TArgs) => TResult,
  ): void {
    ipc.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      if (!isTrustedIpcSenderFrame(event, options)) {
        const frameUrl = event.senderFrame?.url ?? "<missing>";
        logger.warn(`[spirit-desktop] blocked untrusted IPC invoke on ${channel} (${frameUrl})`);
        throw new Error(`Untrusted IPC sender for channel: ${channel}`);
      }
      return listener(event, ...(args as TArgs));
    });
  }

  function on<TArgs extends unknown[]>(
    channel: string,
    listener: (event: IpcMainEvent, ...args: TArgs) => void,
    syncFallback?: { returnValue: unknown },
  ): void {
    ipc.on(channel, (event: IpcMainEvent, ...args: unknown[]) => {
      if (!isTrustedIpcSenderFrame(event, options)) {
        const frameUrl = event.senderFrame?.url ?? "<missing>";
        logger.warn(`[spirit-desktop] blocked untrusted IPC message on ${channel} (${frameUrl})`);
        if (syncFallback !== undefined) {
          event.returnValue = syncFallback.returnValue;
        }
        return;
      }
      listener(event, ...(args as TArgs));
    });
  }

  return { handle, on };
}

export type TrustedElectronWebContents = WebContents;
export type TrustedElectronWebFrameMain = WebFrameMain;
