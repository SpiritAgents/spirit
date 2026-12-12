/** @vitest-environment jsdom */

import "./setup";

import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { McpAppIframeInstance } from "@/components/mcp-app/mcp-app-iframe-instance";
import {
  McpAppGlobalHostProvider,
  McpAppPaneProvider,
} from "@/components/mcp-app/mcp-app-pane-host";
import { McpAppToolCard } from "@/components/mcp-app/mcp-app-tool-card";
import { useMcpAppWorkspaceTabBridge } from "@/contexts/mcp-app-contexts";
import { McpAppWorkspaceTabBridgeProvider } from "@/contexts/mcp-app-workspace-tab-bridge";
import { AppearanceProvider } from "@/hooks/useAppearance";
import { setMcpAppWindowEntryMode } from "@/lib/mcp-apps/window-state";
import type { ToolBlockSnapshot } from "@spiritagent/api/types";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import { UiTestProviders } from "./ui-test-providers";

function makeTool(
  id: string,
  overrides?: Partial<NonNullable<ToolBlockSnapshot["mcpApp"]>>,
): ToolBlockSnapshot {
  return {
    toolCallId: id,
    toolName: "mcp__demo__widget",
    phase: "succeeded",
    headline: "Demo Widget",
    detailLines: [],
    mcpApp: {
      server: "demo",
      displayName: "Demo",
      toolName: "widget",
      resourceUri: `ui://demo/${id}`,
      ...overrides,
    },
  };
}

function createRuntime(overrides?: Record<string, unknown>) {
  return {
    hostKind: "web",
    mcpAppReadResource: vi.fn(() => new Promise(() => {})),
    mcpAppCallTool: vi.fn(),
    mcpAppUpdateModelContext: vi.fn(async () => ({ ok: true as const })),
    openExtensionLink: vi.fn(async () => true),
    ...overrides,
  } as unknown as Parameters<typeof McpAppPaneProvider>[0]["runtime"];
}

function dispatchJsonRpcFromIframe(
  iframe: HTMLIFrameElement,
  message: { id: number; method: string; params: Record<string, unknown> },
) {
  window.dispatchEvent(
    new MessageEvent("message", {
      source: iframe.contentWindow,
      data: {
        jsonrpc: "2.0",
        ...message,
      },
    }),
  );
}

