import {
  createContext,
  useCallback,
  useContext,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import { useWorkspaceToolsChromeOpen } from "@/contexts/workspace-tools-chrome-context";
import { useViewportWidth } from "@/hooks/useCompactViewport";
import { threadSidebarShellWidth } from "@/lib/desktop-chrome";
import {
  computeDockedThreadSidebarMaxWidthPx,
  isCompactViewportWidth,
  readThreadSidebarWidthPx,
} from "@/lib/layout-prefs";

export function threadSidebarOverlayWidthExpression(widthPx: number): string {
  return `min(${widthPx}px, 85vw)`;
}

type ThreadSidebarChromeContextValue = {
  open: boolean;
  widthPx: number;
  effectiveWidthPx: number;
  dockedMaxWidthPx: number;
  compactViewport: boolean;
  /** True once the sidebar renders as a floating overlay drawer (false while playing the docked auto-collapse). */
  overlayMode: boolean;
  /** True while an open docked sidebar is finishing its 300ms collapse after crossing below the compact breakpoint. */
  dockedAutoCollapsing: boolean;
  /** CSS width expression used by the floating overlay drawer (and its translucency occlusion mask). */
  overlayWidth: string;
  finishDockedAutoCollapse(): void;
  setWidthPx(next: number): void;
  setResizing(next: boolean): void;
  toggle(): void;
  openSidebar(): void;
  closeSidebar(): void;
};

const ThreadSidebarChromeContext = createContext<ThreadSidebarChromeContextValue | null>(null);

export type ThreadSidebarChromeApi = {
  openSidebar(): void;
  /** Keeps a page in view: opens the docked sidebar, but closes the drawer that would cover it. */
  revealPage(): void;
  toggle(): void;
};

export type ThreadSidebarChromeProviderProps = {
  children: ReactNode;
  apiRef?: React.MutableRefObject<ThreadSidebarChromeApi | null>;
};

export function ThreadSidebarChromeProvider({
  children,
  apiRef,
}: ThreadSidebarChromeProviderProps) {
  const viewportWidth = useViewportWidth();
  const compactViewport = isCompactViewportWidth(viewportWidth);
  const workspaceToolsOpen = useWorkspaceToolsChromeOpen();
  const [open, setOpen] = useState(() => !isCompactViewportWidth());
  const [widthPx, setWidthPxState] = useState(readThreadSidebarWidthPx);
  const [resizing, setResizingState] = useState(false);
  const [dockedAutoCollapsing, setDockedAutoCollapsing] = useState(false);
  const [prevCompactViewport, setPrevCompactViewport] = useState(compactViewport);

  if (prevCompactViewport !== compactViewport) {
    setPrevCompactViewport(compactViewport);
    if (compactViewport) {
      if (open) {
        // Collapse through the docked shell first so narrowing plays the normal docked collapse
        // animation without snapping to an overlay drawer or flashing the backdrop.
        setOpen(false);
        setDockedAutoCollapsing(true);
      }
    } else if (dockedAutoCollapsing) {
      // Widening back stays closed; any in-flight docked collapse simply finishes in docked mode.
      setDockedAutoCollapsing(false);
    }
  }

  const overlayMode = compactViewport && !dockedAutoCollapsing;
  const dockedMaxWidthPx = computeDockedThreadSidebarMaxWidthPx(viewportWidth, workspaceToolsOpen);
  const effectiveWidthPx = Math.min(widthPx, dockedMaxWidthPx);
  const overlayWidth = threadSidebarOverlayWidthExpression(widthPx);

  const finishDockedAutoCollapse = useCallback(() => {
    setDockedAutoCollapsing(false);
  }, []);

  const setWidthPx = useCallback((next: number) => {
    setWidthPxState(next);
  }, []);

  const setResizing = useCallback((next: boolean) => {
    setResizingState(next);
  }, []);

  const toggle = useCallback(() => {
    setDockedAutoCollapsing(false);
    setOpen((current) => !current);
  }, []);

  const openSidebar = useCallback(() => {
    setDockedAutoCollapsing(false);
    setOpen(true);
  }, []);

  const closeSidebar = useCallback(() => {
    setDockedAutoCollapsing(false);
    setOpen(false);
  }, []);

  const revealPage = compactViewport ? closeSidebar : openSidebar;
  useImperativeHandle(apiRef, () => ({ openSidebar, revealPage, toggle }), [
    openSidebar,
    revealPage,
    toggle,
  ]);

  useLayoutEffect(() => {
    const root = document.documentElement;
    // The workspace-tools full-screen pin (Win/Linux + macOS window fullscreen) anchors its
    // fixed left offset to the main content's left edge, i.e. the sidebar shell's in-flow width.
    // On compact viewports the sidebar renders as an overlay drawer taking 0px of flow width.
    root.style.setProperty(
      "--spirit-thread-sidebar-shell-width",
      overlayMode ? "0px" : threadSidebarShellWidth(open, effectiveWidthPx),
    );
    // Keep the expanded sidebar width available independently so macOS windowed pinned chrome
    // interpolates cleanly between expanded-sidebar-right and collapsed-left endpoints.
    root.style.setProperty("--spirit-thread-sidebar-width", `${effectiveWidthPx}px`);
  }, [effectiveWidthPx, open, overlayMode]);

  useLayoutEffect(() => {
    const root = document.documentElement;
    if (resizing) {
      root.dataset.threadSidebarResizing = "true";
    } else {
      delete root.dataset.threadSidebarResizing;
    }
    return () => {
      delete root.dataset.threadSidebarResizing;
    };
  }, [resizing]);

  const value = useMemo(
    () => ({
      open,
      widthPx,
      effectiveWidthPx,
      dockedMaxWidthPx,
      compactViewport,
      overlayMode,
      dockedAutoCollapsing,
      overlayWidth,
      finishDockedAutoCollapse,
      setWidthPx,
      setResizing,
      toggle,
      openSidebar,
      closeSidebar,
    }),
    [
      closeSidebar,
      compactViewport,
      dockedAutoCollapsing,
      dockedMaxWidthPx,
      effectiveWidthPx,
      finishDockedAutoCollapse,
      open,
      openSidebar,
      overlayMode,
      overlayWidth,
      setResizing,
      setWidthPx,
      toggle,
      widthPx,
    ],
  );

  return (
    <ThreadSidebarChromeContext.Provider value={value}>
      {children}
    </ThreadSidebarChromeContext.Provider>
  );
}

export function useThreadSidebarChrome(): ThreadSidebarChromeContextValue {
  const value = useContext(ThreadSidebarChromeContext);
  if (!value) {
    throw new Error("useThreadSidebarChrome must be used within ThreadSidebarChromeProvider");
  }
  return value;
}
