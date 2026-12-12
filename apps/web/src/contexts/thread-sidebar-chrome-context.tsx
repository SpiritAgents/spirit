import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import { threadSidebarShellWidth } from "@/lib/desktop-chrome";
import { readThreadSidebarWidthPx } from "@/lib/layout-prefs";

type ThreadSidebarChromeContextValue = {
  open: boolean;
  widthPx: number;
  setWidthPx(next: number): void;
  setResizing(next: boolean): void;
  toggle(): void;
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
  const [open, setOpen] = useState(true);
  const [widthPx, setWidthPxState] = useState(readThreadSidebarWidthPx);
  const [resizing, setResizingState] = useState(false);

  const setWidthPx = useCallback((next: number) => {
    setWidthPxState(next);
  }, []);

  const setResizing = useCallback((next: boolean) => {
    setResizingState(next);
  }, []);

  const toggle = useCallback(() => {
    setOpen((current) => !current);
  }, []);

  const openSidebar = useCallback(() => {
    setOpen(true);
  }, []);

  useEffect(() => {
    if (apiRef) {
      apiRef.current = { openSidebar, toggle };
    }
  }, [apiRef, openSidebar, toggle]);

  useLayoutEffect(() => {
    const root = document.documentElement;
    // The workspace-tools full-screen pin (Win/Linux + macOS window fullscreen) anchors its
    // fixed left offset to the main content's left edge, i.e. the sidebar shell's current width.
    root.style.setProperty(
      "--spirit-thread-sidebar-shell-width",
      threadSidebarShellWidth(open, widthPx),
    );
    // Keep the expanded sidebar width available independently so macOS windowed pinned chrome
    // interpolates cleanly between expanded-sidebar-right and collapsed-left endpoints.
    root.style.setProperty("--spirit-thread-sidebar-width", `${widthPx}px`);
  }, [open, widthPx]);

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
      setWidthPx,
      setResizing,
      toggle,
    }),
    [open, setResizing, setWidthPx, toggle, widthPx],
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
