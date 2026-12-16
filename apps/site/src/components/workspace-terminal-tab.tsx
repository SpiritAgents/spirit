import { useEffect, useEffectEvent, useRef, useState } from "react";

import { FitAddon } from "@xterm/addon-fit";
import { Terminal, type ITheme } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";

import { Button } from "@spiritagent/ui/button";
import { useI18n } from "@/i18n/provider";
import { REDUCED_MOTION_QUERY } from "@/lib/use-media-query";
import { mockCommandOutput, promptForWorkspace } from "@/lib/workspace-terminal-preview";
import { cn } from "@spiritagent/ui/cn";

export type WorkspaceTerminalTabProps = {
  workspaceRoot: string;
};

const TERMINAL_FONT_FAMILY =
  '"Cascadia Code", "Cascadia Mono", Consolas, "Lucida Console", "Courier New", monospace';

function terminalCssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** Theme colors come from the --terminal-* variables in index.css (light/dark variants), switched via html.dark. */
function terminalTheme(): ITheme {
  return {
    background: terminalCssVar("--terminal-bg"),
    foreground: terminalCssVar("--terminal-fg"),
    cursor: terminalCssVar("--terminal-cursor"),
    cursorAccent: terminalCssVar("--terminal-cursor-accent"),
    selectionBackground: terminalCssVar("--terminal-selection-bg"),
  };
}

function writeClipboard(text: string): void {
  const bridge = window.spiritDesktop;
  if (bridge?.writeClipboardText) {
    bridge.writeClipboardText(text);
    return;
  }
  if (navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text).catch(() => {});
  }
}

function readClipboardSync(): string | null {
  const bridge = window.spiritDesktop;
  if (bridge?.readClipboardText) {
    try {
      return bridge.readClipboardText();
    } catch {
      return null;
    }
  }
  return null;
}

