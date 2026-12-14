export interface SafeSendWebContents {
  isDestroyed(): boolean;
  isCrashed(): boolean;
  send(channel: string, ...args: unknown[]): void;
}

export interface SafeSendWindow {
  isDestroyed(): boolean;
  webContents: SafeSendWebContents;
}

/**
 * Safely sends an IPC message to a BrowserWindow's webContents, skipping destroyed or crashed
 * renderers and catching transient IPC errors (such as EPIPE when the renderer dies mid-send).
 */
export function safeSendToWindow(
  window: SafeSendWindow,
  channel: string,
  ...args: unknown[]
): boolean {
  if (window.isDestroyed() || window.webContents.isDestroyed() || window.webContents.isCrashed()) {
    return false;
  }
  try {
    window.webContents.send(channel, ...args);
    return true;
  } catch {
    return false;
  }
}
