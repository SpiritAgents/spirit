import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";

import type { DownloadItem, Event as ElectronEvent, Session, WebContents } from "electron";

import type {
  DesktopExtensionWebViewDebugger,
  DesktopExtensionWebViewDownload,
} from "@spiritagent/sessions/host/extension-web-view-contracts";

/**
 * Page-scoped CDP domains an extension may drive. Browser-, target- and storage-level domains
 * could reach beyond the guest page, so they are not exposed. Input is excluded too: a <webview>
 * guest's Input events are routed through the Spirit window, so injected keystrokes can land in
 * whichever Spirit control has focus.
 */
const ALLOWED_DOMAINS = new Set([
  "Accessibility",
  "CSS",
  "DOM",
  "DOMSnapshot",
  "Emulation",
  "Log",
  "Network",
  "Overlay",
  "Page",
  "Runtime",
]);

/** Navigation must go through the host so the web view URL policy applies; downloads are host-owned. */
const BLOCKED_METHODS = new Set([
  "Page.navigate",
  "Page.navigateToHistoryEntry",
  "Page.setDownloadBehavior",
  "Page.close",
  "Page.crash",
  "Network.setRequestInterception",
  "Emulation.setUserAgentOverride",
  "Network.setUserAgentOverride",
  // Cookie and resource access reaches every origin in the view's partition, HttpOnly included.
  "Network.getAllCookies",
  "Network.getCookies",
  "Network.setCookie",
  "Network.setCookies",
  "Network.deleteCookies",
  "Network.clearBrowserCookies",
  "Network.clearBrowserCache",
  "Network.setCookieControls",
  "Network.loadNetworkResource",
  "Page.getCookies",
  "Page.deleteCookie",
]);

export function assertExtensionDebuggerMethodAllowed(method: string): void {
  const domain = method.split(".", 1)[0] ?? "";
  if (!ALLOWED_DOMAINS.has(domain) || BLOCKED_METHODS.has(method)) {
    throw new Error(`The CDP method ${method} is not available to extension web views.`);
  }
}

const CDP_PROTOCOL_VERSION = "1.3";

const UNSAFE_FILE_NAME_CHARS = new Set(["<", ">", ":", '"', "/", "\\", "|", "?", "*"]);

function sanitizeFileName(name: string): string {
  const base = [...path.basename(name)]
    .map((char) => (char.charCodeAt(0) < 0x20 || UNSAFE_FILE_NAME_CHARS.has(char) ? "_" : char))
    .join("")
    .trim();
  return base && base !== "." && base !== ".." ? base.slice(0, 200) : "download";
}

interface Handle {
  eventListeners: Set<(method: string, params: unknown) => void>;
  detachListeners: Set<(reason: string) => void>;
}

/**
 * One debugger attachment per guest, shared by every extension handle on it. While attached the
 * guest keeps rendering in the background and downloads land in `downloadsDir` without a prompt.
 */
export class ExtensionWebViewDebuggerSession {
  private readonly handles = new Set<Handle>();
  private readonly downloadRecords = new Map<string, DesktopExtensionWebViewDownload>();
  private downloadSequence = 0;
  private closed = false;

  private readonly onMessage = (
    _event: ElectronEvent,
    method: string,
    params: unknown,
    sessionId?: string,
  ) => {
    if (sessionId) return;
    for (const handle of this.handles) {
      for (const listener of handle.eventListeners) listener(method, params);
    }
  };

  private readonly onDebuggerDetach = (_event: ElectronEvent, reason: string) => {
    this.end(reason);
  };

  private readonly onWillDownload = (
    _event: ElectronEvent,
    item: DownloadItem,
    // Null for downloads not started by a frame (session.downloadURL); never this guest's.
    contents: WebContents | null,
  ) => {
    if (contents?.id !== this.guest.id) return;
    this.downloadSequence += 1;
    const id = `d${this.downloadSequence}`;
    // Ids restart with each session while the view's directory persists, so every file gets its own.
    const directory = path.join(this.downloadsDir, randomUUID());
    mkdirSync(directory, { recursive: true });
    const filePath = path.join(directory, sanitizeFileName(item.getFilename()));
    item.setSavePath(filePath);
    const record: DesktopExtensionWebViewDownload = {
      id,
      url: item.getURL(),
      filename: path.basename(filePath),
      path: filePath,
      mimeType: item.getMimeType(),
      state: "progressing",
      receivedBytes: 0,
      totalBytes: item.getTotalBytes(),
      startedAtMs: Date.now(),
    };
    this.downloadRecords.set(id, record);
    item.on("updated", (_updated, state) => {
      record.receivedBytes = item.getReceivedBytes();
      record.totalBytes = item.getTotalBytes();
      // An interrupted download can resume, so the state follows each update.
      record.state = state === "interrupted" ? "interrupted" : "progressing";
    });
    item.once("done", (_done, state) => {
      record.receivedBytes = item.getReceivedBytes();
      record.state = state;
    });
  };

  private constructor(
    private readonly guest: WebContents,
    /** The partition session outlives the guest, so it is held for cleanup after destruction. */
    private readonly partition: Session,
    private readonly downloadsDir: string,
    private readonly onEnded: () => void,
  ) {}

  static attach(
    guest: WebContents,
    downloadsDir: string,
    onEnded: () => void,
  ): ExtensionWebViewDebuggerSession {
    const session = new ExtensionWebViewDebuggerSession(
      guest,
      guest.session,
      downloadsDir,
      onEnded,
    );
    // Only this class attaches the guest debugger, so the attachment is always ours to release;
    // attach throws if anything else already holds it.
    guest.debugger.attach(CDP_PROTOCOL_VERSION);
    guest.debugger.on("message", session.onMessage);
    guest.debugger.on("detach", session.onDebuggerDetach);
    session.partition.on("will-download", session.onWillDownload);
    guest.setBackgroundThrottling(false);
    return session;
  }

  createHandle(): DesktopExtensionWebViewDebugger {
    if (this.closed) throw new Error("The web view debugger session has ended.");
    const handle: Handle = { eventListeners: new Set(), detachListeners: new Set() };
    this.handles.add(handle);
    return {
      send: async <T>(method: string, params?: Record<string, unknown>): Promise<T> => {
        if (!this.handles.has(handle)) throw new Error("The web view debugger was detached.");
        assertExtensionDebuggerMethodAllowed(method);
        return (await this.guest.debugger.sendCommand(method, params ?? {})) as T;
      },
      onEvent: (listener) => {
        handle.eventListeners.add(listener);
        return () => handle.eventListeners.delete(listener);
      },
      onDetach: (listener) => {
        handle.detachListeners.add(listener);
        return () => handle.detachListeners.delete(listener);
      },
      downloads: () => [...this.downloadRecords.values()].map((record) => ({ ...record })),
      detach: async () => {
        if (!this.handles.delete(handle)) return;
        if (this.handles.size === 0) this.end("detached");
      },
    };
  }

  /** Ends every handle; idempotent. */
  end(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    const handles = [...this.handles];
    this.handles.clear();
    this.partition.off("will-download", this.onWillDownload);
    if (!this.guest.isDestroyed()) {
      this.guest.debugger.off("message", this.onMessage);
      this.guest.debugger.off("detach", this.onDebuggerDetach);
      this.guest.setBackgroundThrottling(true);
      if (this.guest.debugger.isAttached()) {
        try {
          this.guest.debugger.detach();
        } catch {
          // Already detached by Chromium; nothing to release.
        }
      }
    }
    this.onEnded();
    for (const handle of handles) {
      for (const listener of handle.detachListeners) listener(reason);
    }
  }
}
