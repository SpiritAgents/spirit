import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";

import "@xterm/xterm/css/xterm.css";

import { useMessageQuoteActions } from "@/components/message-quote-actions-context";
import {
  TextSelectionActionMenu,
  TextSelectionActionMenuItem,
  TextSelectionActionMenuSegmentedItems,
} from "@spiritagent/ui/rendering/text-selection-action-menu";
import { useTerminalSelectionActionMenu } from "@/hooks/use-terminal-selection-action-menu";
import {
  notifyEditCommandTargetsChanged,
  registerEditCommandTarget,
  writeEditClipboardText,
} from "@/lib/edit-command-targets";
import type { MessageQuoteAttachment } from "@spiritagent/ui/composer";
import { readShellToolMonochromeTheme, stripAnsiSgrSequences } from "@/lib/shell-tool-xterm-theme";
import { cn } from "@spiritagent/ui/cn";

/** Matches the tool card's `font-mono text-xs leading-relaxed`. */
const SHELL_TOOL_XTERM_FONT_FAMILY =
  'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace';
const SHELL_TOOL_XTERM_FONT_SIZE = 12;
const SHELL_TOOL_XTERM_LINE_HEIGHT = 1.625;
/** max-h-96 */
const SHELL_TOOL_XTERM_MAX_HEIGHT_PX = 384;
const SHELL_TOOL_XTERM_MIN_HEIGHT_PX = 96;
const SHELL_TOOL_XTERM_SCROLLBACK = 5_000;
/**
 * Initial/reset display buffer cap (characters): prevents huge pre-existing output from being
 * dumped wholesale into xterm on first mount or replacement; subsequent streaming appends write
 * incrementally while xterm's scrollback cap bounds memory naturally.
 */
const SHELL_TOOL_XTERM_DISPLAY_MAX_CHARS = 512 * 1024;

export type ShellToolXtermOutputProps = {
  text: string;
  followTail?: boolean;
  className?: string;
};

function rowHeightPx(term: Terminal): number {
  const rowsEl = term.element?.querySelector(".xterm-rows");
  const cellHeight = rowsEl instanceof HTMLElement ? rowsEl.clientHeight : 0;
  if (cellHeight > 0 && term.rows > 0) {
    return cellHeight / term.rows;
  }
  return SHELL_TOOL_XTERM_FONT_SIZE * SHELL_TOOL_XTERM_LINE_HEIGHT;
}

function clampHeightPx(height: number): number {
  return Math.min(
    SHELL_TOOL_XTERM_MAX_HEIGHT_PX,
    Math.max(SHELL_TOOL_XTERM_MIN_HEIGHT_PX, Math.ceil(height)),
  );
}

/** Keeps only the tail display window for initial mount or full reset writes. */
function takeDisplayTail(text: string): string {
  if (text.length <= SHELL_TOOL_XTERM_DISPLAY_MAX_CHARS) {
    return text;
  }
  return text.slice(text.length - SHELL_TOOL_XTERM_DISPLAY_MAX_CHARS);
}

/** Estimates the height delta from the number of visible text lines (scans only the delta, avoiding a full split every time). */
function estimateHeightDeltaPx(deltaText: string, cols: number): number {
  if (deltaText.length === 0) {
    return 0;
  }
  const lines = deltaText.split(/\r\n|\n|\r/);
  const safeCols = Math.max(cols, 20);
  let rows = 0;
  for (const line of lines) {
    rows += Math.max(1, Math.ceil(Math.max(line.length, 1) / safeCols));
  }
  // split counts an extra empty-line start when there is no trailing newline; a pure delta only needs the line count
  return rows * SHELL_TOOL_XTERM_FONT_SIZE * SHELL_TOOL_XTERM_LINE_HEIGHT;
}

function measureContentHeightPx(term: Terminal): number {
  const rows = Math.max(1, term.buffer.active.length);
  return clampHeightPx(rows * rowHeightPx(term));
}

function isXtermViewportAtBottom(term: Terminal): boolean {
  const { viewportY, baseY } = term.buffer.active;
  return viewportY >= baseY;
}

/**
 * Read-only output for the Shell tool card: uses xterm to consume ANSI / CR, with the theme forced
 * to monochrome to match the card's text color.
 *
 * followTail is sticky: it auto-scrolls to the latest output only while the user is still at the
 * bottom; it pauses after scrolling up and resumes upon returning to the bottom.
 */
