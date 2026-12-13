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
import { attachWorkspaceTerminalResizeObserver } from "@/lib/workspace-terminal-resize";
import { readTerminalThemeFromDocument, trackTerminalTheme } from "@/lib/workspace-terminal-theme";

/** On Windows, prefer the system Cascadia / Consolas; do not put a webfont at the front of the stack, so installed system monospace fonts are not overridden. */
export const WORKSPACE_TERMINAL_FONT_FAMILY =
  '"Cascadia Code", "Cascadia Mono", Consolas, "Lucida Console", "Courier New", monospace';

const WORKSPACE_TERMINAL_FONT_SIZE = 12;
const WORKSPACE_TERMINAL_LINE_HEIGHT = 1;
const WORKSPACE_TERMINAL_LETTER_SPACING = 0;

/** Loads WebGL after open + fit; falls back to the default renderer on failure or context loss. */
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
  let resizePtyDisposable: { dispose(): void } | undefined;
  let unsubPty: (() => void) | undefined;
  let sessionAlive = true;
  let creating = true;
  let activePtyId: string | null = null;
  let untrackTheme: (() => void) | undefined;
  type EarlyInteractivePtyEvent =
    | { kind: "data"; data: string }
    | { kind: "title"; title: string }
    | { kind: "exit"; exitCode: number };
  const pendingEventsById = new Map<string, EarlyInteractivePtyEvent[]>();

  const recordEarlyEvent = (id: string, event: EarlyInteractivePtyEvent): void => {
    const queue = pendingEventsById.get(id);
    if (queue) {
      queue.push(event);
    } else {
      pendingEventsById.set(id, [event]);
    }
  };

  const term = new Terminal({
    cursorBlink: true,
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
  fitAddon.fit();
  const webglAddon = loadWorkspaceTerminalWebgl(term);
  fitAddon.fit();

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

  const handleExit = (exitCode: number): void => {
    term.write(`\r\n\x1b[90m[${shellExitedMessage(exitCode)}]\x1b[0m\r\n`);
    activePtyId = null;
    notifyEditCommandTargetsChanged();
  };

  unsubPty = bridge.ptySubscribe({
    onData: (payload) => {
      if (payload.id === activePtyId) {
        term.write(payload.data);
      } else if (creating) {
        recordEarlyEvent(payload.id, { kind: "data", data: payload.data });
      }
    },
    onProcessTitle: (payload) => {
      if (payload.id === activePtyId) {
        onTitleChange?.(payload.title);
      } else if (creating) {
        recordEarlyEvent(payload.id, { kind: "title", title: payload.title });
      }
    },
    onExit: (payload) => {
      if (payload.id === activePtyId) {
        handleExit(payload.exitCode);
      } else if (creating) {
        recordEarlyEvent(payload.id, { kind: "exit", exitCode: payload.exitCode });
      }
    },
  });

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
    creating = false;
    pendingEventsById.clear();
    selectionDisposable.dispose();
    unregisterEditCommand();
    unsubPty?.();
    unsubPty = undefined;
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
      creating = false;
      pendingEventsById.clear();
      if (!sessionAlive) {
        return;
      }
      onEmbedError(err instanceof Error ? err.message : String(err));
      teardown();
      return;
    }

    creating = false;
    if (!sessionAlive) {
      pendingEventsById.clear();
      if (created.ok) {
        void bridge.ptyKill(created.id);
      }
      return;
    }

    if (!created.ok) {
      pendingEventsById.clear();
      onEmbedError(created.error);
      teardown();
      return;
    }

    const earlyEvents = pendingEventsById.get(created.id) ?? [];
    pendingEventsById.clear();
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
      if (event.kind === "data") {
        term.write(event.data);
      } else if (event.kind === "title") {
        onTitleChange?.(event.title);
      } else {
        handleExit(event.exitCode);
        break;
      }
    }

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
