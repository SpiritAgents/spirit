/** @vitest-environment jsdom */

import "./setup";

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { AgentLinkFavicon } from "@/components/agent-link-favicon";
import { AgentInlineLink } from "@/components/agent-inline-link";
import { AgentLinkPreviewProvider } from "@/components/agent-link-preview-context";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import {
  agentLinkIconCandidates,
  parseAgentLinkPreviewDocument,
  resolveAgentLinkAssetUrl,
} from "@/lib/agent-link-preview";

vi.mock("@/hooks/useAppearance", () => ({
  useAppearance: () => ({ resolvedDark: false }),
}));

function previewDocument(headHtml: string, finalUrl = "https://spirit.dev/docs/start") {
  return { url: finalUrl, finalUrl, headHtml };
}

const themedIcons = `
  <link rel="icon" href="/light.svg" media="(prefers-color-scheme: light)">
  <link rel="icon" href="/dark.svg" media="(prefers-color-scheme: dark)">
  <link rel="icon" href="/default.svg">
  <link rel="icon" type="image/png" href="/default.png">
  <link rel="apple-touch-icon" href="/apple.png">
`;

test("icon candidates follow the app theme, SVG priority, and bitmap fallbacks", () => {
  const preview = parseAgentLinkPreviewDocument(previewDocument(themedIcons));
  expect(agentLinkIconCandidates(preview, false)).toEqual([
    "https://spirit.dev/light.svg",
    "https://spirit.dev/default.svg",
    "https://spirit.dev/default.png",
    "https://spirit.dev/apple.png",
    "https://spirit.dev/dark.svg",
    "https://spirit.dev/favicon.ico",
  ]);
  expect(agentLinkIconCandidates(preview, true)).toEqual([
    "https://spirit.dev/dark.svg",
    "https://spirit.dev/default.svg",
    "https://spirit.dev/default.png",
    "https://spirit.dev/apple.png",
    "https://spirit.dev/light.svg",
    "https://spirit.dev/favicon.ico",
  ]);
});

test("preview assets reject private renderer targets before any image request", () => {
  for (const url of [
    "http://127.0.0.1/og.png",
    "http://localhost/icon.svg",
    "http://192.168.1.20/icon.png",
    "http://169.254.169.254/latest",
    "http://[fe80::1]/icon.svg",
    "http://[::ffff:127.0.0.1]/icon.svg",
    "http://metadata.internal/icon.svg",
    "http://service.home.arpa/icon.svg",
  ]) {
    expect(resolveAgentLinkAssetUrl(url, "https://spirit.dev")).toBeUndefined();
  }
  const preview = parseAgentLinkPreviewDocument(
    previewDocument(
      '<meta property="og:image" content="http://127.0.0.1/og.png"><link rel="icon" href="http://localhost/icon.svg">',
    ),
  );
  expect(preview.imageUrl).toBeUndefined();
  expect(preview.icons).toEqual([]);
  expect(agentLinkIconCandidates(preview, false)).toEqual(["https://spirit.dev/favicon.ico"]);
  expect(resolveAgentLinkAssetUrl("https://cdn.example.com/og.png", "https://spirit.dev")).toBe(
    "https://cdn.example.com/og.png",
  );
  expect(resolveAgentLinkAssetUrl("http://127.0.0.1/fixture", "https://spirit.dev", true)).toBe(
    "http://127.0.0.1/fixture",
  );
});

test("loopback preview assets are limited to the page's own origin", () => {
  const finalUrl = "http://127.0.0.1:4175/e2e/page";
  const preview = parseAgentLinkPreviewDocument(
    previewDocument(
      '<meta property="og:image" content="/og.png"><link rel="icon" href="/icon.svg">',
      finalUrl,
    ),
  );
  expect(preview.imageUrl).toBe("http://127.0.0.1:4175/og.png");
  expect(agentLinkIconCandidates(preview, false)).toEqual([
    "http://127.0.0.1:4175/icon.svg",
    "http://127.0.0.1:4175/favicon.ico",
  ]);
  expect(resolveAgentLinkAssetUrl("http://127.0.0.1:4176/other.png", finalUrl)).toBeUndefined();
  expect(resolveAgentLinkAssetUrl("http://localhost:4175/other.png", finalUrl)).toBeUndefined();
});

