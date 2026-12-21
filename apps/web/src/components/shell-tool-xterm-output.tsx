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
const SHELL_TOOL_XTERM_DEFAULT_ROW_HEIGHT_PX =
  SHELL_TOOL_XTERM_FONT_SIZE * SHELL_TOOL_XTERM_LINE_HEIGHT;
const SHELL_TOOL_XTERM_MAX_HEIGHT_PX = 384;
const SHELL_TOOL_XTERM_MIN_HEIGHT_PX = 96;
const SHELL_TOOL_XTERM_SCROLLBACK = 5_000;
/**
 * Initial/reset display buffer cap (characters): prevents huge pre-existing output from being
 * dumped wholesale into xterm on first mount or replacement; subsequent streaming appends write
 * incrementally while xterm's scrollback cap bounds memory naturally.
 */
const SHELL_TOOL_XTERM_DISPLAY_MAX_CHARS = 512 * 1024;
const KEYBOARD_SCROLL_UP_KEYS = new Set(["ArrowUp", "PageUp", "Home"]);
const USER_SCROLL_UP_WINDOW_MS = 250;

export type ShellToolXtermOutputProps = {
  text: string;
  followTail?: boolean;
  className?: string;
};

export type ShellOutputIncrementalUpdate =
  | { kind: "same" }
  | { kind: "append"; delta: string }
  | { kind: "replace" };

/**
 * Computes whether `nextText` is unchanged, an exact prefix append, or a full replacement
 * relative to `previousText`.
 */
export function computeShellOutputIncrementalUpdate(
  previousText: string,
  nextText: string,
): ShellOutputIncrementalUpdate {
  if (nextText === previousText) {
    return { kind: "same" };
  }
  if (previousText.length > 0 && nextText.startsWith(previousText)) {
    return { kind: "append", delta: nextText.slice(previousText.length) };
  }
  return { kind: "replace" };
}

function measureRowHeightPx(term: Terminal): number {
  const rowsEl = term.element?.querySelector(".xterm-rows");
  const cellHeight = rowsEl instanceof HTMLElement ? rowsEl.clientHeight : 0;
  if (cellHeight > 0 && term.rows > 0) {
    return cellHeight / term.rows;
  }
  return SHELL_TOOL_XTERM_DEFAULT_ROW_HEIGHT_PX;
}

function clampHeightPx(height: number): number {
  return Math.min(
    SHELL_TOOL_XTERM_MAX_HEIGHT_PX,
    Math.max(SHELL_TOOL_XTERM_MIN_HEIGHT_PX, Math.ceil(height)),
  );
}

function takeDisplayTail(text: string): string {
  if (text.length <= SHELL_TOOL_XTERM_DISPLAY_MAX_CHARS) {
    return text;
  }
  return text.slice(text.length - SHELL_TOOL_XTERM_DISPLAY_MAX_CHARS);
}

function estimateHeightDeltaPx(deltaText: string, cols: number): number {
  const len = deltaText.length;
  if (len === 0) {
    return 0;
  }
  const safeCols = Math.max(cols, 20);
  const maxRows = Math.ceil(
    SHELL_TOOL_XTERM_MAX_HEIGHT_PX / SHELL_TOOL_XTERM_DEFAULT_ROW_HEIGHT_PX,
  );
  let rows = 0;
  let lineLen = 0;
  for (let i = 0; i < len; i += 1) {
    const code = deltaText.charCodeAt(i);
    if (code === 10 || code === 13) {
      rows += Math.max(1, Math.ceil(Math.max(lineLen, 1) / safeCols));
      if (rows >= maxRows) {
        return SHELL_TOOL_XTERM_MAX_HEIGHT_PX;
      }
      lineLen = 0;
      if (code === 13 && i + 1 < len && deltaText.charCodeAt(i + 1) === 10) {
        i += 1;
      }
    } else {
      lineLen += 1;
    }
  }
  rows += Math.max(1, Math.ceil(Math.max(lineLen, 1) / safeCols));
  return rows * SHELL_TOOL_XTERM_DEFAULT_ROW_HEIGHT_PX;
}

