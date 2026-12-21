import type { FitAddon } from "@xterm/addon-fit";
import type { WebglAddon } from "@xterm/addon-webgl";
import type { Terminal } from "@xterm/xterm";

const RESIZE_DEBOUNCE_MS = 100;
const MIN_TERMINAL_WIDTH_PX = 48;
const MIN_TERMINAL_HEIGHT_PX = 48;

function isContainerMeasurable(container: HTMLElement): boolean {
  if (!container.isConnected) {
    return false;
  }
  const rect = container.getBoundingClientRect();
  return rect.width >= MIN_TERMINAL_WIDTH_PX && rect.height >= MIN_TERMINAL_HEIGHT_PX;
}

function readDevicePixelRatio(): number {
  return typeof window !== "undefined" && Number.isFinite(window.devicePixelRatio)
    ? window.devicePixelRatio
    : 1;
}

function clearTerminalTextureAtlasOnce(terminal: Terminal): void {
  // terminal.clearTextureAtlas() delegates to the currently active renderer (WebGL while loaded,
  // or the fallback renderer after WebGL context loss) and triggers a clean refresh.
  try {
    terminal.clearTextureAtlas();
  } catch {
    /* ignore */
  }
}

export type WorkspaceTerminalResizeController = {
  /** Triggers a fit once the layout is stable (e.g. after a sidebar drag ends). */
  scheduleFit: () => void;
  dispose: () => void;
};