test("favicon loading falls back from declared SVG to origin bitmap and currentColor Globe", () => {
  const preview = parseAgentLinkPreviewDocument(
    previewDocument('<link rel="icon" type="image/svg+xml" href="/site.svg">'),
  );
  const { container } = render(<AgentLinkFavicon preview={preview} resolvedDark={false} />);
  const image = () => container.querySelector("img");
  expect(image()?.getAttribute("src")).toBe("https://spirit.dev/site.svg");
  fireEvent.error(image()!);
  expect(image()?.getAttribute("src")).toBe("https://spirit.dev/favicon.ico");
  fireEvent.error(image()!);
  expect(image()).toBeNull();
  expect(container.querySelector("[data-agent-link-favicon='fallback']")).not.toBeNull();
});

test("bare labels preserve the full URL and streaming animation nodes and defer metadata fetch until hover or focus", async () => {
  const fetchDocument = vi.fn(async () => previewDocument('<link rel="icon" href="/default.svg">'));
  const children = [
    <span key="protocol" data-testid="protocol" data-sd-animate>
      https://
    </span>,
    <span key="domain" data-sd-animate>
      spirit.dev
    </span>,
  ];
  render(
    <TooltipProvider>
      <AgentLinkPreviewProvider fetchDocument={fetchDocument}>
        <AgentInlineLink href="https://spirit.dev" target="_blank">
          {children}
        </AgentInlineLink>
        <AgentInlineLink href="https://spirit.dev">{children}</AgentInlineLink>
      </AgentLinkPreviewProvider>
    </TooltipProvider>,
  );

  // Mounting does not eagerly fan out metadata fetches.
  await Promise.resolve();
  expect(fetchDocument).toHaveBeenCalledTimes(0);

  const links = screen.getAllByRole("link");
  expect(links[0]!.textContent).toBe("https://spirit.dev");
  expect(links[1]!.textContent).toBe("https://spirit.dev");
  expect(screen.getAllByTestId("protocol")[0]!.textContent).toBe("https://");
  expect(document.querySelectorAll("[data-sd-animate]").length).toBeGreaterThan(0);

  // Rapid pointer sweep across the link cancels before firing a fetch.
  fireEvent.pointerEnter(links[0]!);
  fireEvent.pointerLeave(links[0]!);
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(fetchDocument).toHaveBeenCalledTimes(0);

  // Sustained hover triggers a single deduplicated fetch shared with sibling links.
  fireEvent.pointerEnter(links[0]!);
  await waitFor(() =>
    expect(document.querySelectorAll("[data-agent-link-favicon='site']")).toHaveLength(2),
  );
  expect(fetchDocument).toHaveBeenCalledTimes(1);
});

test("custom labels and non-HTTP links retain their existing content and fetch only on HTTP focus/hover", async () => {
  const fetchDocument = vi.fn(async () => previewDocument(""));
  const { container } = render(
    <TooltipProvider>
      <AgentLinkPreviewProvider fetchDocument={fetchDocument}>
        <AgentInlineLink href="https://spirit.dev/docs">Read the documentation</AgentInlineLink>
        <AgentInlineLink href="#local">Local section</AgentInlineLink>
      </AgentLinkPreviewProvider>
    </TooltipProvider>,
  );
  const httpLink = screen.getByRole("link", { name: "Read the documentation" });
  const localLink = screen.getByRole("link", { name: "Local section" });
  expect(httpLink.textContent).toBe("Read the documentation");
  expect(localLink.textContent).toBe("Local section");
  expect(localLink.querySelector("img, svg")).toBeNull();

  fireEvent.focus(localLink);
  await Promise.resolve();
  expect(fetchDocument).toHaveBeenCalledTimes(0);

  fireEvent.focus(httpLink);
  await waitFor(() => expect(fetchDocument).toHaveBeenCalledTimes(1));
  expect(container.querySelectorAll("[data-agent-link-favicon]")).toHaveLength(1);
});

