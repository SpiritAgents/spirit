/** @vitest-environment jsdom */

import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { CodeBlock } from "./code-block.js";

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

describe("CodeBlock", () => {
  let host: HTMLDivElement | null = null;
  let root: Root | null = null;

  afterEach(() => {
    vi.useRealTimers();
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    host?.remove();
    host = null;
  });

  function renderCodeBlock(element: ReactElement): HTMLDivElement {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(element);
    });
    return host;
  }

  it("renders secondary borderless container with title, no language icon, and Spirit copy button", () => {
    const container = renderCodeBlock(
      <CodeBlock title="example.ts" copyLabel="Copy code" copiedLabel="Copied">
        <code>
          <span>const ready = true;</span>
        </code>
      </CodeBlock>,
    );

    const figure = container.querySelector("figure[data-slot='code-block']");
    expect(figure).not.toBeNull();
    expect(figure?.className).toContain("bg-secondary");
    expect(figure?.className).toContain("shiki");
    expect(container.querySelector("figcaption")?.textContent).toBe("example.ts");

    const svgs = container.querySelectorAll("svg");
    expect(svgs).toHaveLength(1);
    expect(container.querySelector("button")?.getAttribute("aria-label")).toBe("Copy code");
  });

  it("copies pre text excluding .nd-copy-ignore nodes and toggles copied state", async () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const container = renderCodeBlock(
      <CodeBlock copyLabel="Copy code" copiedLabel="Copied">
        <code>
          <span>line one</span>
          <span className="nd-copy-ignore">ignored</span>
          <span>line two</span>
        </code>
      </CodeBlock>,
    );

    const button = container.querySelector("button");
    expect(button).not.toBeNull();

    await act(async () => {
      button?.click();
      await Promise.resolve();
    });

    expect(writeText).toHaveBeenCalledWith("line one\nline two");
    expect(button?.getAttribute("aria-label")).toBe("Copied");

    act(() => {
      vi.advanceTimersByTime(1900);
    });
    expect(button?.getAttribute("aria-label")).toBe("Copy code");
  });

  it("hides copy button when allowCopy is false", () => {
    const container = renderCodeBlock(
      <CodeBlock title="readonly.txt" allowCopy={false}>
        <code>hello</code>
      </CodeBlock>,
    );

    expect(container.querySelector("button")).toBeNull();
  });
});
