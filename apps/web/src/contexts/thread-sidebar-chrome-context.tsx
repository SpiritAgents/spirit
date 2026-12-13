import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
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

type ThreadSidebarChromeContextValue = {
  open: boolean;
  widthPx: number;
  effectiveWidthPx: number;
  dockedMaxWidthPx: number;
  compactViewport: boolean;
  setWidthPx(next: number): void;
  setResizing(next: boolean): void;
  toggle(): void;
  openSidebar(): void;
  closeSidebar(): void;
};

const ThreadSidebarChromeContext = createContext<ThreadSidebarChromeContextValue | null>(null);

export type ThreadSidebarChromeApi = {
  openSidebar(): void;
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
  const openRef = useRef(open);
  useLayoutEffect(() => {
    openRef.current = open;
  }, [open]);
  const prevCompactRef = useRef(compactViewport);
  const autoCollapsedForCompactRef = useRef(false);

  const dockedMaxWidthPx = computeDockedThreadSidebarMaxWidthPx(viewportWidth, workspaceToolsOpen);
  const effectiveWidthPx = Math.min(widthPx, dockedMaxWidthPx);

  useEffect(() => {
    const wasCompact = prevCompactRef.current;
    prevCompactRef.current = compactViewport;
    if (!wasCompact && compactViewport) {
      if (openRef.current) {
        autoCollapsedForCompactRef.current = true;
        setOpen(false);
      }
      return;
    }
    if (wasCompact && !compactViewport && autoCollapsedForCompactRef.current) {
      autoCollapsedForCompactRef.current = false;
      setOpen(true);
    }
  }, [compactViewport]);

  const setWidthPx = useCallback((next: number) => {
    setWidthPxState(next);
  }, []);

  const setResizing = useCallback((next: boolean) => {
    setResizingState(next);
  }, []);

  const toggle = useCallback(() => {
    autoCollapsedForCompactRef.current = false;
    setOpen((current) => !current);
  }, []);

  const openSidebar = useCallback(() => {
    autoCollapsedForCompactRef.current = false;
    setOpen(true);
  }, []);

  const closeSidebar = useCallback(() => {
    autoCollapsedForCompactRef.current = false;
    setOpen(false);
  }, []);

  useEffect(() => {
    if (apiRef) {
      apiRef.current = { openSidebar, toggle };
    }
  }, [apiRef, openSidebar, toggle]);

  useLayoutEffect(() => {
    const root = document.documentElement;
    // The workspace-tools full-screen pin (Win/Linux + macOS window fullscreen) anchors its
    // fixed left offset to the main content's left edge, i.e. the sidebar shell's in-flow width.
    // On compact viewports the sidebar renders as an overlay drawer taking 0px of flow width.
    root.style.setProperty(
      "--spirit-thread-sidebar-shell-width",
      compactViewport ? "0px" : threadSidebarShellWidth(open, effectiveWidthPx),
    );
    // Keep the expanded sidebar width available independently so macOS windowed pinned chrome
    // interpolates cleanly between expanded-sidebar-right and collapsed-left endpoints.
    root.style.setProperty("--spirit-thread-sidebar-width", `${effectiveWidthPx}px`);
  }, [compactViewport, effectiveWidthPx, open]);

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
      setWidthPx,
      setResizing,
      toggle,
      openSidebar,
      closeSidebar,
    }),
    [
      closeSidebar,
      compactViewport,
      dockedMaxWidthPx,
      effectiveWidthPx,
      open,
      openSidebar,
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
