/** @vitest-environment jsdom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const renderMock = vi.fn();

vi.mock("./markdown-mermaid-theme.js", () => ({
  getSpiritMermaidConfig: () => ({ startOnLoad: false }),
  loadSpiritMermaidPlugin: vi.fn(async () => ({
    getMermaid: () => ({
      render: renderMock,
    }),
  })),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      switch (key) {
        case "app.diagramZoomIn":
          return "Zoom In";
        case "app.diagramZoomOut":
          return "Zoom Out";
        case "app.diagramZoomReset":
          return "Reset Zoom and Pan";
        case "app.viewLargeDiagram":
          return "View Large Diagram";
        case "app.closeDiagramPreview":
          return "Close Diagram Preview";
        case "app.diagramPreviewTitle":
          return "Localized Diagram Preview";
        case "app.mermaidChartLabel":
          return "Localized Mermaid Diagram";
        case "app.mermaidRenderError":
          return `Localized Error: ${String(options?.error ?? "")}`;
        case "app.mermaidRenderFailed":
          return "Localized render failure";
        case "common.retry":
          return "Localized Retry";
        default:
          return typeof options?.defaultValue === "string" ? options.defaultValue : key;
      }
    },
  }),
}));

import { MarkdownMermaidBlock } from "./markdown-mermaid-block.js";
import { SpiritMermaidChart } from "./spirit-mermaid-chart.js";

let container: HTMLDivElement;
let root: Root;

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  renderMock.mockReset();
  renderMock.mockResolvedValue({ svg: "<svg><text>Diagram</text></svg>" });
  document.body.style.userSelect = "";
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  document.body.style.userSelect = "";
  vi.unstubAllGlobals();
});

describe("SpiritMermaidChart", () => {
  it("does not hijack plain wheel scrolling inline, while zooming on ctrl/meta wheel and fullscreen wheel", async () => {
    act(() => {
      root.render(
        <SpiritMermaidChart
          chart="graph TD; A-->B;"
          mermaidConfig={{}}
          resolvedDark={false}
          eager
        />,
      );
    });
    await flushMicrotasks();

    const host = container.querySelector<HTMLDivElement>(".spirit-mermaid-pan-zoom-host")!;
    const content = container.querySelector<HTMLDivElement>(".spirit-mermaid-pan-zoom-content")!;
    expect(content.style.transform).toBe("translate(0px, 0px) scale(1)");

    const plainWheel = new WheelEvent("wheel", {
      deltaY: -100,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      host.dispatchEvent(plainWheel);
    });
    expect(plainWheel.defaultPrevented).toBe(false);
    expect(content.style.transform).toBe("translate(0px, 0px) scale(1)");

    const ctrlWheel = new WheelEvent("wheel", {
      deltaY: -100,
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      host.dispatchEvent(ctrlWheel);
    });
    expect(ctrlWheel.defaultPrevented).toBe(true);
    expect(content.style.transform).toBe("translate(0px, 0px) scale(1.1)");

    act(() => {
      root.render(
        <SpiritMermaidChart
          chart="graph TD; A-->B;"
          mermaidConfig={{}}
          resolvedDark={false}
          fullscreen
          eager
        />,
      );
    });
    await flushMicrotasks();

    const fullscreenHost = container.querySelector<HTMLDivElement>(
      ".spirit-mermaid-pan-zoom-host",
    )!;
    const fullscreenContent = container.querySelector<HTMLDivElement>(
      ".spirit-mermaid-pan-zoom-content",
    )!;
    const fullscreenWheel = new WheelEvent("wheel", {
      deltaY: -100,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      fullscreenHost.dispatchEvent(fullscreenWheel);
    });
    expect(fullscreenWheel.defaultPrevented).toBe(true);
    expect(fullscreenContent.style.transform).not.toBe("translate(0px, 0px) scale(1)");
  });

  it("disables transform transition during pan drag, guards pointer capture, and avoids stuck userSelect on fast click", async () => {
    act(() => {
      root.render(
        <SpiritMermaidChart
          chart="graph LR; C-->D;"
          mermaidConfig={{}}
          resolvedDark={false}
          eager
        />,
      );
    });
    await flushMicrotasks();

    const content = container.querySelector<HTMLDivElement>(".spirit-mermaid-pan-zoom-content")!;
    let captured = false;
    const setPointerCapture = vi.fn(() => {
      captured = true;
    });
    const hasPointerCapture = vi.fn(() => captured);
    const releasePointerCapture = vi.fn(() => {
      if (!captured) {
        throw new DOMException("Pointer not captured", "NotFoundError");
      }
      captured = false;
    });
    content.setPointerCapture = setPointerCapture;
    content.hasPointerCapture = hasPointerCapture;
    content.releasePointerCapture = releasePointerCapture;

    // Fast click: pointerdown followed immediately by pointerup in the same act.
    act(() => {
      content.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 10, clientY: 10 }),
      );
      content.dispatchEvent(
        new MouseEvent("pointerup", { bubbles: true, button: 0, clientX: 10, clientY: 10 }),
      );
    });
    expect(document.body.style.userSelect).toBe("");
    expect(content.className).toContain("transition-transform");
    expect(content.className).toContain("motion-reduce:transition-none");

    // Drag sequence: transition disabled while dragging, restored on pointerup.
    document.body.style.userSelect = "text";
    act(() => {
      content.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 20, clientY: 30 }),
      );
    });
    expect(content.className).toContain("transition-none");
    expect(content.className).not.toContain("transition-transform");
    expect(document.body.style.userSelect).toBe("none");

    act(() => {
      content.dispatchEvent(
        new MouseEvent("pointermove", { bubbles: true, clientX: 50, clientY: 75 }),
      );
    });
    expect(content.style.transform).toBe("translate(30px, 45px) scale(1)");

    // Simulate pointer capture already lost before pointerup to verify guard.
    captured = false;
    expect(() => {
      act(() => {
        content.dispatchEvent(
          new MouseEvent("pointerup", { bubbles: true, clientX: 50, clientY: 75 }),
        );
      });
    }).not.toThrow();
    expect(document.body.style.userSelect).toBe("text");
    expect(content.className).toContain("transition-transform");
  });

  it("adds focus-visible and reduced-transparency classes to controls and localizes chart aria-label and error states", async () => {
    renderMock.mockRejectedValueOnce(new Error("syntax error"));
    act(() => {
      root.render(
        <SpiritMermaidChart
          chart="graph TD; bad-->"
          mermaidConfig={{}}
          resolvedDark={false}
          eager
        />,
      );
    });
    await flushMicrotasks();

    expect(container.textContent).toContain("Localized Error: syntax error");
    const retryButton = container.querySelector<HTMLButtonElement>("button")!;
    expect(retryButton.textContent).toBe("Localized Retry");
    expect(retryButton.className).toContain("focus-visible:ring-2");

    renderMock.mockResolvedValueOnce({ svg: "<svg><text>Fixed</text></svg>" });
    act(() => {
      retryButton.click();
    });
    await flushMicrotasks();

    const controls = container.querySelector<HTMLDivElement>(".spirit-mermaid-pan-zoom-controls")!;
    expect(controls.className).toContain("spirit-reduced-transparency-opaque");
    const controlButtons = Array.from(controls.querySelectorAll<HTMLButtonElement>("button"));
    expect(controlButtons).toHaveLength(3);
    for (const button of controlButtons) {
      expect(button.className).toContain("focus-visible:ring-2");
      expect(button.className).toContain("focus-visible:ring-ring/50");
    }

    const diagram = container.querySelector<HTMLDivElement>('[role="img"]')!;
    expect(diagram.getAttribute("aria-label")).toBe("Localized Mermaid Diagram");
  });
});

describe("MarkdownMermaidBlock", () => {
  it("renders a screen-reader DialogTitle inside MermaidPreviewDialog", async () => {
    act(() => {
      root.render(
        <MarkdownMermaidBlock
          code="graph TD; X-->Y;"
          language="mermaid"
          isIncomplete={false}
          resolvedDark={false}
        />,
      );
    });
    await flushMicrotasks();

    const expandButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="View Large Diagram"]',
    )!;
    act(() => {
      expandButton.click();
    });
    await flushMicrotasks();

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog).toBeTruthy();
    const labelledBy = dialog.getAttribute("aria-labelledby");
    expect(labelledBy).toBeTruthy();
    const title = labelledBy ? document.getElementById(labelledBy) : null;
    expect(title?.textContent).toBe("Localized Diagram Preview");
    expect(title?.className).toContain("sr-only");
  });
});
