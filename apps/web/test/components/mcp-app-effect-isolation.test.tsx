/** @vitest-environment jsdom */

import "./setup";

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { McpAppIframeInstance } from "@/components/mcp-app/mcp-app-iframe-instance";
import { McpAppToolCard } from "@/components/mcp-app/mcp-app-tool-card";
import {
  McpAppPaneContext,
  useMcpAppWorkspaceTabBridge,
  type McpAppPaneContextValue,
  type McpAppRegistryEntry,
  type McpAppWorkspaceTabBridgeValue,
} from "@/contexts/mcp-app-contexts";
import { McpAppWorkspaceTabBridgeProvider } from "@/contexts/mcp-app-workspace-tab-bridge";
import { AppearanceProvider } from "@/hooks/useAppearance";
import type { ToolBlockSnapshot } from "@spiritagent/api/types";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import { UiTestProviders } from "./ui-test-providers";

function makeTool(id: string): ToolBlockSnapshot {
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
    },
  };
}

const runtime = {
  hostKind: "web",
  mcpAppReadResource: vi.fn(() => new Promise(() => {})),
  mcpAppCallTool: vi.fn(),
  mcpAppUpdateModelContext: vi.fn(async () => ({ ok: true as const })),
  openExtensionLink: vi.fn(async () => true),
} as unknown as Parameters<typeof McpAppIframeInstance>[0]["runtime"];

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
  vi.restoreAllMocks();
});

test("entering PiP after resizing the window in inline mode computes edge cursors from the fresh viewport", () => {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1400 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 900 });

  const tool = makeTool("tc-viewport");
  const pipRect = { x: 8, y: 40, width: 584, height: 280 };

  const renderTree = (displayMode: "inline" | "pip") => (
    <AppearanceProvider>
      <TooltipProvider>
        <UiTestProviders>
          <McpAppIframeInstance
            entryKey="sess-1::tc-viewport"
            appKey="tc-viewport"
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
            pipRect={pipRect}
            onPipRectCommit={vi.fn()}
            onPipFocus={vi.fn()}
          />
        </UiTestProviders>
      </TooltipProvider>
    </AppearanceProvider>
  );

  const { container, rerender } = render(renderTree("inline"));

  // Shrink the window while in inline mode so pipRect.width (584) now hits maxWidth (600 - 16 = 584).
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 600 });
  act(() => {
    window.dispatchEvent(new Event("resize"));
  });

  // Switch into PiP: east handle must immediately recognize the blocked max width cursor (`w-resize`),
  // rather than using the stale 1400px viewport (`col-resize`).
  rerender(renderTree("pip"));
  const eastHandle = container.querySelector<HTMLDivElement>(
    '[data-spirit-mcp-app-resize-handle="e"]',
  )!;
  expect(eastHandle.style.cursor).toBe("w-resize");
});

test("McpAppToolCard does not re-run registerApp when pane context identity changes due to unrelated entry updates", () => {
  const tool = makeTool("tc-stable-register");
  const registerApp = vi.fn();
  const setSlotElement = vi.fn();
  const setDisplayMode = vi.fn();
  const setInlineExpanded = vi.fn();

  const makeEntry = (inlineHeightPx: number): McpAppRegistryEntry => ({
    entryKey: "sess-1::tc-stable-register",
    appKey: "tc-stable-register",
    sessionKey: "sess-1",
    tool,
    mcpApp: tool.mcpApp!,
    displayMode: "inline",
    inlineExpanded: true,
    inlineHeightPx,
    lastTouchedAt: 1,
    portalContainer: document.createElement("div"),
    pipZOrder: 1,
  });

  const makePane = (inlineHeightPx: number): McpAppPaneContextValue => ({
    registerApp,
    setSlotElement,
    setDisplayMode,
    setInlineExpanded,
    getEntry: () => makeEntry(inlineHeightPx),
  });

  const { rerender } = render(
    <TooltipProvider>
      <UiTestProviders>
        <McpAppPaneContext.Provider value={makePane(320)}>
          <McpAppToolCard tool={tool} />
        </McpAppPaneContext.Provider>
      </UiTestProviders>
    </TooltipProvider>,
  );

  expect(registerApp).toHaveBeenCalledTimes(1);

  // Re-render with a fresh pane context object (simulating getEntry changing after an unrelated entry update),
  // while the action callbacks stay referentially stable.
  rerender(
    <TooltipProvider>
      <UiTestProviders>
        <McpAppPaneContext.Provider value={makePane(440)}>
          <McpAppToolCard tool={tool} />
        </McpAppPaneContext.Provider>
      </UiTestProviders>
    </TooltipProvider>,
  );

  expect(registerApp).toHaveBeenCalledTimes(1);
});

test("registerTabCloseHandler returns an unregister cleanup that only removes the matching handler", () => {
  let bridge: McpAppWorkspaceTabBridgeValue | null = null;
  function BridgeReader() {
    bridge = useMcpAppWorkspaceTabBridge();
    return null;
  }

  render(
    <McpAppWorkspaceTabBridgeProvider openMcpAppTab={vi.fn()} closeMcpAppTab={vi.fn()}>
      <BridgeReader />
    </McpAppWorkspaceTabBridgeProvider>,
  );

  const firstHandler = vi.fn();
  const secondHandler = vi.fn();

  // Registering and then unregistering removes the handler so user close is a no-op.
  const unregisterFirst = bridge!.registerTabCloseHandler("sess-1::app-1", firstHandler);
  unregisterFirst();
  bridge!.notifyTabClosedByUser("sess-1::app-1");
  expect(firstHandler).not.toHaveBeenCalled();

  // If a newer handler supersedes an older one, calling the older unregister must preserve the newer handler.
  const unregisterStale = bridge!.registerTabCloseHandler("sess-1::app-2", firstHandler);
  const unregisterCurrent = bridge!.registerTabCloseHandler("sess-1::app-2", secondHandler);
  unregisterStale();
  bridge!.notifyTabClosedByUser("sess-1::app-2");
  expect(firstHandler).not.toHaveBeenCalled();
  expect(secondHandler).toHaveBeenCalledTimes(1);

  // Calling unregisterCurrent afterwards is a safe no-op.
  unregisterCurrent();
});
