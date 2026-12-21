/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { AgentMarkdownMessage } from "@/components/agent-markdown-message";
import { AgentLinkPreviewProvider } from "@/components/agent-link-preview-context";
import { TooltipProvider } from "@spiritagent/ui/tooltip";

vi.mock("@/hooks/useAppearance", () => ({
  useAppearance: () => ({ resolvedDark: false }),
}));

let reducedMotionReads = 0;

vi.mock("@/hooks/use-prefers-reduced-motion", () => ({
  usePrefersReducedMotion: () => {
    reducedMotionReads += 1;
    return false;
  },
}));

function animatedSpans(block: Element) {
  const spans: { element: Element; offset: number; duration: string }[] = [];
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  let offset = 0;
  while (walker.nextNode()) {
    const text = walker.currentNode as Text;
    const element = text.parentElement?.closest("[data-sd-animate]");
    if (element) {
      spans.push({
        element,
        offset,
        duration: (element as HTMLElement).style.getPropertyValue("--sd-duration"),
      });
    }
    offset += text.data.length;
  }
  return spans;
}

test("streaming Markdown preserves old blocks and animates only newly appended characters", async () => {
  const firstBlock = "First paragraph should remain stable.";
  const secondBlock = "Second paragraph";
  const initialContent = `${firstBlock}\n\n${secondBlock}`;
  const { container, rerender } = render(
    <TooltipProvider>
      <AgentMarkdownMessage content={initialContent} streaming />
    </TooltipProvider>,
  );

  await waitFor(() => {
    expect(container.querySelectorAll("p")).toHaveLength(2);
    expect(container.querySelectorAll("[data-sd-animate]").length).toBeGreaterThan(0);
  });
  const initialParagraphs = container.querySelectorAll("p");
  const initialFirstTailSpan = animatedSpans(initialParagraphs[1]!)[0]?.element;

  const secondAppend = " starts";
  rerender(
    <TooltipProvider>
      <AgentMarkdownMessage content={`${initialContent}${secondAppend}`} streaming />
    </TooltipProvider>,
  );
  await waitFor(() => expect(container.textContent).toContain("Second paragraph starts"));

  const paragraphsAfterAppend = container.querySelectorAll("p");
  expect(paragraphsAfterAppend[0]).toBe(initialParagraphs[0]);
  expect(paragraphsAfterAppend[1]).toBe(initialParagraphs[1]);
  expect(paragraphsAfterAppend[0]!.querySelector("[data-sd-animate]")).toBeNull();
  const secondSpans = animatedSpans(paragraphsAfterAppend[1]!);
  expect(secondSpans[0]?.element).toBe(initialFirstTailSpan);
  for (const span of secondSpans) {
    expect(span.duration).toBe(span.offset < secondBlock.length ? "0ms" : "160ms");
  }
  expect(secondSpans.some((span) => span.offset >= secondBlock.length)).toBe(true);

  const thirdBlock = "Third paragraph";
  const withThirdBlock = `${initialContent}${secondAppend}\n\n${thirdBlock}`;
  rerender(
    <TooltipProvider>
      <AgentMarkdownMessage content={withThirdBlock} streaming />
    </TooltipProvider>,
  );
  await waitFor(() => expect(container.querySelectorAll("p")).toHaveLength(3));
  const paragraphsWithThird = container.querySelectorAll("p");
  expect(paragraphsWithThird[0]).toBe(initialParagraphs[0]);
  expect(paragraphsWithThird[1]).toBe(initialParagraphs[1]);
  for (const span of animatedSpans(paragraphsWithThird[2]!)) {
    expect(span.duration).toBe("160ms");
  }

  rerender(
    <TooltipProvider>
      <AgentMarkdownMessage content={`${withThirdBlock} arrives`} streaming />
    </TooltipProvider>,
  );
  await waitFor(() => expect(container.textContent).toContain("Third paragraph arrives"));
  const finalParagraphs = container.querySelectorAll("p");
  expect(finalParagraphs[0]).toBe(initialParagraphs[0]);
  expect(finalParagraphs[1]).toBe(initialParagraphs[1]);
  expect(finalParagraphs[2]).toBe(paragraphsWithThird[2]);
  for (const span of animatedSpans(finalParagraphs[2]!)) {
    expect(span.duration).toBe(span.offset < thirdBlock.length ? "0ms" : "160ms");
  }
});

