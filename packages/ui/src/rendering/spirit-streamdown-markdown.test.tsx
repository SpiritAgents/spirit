/** @vitest-environment jsdom */

import { useEffect } from "react";
import { describe, expect, it, vi } from "vitest";

import { render } from "../test/render.js";
import type { MarkdownLinkComponentProps } from "./markdown-message-components.js";
import { SpiritStreamdownMarkdown } from "./spirit-streamdown-markdown.js";
import * as workspaceLinkContext from "./workspace-markdown-link-context.js";

vi.mock("./spirit-mermaid-chart.js", () => ({
  SpiritMermaidChart: ({ chart, resolvedDark }: { chart: string; resolvedDark: boolean }) => (
    <div data-testid="mermaid-chart" data-dark={String(resolvedDark)}>
      {chart}
    </div>
  ),
}));

describe("SpiritStreamdownMarkdown reference links", () => {
  const start = "See [Guide][docs].\n\nMiddle paragraph.\n\nLast paragraph.";
  const url = "https://example.com/guide";
  const defined = `${start}\n\n[docs]: ${url}`;

  function renderMessage(content: string, streaming: boolean) {
    const container = render(
      <SpiritStreamdownMarkdown
        resolvedDark={false}
        content={content}
        streaming={streaming}
        fadeStreamedText
      />,
    );
    return Array.from(container.querySelectorAll("a"), (link) => [
      link.textContent,
      link.getAttribute("href"),
    ]);
  }

  it("resolves a reference in an earlier block as its definition streams in", () => {
    expect(renderMessage(start, true)).toEqual([]);
    expect(renderMessage(`${start}\n\n[docs]:`, true)).toEqual([]);
    expect(renderMessage(defined, true)).toEqual([["Guide", url]]);
    expect(renderMessage(defined, false)).toEqual([["Guide", url]]);
  });

  it("keeps the first definition for earlier and later references", () => {
    renderMessage(defined, true);
    const duplicate = `${defined}\n\n[docs]: https://example.com/other\n\n[DOCS][]`;
    const expected = [
      ["Guide", url],
      ["DOCS", url],
    ];
    expect(renderMessage(duplicate, true)).toEqual(expected);
    expect(renderMessage(duplicate, false)).toEqual(expected);
  });

  it("keeps a definition in scope after it leaves the growing tail", () => {
    const prefix = `> [docs]: ${url}\n\nMiddle paragraph.\n\nLast paragraph.`;
    renderMessage(prefix, true);
    expect(renderMessage(`${prefix}\n\n[docs]`, true)).toEqual([["docs", url]]);
  });

  it("resolves a definition delivered with the final update", () => {
    renderMessage(start, true);
    expect(renderMessage(defined, false)).toEqual([["Guide", url]]);
  });

  it("resolves the same link when mounted after completion", () => {
    expect(renderMessage(defined, false)).toEqual([["Guide", url]]);
  });
});