function quotedMessageIdFromElement(element: HTMLElement | null): number | undefined {
  const row = element?.closest("[data-conversation-message-id]");
  if (!(row instanceof HTMLElement)) {
    return undefined;
  }
  const raw = row.dataset.conversationMessageId;
  if (!raw?.trim()) {
    return undefined;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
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
  /** Last raw `text` written to xterm; enables exact incremental appends above 512 KB. */
  const writtenRawTextRef = useRef("");
  const hostHeightPxRef = useRef(SHELL_TOOL_XTERM_MIN_HEIGHT_PX);
  const measuredClampedAtMaxRef = useRef(false);
  const cachedRowHeightPxRef = useRef<number | null>(null);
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
    hostHeightPxRef.current = SHELL_TOOL_XTERM_MIN_HEIGHT_PX;
    measuredClampedAtMaxRef.current = false;
    cachedRowHeightPxRef.current = null;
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
      measuredClampedAtMaxRef.current = false;
      cachedRowHeightPxRef.current = null;
      scheduleFit(false);
    });
    resizeObserver.observe(host);

    // Releasing stick only counts user input (same approach as the conversation streaming bottom
    // anchor): scrolls triggered by content growth do not release it.
    let pointerHeld = false;
    let touchActive = false;
    let lastUserScrollUpAt = -Infinity;
    let lastViewportY = term.buffer.active.viewportY;

    const recordUserScrollStart = (): void => {
      lastViewportY = term.buffer.active.viewportY;
    };

    const onWheel = (event: WheelEvent): void => {
      if (event.deltaY < 0 && term.buffer.active.baseY > 0) {
        stickToBottomRef.current = false;
      }
    };
    const onPointerDown = (event: PointerEvent): void => {
      if (!pointerHeld) {
        recordUserScrollStart();
      }
      if (event.button === 1 && term.buffer.active.baseY > 0) {
        stickToBottomRef.current = false;
        return;
      }
      if (event.pointerType !== "touch") {
        pointerHeld = true;
      }
    };
    const onMouseDown = (event: MouseEvent): void => {
      if (!pointerHeld) {
        recordUserScrollStart();
      }
      if (event.button === 1 && term.buffer.active.baseY > 0) {
        stickToBottomRef.current = false;
        return;
      }
      pointerHeld = true;
    };
    const onPointerEnd = (): void => {
      if (pointerHeld) {
        pointerHeld = false;
        lastUserScrollUpAt = performance.now();
      }
    };
    const onTouchStart = (): void => {
      recordUserScrollStart();
      touchActive = true;
    };
    const onTouchEnd = (): void => {
      if (touchActive) {
        touchActive = false;
        lastUserScrollUpAt = performance.now();
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      const isScrollUpKey =
        KEYBOARD_SCROLL_UP_KEYS.has(event.key) || (event.key === " " && event.shiftKey);
      if (!isScrollUpKey) {
        return;
      }
      recordUserScrollStart();
      lastUserScrollUpAt = performance.now();
    };
    const scrollDisposable = term.onScroll(() => {
      const { viewportY, baseY } = term.buffer.active;
      const movedTowardTop = viewportY < lastViewportY;
      const recentUserScroll = performance.now() - lastUserScrollUpAt <= USER_SCROLL_UP_WINDOW_MS;
      lastViewportY = viewportY;
      if (viewportY >= baseY) {
        stickToBottomRef.current = true;
        return;
      }
      if (movedTowardTop && (pointerHeld || touchActive || recentUserScroll)) {
        stickToBottomRef.current = false;
      }
    });
    host.addEventListener("wheel", onWheel, { passive: true });
    host.addEventListener("pointerdown", onPointerDown, { passive: true });
    host.addEventListener("mousedown", onMouseDown, { passive: true });
    host.addEventListener("touchstart", onTouchStart, { passive: true });
    host.addEventListener("keydown", onKeyDown, { capture: true, passive: true });
    window.addEventListener("pointerup", onPointerEnd, { passive: true });
    window.addEventListener("pointercancel", onPointerEnd, { passive: true });
    window.addEventListener("mouseup", onPointerEnd, { passive: true });
    window.addEventListener("blur", onPointerEnd, { passive: true });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    window.addEventListener("touchcancel", onTouchEnd, { passive: true });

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
      host.removeEventListener("pointerdown", onPointerDown);
      host.removeEventListener("mousedown", onMouseDown);
      host.removeEventListener("touchstart", onTouchStart);
      host.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerup", onPointerEnd);
      window.removeEventListener("pointercancel", onPointerEnd);
      window.removeEventListener("mouseup", onPointerEnd);
      window.removeEventListener("blur", onPointerEnd);
      window.removeEventListener("touchend", onTouchEnd);
      window.removeEventListener("touchcancel", onTouchEnd);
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
    const term = termInstance;
    const fitAddon = fitRef.current;
    const host = hostRef.current;
    if (!term || !fitAddon || !host) {
      return;
    }

    const maybeScrollToBottom = (): void => {
      if (followTail && stickToBottomRef.current) {
        term.scrollToBottom();
      }
    };

    const applyHostHeight = (nextHeight: number): boolean => {
      const clamped = clampHeightPx(nextHeight);
      if (clamped === hostHeightPxRef.current) {
        return false;
      }
      hostHeightPxRef.current = clamped;
      host.style.height = `${clamped}px`;
      return true;
    };

    const getRowHeightPx = (): number => {
      if (cachedRowHeightPxRef.current !== null) {
        return cachedRowHeightPxRef.current;
      }
      const measured = measureRowHeightPx(term);
      if (term.element?.querySelector(".xterm-rows") instanceof HTMLElement) {
        const rowsEl = term.element.querySelector(".xterm-rows") as HTMLElement;
        if (rowsEl.clientHeight > 0 && term.rows > 0) {
          cachedRowHeightPxRef.current = measured;
        }
      }
      return measured;
    };

    const previousText = writtenRawTextRef.current;
    const update = computeShellOutputIncrementalUpdate(previousText, text);

    if (update.kind === "same") {
      writtenRawTextRef.current = text;
      maybeScrollToBottom();
      return;
    }

    const generation = ++writeGenerationRef.current;
    const isAppend = update.kind === "append";
    if (!isAppend) {
      measuredClampedAtMaxRef.current = false;
    }
    const wasMeasuredClampedAtMax = measuredClampedAtMaxRef.current;

    const afterWrite = (): void => {
      if (generation !== writeGenerationRef.current || !host.isConnected) {
        return;
      }
      // Once post-write buffer measurement has confirmed max height and no fit rAF is pending,
      // streaming appends cannot change container height; skip DOM measurement and fit() reflows.
      if (isAppend && measuredClampedAtMaxRef.current && fitRafRef.current === null) {
        maybeScrollToBottom();
        return;
      }
      const rows = Math.max(1, term.buffer.active.length);
      const measuredHeight = rows * getRowHeightPx();
      measuredClampedAtMaxRef.current = measuredHeight >= SHELL_TOOL_XTERM_MAX_HEIGHT_PX;
      const heightChanged = applyHostHeight(measuredHeight);
      if (heightChanged || !isAppend || fitRafRef.current !== null) {
        scheduleFit(true);
      } else {
        maybeScrollToBottom();
      }
    };

    if (isAppend) {
      const deltaWrite = stripAnsiSgrSequences(update.delta);
      // write is async: below the cap, raise the height by the delta to avoid full re-estimation.
      if (!wasMeasuredClampedAtMax && deltaWrite.length > 0) {
        const heightChanged = applyHostHeight(
          hostHeightPxRef.current + estimateHeightDeltaPx(deltaWrite, term.cols),
        );
        if (heightChanged) {
          scheduleFit(false);
        }
      }
      if (deltaWrite.length > 0) {
        term.write(deltaWrite, afterWrite);
      } else {
        afterWrite();
      }
    } else {
      const writeText = stripAnsiSgrSequences(takeDisplayTail(text));
      const estimatedHeight =
        estimateHeightDeltaPx(writeText, term.cols) || SHELL_TOOL_XTERM_MIN_HEIGHT_PX;
      if (applyHostHeight(estimatedHeight)) {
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
  }, [followTail, scheduleFit, termInstance, text]);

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
      const messageId = quotedMessageIdFromElement(hostRef.current);
      onAdd({
        id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        selectedText,
        ...(quoteActions?.quoteSessionId ? { sessionId: quoteActions.quoteSessionId } : {}),
        ...(messageId !== undefined ? { messageId } : {}),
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
        dir="ltr"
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