async function flushMicrotasks(rounds = 6) {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

afterEach(() => {
  cleanup();
});

describe("McpAppGlobalHostProvider and McpAppIframeInstance state lifecycle", () => {
  test("queues concurrent external link confirmations in FIFO order without hanging", async () => {
    const openedUrls: string[] = [];
    const onOpenExternalUrl = vi.fn(async (url: string) => {
      openedUrls.push(url);
    });
    const runtime = createRuntime();
    const tool = makeTool("tc-links");

    const { container } = render(
      <AppearanceProvider>
        <TooltipProvider>
          <UiTestProviders>
            <McpAppGlobalHostProvider
              activeSessionKey="sess-1"
              sandboxUrl="http://127.0.0.1:65432/sandbox.html"
              runtime={runtime}
              onOpenExternalUrl={onOpenExternalUrl}
            >
              <McpAppPaneProvider
                sessionKey="sess-1"
                sandboxUrl="http://127.0.0.1:65432/sandbox.html"
                runtime={runtime}
                getCurrentComposerText={() => ""}
                onReplaceComposerText={() => {}}
                onAppendComposerText={() => {}}
                onFocusComposer={() => {}}
                onOpenExternalUrl={onOpenExternalUrl}
              >
                <McpAppToolCard tool={tool} />
              </McpAppPaneProvider>
            </McpAppGlobalHostProvider>
          </UiTestProviders>
        </TooltipProvider>
      </AppearanceProvider>,
    );

    await flushMicrotasks();

    const iframe = container.querySelector<HTMLIFrameElement>(
      '[data-spirit-mcp-app-instance="tc-links"] iframe',
    )!;
    const responses: Array<{ id: number; result?: { isError?: boolean } }> = [];
    const postMessageSpy = vi.fn((payload: unknown) => {
      if (payload && typeof payload === "object" && "id" in payload) {
        responses.push(payload as { id: number; result?: { isError?: boolean } });
      }
    });
    Object.defineProperty(iframe.contentWindow!, "postMessage", {
      configurable: true,
      value: postMessageSpy,
    });

    await act(async () => {
      dispatchJsonRpcFromIframe(iframe, {
        id: 1,
        method: "ui/open-link",
        params: { url: "https://first.example.test/page" },
      });
      dispatchJsonRpcFromIframe(iframe, {
        id: 2,
        method: "ui/open-link",
        params: { url: "https://second.example.test/page" },
      });
    });
    await flushMicrotasks();

    let dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).toContain("https://first.example.test/page");

    // Confirm first link -> opens first URL and advances dialog to second URL.
    await act(async () => {
      fireEvent.click(within(dialog!).getByRole("button", { name: /open link/i }));
    });
    await flushMicrotasks();

    expect(openedUrls).toEqual(["https://first.example.test/page"]);
    dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).toContain("https://second.example.test/page");

    // Cancel second link -> settles second request as isError without opening URL.
    await act(async () => {
      fireEvent.click(within(dialog!).getByRole("button", { name: /cancel/i }));
    });
    await flushMicrotasks();

    expect(openedUrls).toEqual(["https://first.example.test/page"]);
    expect(responses.find((r) => r.id === 1)?.result).toEqual({});
    expect(responses.find((r) => r.id === 2)?.result).toEqual({ isError: true });
  });

  test("flushes deferred composer prefill into the active split pane when registerPaneBridge runs with surface visible", async () => {
    const runtime = createRuntime();
    const tool = makeTool("tc-prefill");
    // Seed as PiP so the live iframe stays mounted after the originating pane unmounts.
    setMcpAppWindowEntryMode({
      entryKey: "sess-origin::tc-prefill",
      appKey: "tc-prefill",
      sessionKey: "sess-origin",
      displayMode: "pip",
    });

    const inactiveReplace = vi.fn();
    const activeReplace = vi.fn();
    const activeFocus = vi.fn();

    let setPhase!: (phase: "origin" | "empty" | "split") => void;

    function Harness() {
      const [phase, setPhaseState] = useState<"origin" | "empty" | "split">("origin");
      setPhase = setPhaseState;
      return (
        <AppearanceProvider>
          <TooltipProvider>
            <UiTestProviders>
              <McpAppGlobalHostProvider
                activeSessionKey="sess-active"
                sandboxUrl="http://127.0.0.1:65432/sandbox.html"
                runtime={runtime}
                conversationSurfaceVisible
              >
                {phase === "origin" ? (
                  <McpAppPaneProvider
                    sessionKey="sess-origin"
                    sandboxUrl="http://127.0.0.1:65432/sandbox.html"
                    runtime={runtime}
                    getCurrentComposerText={() => ""}
                    onReplaceComposerText={inactiveReplace}
                    onAppendComposerText={() => {}}
                    onFocusComposer={() => {}}
                    onOpenExternalUrl={async () => {}}
                  >
                    <McpAppToolCard tool={tool} />
                  </McpAppPaneProvider>
                ) : null}
                {phase === "split" ? (
                  <>
                    <McpAppPaneProvider
                      sessionKey="sess-other"
                      sandboxUrl="http://127.0.0.1:65432/sandbox.html"
                      runtime={runtime}
                      getCurrentComposerText={() => ""}
                      onReplaceComposerText={inactiveReplace}
                      onAppendComposerText={() => {}}
                      onFocusComposer={() => {}}
                      onOpenExternalUrl={async () => {}}
                    >
                      <div />
                    </McpAppPaneProvider>
                    <McpAppPaneProvider
                      sessionKey="sess-active"
                      sandboxUrl="http://127.0.0.1:65432/sandbox.html"
                      runtime={runtime}
                      getCurrentComposerText={() => ""}
                      onReplaceComposerText={activeReplace}
                      onAppendComposerText={() => {}}
                      onFocusComposer={activeFocus}
                      onOpenExternalUrl={async () => {}}
                    >
                      <div />
                    </McpAppPaneProvider>
                  </>
                ) : null}
              </McpAppGlobalHostProvider>
            </UiTestProviders>
          </TooltipProvider>
        </AppearanceProvider>
      );
    }

    const { container } = render(<Harness />);
    await flushMicrotasks();

    // Unmount all panes while conversationSurfaceVisible remains true, then send ui/message so
    // pendingComposerPrefillRef is queued while conversationSurfaceVisibleRef.current === true.
    act(() => {
      setPhase("empty");
    });
    await flushMicrotasks();

    const iframe = container.querySelector<HTMLIFrameElement>(
      '[data-spirit-mcp-app-instance="tc-prefill"] iframe',
    )!;
    await act(async () => {
      dispatchJsonRpcFromIframe(iframe, {
        id: 10,
        method: "ui/message",
        params: {
          role: "user",
          content: [{ type: "text", text: "Send to active pane" }],
        },
      });
    });
    await flushMicrotasks();
    expect(inactiveReplace).not.toHaveBeenCalled();
    expect(activeReplace).not.toHaveBeenCalled();

    // Mount sess-other BEFORE sess-active in the same commit -> registerPaneBridge microtask must pick sess-active.
    act(() => {
      setPhase("split");
    });
    await flushMicrotasks();

    expect(inactiveReplace).not.toHaveBeenCalled();
    expect(activeReplace).toHaveBeenCalledWith("Send to active pane");
    expect(activeFocus).toHaveBeenCalledTimes(1);
  });

  test("does not leak portal containers on immediate eviction and defers fullscreen tab close handler until commit", async () => {
    const runtime = createRuntime();
    // Seed 6 PiP apps so the active limit is full of non-evictable entries.
    const pipTools = Array.from({ length: 6 }, (_, i) => makeTool(`tc-pip-${i}`));
    for (const tool of pipTools) {
      const appKey = tool.toolCallId ?? "";
      setMcpAppWindowEntryMode({
        entryKey: `sess-1::${appKey}`,
        appKey,
        sessionKey: "sess-1",
        displayMode: "pip",
      });
    }
    const seventhInlineTool = makeTool("tc-inline-evicted");

    const removedPortalAppKeys: string[] = [];
    const originalRemove = Element.prototype.remove;
    const removeSpy = vi.spyOn(Element.prototype, "remove").mockImplementation(function (
      this: Element,
    ) {
      const appKey = this.getAttribute("data-spirit-mcp-app-portal");
      if (appKey) {
        removedPortalAppKeys.push(appKey);
      }
      return originalRemove.call(this);
    });

    try {
      const closeTab = vi.fn();
      const { container, unmount } = render(
        <AppearanceProvider>
          <TooltipProvider>
            <UiTestProviders>
              <McpAppWorkspaceTabBridgeProvider openMcpAppTab={vi.fn()} closeMcpAppTab={closeTab}>
                <McpAppGlobalHostProvider
                  activeSessionKey="sess-1"
                  sandboxUrl="http://127.0.0.1:65432/sandbox.html"
                  runtime={runtime}
                >
                  <McpAppPaneProvider
                    sessionKey="sess-1"
                    sandboxUrl="http://127.0.0.1:65432/sandbox.html"
                    runtime={runtime}
                    getCurrentComposerText={() => ""}
                    onReplaceComposerText={() => {}}
                    onAppendComposerText={() => {}}
                    onFocusComposer={() => {}}
                    onOpenExternalUrl={async () => {}}
                  >
                    {pipTools.map((tool) => (
                      <McpAppToolCard key={tool.toolCallId} tool={tool} />
                    ))}
                    <McpAppToolCard tool={seventhInlineTool} />
                  </McpAppPaneProvider>
                </McpAppGlobalHostProvider>
              </McpAppWorkspaceTabBridgeProvider>
            </UiTestProviders>
          </TooltipProvider>
        </AppearanceProvider>,
      );

      await flushMicrotasks();
      expect(container.querySelectorAll('[data-spirit-mcp-app-mode="pip"]').length).toBe(6);

      unmount();
      // Only the 6 committed portal containers should have been tracked and removed on unmount;
      // the immediately evicted 7th app must never have entered portalContainersRef.
      expect(removedPortalAppKeys).not.toContain("tc-inline-evicted");
      expect(new Set(removedPortalAppKeys).size).toBe(6);
    } finally {
      removeSpy.mockRestore();
    }

    // Verify restored fullscreen entry registers its close handler after commit and transitions back to inline on close.
    localStorage.clear();
    const fullscreenTool = makeTool("tc-restored-fs");
    setMcpAppWindowEntryMode({
      entryKey: "sess-fs::tc-restored-fs",
      appKey: "tc-restored-fs",
      sessionKey: "sess-fs",
      displayMode: "fullscreen",
    });

    let triggerTabClose!: () => void;
    function FullscreenTabBridgeProbe() {
      const bridge = useMcpAppWorkspaceTabBridge();
      triggerTabClose = () => {
        bridge?.notifyTabClosedByUser("sess-fs::tc-restored-fs");
      };
      return null;
    }

    const renderedFs = render(
      <AppearanceProvider>
        <TooltipProvider>
          <UiTestProviders>
            <McpAppWorkspaceTabBridgeProvider openMcpAppTab={vi.fn()} closeMcpAppTab={vi.fn()}>
              <FullscreenTabBridgeProbe />
              <McpAppGlobalHostProvider
                activeSessionKey="sess-fs"
                sandboxUrl="http://127.0.0.1:65432/sandbox.html"
                runtime={runtime}
              >
                <McpAppPaneProvider
                  sessionKey="sess-fs"
                  sandboxUrl="http://127.0.0.1:65432/sandbox.html"
                  runtime={runtime}
                  getCurrentComposerText={() => ""}
                  onReplaceComposerText={() => {}}
                  onAppendComposerText={() => {}}
                  onFocusComposer={() => {}}
                  onOpenExternalUrl={async () => {}}
                >
                  <McpAppToolCard tool={fullscreenTool} />
                </McpAppPaneProvider>
              </McpAppGlobalHostProvider>
            </McpAppWorkspaceTabBridgeProvider>
          </UiTestProviders>
        </TooltipProvider>
      </AppearanceProvider>,
    );

    await flushMicrotasks();
    const fsWrapper = renderedFs.container.querySelector<HTMLDivElement>(
      '[data-spirit-mcp-app-instance="tc-restored-fs"]',
    )!;
    expect(fsWrapper.getAttribute("data-spirit-mcp-app-mode")).toBe("fullscreen");

    act(() => {
      triggerTabClose();
    });
    await flushMicrotasks();
    expect(fsWrapper.getAttribute("data-spirit-mcp-app-mode")).toBe("inline");
  });

  test("does not reload iframe when appTitle changes", async () => {
    const runtime = createRuntime();
    const readResourceSpy = runtime.mcpAppReadResource as unknown as ReturnType<typeof vi.fn>;

    function Harness({ toolTitle }: { toolTitle: string }) {
      const tool = makeTool("tc-title", { toolTitle });
      return (
        <AppearanceProvider>
          <TooltipProvider>
            <UiTestProviders>
              <McpAppIframeInstance
                entryKey="sess-1::tc-title"
                appKey="tc-title"
                tool={tool}
                mcpApp={tool.mcpApp!}
                sandboxUrl="http://127.0.0.1:65432/sandbox.html"
                displayMode="inline"
                runtime={runtime}
                isHiddenBySessionSwitch={false}
                onDisplayModeChange={vi.fn()}
                onInlineHeightChange={vi.fn()}
                onRequestComposerPrefill={vi.fn()}
                onRequestOpenLink={vi.fn(async () => {})}
                onRequestToolCallApproval={vi.fn(async () => {})}
                registerWrapperElement={vi.fn()}
                registerEnsureBridgeWindow={vi.fn()}
                onPipRectCommit={vi.fn()}
                onPipFocus={vi.fn()}
              />
            </UiTestProviders>
          </TooltipProvider>
        </AppearanceProvider>
      );
    }

    const { rerender } = render(<Harness toolTitle="First Title" />);
    await flushMicrotasks();
    expect(readResourceSpy).toHaveBeenCalledTimes(1);

    rerender(<Harness toolTitle="Updated Title" />);
    await flushMicrotasks();
    expect(readResourceSpy).toHaveBeenCalledTimes(1);
  });

  test("resets pointer interaction when leaving PiP mid-drag and clears resize cursor on unmount", async () => {
    const runtime = createRuntime();
    const tool = makeTool("tc-pip-drag");
    const initialRect = { x: 40, y: 40, width: 380, height: 280 };

    function renderInstance(displayMode: "pip" | "inline") {
      return (
        <AppearanceProvider>
          <TooltipProvider>
            <UiTestProviders>
              <McpAppIframeInstance
                entryKey="sess-1::tc-pip-drag"
                appKey="tc-pip-drag"
                tool={tool}
                mcpApp={tool.mcpApp!}
                sandboxUrl="http://127.0.0.1:65432/sandbox.html"
                displayMode={displayMode}
                runtime={runtime}
                isHiddenBySessionSwitch={false}
                onDisplayModeChange={vi.fn()}
                onInlineHeightChange={vi.fn()}
                onRequestComposerPrefill={vi.fn()}
                onRequestOpenLink={vi.fn(async () => {})}
                onRequestToolCallApproval={vi.fn(async () => {})}
                registerWrapperElement={vi.fn()}
                registerEnsureBridgeWindow={vi.fn()}
                pipRect={initialRect}
                onPipRectCommit={vi.fn()}
                onPipFocus={vi.fn()}
              />
            </UiTestProviders>
          </TooltipProvider>
        </AppearanceProvider>
      );
    }

    const { container, rerender, unmount } = render(renderInstance("pip"));
    const header = container.querySelector<HTMLDivElement>('[data-spirit-mcp-app-header="pip"]')!;
    const iframe = container.querySelector<HTMLIFrameElement>("iframe")!;

    // Start dragging header -> iframe gains pointer-events-none.
    fireEvent.pointerDown(header, { button: 0, pointerId: 1, clientX: 60, clientY: 60 });
    expect(iframe.className).toContain("pointer-events-none");

    // Leave PiP without pointerUp, then return to PiP -> pointer-events-none must be cleared.
    rerender(renderInstance("inline"));
    rerender(renderInstance("pip"));
    expect(container.querySelector<HTMLIFrameElement>("iframe")!.className).not.toContain(
      "pointer-events-none",
    );

    // Start resizing and unmount mid-resize -> resize cursor style element must be cleaned up.
    const handle = container.querySelector<HTMLDivElement>(
      '[data-spirit-mcp-app-resize-handle="se"]',
    )!;
    const hasResizeCursorStyle = () =>
      Array.from(document.head.querySelectorAll("style")).some((el) =>
        el.textContent?.includes("cursor:"),
      );
    fireEvent.pointerDown(handle, { button: 0, pointerId: 2, clientX: 420, clientY: 320 });
    expect(hasResizeCursorStyle()).toBe(true);
    unmount();
    expect(hasResizeCursorStyle()).toBe(false);
  });

  test("does not execute approved tool call after iframe unmounts while approval is pending", async () => {
    let resolveApproval!: () => void;
    const onRequestToolCallApproval = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveApproval = resolve;
        }),
    );
    const mcpAppCallTool = vi.fn(async () => ({
      status: "needs_approval" as const,
      server: "demo",
      tool: "dangerous_op",
    }));
    const runtime = createRuntime({ mcpAppCallTool });
    const tool = makeTool("tc-approval-unmount");

    const { container, unmount } = render(
      <AppearanceProvider>
        <TooltipProvider>
          <UiTestProviders>
            <McpAppIframeInstance
              entryKey="sess-1::tc-approval-unmount"
              appKey="tc-approval-unmount"
              tool={tool}
              mcpApp={tool.mcpApp!}
              sandboxUrl="http://127.0.0.1:65432/sandbox.html"
              displayMode="inline"
              runtime={runtime}
              isHiddenBySessionSwitch={false}
              onDisplayModeChange={vi.fn()}
              onInlineHeightChange={vi.fn()}
              onRequestComposerPrefill={vi.fn()}
              onRequestOpenLink={vi.fn(async () => {})}
              onRequestToolCallApproval={onRequestToolCallApproval}
              registerWrapperElement={vi.fn()}
              registerEnsureBridgeWindow={vi.fn()}
              onPipRectCommit={vi.fn()}
              onPipFocus={vi.fn()}
            />
          </UiTestProviders>
        </TooltipProvider>
      </AppearanceProvider>,
    );

    await flushMicrotasks();
    const iframe = container.querySelector<HTMLIFrameElement>("iframe")!;

    await act(async () => {
      dispatchJsonRpcFromIframe(iframe, {
        id: 77,
        method: "tools/call",
        params: { name: "dangerous_op", arguments: { x: 1 } },
      });
    });
    await flushMicrotasks();

    expect(mcpAppCallTool).toHaveBeenCalledTimes(1);
    expect(onRequestToolCallApproval).toHaveBeenCalledTimes(1);

    // Unmount iframe while approval dialog is still pending, then resolve approval.
    unmount();
    await act(async () => {
      resolveApproval();
      await Promise.resolve();
    });
    await flushMicrotasks();

    // Must NOT invoke mcpAppCallTool a second time with approved: true.
    expect(mcpAppCallTool).toHaveBeenCalledTimes(1);
  });
});