export function ShellToolXtermOutput({
  text,
  followTail = false,
  className,
}: ShellToolXtermOutputProps) {
  const { t } = useTranslation();
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const [termInstance, setTermInstance] = useState<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const quoteActions = useMessageQuoteActions();
  /** Last raw `text` written to xterm; comparing before `takeDisplayTail` enables exact incremental appends above 512 KB. */
  const writtenRawTextRef = useRef("");
  const followTailRef = useRef(followTail);
  const stickToBottomRef = useRef(true);
  const writeGenerationRef = useRef(0);
  const prevFollowTailRef = useRef(followTail);
  const fitRafRef = useRef<number | null>(null);
  const pendingScrollAfterFitRef = useRef(false);

  const flushScheduledFit = useCallback((): void => {
    fitRafRef.current = null;
    const host = hostRef.current;
    const fitAddon = fitRef.current;
    const term = termRef.current;
    if (!host || !fitAddon || !term || !host.isConnected) {
      pendingScrollAfterFitRef.current = false;
      return;
    }
    fitAddon.fit();
    if (pendingScrollAfterFitRef.current) {
      pendingScrollAfterFitRef.current = false;
      if (followTailRef.current && stickToBottomRef.current) {
        term.scrollToBottom();
      }
    }
  }, []);

  const scheduleFit = useCallback(
    (scrollAfterFit = false): void => {
      if (scrollAfterFit) {
        pendingScrollAfterFitRef.current = true;
      }
      if (fitRafRef.current !== null) {
        return;
      }
      fitRafRef.current = requestAnimationFrame(flushScheduledFit);
    },
    [flushScheduledFit],
  );

  useLayoutEffect(() => {
    followTailRef.current = followTail;
    if (followTail && !prevFollowTailRef.current) {
      stickToBottomRef.current = true;
    }
    prevFollowTailRef.current = followTail;
  });

  useEffect(() => {
    const host = hostRef.current;
    if (!host) {
      return;
    }

    const term = new Terminal({
      convertEol: true,
      disableStdin: true,
      cursorBlink: false,
      cursorStyle: "underline",
      fontSize: SHELL_TOOL_XTERM_FONT_SIZE,
      lineHeight: SHELL_TOOL_XTERM_LINE_HEIGHT,
      fontFamily: SHELL_TOOL_XTERM_FONT_FAMILY,
      fontWeight: "normal",
      scrollback: SHELL_TOOL_XTERM_SCROLLBACK,
      theme: readShellToolMonochromeTheme(host),
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(host);
    host.style.height = `${SHELL_TOOL_XTERM_MIN_HEIGHT_PX}px`;
    fitAddon.fit();

    termRef.current = term;
    setTermInstance(term);
    fitRef.current = fitAddon;
    writtenRawTextRef.current = "";
    stickToBottomRef.current = true;

    const applyTheme = (): void => {
      term.options.theme = readShellToolMonochromeTheme(host);
    };
    const themeObserver = new MutationObserver(applyTheme);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });

    const resizeObserver = new ResizeObserver(() => {
      if (!host.isConnected) {
        return;
      }
      scheduleFit(false);
    });
    resizeObserver.observe(host);

    // Releasing stick only counts user input (same approach as the conversation streaming bottom
    // anchor): scrolls triggered by content growth do not release it.
    const onWheel = (event: WheelEvent): void => {
      if (event.deltaY < 0) {
        stickToBottomRef.current = false;
      }
    };
    const scrollDisposable = term.onScroll(() => {
      // Restore only, never release: keep following the tail after returning to the bottom
      if (isXtermViewportAtBottom(term)) {
        stickToBottomRef.current = true;
      }
    });
    host.addEventListener("wheel", onWheel, { passive: true });

    const selectionDisposable = term.onSelectionChange(() => {
      notifyEditCommandTargetsChanged();
    });
    const unregisterEditCommand = registerEditCommandTarget({
      kind: "terminal",
      root: host,
      query: () => ({
        editable: false,
        canUndo: false,
        canRedo: false,
        hasSelection: term.hasSelection(),
      }),
      dispatch: (command) => {
        if (command === "copy") {
          const selected = term.getSelection();
          if (selected) {
            writeEditClipboardText(selected);
          }
          return;
        }
        if (command === "selectAll") {
          term.selectAll();
        }
      },
    });

    return () => {
      writeGenerationRef.current += 1;
      if (fitRafRef.current !== null) {
        cancelAnimationFrame(fitRafRef.current);
        fitRafRef.current = null;
      }
      pendingScrollAfterFitRef.current = false;
      host.removeEventListener("wheel", onWheel);
      unregisterEditCommand();
      selectionDisposable.dispose();
      scrollDisposable.dispose();
      themeObserver.disconnect();
      resizeObserver.disconnect();
      fitRef.current = null;
      termRef.current = null;
      setTermInstance(null);
      writtenRawTextRef.current = "";
      term.dispose();
    };
  }, [scheduleFit]);

  useEffect(() => {
    const term = termRef.current;
    const fitAddon = fitRef.current;
    const host = hostRef.current;
    if (!term || !fitAddon || !host) {
      return;
    }

    const maybeScrollToBottom = (): void => {
      if (followTailRef.current && stickToBottomRef.current) {
        term.scrollToBottom();
      }
    };

    const previousText = writtenRawTextRef.current;

    if (text === previousText) {
      maybeScrollToBottom();
      return;
    }

    const generation = ++writeGenerationRef.current;
    const atMaxHeight =
      Number.parseFloat(host.style.height) >= SHELL_TOOL_XTERM_MAX_HEIGHT_PX - 0.5;

    const afterWrite = (): void => {
      if (generation !== writeGenerationRef.current || !host.isConnected) {
        return;
      }
      host.style.height = `${measureContentHeightPx(term)}px`;
      scheduleFit(true);
    };

    if (
      previousText.length > 0 &&
      text.length > previousText.length &&
      text.startsWith(previousText)
    ) {
      const deltaRaw = text.slice(previousText.length);
      const deltaWrite = stripAnsiSgrSequences(deltaRaw);
      // write is async: below the cap, raise the height by the delta to avoid full re-estimation.
      if (!atMaxHeight && deltaWrite.length > 0) {
        const currentHeight =
          Number.parseFloat(host.style.height) || SHELL_TOOL_XTERM_MIN_HEIGHT_PX;
        host.style.height = `${clampHeightPx(
          currentHeight + estimateHeightDeltaPx(deltaWrite, term.cols),
        )}px`;
        scheduleFit(false);
      }
      if (deltaWrite.length > 0) {
        term.write(deltaWrite, afterWrite);
      } else {
        afterWrite();
      }
    } else {
      const writeText = stripAnsiSgrSequences(takeDisplayTail(text));
      if (!atMaxHeight) {
        host.style.height = `${clampHeightPx(
          estimateHeightDeltaPx(writeText, term.cols) || SHELL_TOOL_XTERM_MIN_HEIGHT_PX,
        )}px`;
        scheduleFit(false);
      }
      if (previousText.length > 0) {
        term.reset();
      }
      if (writeText.length > 0) {
        term.write(writeText, afterWrite);
      } else {
        afterWrite();
      }
    }

    writtenRawTextRef.current = text;
  }, [scheduleFit, text]);

  const quoteMenuEnabled = Boolean(quoteActions?.onMessageQuoteAddToThread);
  const {
    open: quoteMenuOpen,
    setOpen: setQuoteMenuOpen,
    anchor: quoteMenuAnchor,
    selectionText: quoteSelectionText,
    dismiss: dismissQuoteMenu,
  } = useTerminalSelectionActionMenu({
    enabled: quoteMenuEnabled,
    containerRef: hostRef,
    terminal: termInstance,
  });

  const confirmQuoteSelection = useCallback(
    (onAdd: ((attachment: MessageQuoteAttachment) => void) | undefined) => {
      const term = termRef.current;
      const selectedText = (quoteSelectionText.trim() || term?.getSelection() || "").trim();
      if (!onAdd || !selectedText) {
        dismissQuoteMenu();
        return;
      }
      onAdd({
        id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        selectedText,
        ...(quoteActions?.quoteSessionId ? { sessionId: quoteActions.quoteSessionId } : {}),
        ...(quoteActions?.quoteOrigin ? { origin: quoteActions.quoteOrigin } : {}),
      });
      dismissQuoteMenu();
      term?.clearSelection();
    },
    [dismissQuoteMenu, quoteActions, quoteSelectionText],
  );

  return (
    <>
      <div
        ref={hostRef}
        className={cn("shell-tool-xterm w-full min-w-0 overflow-hidden", className)}
        style={{ maxHeight: SHELL_TOOL_XTERM_MAX_HEIGHT_PX }}
        aria-label={t("tool.shellOutput")}
      />
      {quoteMenuEnabled ? (
        <TextSelectionActionMenu
          open={quoteMenuOpen && Boolean(quoteSelectionText.trim())}
          anchor={quoteMenuAnchor}
          onOpenChange={setQuoteMenuOpen}
        >
          {quoteActions?.onMessageQuoteAddToSideChat ? (
            <TextSelectionActionMenuSegmentedItems
              segments={[
                {
                  label: t("workspace.addSelectionToThread"),
                  onSelect: () => confirmQuoteSelection(quoteActions.onMessageQuoteAddToThread),
                },
                {
                  label: t("workspace.addSelectionToSideChat"),
                  onSelect: () => confirmQuoteSelection(quoteActions.onMessageQuoteAddToSideChat),
                },
              ]}
            />
          ) : (
            <TextSelectionActionMenuItem
              label={t("workspace.addSelectionToThread")}
              onSelect={() => confirmQuoteSelection(quoteActions?.onMessageQuoteAddToThread)}
            />
          )}
        </TextSelectionActionMenu>
      ) : null}
    </>
  );
}
