/** @vitest-environment jsdom */

import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { render } from "./test/render.js";
import { CodeBlock } from "./code-block.js";

describe("CodeBlock", () => {
  it("copies pre text excluding .nd-copy-ignore nodes and toggles copied state", async () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    const container = render(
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
    const container = render(
      <CodeBlock title="readonly.txt" allowCopy={false}>
        <code>hello</code>
      </CodeBlock>,
    );

    expect(container.querySelector("button")).toBeNull();
  });
});
