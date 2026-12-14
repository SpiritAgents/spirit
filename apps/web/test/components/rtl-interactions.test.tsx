/** @vitest-environment jsdom */

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

import "./setup";

import { useRef } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Direction } from "radix-ui";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import { afterEach, describe, expect, test, vi } from "vitest";

import { DevelopmentRenderError } from "@/components/development-render-error";
import { FileContentPreviewFrame } from "@/components/file-content-preview-frame";
import { FileDiffPreviewFrame } from "@/components/file-diff-preview-frame";
import { GitChangesSection } from "@/components/git-changes-section";
import { ThreadSidebarToggleButton } from "@/components/layout/thread-sidebar-toggle-button";
import { ExecuteToolExpandedBody } from "@/components/minimal-tool-call-card";
import { RendererErrorBoundary } from "@/components/renderer-error-boundary";
import { RemoteControlPairingDialogs } from "@/components/settings/panels/remote-control-pairing-dialogs";
import {
  JsonToolArgumentsHighlight,
  ShellToolCommandHighlight,
} from "@/components/shell-tool-command-highlight";
import { WorkspaceCapabilityTrustDialog } from "@/components/workspace-capability-trust-dialog";
import { ExplorerRow } from "@/components/workspace-files-panel/explorer-row";
import { useFileTreeResize } from "@/components/workspace-files-tab/use-file-tree-resize";
import { ThreadSidebarChromeProvider } from "@/contexts/thread-sidebar-chrome-context";
import { WorkspaceToolsChromeProvider } from "@/contexts/workspace-tools-chrome-context";
import { CONVERSATION_SPLIT_SHELL_DIVIDER_ATTR } from "@/lib/conversation-split-shell-edge";
import { useConversationSplitShellDivider } from "@/lib/use-conversation-split-shell-divider";

vi.mock("@/hooks/useHostApi", () => ({
  useHostApi: () => ({ api: null, kind: null, error: "", ready: true }),
}));

