import type { DesktopShellBridge } from "@spiritagent/api/desktop-bridge";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";

import { getElectronShellBridge } from "@/adapters/electron";

import {
  notifyEditCommandTargetsChanged,
  registerEditCommandTarget,
} from "@/lib/edit-command-targets";
import { configureWorkspaceTerminalLinks } from "@/lib/workspace-terminal-links";
import {
  attachWorkspaceTerminalCursorBlinkController,
  attachWorkspaceTerminalResizeObserver,
} from "@/lib/workspace-terminal-resize";
import { readTerminalThemeFromDocument, trackTerminalTheme } from "@/lib/workspace-terminal-theme";

/** On Windows, prefer the system Cascadia / Consolas; do not put a webfont at the front of the stack, so installed system monospace fonts are not overridden. */
export const WORKSPACE_TERMINAL_FONT_FAMILY =
  '"Cascadia Code", "Cascadia Mono", Consolas, "Lucida Console", "Courier New", monospace';

const WORKSPACE_TERMINAL_FONT_SIZE = 12;
const WORKSPACE_TERMINAL_LINE_HEIGHT = 1;
const WORKSPACE_TERMINAL_LETTER_SPACING = 0;
const MAX_BATCHED_PTY_WRITE_CHARS = 64 * 1024;

export type BatchedTerminalWriter = {
  write: (chunk: string) => void;
  flush: () => void;
  dispose: () => void;
};

/**
 * Leading-edge + per-frame coalescing writer for xterm.js PTY output: the first chunk after
 * idle writes immediately (zero interactive keystroke echo latency), while rapid bursts
 * arriving within the same animation frame coalesce into one `terminal.write(...)` call.
 */