test("failed metadata loads are cached within TTL, bound by LRU, and retain a fixed-size Globe", async () => {
  vi.useFakeTimers();
  try {
    const fetchDocument = vi.fn(async ({ url }: { url: string }) => {
      if (url === "https://spirit.dev") {
        throw new Error("unavailable");
      }
      return previewDocument('<link rel="icon" href="/default.svg">', url);
    });
    const { container, rerender } = render(
      <TooltipProvider>
        <AgentLinkPreviewProvider
          fetchDocument={fetchDocument}
          maxCacheEntries={2}
          failedRetryTtlMs={500}
        >
          <AgentInlineLink href="https://spirit.dev">https://spirit.dev</AgentInlineLink>
          <AgentInlineLink href="https://spirit.dev">https://spirit.dev</AgentInlineLink>
        </AgentLinkPreviewProvider>
      </TooltipProvider>,
    );

    const initialLinks = screen.getAllByRole("link");
    fireEvent.focus(initialLinks[0]!);
    fireEvent.focus(initialLinks[1]!);
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(container.querySelectorAll("[data-agent-link-favicon='fallback']")).toHaveLength(2);
    expect(fetchDocument).toHaveBeenCalledTimes(1);

    rerender(
      <TooltipProvider>
        <AgentLinkPreviewProvider
          fetchDocument={fetchDocument}
          maxCacheEntries={2}
          failedRetryTtlMs={500}
        >
          <AgentInlineLink href="https://spirit.dev">https://spirit.dev</AgentInlineLink>
          <AgentInlineLink href="https://spirit.dev">https://spirit.dev</AgentInlineLink>
          <AgentInlineLink href="https://spirit.dev">https://spirit.dev</AgentInlineLink>
        </AgentLinkPreviewProvider>
      </TooltipProvider>,
    );
    fireEvent.focus(screen.getAllByRole("link")[2]!);
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(container.querySelectorAll("[data-agent-link-favicon='fallback']")).toHaveLength(3);
    expect(fetchDocument).toHaveBeenCalledTimes(1);

    // After TTL expires, re-focusing the same previously failed link retries the fetch.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    fireEvent.focus(screen.getAllByRole("link")[0]!);
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(fetchDocument).toHaveBeenCalledTimes(2);

    rerender(
      <TooltipProvider>
        <AgentLinkPreviewProvider
          fetchDocument={fetchDocument}
          maxCacheEntries={2}
          failedRetryTtlMs={500}
        >
          <AgentInlineLink href="https://spirit.dev/a">a</AgentInlineLink>
          <AgentInlineLink href="https://spirit.dev/b">b</AgentInlineLink>
          <AgentInlineLink href="https://spirit.dev/c">c</AgentInlineLink>
        </AgentLinkPreviewProvider>
      </TooltipProvider>,
    );
    const lruLinks = screen.getAllByRole("link");
    fireEvent.focus(lruLinks[0]!);
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    fireEvent.focus(lruLinks[1]!);
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    // Focusing /c evicts /a from the 2-entry LRU cache.
    fireEvent.focus(lruLinks[2]!);
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(fetchDocument).toHaveBeenCalledTimes(5);

    // Re-mounting /a triggers a fresh fetch because it was evicted, while /b stays cached.
    rerender(
      <TooltipProvider>
        <AgentLinkPreviewProvider
          fetchDocument={fetchDocument}
          maxCacheEntries={2}
          failedRetryTtlMs={500}
        >
          <AgentInlineLink href="https://spirit.dev/b">b</AgentInlineLink>
          <AgentInlineLink href="https://spirit.dev/a">a</AgentInlineLink>
        </AgentLinkPreviewProvider>
      </TooltipProvider>,
    );
    const afterEvict = screen.getAllByRole("link");
    fireEvent.focus(afterEvict[0]!);
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(fetchDocument).toHaveBeenCalledTimes(5);
    fireEvent.focus(afterEvict[1]!);
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(fetchDocument).toHaveBeenCalledTimes(6);
  } finally {
    vi.useRealTimers();
  }
});
