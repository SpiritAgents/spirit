/**
 * @vitest-environment jsdom
 */
import "./setup";

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@spiritagent/ui/tooltip";

import { MainFrameContent } from "@/components/app-shell/app-main-frame";
import { ThreadSidebarShell } from "@/components/thread-sidebar-shell";
import { WorkspaceToolsDock } from "@/components/workspace-tools-panel";
import {
  ThreadSidebarChromeProvider,
  useThreadSidebarChrome,
} from "@/contexts/thread-sidebar-chrome-context";
import {
  WorkspaceToolsChromeProvider,
  useWorkspaceToolsChrome,
  useWorkspaceToolsChromeActions,
  useWorkspaceToolsChromeFullScreen,
  useWorkspaceToolsChromeOpen,
} from "@/contexts/workspace-tools-chrome-context";
import i18n from "@/lib/i18n";
import {
  COMPACT_VIEWPORT_BREAKPOINT_PX,
  CONVERSATION_MIN_WIDTH_PX,
  WORKSPACE_TOOLS_MIN_WIDTH_PX,
  WORKSPACE_TOOLS_RESIZE_SEPARATOR_PX,
  computeDockedThreadSidebarMaxWidthPx,
  computeWorkspaceToolsMaxWidthPx,
  isCompactViewportWidth,
  readWorkspaceToolsFullScreen,
  workspaceToolsWidthExpression,
  writeWorkspaceToolsFullScreen,
} from "@/lib/layout-prefs";

vi.mock("@spiritagent/ui/rendering/use-workspace-tools-shell-horizontal-divider", () => ({
  useWorkspaceToolsShellHorizontalDivider: () => {},
}));

vi.mock("@/components/workspace-tools-floating-composer", () => ({
  WorkspaceToolsFloatingComposer: ({ visible }: { visible: boolean }) => (
    <div data-spirit-surface="workspace-tools-floating-composer" data-visible={String(visible)} />
  ),
}));

function setViewportWidth(width: number): void {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: width,
  });
  window.dispatchEvent(new Event("resize"));
}

function SidebarProbe() {
  const chrome = useThreadSidebarChrome();
  return (
    <div>
      <button type="button" onClick={chrome.toggle}>
        toggle-sidebar
      </button>
      <span data-testid="sidebar-state">
        {JSON.stringify({
          open: chrome.open,
          compactViewport: chrome.compactViewport,
          overlayMode: chrome.overlayMode,
          dockedAutoCollapsing: chrome.dockedAutoCollapsing,
          effectiveWidthPx: chrome.effectiveWidthPx,
          dockedMaxWidthPx: chrome.dockedMaxWidthPx,
        })}
      </span>
    </div>
  );
}

function ToolsProbe() {
  const open = useWorkspaceToolsChromeOpen();
  const fullScreen = useWorkspaceToolsChromeFullScreen();
  const { chromePinned } = useWorkspaceToolsChrome();
  const { setOpen, toggle, enterFullScreen } = useWorkspaceToolsChromeActions();
  return (
    <div>
      <button type="button" onClick={() => setOpen((current) => !current)}>
        toggle-tools
      </button>
      <button type="button" onClick={toggle}>
        chrome-toggle-tools
      </button>
      <button type="button" onClick={enterFullScreen}>
        enter-fullscreen
      </button>
      <span data-testid="tools-open">{String(open)}</span>
      <span data-testid="tools-fullscreen">{String(fullScreen)}</span>
      <span data-testid="tools-chrome-pinned">{String(chromePinned)}</span>
    </div>
  );
}