export function WorkspaceTerminalTab({ workspaceRoot }: WorkspaceTerminalTabProps) {
  const { messages } = useI18n();
  const containerRef = useRef<HTMLDivElement>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const bridge = typeof window !== "undefined" ? window.spiritDesktop : undefined;
  const canEmbed = Boolean(bridge?.ptyCreate && bridge?.ptySubscribe);
  const trimmed = workspaceRoot.trim();
  const terminalSessionKey = `${trimmed}\u0000${retryNonce}`;
  const [embedErrorResult, setEmbedErrorResult] = useState<{
    key: string;
    message: string | null;
  }>({ key: terminalSessionKey, message: null });
  const embedError = embedErrorResult.key === terminalSessionKey ? embedErrorResult.message : null;

  const formatExitMessage = useEffectEvent((exitCode: number) =>
    messages.desktop.shell.exited(exitCode),
  );
  const runMockCommand = useEffectEvent((command: string, workspace: string) =>
    mockCommandOutput(command, workspace, messages.desktop.shell),
  );

  useEffect(() => {
    if (!trimmed) {
      return;
    }

    const element = containerRef.current;
    if (!element) {
      return;
    }

    const reducedMotionMedia = window.matchMedia(REDUCED_MOTION_QUERY);
    const terminal = new Terminal({
      cursorBlink: !reducedMotionMedia.matches,
      fontSize: 12,
      lineHeight: 1.2,
      fontFamily: TERMINAL_FONT_FAMILY,
      fontWeight: "normal",
      theme: terminalTheme(),
      scrollback: 8000,
    });
    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    terminal.open(element);
    fitAddon.fit();

    const onReducedMotionChange = () => {
      terminal.options.cursorBlink = !reducedMotionMedia.matches;
    };
    reducedMotionMedia.addEventListener("change", onReducedMotionChange);

    // Re-read the --terminal-* variables when the system theme flips (html.dark toggle)
    const themeObserver = new MutationObserver(() => {
      terminal.options.theme = terminalTheme();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });

    let resizeObserver: ResizeObserver | undefined;
    let unsubscribePty: (() => void) | undefined;
    let dataDisposable: { dispose(): void } | undefined;
    let terminalDisposed = false;
    let ptyId: string | null = null;
    let alive = true;

    const onContextMenu = (event: MouseEvent): void => {
      event.preventDefault();
      event.stopPropagation();
      const selection = terminal.getSelection();
      if (selection.length > 0) {
        writeClipboard(selection);
        terminal.clearSelection();
        return;
      }
      const sync = readClipboardSync();
      if (sync != null) {
        terminal.paste(sync);
        return;
      }
      if (navigator.clipboard?.readText) {
        void navigator.clipboard
          .readText()
          .then((text) => {
            if (alive && !terminalDisposed && text) {
              terminal.paste(text);
            }
          })
          .catch(() => {});
      }
    };
    element.addEventListener("contextmenu", onContextMenu, true);

    const disposeTerminal = (): void => {
      if (terminalDisposed) {
        return;
      }
      terminalDisposed = true;
      terminal.dispose();
    };

    const teardown = (): void => {
      element.removeEventListener("contextmenu", onContextMenu, true);
      reducedMotionMedia.removeEventListener("change", onReducedMotionChange);
      themeObserver.disconnect();
      unsubscribePty?.();
      unsubscribePty = undefined;
      dataDisposable?.dispose();
      dataDisposable = undefined;
      resizeObserver?.disconnect();
      resizeObserver = undefined;
      if (ptyId !== null && bridge?.ptyKill) {
        void Promise.resolve(bridge.ptyKill(ptyId)).catch(() => {});
        ptyId = null;
      }
      disposeTerminal();
    };

    if (canEmbed && bridge?.ptyCreate && bridge.ptySubscribe) {
      unsubscribePty = bridge.ptySubscribe({
        onData: (payload) => {
          if (alive && ptyId !== null && payload.id === ptyId) {
            terminal.write(payload.data);
          }
        },
        onExit: (payload) => {
          if (alive && ptyId !== null && payload.id === ptyId) {
            terminal.write(`\r\n\x1b[90m${formatExitMessage(payload.exitCode)}\x1b[0m\r\n`);
            ptyId = null;
          }
        },
      });

      void (async () => {
        let created: Awaited<ReturnType<typeof bridge.ptyCreate>>;
        try {
          created = await bridge.ptyCreate({
            cwd: trimmed,
            cols: terminal.cols,
            rows: terminal.rows,
          });
        } catch (error) {
          if (!alive) {
            return;
          }
          const message = error instanceof Error ? error.message : String(error);
          setEmbedErrorResult({ key: terminalSessionKey, message });
          teardown();
          return;
        }

        if (!alive) {
          if (created.ok && bridge.ptyKill) {
            void Promise.resolve(bridge.ptyKill(created.id)).catch(() => {});
          }
          return;
        }

        if (!created.ok) {
          setEmbedErrorResult({ key: terminalSessionKey, message: created.error });
          teardown();
          return;
        }

        // A later effect run may recreate the terminal under the same session key (bridge
        // change); drop the stale failure overlay when recreation succeeds.
        setEmbedErrorResult({ key: terminalSessionKey, message: null });
        ptyId = created.id;
        dataDisposable = terminal.onData((data) => {
          bridge.ptyWrite?.(created.id, data);
        });

        resizeObserver = new ResizeObserver(() => {
          fitAddon.fit();
          bridge.ptyResize?.(created.id, terminal.cols, terminal.rows);
        });
        resizeObserver.observe(element);

        queueMicrotask(() => {
          if (alive) {
            terminal.focus();
          }
        });
      })();
    } else {
      let buffer = "";
      const prompt = promptForWorkspace(trimmed);
      const writePrompt = () => terminal.write(`\r\n${prompt}`);

      terminal.write(prompt);

      dataDisposable = terminal.onData((data) => {
        if (data === "\r") {
          const command = buffer;
          buffer = "";
          const output = runMockCommand(command, trimmed);
          if (output[0] === "__CLEAR__") {
            terminal.clear();
            terminal.write(prompt);
            return;
          }
          terminal.write("\r\n");
          for (const line of output) {
            terminal.writeln(line);
          }
          writePrompt();
          return;
        }

        if (data === "\u0003") {
          buffer = "";
          terminal.write("^C");
          writePrompt();
          return;
        }

        if (data === "\u007f") {
          if (buffer.length > 0) {
            buffer = buffer.slice(0, -1);
            terminal.write("\b \b");
          }
          return;
        }

        if (data >= " " && data !== "\u007f") {
          buffer += data;
          terminal.write(data);
        }
      });

      resizeObserver = new ResizeObserver(() => {
        fitAddon.fit();
      });
      resizeObserver.observe(element);

      queueMicrotask(() => {
        if (alive) {
          terminal.focus();
        }
      });
    }

    return () => {
      alive = false;
      teardown();
    };
  }, [bridge, canEmbed, terminalSessionKey, trimmed]);

  const openExternal = (): void => {
    if (!bridge?.openSystemTerminal || !trimmed) {
      return;
    }
    void bridge.openSystemTerminal(trimmed);
  };

  if (!trimmed) {
    return <p className="text-muted-foreground">{messages.desktop.shell.noWorkspace}</p>;
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-hidden">
      {embedError ? (
        <div className="flex shrink-0 flex-col gap-2">
          <p className="text-xs text-destructive">{embedError}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setEmbedErrorResult({ key: terminalSessionKey, message: null });
                setRetryNonce((value) => value + 1);
              }}
            >
              {messages.desktop.shell.retry}
            </Button>
            {bridge?.openSystemTerminal ? (
              <Button type="button" variant="secondary" size="sm" onClick={openExternal}>
                {messages.desktop.shell.openSystemTerminal}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
      <div
        ref={containerRef}
        dir="ltr"
        className={cn(
          "workspace-terminal-xterm min-h-0 min-w-0 flex-1 overflow-hidden rounded-md border border-border/40 bg-background",
          embedError ? "hidden" : "block",
        )}
      />
    </div>
  );
}
