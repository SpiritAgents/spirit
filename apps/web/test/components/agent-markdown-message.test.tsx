/** @vitest-environment jsdom */

import "./setup";

import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { AgentMarkdownMessage } from "@/components/agent-markdown-message";
import { AgentLinkPreviewProvider } from "@/components/agent-link-preview-context";
import { STREAM_FADE_DURATION_MS } from "@spiritagent/ui/rendering/markdown-stream-fade";
import { TooltipProvider } from "@spiritagent/ui/tooltip";

vi.mock("@/hooks/useAppearance", () => ({
  useAppearance: () => ({ resolvedDark: false }),
}));

vi.mock("@/hooks/use-prefers-reduced-motion", () => ({
  usePrefersReducedMotion: () => prefersReducedMotion,
}));

let prefersReducedMotion = false;

const FADE_SELECTOR = "[data-stream-fade]";

function message(content: string, streaming = true) {
  return (
    <TooltipProvider>
      <AgentMarkdownMessage content={content} streaming={streaming} />
    </TooltipProvider>
  );
}

function fadingTexts(root: Element) {
  return [...root.querySelectorAll(FADE_SELECTOR)].map((span) => span.textContent);
}

/** Lets React effects and the fade clock advance together. */
function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

describe("streamed text fade", () => {
  beforeEach(() => {
    prefersReducedMotion = false;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("later deltas and blocks do not restart or cut short a running fade", () => {
    const { container, rerender } = render(message("First"));
    const firstSpan = container.querySelector(FADE_SELECTOR)!;
    const paragraph = container.querySelector("p")!;
    expect(fadingTexts(container)).toEqual(["First"]);

    advance(33);
    rerender(message("First second"));
    expect(fadingTexts(paragraph)).toEqual(["First", " second"]);
    const secondSpan = container.querySelectorAll(FADE_SELECTOR)[1]!;

    advance(33);
    rerender(message("First second\n\nNext block"));
    expect(container.querySelectorAll("p")).toHaveLength(2);
    expect(container.querySelector("p")).toBe(paragraph);
    expect([...paragraph.querySelectorAll(FADE_SELECTOR)]).toEqual([firstSpan, secondSpan]);

    // Dropping the finished first batch must not remount the one still fading behind it.
    advance(STREAM_FADE_DURATION_MS - 50);
    rerender(message("First second\n\nNext block grows"));
    expect(paragraph.contains(secondSpan)).toBe(true);

    advance(STREAM_FADE_DURATION_MS);
    expect(container.querySelector(FADE_SELECTOR)).toBeNull();
    expect(container.querySelector("p")).toBe(paragraph);
    expect(container.textContent).toBe("First secondNext block grows");
  });

  test("text after a link still fades although its Markdown source is longer than its text", () => {
    const link = "[Docs](https://docs.example.com/a/long/path/that/is/not/rendered)";
    const { container, rerender } = render(message(link));
    advance(STREAM_FADE_DURATION_MS);
    rerender(message(`${link} then`));
    expect(fadingTexts(container)).toEqual([" then"]);
  });

  test("a message that mounts mid-stream only fades text appended afterwards", () => {
    const { container, rerender } = render(message("Old block\n\nTail"));
    expect(container.querySelectorAll("p")[0]!.querySelector(FADE_SELECTOR)).toBeNull();
    advance(STREAM_FADE_DURATION_MS);
    rerender(message("Old block\n\nTail grows"));
    expect(fadingTexts(container)).toEqual([" grows"]);
  });

  test("reduced motion renders streamed text without fades", () => {
    prefersReducedMotion = true;
    const { container, rerender } = render(message("First"));
    rerender(message("First second"));
    expect(container.textContent).toBe("First second");
    expect(container.querySelector(FADE_SELECTOR)).toBeNull();
  });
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