test("streaming defers link preview requests until the final URL and hover or focus intent", async () => {
  const initialContent = "See https://docs.example.com";
  const fetchDocument = vi.fn(async ({ url }: { url: string }) => ({
    url,
    finalUrl: url,
    headHtml: "",
  }));
  const { rerender } = render(
    <AgentLinkPreviewProvider fetchDocument={fetchDocument}>
      <TooltipProvider>
        <AgentMarkdownMessage content={initialContent} streaming />
      </TooltipProvider>
    </AgentLinkPreviewProvider>,
  );
  await waitFor(() => expect(document.querySelector("a")).not.toBeNull());
  // Even explicit focus must not fetch an incomplete streaming URL.
  fireEvent.focus(document.querySelector("a")!);
  expect(fetchDocument).not.toHaveBeenCalled();

  rerender(
    <AgentLinkPreviewProvider fetchDocument={fetchDocument}>
      <TooltipProvider>
        <AgentMarkdownMessage content={`${initialContent}/api`} streaming />
      </TooltipProvider>
    </AgentLinkPreviewProvider>,
  );
  await waitFor(() => expect(document.querySelector("a")?.getAttribute("href")).toContain("/api"));
  fireEvent.focus(document.querySelector("a")!);
  expect(fetchDocument).not.toHaveBeenCalled();

  rerender(
    <AgentLinkPreviewProvider fetchDocument={fetchDocument}>
      <TooltipProvider>
        <AgentMarkdownMessage content={`${initialContent}/api/v2`} streaming={false} />
      </TooltipProvider>
    </AgentLinkPreviewProvider>,
  );
  await waitFor(() =>
    expect(document.querySelector("a")?.getAttribute("href")).toBe(
      "https://docs.example.com/api/v2",
    ),
  );
  // Settling without hover/focus intent does not eagerly fan out a fetch.
  expect(fetchDocument).not.toHaveBeenCalled();

  fireEvent.focus(document.querySelector("a")!);
  await waitFor(() => expect(fetchDocument).toHaveBeenCalledTimes(1));
  expect(fetchDocument).toHaveBeenCalledWith({ url: "https://docs.example.com/api/v2" });
});

test("streaming enables hover/focus previews on completed links while deferring an incomplete trailing URL", async () => {
  const fetchDocument = vi.fn(async ({ url }: { url: string }) => ({
    url,
    finalUrl: url,
    headHtml: "",
  }));

  const { rerender } = render(
    <AgentLinkPreviewProvider fetchDocument={fetchDocument}>
      <TooltipProvider>
        <AgentMarkdownMessage
          content={"- [First](https://first.example/docs)\n- [Second](https://second.example/pa"}
          streaming
        />
      </TooltipProvider>
    </AgentLinkPreviewProvider>,
  );

  await waitFor(() => expect(document.querySelectorAll("a").length).toBeGreaterThanOrEqual(1));
  // Completed links stay lazy until hovered or focused.
  expect(fetchDocument).not.toHaveBeenCalled();
  for (const anchor of document.querySelectorAll("a")) {
    fireEvent.focus(anchor);
  }
  await waitFor(() => expect(fetchDocument).toHaveBeenCalledTimes(1));
  expect(fetchDocument).toHaveBeenCalledWith({ url: "https://first.example/docs" });

  rerender(
    <AgentLinkPreviewProvider fetchDocument={fetchDocument}>
      <TooltipProvider>
        <AgentMarkdownMessage
          content={
            "- [First](https://first.example/docs)\n- [Second](https://second.example/page) and https://third.example/in"
          }
          streaming
        />
      </TooltipProvider>
    </AgentLinkPreviewProvider>,
  );

  await waitFor(() => expect(document.querySelectorAll("a")).toHaveLength(3));
  for (const anchor of document.querySelectorAll("a")) {
    fireEvent.focus(anchor);
  }
  await waitFor(() => expect(fetchDocument).toHaveBeenCalledTimes(2));
  expect(fetchDocument).toHaveBeenNthCalledWith(2, { url: "https://second.example/page" });

  rerender(
    <AgentLinkPreviewProvider fetchDocument={fetchDocument}>
      <TooltipProvider>
        <AgentMarkdownMessage
          content={
            "- [First](https://first.example/docs)\n- [Second](https://second.example/page) and https://third.example/info more"
          }
          streaming
        />
      </TooltipProvider>
    </AgentLinkPreviewProvider>,
  );

  await waitFor(() =>
    expect(document.querySelectorAll("a")[2]?.getAttribute("href")).toBe(
      "https://third.example/info",
    ),
  );
  fireEvent.focus(document.querySelectorAll("a")[2]!);
  await waitFor(() => expect(fetchDocument).toHaveBeenCalledTimes(3));
  expect(fetchDocument).toHaveBeenNthCalledWith(3, { url: "https://third.example/info" });
});

test("streaming deltas execute AgentMarkdownMessage once per update without render-time setState", () => {
  reducedMotionReads = 0;
  const { rerender } = render(
    <TooltipProvider>
      <AgentMarkdownMessage content="Hello" streaming />
    </TooltipProvider>,
  );
  expect(reducedMotionReads).toBe(1);

  for (let i = 1; i <= 5; i += 1) {
    rerender(
      <TooltipProvider>
        <AgentMarkdownMessage content={`Hello${" token".repeat(i)}`} streaming />
      </TooltipProvider>,
    );
  }
  expect(reducedMotionReads).toBe(6);

  rerender(
    <TooltipProvider>
      <AgentMarkdownMessage content={`Hello${" token".repeat(5)}`} streaming={false} />
    </TooltipProvider>,
  );
  expect(reducedMotionReads).toBe(7);
});