describe("responsive shell layout", () => {
  beforeEach(() => {
    window.localStorage.clear();
    setViewportWidth(1200);
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  });

  afterEach(() => {
    setViewportWidth(1200);
    document.documentElement.style.removeProperty("--spirit-thread-sidebar-shell-width");
    document.documentElement.style.removeProperty("--spirit-thread-sidebar-width");
  });

  it("clamps docked sidebar and workspace tools widths to preserve minimum conversation width", () => {
    expect(isCompactViewportWidth(390)).toBe(true);
    expect(isCompactViewportWidth(COMPACT_VIEWPORT_BREAKPOINT_PX - 1)).toBe(true);
    expect(isCompactViewportWidth(COMPACT_VIEWPORT_BREAKPOINT_PX)).toBe(false);

    const sidebarMaxAt768WithTools = computeDockedThreadSidebarMaxWidthPx(768, true);
    expect(sidebarMaxAt768WithTools).toBe(
      768 -
        CONVERSATION_MIN_WIDTH_PX -
        WORKSPACE_TOOLS_MIN_WIDTH_PX -
        WORKSPACE_TOOLS_RESIZE_SEPARATOR_PX,
    );

    const toolsMaxAt800WithSidebar = computeWorkspaceToolsMaxWidthPx(800, 200);
    expect(
      800 - 200 - toolsMaxAt800WithSidebar - WORKSPACE_TOOLS_RESIZE_SEPARATOR_PX,
    ).toBeGreaterThanOrEqual(CONVERSATION_MIN_WIDTH_PX);

    expect(workspaceToolsWidthExpression(0.35)).toContain(
      "var(--spirit-thread-sidebar-shell-width, 0px)",
    );
    expect(workspaceToolsWidthExpression(0.35)).toContain(
      `${CONVERSATION_MIN_WIDTH_PX + WORKSPACE_TOOLS_RESIZE_SEPARATOR_PX}px`,
    );
  });

  it("auto-collapses the thread sidebar into an overlay drawer on compact viewports and closes on backdrop or Escape", () => {
    setViewportWidth(390);

    render(
      <WorkspaceToolsChromeProvider>
        <ThreadSidebarChromeProvider>
          <SidebarProbe />
          <ThreadSidebarShell>
            <div>Sidebar Content</div>
          </ThreadSidebarShell>
        </ThreadSidebarChromeProvider>
      </WorkspaceToolsChromeProvider>,
    );

    const shell = document.querySelector<HTMLElement>(
      '[data-spirit-surface="thread-sidebar-shell"]',
    );
    expect(shell).not.toBeNull();
    expect(shell?.getAttribute("data-overlay")).toBe("true");
    expect(shell?.style.width).toBe("0px");
    expect(
      document.documentElement.style.getPropertyValue("--spirit-thread-sidebar-shell-width"),
    ).toBe("0px");

    const backdrop = document.querySelector<HTMLElement>(
      '[data-spirit-surface="thread-sidebar-backdrop"]',
    );
    expect(backdrop).not.toBeNull();
    expect(backdrop?.getAttribute("data-state")).toBe("closed");
    expect(backdrop?.className).toContain("bg-black/20");
    expect(backdrop?.className).toContain("transition-opacity");
    expect(backdrop?.className).toContain("duration-100");
    expect(backdrop?.className).toContain("opacity-0");
    expect(backdrop?.className).toContain("pointer-events-none");

    fireEvent.click(screen.getByRole("button", { name: "toggle-sidebar" }));
    expect(shell?.style.width).toBe("min(200px, 85vw)");
    expect(backdrop?.getAttribute("data-state")).toBe("open");
    expect(backdrop?.className).toContain("opacity-100");
    expect(backdrop?.className).not.toContain("pointer-events-none");
    expect(
      document.documentElement.style.getPropertyValue("--spirit-thread-sidebar-shell-width"),
    ).toBe("0px");

    fireEvent.click(backdrop!);
    expect(shell?.style.width).toBe("0px");
    expect(backdrop?.getAttribute("data-state")).toBe("closed");

    // Register a window-level Settings Escape handler before opening the drawer (matching App mount order).
    let settingsClosed = false;
    const onSettingsEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        settingsClosed = true;
      }
    };
    window.addEventListener("keydown", onSettingsEscape);
    try {
      fireEvent.click(screen.getByRole("button", { name: "toggle-sidebar" }));
      expect(shell?.style.width).toBe("min(200px, 85vw)");

      // 1st Escape closes the topmost overlay sidebar drawer while keeping Settings open.
      act(() => {
        fireEvent.keyDown(document.body, { key: "Escape" });
      });
      expect(shell?.style.width).toBe("0px");
      expect(settingsClosed).toBe(false);

      // 2nd Escape reaches the window-level Settings handler now that the drawer is closed.
      act(() => {
        fireEvent.keyDown(document.body, { key: "Escape" });
      });
      expect(settingsClosed).toBe(true);
    } finally {
      window.removeEventListener("keydown", onSettingsEscape);
    }
  });

  it("plays the docked collapse animation without flashing the overlay backdrop when narrowing, then enters overlay mode on manual reopen and stays closed when widening back", () => {
    setViewportWidth(1200);

    render(
      <WorkspaceToolsChromeProvider>
        <ThreadSidebarChromeProvider>
          <SidebarProbe />
          <ThreadSidebarShell>
            <div>Sidebar Content</div>
          </ThreadSidebarShell>
        </ThreadSidebarChromeProvider>
      </WorkspaceToolsChromeProvider>,
    );

    const dockedShell = document.querySelector<HTMLElement>(
      '[data-spirit-surface="thread-sidebar-shell"]',
    );
    expect(dockedShell).not.toBeNull();
    expect(dockedShell?.getAttribute("data-overlay")).toBeNull();
    expect(dockedShell?.style.width).toBe("200px");
    expect(JSON.parse(screen.getByTestId("sidebar-state").textContent ?? "{}").open).toBe(true);

    // Narrowing below the compact breakpoint collapses via the existing docked shell (no overlay snap or backdrop).
    act(() => {
      setViewportWidth(390);
    });
    expect(JSON.parse(screen.getByTestId("sidebar-state").textContent ?? "{}")).toMatchObject({
      open: false,
      compactViewport: true,
      overlayMode: false,
      dockedAutoCollapsing: true,
    });
    const collapsingShell = document.querySelector<HTMLElement>(
      '[data-spirit-surface="thread-sidebar-shell"]',
    );
    expect(collapsingShell).toBe(dockedShell);
    expect(collapsingShell?.getAttribute("data-overlay")).toBeNull();
    expect(collapsingShell?.style.width).toBe("0px");
    expect(document.querySelector('[data-spirit-surface="thread-sidebar-backdrop"]')).toBeNull();

    // Once the docked width collapse finishes, it settles invisibly at 0px into closed overlay mode.
    act(() => {
      const event = new Event("transitionend", { bubbles: true });
      Object.defineProperty(event, "propertyName", { value: "width" });
      collapsingShell!.dispatchEvent(event);
    });
    expect(JSON.parse(screen.getByTestId("sidebar-state").textContent ?? "{}")).toMatchObject({
      open: false,
      compactViewport: true,
      overlayMode: true,
      dockedAutoCollapsing: false,
    });
    const overlayShell = document.querySelector<HTMLElement>(
      '[data-spirit-surface="thread-sidebar-shell"]',
    );
    expect(overlayShell?.getAttribute("data-overlay")).toBe("true");
    expect(overlayShell?.style.width).toBe("0px");
    expect(
      document
        .querySelector('[data-spirit-surface="thread-sidebar-backdrop"]')
        ?.getAttribute("data-state"),
    ).toBe("closed");

    // Manually reopening in compact mode opens the floating overlay drawer.
    fireEvent.click(screen.getByRole("button", { name: "toggle-sidebar" }));
    expect(overlayShell?.style.width).toBe("min(200px, 85vw)");
    expect(
      document
        .querySelector('[data-spirit-surface="thread-sidebar-backdrop"]')
        ?.getAttribute("data-state"),
    ).toBe("open");

    // Closing and widening back above the compact breakpoint does NOT auto-reopen the sidebar.
    fireEvent.click(screen.getByRole("button", { name: "toggle-sidebar" }));
    expect(overlayShell?.style.width).toBe("0px");

    act(() => {
      setViewportWidth(1024);
    });
    expect(JSON.parse(screen.getByTestId("sidebar-state").textContent ?? "{}")).toMatchObject({
      open: false,
      compactViewport: false,
      overlayMode: false,
      dockedAutoCollapsing: false,
    });
    const widenedShell = document.querySelector<HTMLElement>(
      '[data-spirit-surface="thread-sidebar-shell"]',
    );
    expect(widenedShell?.getAttribute("data-overlay")).toBeNull();
    expect(widenedShell?.style.width).toBe("0px");
  });

  it("stays closed when widening back after an auto-collapse without manual reopen", () => {
    setViewportWidth(1200);

    render(
      <WorkspaceToolsChromeProvider>
        <ThreadSidebarChromeProvider>
          <SidebarProbe />
          <ThreadSidebarShell>
            <div>Sidebar Content</div>
          </ThreadSidebarShell>
        </ThreadSidebarChromeProvider>
      </WorkspaceToolsChromeProvider>,
    );

    act(() => {
      setViewportWidth(390);
    });
    expect(JSON.parse(screen.getByTestId("sidebar-state").textContent ?? "{}")).toMatchObject({
      open: false,
      compactViewport: true,
    });

    act(() => {
      setViewportWidth(1024);
    });
    expect(JSON.parse(screen.getByTestId("sidebar-state").textContent ?? "{}")).toMatchObject({
      open: false,
      compactViewport: false,
      overlayMode: false,
      dockedAutoCollapsing: false,
    });
  });

  it("enters real full-screen mode on compact viewports with floating composer and exits back to closed", () => {
    setViewportWidth(390);

    render(
      <TooltipProvider>
        <WorkspaceToolsChromeProvider>
          <ThreadSidebarChromeProvider>
            <ToolsProbe />
            <WorkspaceToolsDock
              workspaceRoot="/workspace"
              listExplorerChildren={async () => ({ entries: [] })}
              readWorkspaceTextFile={async () => ({ text: "" })}
              writeWorkspaceTextFile={async () => {}}
              readHostTextFile={async () => ({ text: "" })}
              writeHostTextFile={async () => {}}
              plan={{ path: "", exists: false }}
              tabs={[{ id: "files-1", kind: "built-in", builtInKind: "files" }]}
              activeTabId="files-1"
              onTabsChange={() => {}}
              onActiveTabIdChange={() => {}}
              widthRatio={0.35}
              onWidthRatioChange={() => {}}
              readGitWorkingTree={async () => ({
                isRepository: false,
                changes: [],
              })}
              readGitHistory={async () => ({
                isRepository: false,
                commits: [],
                rows: [],
                hasMore: false,
                logCommits: [],
              })}
              readGitCommitMessage={async () => ({
                isRepository: false,
                oid: "",
                subject: "",
                author: "",
                authoredAt: "",
                fullMessage: "",
              })}
              submitGitChip={async () => false}
            />
          </ThreadSidebarChromeProvider>
        </WorkspaceToolsChromeProvider>
      </TooltipProvider>,
    );

    const shell = document.getElementById("workspace-tools-panel-shell");
    const floatingComposer = document.querySelector<HTMLElement>(
      '[data-spirit-surface="workspace-tools-floating-composer"]',
    );
    expect(shell?.style.width).toBe("0px");
    expect(screen.getByTestId("tools-fullscreen").textContent).toBe("false");
    expect(floatingComposer?.getAttribute("data-visible")).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: "chrome-toggle-tools" }));
    expect(shell?.style.width).toBe("100%");
    expect(screen.getByTestId("tools-open").textContent).toBe("true");
    expect(screen.getByTestId("tools-fullscreen").textContent).toBe("true");
    expect(screen.getByTestId("tools-chrome-pinned").textContent).toBe("true");
    expect(floatingComposer?.getAttribute("data-visible")).toBe("true");
    // Compact full-screen does not overwrite the desktop persisted full-screen preference.
    expect(readWorkspaceToolsFullScreen()).toBe(false);

    // Clicking the real full-screen toggle button (Shift+Cmd+M) closes cleanly on compact viewports.
    const exitFullScreenBtn = screen.getByRole("button", {
      name: i18n.t("workspace.exitFullScreen"),
    });
    fireEvent.click(exitFullScreenBtn);
    expect(screen.getByTestId("tools-open").textContent).toBe("false");
    expect(screen.getByTestId("tools-fullscreen").textContent).toBe("false");
    expect(floatingComposer?.getAttribute("data-visible")).toBe("false");
    expect(shell?.style.width).toBe("0px");
  });

  it("elevates docked tools to real full-screen when narrowing below 768px and returns to docked when widening back", () => {
    setViewportWidth(1200);

    render(
      <TooltipProvider>
        <WorkspaceToolsChromeProvider>
          <ThreadSidebarChromeProvider>
            <ToolsProbe />
            <WorkspaceToolsDock
              workspaceRoot="/workspace"
              listExplorerChildren={async () => ({ entries: [] })}
              readWorkspaceTextFile={async () => ({ text: "" })}
              writeWorkspaceTextFile={async () => {}}
              readHostTextFile={async () => ({ text: "" })}
              writeHostTextFile={async () => {}}
              plan={{ path: "", exists: false }}
              tabs={[{ id: "files-1", kind: "built-in", builtInKind: "files" }]}
              activeTabId="files-1"
              onTabsChange={() => {}}
              onActiveTabIdChange={() => {}}
              widthRatio={0.35}
              onWidthRatioChange={() => {}}
              readGitWorkingTree={async () => ({
                isRepository: false,
                changes: [],
              })}
              readGitHistory={async () => ({
                isRepository: false,
                commits: [],
                rows: [],
                hasMore: false,
                logCommits: [],
              })}
              readGitCommitMessage={async () => ({
                isRepository: false,
                oid: "",
                subject: "",
                author: "",
                authoredAt: "",
                fullMessage: "",
              })}
              submitGitChip={async () => false}
            />
          </ThreadSidebarChromeProvider>
        </WorkspaceToolsChromeProvider>
      </TooltipProvider>,
    );

    const shell = document.getElementById("workspace-tools-panel-shell");
    const floatingComposer = document.querySelector<HTMLElement>(
      '[data-spirit-surface="workspace-tools-floating-composer"]',
    );

    // Open docked on desktop
    fireEvent.click(screen.getByRole("button", { name: "chrome-toggle-tools" }));
    expect(screen.getByTestId("tools-open").textContent).toBe("true");
    expect(screen.getByTestId("tools-fullscreen").textContent).toBe("false");
    expect(floatingComposer?.getAttribute("data-visible")).toBe("false");

    // Narrowing below 768px transitions seamlessly into full-screen with floating composer
    act(() => {
      setViewportWidth(640);
    });
    expect(screen.getByTestId("tools-open").textContent).toBe("true");
    expect(screen.getByTestId("tools-fullscreen").textContent).toBe("true");
    expect(shell?.style.width).toBe("100%");
    expect(floatingComposer?.getAttribute("data-visible")).toBe("true");

    // Widening back above 768px returns to docked side-by-side mode
    act(() => {
      setViewportWidth(1200);
    });
    expect(screen.getByTestId("tools-open").textContent).toBe("true");
    expect(screen.getByTestId("tools-fullscreen").textContent).toBe("false");
    expect(floatingComposer?.getAttribute("data-visible")).toBe("false");
  });

  it("handles persisted full-screen state on compact viewports and clears it on close", () => {
    setViewportWidth(390);
    writeWorkspaceToolsFullScreen(true);

    render(
      <TooltipProvider>
        <WorkspaceToolsChromeProvider>
          <ThreadSidebarChromeProvider>
            <ToolsProbe />
            <WorkspaceToolsDock
              workspaceRoot="/workspace"
              listExplorerChildren={async () => ({ entries: [] })}
              readWorkspaceTextFile={async () => ({ text: "" })}
              writeWorkspaceTextFile={async () => {}}
              readHostTextFile={async () => ({ text: "" })}
              writeHostTextFile={async () => {}}
              plan={{ path: "", exists: false }}
              tabs={[{ id: "files-1", kind: "built-in", builtInKind: "files" }]}
              activeTabId="files-1"
              onTabsChange={() => {}}
              onActiveTabIdChange={() => {}}
              widthRatio={0.35}
              onWidthRatioChange={() => {}}
              readGitWorkingTree={async () => ({
                isRepository: false,
                changes: [],
              })}
              readGitHistory={async () => ({
                isRepository: false,
                commits: [],
                rows: [],
                hasMore: false,
                logCommits: [],
              })}
              readGitCommitMessage={async () => ({
                isRepository: false,
                oid: "",
                subject: "",
                author: "",
                authoredAt: "",
                fullMessage: "",
              })}
              submitGitChip={async () => false}
            />
          </ThreadSidebarChromeProvider>
        </WorkspaceToolsChromeProvider>
      </TooltipProvider>,
    );

    const shell = document.getElementById("workspace-tools-panel-shell");
    const split = shell?.querySelector<HTMLElement>("[data-workspace-tools-split]");
    const floatingComposer = document.querySelector<HTMLElement>(
      '[data-spirit-surface="workspace-tools-floating-composer"]',
    );
    expect(screen.getByTestId("tools-fullscreen").textContent).toBe("true");
    expect(floatingComposer?.getAttribute("data-visible")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "chrome-toggle-tools" }));
    expect(screen.getByTestId("tools-open").textContent).toBe("false");
    expect(screen.getByTestId("tools-fullscreen").textContent).toBe("false");
    expect(readWorkspaceToolsFullScreen()).toBe(false);
    expect(shell?.style.width).toBe("0px");
    expect(split?.style.width).toBe("");

    fireEvent.click(screen.getByRole("button", { name: "enter-fullscreen" }));
    expect(screen.getByTestId("tools-open").textContent).toBe("true");
    expect(screen.getByTestId("tools-fullscreen").textContent).toBe("true");
    expect(readWorkspaceToolsFullScreen()).toBe(false);
    expect(shell?.style.width).toBe("100%");
    expect(split?.style.width).toBe("");
  });

  it("preserves macOS windowed traffic-lights clearance on compact WorkspaceToolsDock tab bar when open", () => {
    setViewportWidth(390);
    Object.defineProperty(window, "spiritDesktop", {
      configurable: true,
      writable: true,
      value: { platform: "darwin" },
    });

    try {
      render(
        <TooltipProvider>
          <WorkspaceToolsChromeProvider>
            <ThreadSidebarChromeProvider>
              <ToolsProbe />
              <WorkspaceToolsDock
                workspaceRoot="/workspace"
                listExplorerChildren={async () => ({ entries: [] })}
                readWorkspaceTextFile={async () => ({ text: "" })}
                writeWorkspaceTextFile={async () => {}}
                readHostTextFile={async () => ({ text: "" })}
                writeHostTextFile={async () => {}}
                plan={{ path: "", exists: false }}
                tabs={[]}
                activeTabId=""
                onTabsChange={() => {}}
                onActiveTabIdChange={() => {}}
                widthRatio={0.35}
                onWidthRatioChange={() => {}}
                readGitWorkingTree={async () => ({
                  isRepository: false,
                  changes: [],
                })}
                readGitHistory={async () => ({
                  isRepository: false,
                  commits: [],
                  rows: [],
                  hasMore: false,
                  logCommits: [],
                })}
                readGitCommitMessage={async () => ({
                  isRepository: false,
                  oid: "",
                  subject: "",
                  author: "",
                  authoredAt: "",
                  fullMessage: "",
                })}
                submitGitChip={async () => false}
              />
            </ThreadSidebarChromeProvider>
          </WorkspaceToolsChromeProvider>
        </TooltipProvider>,
      );

      fireEvent.click(screen.getByRole("button", { name: "chrome-toggle-tools" }));
      const tabsBar = document.querySelector<HTMLElement>(
        '[data-spirit-surface="workspace-tool-tabs"]',
      );
      expect(tabsBar?.style.marginInlineStart).toBe(
        "calc(var(--spirit-macos-traffic-lights-inset-left) + 6rem)",
      );
    } finally {
      Object.defineProperty(window, "spiritDesktop", {
        configurable: true,
        writable: true,
        value: undefined,
      });
    }
  });

  it("masks main-frame content and backdrop behind the overlay sidebar only when translucency and overlay mode are both active", () => {
    setViewportWidth(390);

    const { rerender } = render(
      <WorkspaceToolsChromeProvider>
        <ThreadSidebarChromeProvider>
          <SidebarProbe />
          <ThreadSidebarShell useTranslucency>
            <div>Sidebar Content</div>
          </ThreadSidebarShell>
          <MainFrameContent useTranslucency>
            <div>Conversation Content</div>
          </MainFrameContent>
        </ThreadSidebarChromeProvider>
      </WorkspaceToolsChromeProvider>,
    );

    const content = document.querySelector<HTMLElement>(
      '[data-spirit-surface="main-frame-content"]',
    );
    const backdrop = document.querySelector<HTMLElement>(
      '[data-spirit-surface="thread-sidebar-backdrop"]',
    );

    // Closed in compact overlay mode with translucency: ready at 0px inset so open animates smoothly.
    expect(content?.getAttribute("data-sidebar-translucency-mask")).toBe("true");
    expect(content?.style.clipPath).toBe("inset(0px 0px 0px 0px)");
    expect(backdrop?.getAttribute("data-translucency-mask")).toBe("true");
    expect(backdrop?.style.clipPath).toBe("inset(0px 0px 0px 0px)");

    // Opening the translucent overlay sidebar masks both content and backdrop by the drawer width.
    fireEvent.click(screen.getByRole("button", { name: "toggle-sidebar" }));
    expect(content?.style.clipPath).toBe("inset(0px 0px 0px min(200px, 85vw))");
    expect(backdrop?.style.clipPath).toBe("inset(0px 0px 0px min(200px, 85vw))");

    // Turning off translucency disables the mask immediately.
    rerender(
      <WorkspaceToolsChromeProvider>
        <ThreadSidebarChromeProvider>
          <SidebarProbe />
          <ThreadSidebarShell useTranslucency={false}>
            <div>Sidebar Content</div>
          </ThreadSidebarShell>
          <MainFrameContent useTranslucency={false}>
            <div>Conversation Content</div>
          </MainFrameContent>
        </ThreadSidebarChromeProvider>
      </WorkspaceToolsChromeProvider>,
    );
    expect(content?.getAttribute("data-sidebar-translucency-mask")).toBeNull();
    expect(content?.style.clipPath).toBe("");
    expect(backdrop?.getAttribute("data-translucency-mask")).toBeNull();
    expect(backdrop?.style.clipPath).toBe("");

    // Re-enabling translucency and widening to docked (non-overlay) mode removes the mask.
    rerender(
      <WorkspaceToolsChromeProvider>
        <ThreadSidebarChromeProvider>
          <SidebarProbe />
          <ThreadSidebarShell useTranslucency>
            <div>Sidebar Content</div>
          </ThreadSidebarShell>
          <MainFrameContent useTranslucency>
            <div>Conversation Content</div>
          </MainFrameContent>
        </ThreadSidebarChromeProvider>
      </WorkspaceToolsChromeProvider>,
    );
    expect(content?.style.clipPath).toBe("inset(0px 0px 0px min(200px, 85vw))");

    act(() => {
      setViewportWidth(1200);
    });
    expect(content?.getAttribute("data-sidebar-translucency-mask")).toBeNull();
    expect(content?.style.clipPath).toBe("");

    // Narrowing while open plays docked auto-collapse without activating the overlay mask yet.
    act(() => {
      setViewportWidth(390);
    });
    expect(content?.getAttribute("data-sidebar-translucency-mask")).toBeNull();
    expect(content?.style.clipPath).toBe("");
  });
});