export function createBatchedTerminalWriter(terminal: Terminal): BatchedTerminalWriter {
  const pendingChunks: string[] = [];
  let pendingChars = 0;
  let windowActive = false;
  let rafId: number | null = null;
  let microtaskScheduled = false;
  let disposed = false;

  const flushPending = (): void => {
    if (disposed || pendingChunks.length === 0) {
      pendingChunks.length = 0;
      pendingChars = 0;
      return;
    }
    const payload = pendingChunks.length === 1 ? pendingChunks[0]! : pendingChunks.join("");
    pendingChunks.length = 0;
    pendingChars = 0;
    terminal.write(payload);
  };

  const onFlushTick = (): void => {
    rafId = null;
    microtaskScheduled = false;
    if (disposed) {
      pendingChunks.length = 0;
      pendingChars = 0;
      windowActive = false;
      return;
    }
    if (pendingChunks.length > 0) {
      flushPending();
      // Keep the coalescing window active for one more frame so continuous multi-frame floods
      // coalesce into a single write per frame, then return to leading-edge when idle.
      scheduleFlushTick();
    } else {
      windowActive = false;
    }
  };

  const scheduleFlushTick = (): void => {
    if (disposed || rafId !== null || microtaskScheduled) {
      return;
    }
    if (typeof requestAnimationFrame === "function") {
      rafId = requestAnimationFrame(onFlushTick);
    } else {
      microtaskScheduled = true;
      queueMicrotask(onFlushTick);
    }
  };

  const cancelScheduledTick = (): void => {
    if (rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    microtaskScheduled = false;
  };

  return {
    write(chunk: string): void {
      if (disposed || chunk.length === 0) {
        return;
      }
      if (!windowActive && pendingChunks.length === 0) {
        windowActive = true;
        terminal.write(chunk);
        scheduleFlushTick();
        return;
      }
      pendingChunks.push(chunk);
      pendingChars += chunk.length;
      if (pendingChars >= MAX_BATCHED_PTY_WRITE_CHARS) {
        flushPending();
      }
      scheduleFlushTick();
    },
    flush(): void {
      cancelScheduledTick();
      flushPending();
      windowActive = false;
    },
    dispose(): void {
      disposed = true;
      cancelScheduledTick();
      pendingChunks.length = 0;
      pendingChars = 0;
      windowActive = false;
    },
  };
}

/** Loads WebGL after open; falls back to the default renderer on failure or context loss. */
export function loadWorkspaceTerminalWebgl(term: Terminal): WebglAddon | null {
  try {
    const webgl = new WebglAddon();
    webgl.onContextLoss(() => {
      console.warn("[workspace-xterm] WebGL context lost; falling back to default renderer.");
      webgl.dispose();
    });
    term.loadAddon(webgl);
    return webgl;
  } catch (error) {
    console.warn("[workspace-xterm] WebGL addon failed to load; using default renderer.", error);
    return null;
  }
}

function writeClipboard(text: string): void {
  const shell = getElectronShellBridge();
  if (shell) {
    shell.writeClipboardText(text);
    return;
  }
  void navigator.clipboard.writeText(text);
}

function readClipboardSync(): string | null {
  const shell = getElectronShellBridge();
  if (shell) {
    try {
      return shell.readClipboardText();
    } catch {
      return null;
    }
  }
  return null;
}

/** Copies the current selection to the clipboard; returns false when there is no selection. */
export function copyTerminalSelection(term: Terminal): boolean {
  const selected = term.getSelection();
  if (!selected) {
    return false;
  }
  writeClipboard(selected);
  return true;
}

/** Pastes clipboard text into the terminal: synchronous bridge read first, async clipboard fallback. */
export function pasteTerminalClipboard(term: Terminal): void {
  const sync = readClipboardSync();
  if (sync != null) {
    term.paste(sync);
    return;
  }
  void navigator.clipboard.readText().then((text) => {
    if (text) {
      term.paste(text);
    }
  });
}

export type WorkspaceTerminalPtyBridge = Pick<
  DesktopShellBridge,
  "ptyCreate" | "ptyWrite" | "ptyResize" | "ptyKill" | "ptySubscribe"
>;

type PtyEvent =
  | { kind: "data"; data: string }
  | { kind: "title"; title: string }
  | { kind: "exit"; exitCode: number };

type PtyListener = (event: PtyEvent) => void;
const ptyRouters = new WeakMap<WorkspaceTerminalPtyBridge, ReturnType<typeof createPtyRouter>>();

// Background tabs stay mounted. Cross the preload bridge once per frame and deliver it
// to its owner here, even while other terminals are waiting for their creation replies.
function createPtyRouter(bridge: WorkspaceTerminalPtyBridge) {
  const active = new Map<string, PtyListener>();
  const pending = new Set<Map<string, PtyEvent[]>>();
  const deliver = (id: string, event: PtyEvent) => {
    const listener = active.get(id);
    if (listener) {
      listener(event);
      return;
    }
    // A short-lived shell can send output and exit before ptyCreate resolves.
    for (const early of pending) {
      const queue = early.get(id);
      if (queue) queue.push(event);
      else early.set(id, [event]);
    }
  };
  const unsubscribe = bridge.ptySubscribe({
    onData: ({ id, data }) => deliver(id, { kind: "data", data }),
    onProcessTitle: ({ id, title }) => deliver(id, { kind: "title", title }),
    onExit: ({ id, exitCode }) => deliver(id, { kind: "exit", exitCode }),
  });
  return { active, pending, unsubscribe };
}

function subscribeToPty(bridge: WorkspaceTerminalPtyBridge, listener: PtyListener) {
  const router = ptyRouters.get(bridge) ?? createPtyRouter(bridge);
  ptyRouters.set(bridge, router);
  const early = new Map<string, PtyEvent[]>();
  router.pending.add(early);
  let id: string | undefined;
  return {
    bind(ptyId: string) {
      id = ptyId;
      router.pending.delete(early);
      router.active.set(id, listener);
      const events = early.get(id) ?? [];
      early.clear();
      return events;
    },
    dispose() {
      early.clear();
      const removed = id === undefined ? router.pending.delete(early) : router.active.delete(id);
      if (removed && router.active.size === 0 && router.pending.size === 0) {
        ptyRouters.delete(bridge);
        router.unsubscribe();
      }
    },
  };
}

export type CreateWorkspaceTerminalOptions = {
  container: HTMLElement;
  cwd: string;
  bridge: WorkspaceTerminalPtyBridge;
  onTitleChange?: (title: string | undefined) => void;
  onEmbedError: (message: string) => void;
  shellExitedMessage: (exitCode: number) => string;
  /** Pauses fit during continuous layout changes such as sidebar dragging, so PTY and renderer sizes stay in sync. */
  isResizeSuspended?: () => boolean;
};

export type WorkspaceTerminalSession = {
  terminal: Terminal;
  fitAddon: FitAddon;
  /** Manually triggers a fit once the layout is stable (e.g. after a sidebar drag ends). */
  scheduleFit: () => void;
  dispose: () => void;
};

export function createWorkspaceTerminalSession(
  options: CreateWorkspaceTerminalOptions,
): WorkspaceTerminalSession {
  const {
    container,
    cwd,
    bridge,
    onTitleChange,
    onEmbedError,
    shellExitedMessage,
    isResizeSuspended,
  } = options;

  let termDisposed = false;
  let ptyId: string | undefined;
  let resizeController: ReturnType<typeof attachWorkspaceTerminalResizeObserver> | undefined;
  let disposeCursorBlink: (() => void) | undefined;
  let resizePtyDisposable: { dispose(): void } | undefined;
  let sessionAlive = true;
  let activePtyId: string | null = null;
  let untrackTheme: (() => void) | undefined;

  const term = new Terminal({
    cursorBlink: false,
    fontSize: WORKSPACE_TERMINAL_FONT_SIZE,
    lineHeight: WORKSPACE_TERMINAL_LINE_HEIGHT,
    letterSpacing: WORKSPACE_TERMINAL_LETTER_SPACING,
    fontFamily: WORKSPACE_TERMINAL_FONT_FAMILY,
    fontWeight: "normal",
    theme: readTerminalThemeFromDocument(),
    scrollback: 8000,
  });
  untrackTheme = trackTerminalTheme(term);
  configureWorkspaceTerminalLinks(term);

  term.onTitleChange((title) => {
    onTitleChange?.(title || undefined);
  });

  const fitAddon = new FitAddon();
  term.loadAddon(fitAddon);
  term.open(container);
  const webglAddon = loadWorkspaceTerminalWebgl(term);
  fitAddon.fit();

  const writer = createBatchedTerminalWriter(term);
  disposeCursorBlink = attachWorkspaceTerminalCursorBlinkController(container, term);

  const selectionDisposable = term.onSelectionChange(() => {
    notifyEditCommandTargetsChanged();
  });
  const unregisterEditCommand = registerEditCommandTarget({
    kind: "terminal",
    root: container,
    query: () => ({
      editable: activePtyId !== null,
      canUndo: false,
      canRedo: false,
      hasSelection: term.hasSelection(),
    }),
    dispatch: (command) => {
      if (command === "copy") {
        copyTerminalSelection(term);
        return;
      }
      if (command === "paste" && activePtyId !== null) {
        pasteTerminalClipboard(term);
        return;
      }
      if (command === "selectAll") {
        term.selectAll();
      }
    },
  });

  resizeController = attachWorkspaceTerminalResizeObserver({
    container,
    terminal: term,
    fitAddon,
    webglAddon,
    isSuspended: isResizeSuspended,
  });

  const onPtyEvent = (event: PtyEvent): void => {
    if (activePtyId === null) return;
    if (event.kind === "data") {
      writer.write(event.data);
    } else if (event.kind === "title") {
      onTitleChange?.(event.title);
    } else {
      writer.flush();
      term.write(`\r\n\x1b[90m[${shellExitedMessage(event.exitCode)}]\x1b[0m\r\n`);
      activePtyId = null;
      subscription.dispose();
      notifyEditCommandTargetsChanged();
    }
  };
  const subscription = subscribeToPty(bridge, onPtyEvent);

  const disposeTerminal = (): void => {
    if (termDisposed) {
      return;
    }
    termDisposed = true;
    untrackTheme?.();
    untrackTheme = undefined;
    term.dispose();
  };

  const teardown = (): void => {
    if (!sessionAlive) {
      return;
    }
    sessionAlive = false;
    writer.dispose();
    disposeCursorBlink?.();
    disposeCursorBlink = undefined;
    selectionDisposable.dispose();
    unregisterEditCommand();
    subscription.dispose();
    resizeController?.dispose();
    resizeController = undefined;
    resizePtyDisposable?.dispose();
    resizePtyDisposable = undefined;
    if (ptyId) {
      void bridge.ptyKill(ptyId);
      ptyId = undefined;
    }
    disposeTerminal();
    activePtyId = null;
  };

  void (async () => {
    let created: Awaited<ReturnType<WorkspaceTerminalPtyBridge["ptyCreate"]>>;
    try {
      created = await bridge.ptyCreate({
        cwd,
        cols: term.cols,
        rows: term.rows,
      });
    } catch (err) {
      if (!sessionAlive) {
        return;
      }
      onEmbedError(err instanceof Error ? err.message : String(err));
      teardown();
      return;
    }

    if (!sessionAlive) {
      if (created.ok) {
        void bridge.ptyKill(created.id);
      }
      return;
    }

    if (!created.ok) {
      onEmbedError(created.error);
      teardown();
      return;
    }

    const earlyEvents = subscription.bind(created.id);
    ptyId = created.id;
    activePtyId = created.id;
    notifyEditCommandTargetsChanged();
    onTitleChange?.(created.shellDisplayName);
    term.onData((data) => {
      bridge.ptyWrite(created.id, data);
    });

    resizePtyDisposable = term.onResize(({ cols, rows }) => {
      bridge.ptyResize(created.id, cols, rows);
    });
    resizeController?.scheduleFit();

    for (const event of earlyEvents) {
      onPtyEvent(event);
    }
    writer.flush();

    queueMicrotask(() => {
      if (sessionAlive) {
        term.focus();
      }
    });
  })();

  return {
    terminal: term,
    fitAddon,
    scheduleFit: () => {
      resizeController?.scheduleFit();
    },
    dispose: teardown,
  };
}
