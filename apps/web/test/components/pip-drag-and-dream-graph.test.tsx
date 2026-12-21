/** @vitest-environment jsdom */

import "./setup";

import { cleanup, fireEvent, render } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { TooltipProvider } from "@spiritagent/ui/tooltip";
import { DreamGraphCard } from "@/components/dream-graph-card";
import { McpAppIframeInstance } from "@/components/mcp-app/mcp-app-iframe-instance";
import { AppearanceProvider } from "@/hooks/useAppearance";
import type { ToolBlockSnapshot } from "@spiritagent/api/types";
import { UiTestProviders } from "./ui-test-providers";

afterEach(() => {
  cleanup();
});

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

function createRuntime() {
  return {
    hostKind: "web",
    mcpAppReadResource: vi.fn(() => new Promise(() => {})),
    mcpAppCallTool: vi.fn(),
    mcpAppUpdateModelContext: vi.fn(async () => ({ ok: true as const })),
    openExtensionLink: vi.fn(async () => true),
  } as unknown as Parameters<typeof McpAppIframeInstance>[0]["runtime"];
}

describe("McpAppIframeInstance PiP drag/resize and DreamGraphCard memoization", () => {
  test("drives PiP drag via GPU transform without React re-renders and commits on pointerup / lostpointercapture", () => {
    const runtime = createRuntime();
    const tool = makeTool("tc-pip-ref");
    const onPipRectCommit = vi.fn();
    let renderCount = 0;

    const { container } = render(
      <AppearanceProvider>
        <TooltipProvider>
          <UiTestProviders>
            <Profiler
              id="pip"
              onRender={() => {
                renderCount += 1;
              }}
            >
              <McpAppIframeInstance
                entryKey="sess-1::tc-pip-ref"
                appKey="tc-pip-ref"
                tool={tool}
                mcpApp={tool.mcpApp!}
                sandboxUrl="http://127.0.0.1:65432/sandbox.html"
                displayMode="pip"
                runtime={runtime}
                isHiddenBySessionSwitch={false}
                onDisplayModeChange={vi.fn()}
                onInlineHeightChange={vi.fn()}
                onRequestComposerPrefill={vi.fn()}
                onRequestOpenLink={vi.fn(async () => {})}
                onRequestToolCallApproval={vi.fn(async () => {})}
                registerWrapperElement={vi.fn()}
                registerEnsureBridgeWindow={vi.fn()}
                pipRect={{ x: 100, y: 100, width: 380, height: 320 }}
                onPipRectCommit={onPipRectCommit}
                onPipFocus={vi.fn()}
              />
            </Profiler>
          </UiTestProviders>
        </TooltipProvider>
      </AppearanceProvider>,
    );

    const wrapper = container.querySelector<HTMLDivElement>(
      '[data-spirit-mcp-app-instance="tc-pip-ref"]',
    )!;
    const header = container.querySelector<HTMLDivElement>('[data-spirit-mcp-app-header="pip"]')!;

    renderCount = 0;
    fireEvent.pointerDown(header, { button: 0, pointerId: 1, clientX: 120, clientY: 120 });
    expect(renderCount).toBe(1); // Only isPointerInteracting -> true

    for (let i = 1; i <= 10; i += 1) {
      fireEvent.pointerMove(header, { pointerId: 1, clientX: 120 + i * 5, clientY: 120 + i * 3 });
    }
    expect(renderCount).toBe(1); // Zero React re-renders during drag moves
    expect(wrapper.style.transform).toBe("translate3d(50px, 30px, 0)");

    fireEvent.pointerUp(header, { pointerId: 1, clientX: 170, clientY: 150 });
    expect(wrapper.style.transform).toBe("");
    // Parent kept pipRect at {x: 100, y: 100}; reconciliation restores DOM to committed rect
    expect(wrapper.style.left).toBe("100px");
    expect(wrapper.style.top).toBe("100px");
    expect(onPipRectCommit).toHaveBeenCalledTimes(1);
    expect(onPipRectCommit).toHaveBeenCalledWith("sess-1::tc-pip-ref", {
      x: 150,
      y: 130,
      width: 380,
      height: 320,
    });

    // lostpointercapture after pointerup must not double-commit
    fireEvent.lostPointerCapture(header, { pointerId: 1 });
    expect(onPipRectCommit).toHaveBeenCalledTimes(1);

    // Resize via NW handle shifts via transform + width/height and commits on lostpointercapture
    const nwHandle = container.querySelector<HTMLDivElement>(
      '[data-spirit-mcp-app-resize-handle="nw"]',
    )!;
    onPipRectCommit.mockClear();
    renderCount = 0;
    fireEvent.pointerDown(nwHandle, { button: 0, pointerId: 2, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(nwHandle, { pointerId: 2, clientX: 80, clientY: 85 });
    expect(renderCount).toBe(1);
    expect(wrapper.style.transform).toBe("translate3d(-20px, -15px, 0)");
    expect(wrapper.style.width).toBe("400px");
    expect(wrapper.style.height).toBe("335px");

    fireEvent.lostPointerCapture(nwHandle, { pointerId: 2 });
    expect(wrapper.style.transform).toBe("");
    expect(wrapper.style.width).toBe("380px");
    expect(wrapper.style.height).toBe("320px");
    expect(onPipRectCommit).toHaveBeenCalledTimes(1);
    expect(onPipRectCommit).toHaveBeenCalledWith("sess-1::tc-pip-ref", {
      x: 80,
      y: 85,
      width: 400,
      height: 335,
    });
  });

  test("resets pointer-events-none when hidden by session switch mid-drag", () => {
    const runtime = createRuntime();
    const tool = makeTool("tc-pip-hide");
    const renderWithHidden = (hidden: boolean) => (
      <AppearanceProvider>
        <TooltipProvider>
          <UiTestProviders>
            <McpAppIframeInstance
              entryKey="sess-1::tc-pip-hide"
              appKey="tc-pip-hide"
              tool={tool}
              mcpApp={tool.mcpApp!}
              sandboxUrl="http://127.0.0.1:65432/sandbox.html"
              displayMode="pip"
              runtime={runtime}
              isHiddenBySessionSwitch={hidden}
              onDisplayModeChange={vi.fn()}
              onInlineHeightChange={vi.fn()}
              onRequestComposerPrefill={vi.fn()}
              onRequestOpenLink={vi.fn(async () => {})}
              onRequestToolCallApproval={vi.fn(async () => {})}
              registerWrapperElement={vi.fn()}
              registerEnsureBridgeWindow={vi.fn()}
              pipRect={{ x: 100, y: 100, width: 380, height: 320 }}
              onPipRectCommit={vi.fn()}
              onPipFocus={vi.fn()}
            />
          </UiTestProviders>
        </TooltipProvider>
      </AppearanceProvider>
    );

    const { container, rerender } = render(renderWithHidden(false));
    const header = container.querySelector<HTMLDivElement>('[data-spirit-mcp-app-header="pip"]')!;
    const iframe = container.querySelector<HTMLIFrameElement>("iframe")!;

    fireEvent.pointerDown(header, { button: 0, pointerId: 1, clientX: 120, clientY: 120 });
    expect(iframe.className).toContain("pointer-events-none");

    rerender(renderWithHidden(true));
    rerender(renderWithHidden(false));
    expect(iframe.className).not.toContain("pointer-events-none");
  });

  test("DreamGraphCard memoizes fallback summaries without render-time Date.now() double renders", () => {
    const emptyItems: never[] = [];
    let canvasRenders = 0;

    function Harness({ tick }: { tick: number }) {
      return (
        <div data-tick={tick}>
          <Profiler
            id="dream-card"
            onRender={() => {
              canvasRenders += 1;
            }}
          >
            <DreamGraphCard
              items={emptyItems}
              workspaceRoot="/repo"
              gitBranch="main"
              collectorState="idle"
              dreamEnabled={false}
              debugMode={false}
            />
          </Profiler>
        </div>
      );
    }

    const { rerender } = render(
      <AppearanceProvider>
        <Harness tick={0} />
      </AppearanceProvider>,
    );
    canvasRenders = 0;
    for (let i = 1; i <= 10; i += 1) {
      rerender(
        <AppearanceProvider>
          <Harness tick={i} />
        </AppearanceProvider>,
      );
    }
    // Previously caused 20 renders (10 parent renders + 10 render-time setNodes/setEdges double renders)
    expect(canvasRenders).toBe(10);
  });
});