export function attachWorkspaceTerminalResizeObserver(options: {
  container: HTMLElement;
  terminal: Terminal;
  fitAddon: FitAddon;
  webglAddon?: WebglAddon | null;
  /** When true, ResizeObserver events are ignored (e.g. while the sidebar is still being dragged). */
  isSuspended?: () => boolean;
}): WorkspaceTerminalResizeController {
  const { container, terminal, fitAddon, isSuspended } = options;

  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  let rafId: number | null = null;
  let disposed = false;

  // Track glyph-affecting visual state so the WebGL texture atlas is only cleared when
  // font metrics, DPR, or theme actually change — never on ordinary col/row resizes.
  let lastDpr = readDevicePixelRatio();
  let lastFontFamily = terminal.options.fontFamily;
  let lastFontSize = terminal.options.fontSize;
  let lastLineHeight = terminal.options.lineHeight;
  let lastLetterSpacing = terminal.options.letterSpacing;
  let lastTheme = terminal.options.theme;

  const maybeInvalidateTextureAtlas = (): void => {
    if (disposed) {
      return;
    }
    const dpr = readDevicePixelRatio();
    const fontFamily = terminal.options.fontFamily;
    const fontSize = terminal.options.fontSize;
    const lineHeight = terminal.options.lineHeight;
    const letterSpacing = terminal.options.letterSpacing;
    const theme = terminal.options.theme;
    if (
      dpr === lastDpr &&
      fontFamily === lastFontFamily &&
      fontSize === lastFontSize &&
      lineHeight === lastLineHeight &&
      letterSpacing === lastLetterSpacing &&
      theme === lastTheme
    ) {
      return;
    }
    lastDpr = dpr;
    lastFontFamily = fontFamily;
    lastFontSize = fontSize;
    lastLineHeight = lineHeight;
    lastLetterSpacing = letterSpacing;
    lastTheme = theme;
    clearTerminalTextureAtlasOnce(terminal);
  };

  const runFit = (): void => {
    rafId = null;
    if (disposed || isSuspended?.()) {
      return;
    }
    if (!isContainerMeasurable(container)) {
      return;
    }

    const proposed =
      typeof fitAddon.proposeDimensions === "function" ? fitAddon.proposeDimensions() : undefined;
    if (!proposed || proposed.cols !== terminal.cols || proposed.rows !== terminal.rows) {
      fitAddon.fit();
    }

    maybeInvalidateTextureAtlas();
  };

  const enqueueFitFrame = (): void => {
    if (disposed || rafId !== null) {
      return;
    }
    rafId = requestAnimationFrame(runFit);
  };

  // Leading edge: the first size change fits on the next animation frame (UI zoom, panel ratio
  // changes); further events within the debounce window are coalesced (continuous resizes).
  const scheduleFit = (): void => {
    if (disposed) {
      return;
    }
    if (debounceTimer === undefined) {
      debounceTimer = setTimeout(() => {
        debounceTimer = undefined;
      }, RESIZE_DEBOUNCE_MS);
      enqueueFitFrame();
      return;
    }
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined;
      enqueueFitFrame();
    }, RESIZE_DEBOUNCE_MS);
  };

  const resizeObserver = new ResizeObserver(() => {
    scheduleFit();
  });
  resizeObserver.observe(container);

  // Re-arming matchMedia listener detects window moves across displays with different DPR.
  let dprMediaQuery: MediaQueryList | null = null;
  const onDprChange = (): void => {
    armDprWatcher();
    maybeInvalidateTextureAtlas();
  };
  const armDprWatcher = (): void => {
    if (dprMediaQuery) {
      dprMediaQuery.removeEventListener("change", onDprChange);
      dprMediaQuery = null;
    }
    if (disposed || typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const query = window.matchMedia(`(resolution: ${readDevicePixelRatio()}dppx)`);
    query.addEventListener("change", onDprChange, { once: true });
    dprMediaQuery = query;
  };
  armDprWatcher();

  // Observe document theme class switches so the WebGL glyph atlas refreshes after trackTerminalTheme updates options.theme.
  let themeObserver: MutationObserver | null = null;
  if (typeof document !== "undefined" && typeof MutationObserver !== "undefined") {
    themeObserver = new MutationObserver(() => {
      queueMicrotask(() => {
        maybeInvalidateTextureAtlas();
      });
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
  }

  return {
    scheduleFit,
    dispose: () => {
      disposed = true;
      if (debounceTimer !== undefined) {
        clearTimeout(debounceTimer);
        debounceTimer = undefined;
      }
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (dprMediaQuery) {
        dprMediaQuery.removeEventListener("change", onDprChange);
        dprMediaQuery = null;
      }
      themeObserver?.disconnect();
      themeObserver = null;
      resizeObserver.disconnect();
    },
  };
}

/**
 * Pauses xterm's cursor blink timer when the terminal is blurred, inside a hidden tab panel,
 * or when the document is hidden, preventing idle wakeups and redraws across background tabs.
 */
export function attachWorkspaceTerminalCursorBlinkController(
  container: HTMLElement,
  terminal: Terminal,
): () => void {
  let disposed = false;
  let isFocused =
    typeof document !== "undefined" &&
    document.activeElement instanceof Node &&
    container.contains(document.activeElement);
  let isIntersecting = true;

  const syncCursorBlink = (): void => {
    if (disposed) {
      return;
    }
    const docHidden = typeof document !== "undefined" && document.hidden;
    const shouldBlink = isFocused && isIntersecting && !docHidden;
    if (terminal.options.cursorBlink !== shouldBlink) {
      terminal.options.cursorBlink = shouldBlink;
    }
  };

  const onFocusIn = (): void => {
    isFocused = true;
    syncCursorBlink();
  };

  const onFocusOut = (event: FocusEvent): void => {
    const related = event.relatedTarget;
    if (related instanceof Node && container.contains(related)) {
      return;
    }
    isFocused = false;
    syncCursorBlink();
  };

  const onWindowBlur = (): void => {
    isFocused = false;
    syncCursorBlink();
  };

  const onWindowFocus = (): void => {
    isFocused =
      typeof document !== "undefined" &&
      document.activeElement instanceof Node &&
      container.contains(document.activeElement);
    syncCursorBlink();
  };

  const onVisibilityChange = (): void => {
    syncCursorBlink();
  };

  container.addEventListener("focusin", onFocusIn);
  container.addEventListener("focusout", onFocusOut);
  if (typeof window !== "undefined") {
    window.addEventListener("blur", onWindowBlur);
    window.addEventListener("focus", onWindowFocus);
  }
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }

  let intersectionObserver: IntersectionObserver | null = null;
  if (typeof IntersectionObserver !== "undefined") {
    intersectionObserver = new IntersectionObserver((entries) => {
      const entry = entries.at(-1);
      if (!entry) {
        return;
      }
      isIntersecting = entry.isIntersecting;
      syncCursorBlink();
    });
    intersectionObserver.observe(container);
  }

  syncCursorBlink();

  return () => {
    disposed = true;
    container.removeEventListener("focusin", onFocusIn);
    container.removeEventListener("focusout", onFocusOut);
    if (typeof window !== "undefined") {
      window.removeEventListener("blur", onWindowBlur);
      window.removeEventListener("focus", onWindowFocus);
    }
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
    intersectionObserver?.disconnect();
    intersectionObserver = null;
  };
}