afterEach(() => {
  cleanup();
  document.documentElement.dir = "ltr";
  document.documentElement.className = "";
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function FileTreeResizeHarness() {
  const {
    fileTreeWidthPx,
    onFileTreeResizePointerDown,
    onFileTreeResizePointerMove,
    endFileTreeResize,
    onFileTreeResizeKeyDown,
  } = useFileTreeResize();

  return (
    <div>
      <output data-testid="file-tree-width">{fileTreeWidthPx}</output>
      <div
        role="separator"
        tabIndex={0}
        aria-label="Resize file tree"
        onPointerDown={onFileTreeResizePointerDown}
        onPointerMove={onFileTreeResizePointerMove}
        onPointerUp={endFileTreeResize}
        onKeyDown={onFileTreeResizeKeyDown}
      />
    </div>
  );
}

describe("RTL DOM interactions", () => {
  test("useFileTreeResize inverts pointer drag delta and ArrowLeft/ArrowRight in RTL", () => {
    const { rerender } = render(
      <Direction.DirectionProvider dir="ltr">
        <FileTreeResizeHarness />
      </Direction.DirectionProvider>,
    );

    const separator = screen.getByRole("separator", { name: "Resize file tree" });
    separator.setPointerCapture = vi.fn();
    separator.releasePointerCapture = vi.fn();

    const startWidth = Number(screen.getByTestId("file-tree-width").textContent);
    fireEvent.pointerDown(separator, { clientX: 200, pointerId: 1 });
    fireEvent.pointerMove(separator, { clientX: 240, pointerId: 1 });
    fireEvent.pointerUp(separator, { clientX: 240, pointerId: 1 });
    expect(Number(screen.getByTestId("file-tree-width").textContent)).toBe(startWidth + 40);

    rerender(
      <Direction.DirectionProvider dir="rtl">
        <FileTreeResizeHarness />
      </Direction.DirectionProvider>,
    );

    const rtlStartWidth = Number(screen.getByTestId("file-tree-width").textContent);
    fireEvent.pointerDown(separator, { clientX: 300, pointerId: 2 });
    fireEvent.pointerMove(separator, { clientX: 260, pointerId: 2 });
    fireEvent.pointerUp(separator, { clientX: 260, pointerId: 2 });
    expect(Number(screen.getByTestId("file-tree-width").textContent)).toBe(rtlStartWidth + 40);

    fireEvent.keyDown(separator, { key: "ArrowLeft" });
    expect(Number(screen.getByTestId("file-tree-width").textContent)).toBe(rtlStartWidth + 56);
    fireEvent.keyDown(separator, { key: "ArrowRight" });
    expect(Number(screen.getByTestId("file-tree-width").textContent)).toBe(rtlStartWidth + 40);
  });

  test("ExplorerRow uses paddingInlineStart and swaps ArrowLeft/ArrowRight in RTL", () => {
    document.documentElement.dir = "rtl";
    const onClick = vi.fn();
    const onFocusRoot = vi.fn();
    render(
      <div dir="rtl">
        <ul>
          <ExplorerRow
            target={{ kind: "dir", relativePath: "src", name: "src" }}
            depth={2}
            expanded={false}
            selected={false}
            renaming={false}
            renameValue=""
            renameError=""
            onRenameValueChange={() => {}}
            onRenameCommit={() => {}}
            onRenameCancel={() => {}}
            onClick={onClick}
            onFocusRoot={onFocusRoot}
            leading={null}
            icon={<span />}
          />
        </ul>
      </div>,
    );

    const item = screen.getByRole("treeitem");
    expect(item.style.paddingInlineStart).toBe("28px");

    fireEvent.keyDown(item, { key: "ArrowLeft" });
    expect(onClick).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(item, { key: "ArrowRight" });
    expect(onFocusRoot).toHaveBeenCalledTimes(1);
  });

  test("WorkspaceCapabilityTrustDialog isolates shell commands as LTR", () => {
    render(
      <Direction.DirectionProvider dir="rtl">
        <WorkspaceCapabilityTrustDialog
          pending={{
            workspaceRoot: "/repo",
            contentHash: "hash",
            hashChanged: false,
            hooks: [
              {
                event: "sessionStart",
                command: "node ./scripts/check.mjs",
                resolvedPath: "/repo/scripts/check.mjs",
              },
            ],
            tasks: {
              contentHash: "tasks-hash",
              hashChanged: false,
              items: [
                { label: "build", command: "pnpm run build", sourcePath: "/repo/tasks.json" },
              ],
            },
          }}
          onReply={() => {}}
        />
      </Direction.DirectionProvider>,
    );

    expect(screen.getByText("node ./scripts/check.mjs").getAttribute("dir")).toBe("ltr");
    expect(screen.getByText("pnpm run build").getAttribute("dir")).toBe("ltr");
  });

  test("ThreadSidebarToggleButton mirrors sidebar icons in RTL for both open and collapsed states", () => {
    const { container } = render(
      <Direction.DirectionProvider dir="rtl">
        <TooltipProvider>
          <WorkspaceToolsChromeProvider>
            <ThreadSidebarChromeProvider>
              <ThreadSidebarToggleButton />
            </ThreadSidebarChromeProvider>
          </WorkspaceToolsChromeProvider>
        </TooltipProvider>
      </Direction.DirectionProvider>,
    );

    const button = screen.getByRole("button");
    expect(container.querySelector("svg")?.getAttribute("class")).toContain("rtl:scale-x-[-1]");

    fireEvent.click(button);
    expect(container.querySelector("svg")?.getAttribute("class")).toContain("rtl:scale-x-[-1]");
  });

  test("RemoteControlPairingDialogs shares a single dir=ltr container for URL and copy button", () => {
    render(
      <Direction.DirectionProvider dir="rtl">
        <div dir="rtl">
          <RemoteControlPairingDialogs
            stage="qr"
            enrollment={{
              pairingId: "pair-1",
              token: "token-123",
              url: "https://example.invalid/pair/token-123",
              qrCodeSvg: "<svg />",
            }}
            pending={undefined}
            busy={false}
            onDismissIntro={() => {}}
            onContinue={() => {}}
            onCancel={() => {}}
            onApprove={() => {}}
            onReject={() => {}}
          />
        </div>
      </Direction.DirectionProvider>,
    );

    const urlEl = screen.getByText("https://example.invalid/pair/token-123");
    const sharedContainer = urlEl.parentElement;
    expect(sharedContainer?.getAttribute("dir")).toBe("ltr");
    expect(urlEl.getAttribute("dir")).toBeNull();
    expect(sharedContainer?.querySelector("button")).not.toBeNull();
  });

  test("useConversationSplitShellDivider aligns to right seam in RTL and re-syncs on live direction switches", () => {
    const rect = (left: number, width: number): DOMRect =>
      ({
        left,
        right: left + width,
        top: 0,
        bottom: 600,
        width,
        height: 600,
        x: left,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;

    let currentAnchorRect = rect(300, 4);

    function DividerHarness({ ratio }: { ratio: number }) {
      const shellRef = useRef<HTMLDivElement | null>(null);
      const boundsRef = useRef<HTMLDivElement | null>(null);
      const anchorRef = useRef<HTMLDivElement | null>(null);

      useConversationSplitShellDivider(anchorRef, {
        splitId: "split-1",
        lineOrientation: "vertical",
        boundsRef,
        layoutKey: ratio,
      });

      return (
        <div
          ref={(el) => {
            shellRef.current = el;
            if (el) {
              el.getBoundingClientRect = () => rect(0, 1000);
              el.getClientRects = () => [rect(0, 1000)] as unknown as DOMRectList;
            }
          }}
          data-conversation-split-shell
        >
          <div
            ref={(el) => {
              boundsRef.current = el;
              if (el) {
                el.getBoundingClientRect = () => rect(0, 1000);
                el.getClientRects = () => [rect(0, 1000)] as unknown as DOMRectList;
              }
            }}
          >
            <div
              ref={(el) => {
                anchorRef.current = el;
                if (el) {
                  el.getBoundingClientRect = () => currentAnchorRect;
                  el.getClientRects = () => [currentAnchorRect] as unknown as DOMRectList;
                }
              }}
            />
          </div>
        </div>
      );
    }

    const { container, rerender } = render(
      <Direction.DirectionProvider dir="ltr">
        <DividerHarness ratio={0.3} />
      </Direction.DirectionProvider>,
    );

    const divider = () =>
      container.querySelector<HTMLElement>(`[${CONVERSATION_SPLIT_SHELL_DIVIDER_ATTR}="split-1"]`);
    expect(divider()?.style.left).toBe("300px");

    // Simulate live LTR -> RTL switch with unchanged ratio and no ResizeObserver event.
    currentAnchorRect = rect(696, 4);
    rerender(
      <Direction.DirectionProvider dir="rtl">
        <DividerHarness ratio={0.3} />
      </Direction.DirectionProvider>,
    );

    expect(divider()?.style.left).toBe("699px");
  });

  test("technical code, tool output, stack trace, and file path surfaces isolate as LTR", () => {
    const { container } = render(
      <Direction.DirectionProvider dir="rtl">
        <TooltipProvider>
          <div dir="rtl">
            <ShellToolCommandHighlight command="git status --short" />
            <JsonToolArgumentsHighlight argumentsJson='{"path":".env"}' />
            <ExecuteToolExpandedBody
              open
              tool={{
                toolCallId: "exec-1",
                toolName: "execute",
                phase: "succeeded",
                headline: "Execute",
                detailLines: [],
                outputExcerpt: "exit 0",
              }}
            />
            <FileDiffPreviewFrame
              relativePath="apps/web/.env"
              languageId="plaintext"
              original="A=1\n"
              modified="A=2\n"
              defaultOpen={false}
            />
            <FileContentPreviewFrame
              relativePath="packages/core/.gitignore"
              languageId="plaintext"
              content="dist/\n"
              defaultOpen={false}
            />
            <GitChangesSection
              gitSnapshot={{
                isRepository: true,
                branch: "main",
                branches: ["main"],
                aheadCount: 0,
                behindCount: 0,
                hasChanges: true,
                needsPush: false,
                revision: 1,
              }}
              workingTree={{
                isRepository: true,
                changes: [
                  { path: "src/.env.local", indexStatus: " ", worktreeStatus: "M", code: "M" },
                ],
              }}
              loading={false}
              hasChanges
              onGitChip={async () => true}
              onOpenChangedFile={() => {}}
            />
          </div>
        </TooltipProvider>
      </Direction.DirectionProvider>,
    );

    const pres = Array.from(container.querySelectorAll("pre"));
    expect(pres.length).toBeGreaterThanOrEqual(3);
    for (const pre of pres) {
      expect(pre.getAttribute("dir")).toBe("ltr");
    }

    expect(screen.getByText(".env").getAttribute("dir")).toBe("ltr");
    expect(screen.getByText("apps/web").getAttribute("dir")).toBe("ltr");
    expect(screen.getByText(".gitignore").getAttribute("dir")).toBe("ltr");
    expect(screen.getByText("packages/core").getAttribute("dir")).toBe("ltr");
    expect(screen.getByText(".env.local").getAttribute("dir")).toBe("ltr");
    expect(screen.getByText("src/").getAttribute("dir")).toBe("ltr");
  });

  test("DevelopmentRenderError and production RendererErrorBoundary isolate source paths and stack traces as LTR", () => {
    const devError = new TypeError("Boom");
    devError.stack =
      "TypeError: Boom\n    at Pane (http://localhost:1420/src/components/pane.tsx:25:2)";
    const { container } = render(
      <div dir="rtl">
        <DevelopmentRenderError error={devError} />
      </div>,
    );

    expect(screen.getByText("src/components/pane.tsx:25:2").getAttribute("dir")).toBe("ltr");
    fireEvent.click(screen.getByRole("button", { name: "Stack Trace" }));
    const stackPre = container.querySelector("pre");
    expect(stackPre?.getAttribute("dir")).toBe("ltr");
    expect(stackPre?.querySelector("span")?.className).toContain("pl-7");

    cleanup();
    vi.stubEnv("PROD", true);
    vi.spyOn(console, "error").mockImplementation(() => {});
    function Broken(): never {
      throw new Error("fatal boom");
    }
    render(
      <div dir="rtl">
        <RendererErrorBoundary>
          <Broken />
        </RendererErrorBoundary>
      </div>,
    );
    expect(screen.getByRole("alert").getAttribute("dir")).toBe("ltr");
  });

  test("macOS RTL traffic-light CSS selectors match anchor split pane and non-conversation surfaces with hidden open tools", () => {
    document.documentElement.dir = "rtl";
    document.documentElement.className =
      "spirit-desktop-darwin spirit-desktop-darwin-conversation-split";

    const nonConversationSelector =
      'html[dir="rtl"].spirit-desktop-darwin:not(.spirit-desktop-darwin-fullscreen) [data-spirit-surface="main-frame-content"] > :not([data-spirit-surface="conversation-surface"]) [data-spirit-surface="layout-chrome"]';
    const conversationAnchorSelector =
      'html[dir="rtl"].spirit-desktop-darwin:not(.spirit-desktop-darwin-fullscreen) [data-spirit-surface="conversation-surface"]:not(:has(#workspace-tools-panel-shell[data-workspace-tools-open="true"])) [data-spirit-anchor-pane="true"] [data-spirit-surface="layout-chrome"]';

    const { rerender } = render(
      <div data-spirit-surface="main-frame-content">
        <div data-spirit-surface="settings-shell">
          <div data-spirit-surface="layout-chrome" data-testid="settings-chrome" />
        </div>
        <div data-spirit-surface="conversation-surface" className="hidden">
          <div data-spirit-anchor-pane="true">
            <div data-spirit-surface="layout-chrome" data-testid="anchor-chrome" />
          </div>
          <div>
            <div data-spirit-surface="layout-chrome" data-testid="other-chrome" />
          </div>
          <div id="workspace-tools-panel-shell" data-workspace-tools-open="true" />
        </div>
      </div>,
    );

    // Settings still gets physical-left clearance despite split class + hidden open Workspace Tools.
    expect(Array.from(document.querySelectorAll(nonConversationSelector))).toEqual([
      screen.getByTestId("settings-chrome"),
    ]);
    // Open Workspace Tools suppresses conversation anchor clearance.
    expect(Array.from(document.querySelectorAll(conversationAnchorSelector))).toEqual([]);

    // Closing Workspace Tools grants clearance only to the anchor split pane, not non-anchor panes.
    rerender(
      <div data-spirit-surface="main-frame-content">
        <div data-spirit-surface="conversation-surface">
          <div data-spirit-anchor-pane="true">
            <div data-spirit-surface="layout-chrome" data-testid="anchor-chrome" />
          </div>
          <div>
            <div data-spirit-surface="layout-chrome" data-testid="other-chrome" />
          </div>
          <div id="workspace-tools-panel-shell" data-workspace-tools-open="false" />
        </div>
      </div>,
    );
    expect(Array.from(document.querySelectorAll(conversationAnchorSelector))).toEqual([
      screen.getByTestId("anchor-chrome"),
    ]);
  });
});