describe("SpiritStreamdownMarkdown streaming & theme stability", () => {
  it("renders once per streaming token delta instead of double-rendering via setState during render", () => {
    const spy = vi.spyOn(workspaceLinkContext, "useWorkspaceMarkdownLinkClick");

    render(<SpiritStreamdownMarkdown resolvedDark={false} content="Hello" streaming />);
    spy.mockClear();

    let content = "Hello";
    for (let i = 1; i <= 20; i += 1) {
      content += ` word${i}`;
      render(<SpiritStreamdownMarkdown resolvedDark={false} content={content} streaming />);
    }

    expect(spy).toHaveBeenCalledTimes(20);
  });

  it("defers flipping link streaming context when content changes on streaming: true -> false, and flips immediately when content is unchanged", () => {
    const observedLinkStates: Array<{ href: string | undefined; streaming: boolean | undefined }> =
      [];

    function ProbeLink({ streaming, muted: _m, ...props }: MarkdownLinkComponentProps) {
      observedLinkStates.push({ href: props.href, streaming });
      return <a {...props} data-streaming={String(Boolean(streaming))} />;
    }

    // Stream with a partial URL at the tail.
    const container = render(
      <SpiritStreamdownMarkdown
        resolvedDark={false}
        content="Visit [Doc](https://example.com/par"
        streaming
        linkComponent={ProbeLink}
      />,
    );

    // Finish streaming with new final content on the same render.
    observedLinkStates.length = 0;
    render(
      <SpiritStreamdownMarkdown
        resolvedDark={false}
        content="Visit [Doc](https://example.com/final)"
        streaming={false}
        linkComponent={ProbeLink}
      />,
    );

    // After act() flushes effects & transitions, the final link is non-streaming with the final URL,
    // and never fetched the partial URL as non-streaming.
    const anchor = container.querySelector<HTMLAnchorElement>("a")!;
    expect(anchor.getAttribute("href")).toBe("https://example.com/final");
    expect(anchor.getAttribute("data-streaming")).toBe("false");
    expect(
      observedLinkStates.some(
        (entry) => entry.href === "https://example.com/par" && entry.streaming === false,
      ),
    ).toBe(false);
  });

  it("updates MarkdownMermaidBlock theme via MarkdownThemeContext without unmounting or remounting markdown subtrees", () => {
    let linkMounts = 0;
    let linkUnmounts = 0;

    function TrackedLink({ streaming: _s, muted: _m, ...props }: MarkdownLinkComponentProps) {
      useEffect(() => {
        linkMounts += 1;
        return () => {
          linkUnmounts += 1;
        };
      }, []);
      return <a {...props} />;
    }

    const baseContent = [
      "## Heading",
      "",
      "Check [Spirit](https://example.com/spirit) and `inline`.",
      "",
      "```mermaid",
      "graph TD;",
      "  A-->B;",
      "```",
    ].join("\n");

    const container = render(
      <SpiritStreamdownMarkdown
        resolvedDark={false}
        content={baseContent}
        streaming
        linkComponent={TrackedLink}
      />,
    );

    const initialParagraph = container.querySelector("p");
    const initialAnchor = container.querySelector("a");
    const initialMermaid = container.querySelector('[data-streamdown="mermaid-block"]');
    expect(initialParagraph).not.toBeNull();
    expect(initialAnchor).not.toBeNull();
    expect(initialMermaid).not.toBeNull();
    expect(
      container.querySelector('[data-testid="mermaid-chart"]')?.getAttribute("data-dark"),
    ).toBe("false");
    expect(linkMounts).toBe(1);
    expect(linkUnmounts).toBe(0);

    // Toggle theme to dark: Mermaid updates immediately via context with zero unmounts.
    render(
      <SpiritStreamdownMarkdown
        resolvedDark
        content={baseContent}
        streaming
        linkComponent={TrackedLink}
      />,
    );
    expect(
      container.querySelector('[data-testid="mermaid-chart"]')?.getAttribute("data-dark"),
    ).toBe("true");
    expect(container.querySelector("p")).toBe(initialParagraph);
    expect(container.querySelector("a")).toBe(initialAnchor);
    expect(container.querySelector('[data-streamdown="mermaid-block"]')).toBe(initialMermaid);
    expect(linkMounts).toBe(1);
    expect(linkUnmounts).toBe(0);

    // Subsequent streaming update after theme toggle must STILL preserve all existing DOM nodes.
    render(
      <SpiritStreamdownMarkdown
        resolvedDark
        content={`${baseContent}\n\nMore streamed text.`}
        streaming={false}
        linkComponent={TrackedLink}
      />,
    );
    expect(
      container.querySelector('[data-testid="mermaid-chart"]')?.getAttribute("data-dark"),
    ).toBe("true");
    expect(container.querySelector("p")).toBe(initialParagraph);
    expect(container.querySelector("a")).toBe(initialAnchor);
    expect(container.querySelector('[data-streamdown="mermaid-block"]')).toBe(initialMermaid);
    expect(linkMounts).toBe(1);
    expect(linkUnmounts).toBe(0);
  });
});
