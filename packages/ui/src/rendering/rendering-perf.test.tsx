/** @vitest-environment jsdom */

import { act, createRef } from "react";
import { describe, expect, it, vi } from "vitest";

import { render, unmount } from "../test/render.js";
import { highlightDiffLines } from "./diff-line-highlight.js";
import { MarkdownImage } from "./markdown-image.js";
import { MarkdownVideo } from "./markdown-video.js";
import {
  peekCachedShikiTokens,
  spiritShikiCodePlugin,
  withUncachedShikiHighlight,
} from "./spirit-shiki-code-plugin.js";
import { useTextSelectionActionMenu } from "./use-text-selection-action-menu.js";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

describe("rendering performance and safety invariants", () => {
  it("settles highlightDiffLines with plain tokens when Shiki throws synchronously", async () => {
    const spy = vi.spyOn(spiritShikiCodePlugin, "highlight").mockImplementation(() => {
      throw new Error("boom");
    });
    try {
      const tokens = await highlightDiffLines(
        [{ kind: "insert", content: "const x = 1;", newLineNumber: 1 }],
        "typescript",
      );
      expect(tokens).toHaveLength(1);
      expect(tokens[0]?.[0]?.content).toBe("const x = 1;");
    } finally {
      spy.mockRestore();
    }
  });

  it("skips shared Shiki cache writes inside withUncachedShikiHighlight", async () => {
    const code = "const uncachedStreamingPrefix = 42;";
    const themes: ["light-plus", "dark-plus"] = ["light-plus", "dark-plus"];
    await new Promise<void>((resolve) => {
      const sync = withUncachedShikiHighlight(() =>
        spiritShikiCodePlugin.highlight({ code, language: "ts", themes }, () => resolve()),
      );
      if (sync) {
        resolve();
      }
    });
    expect(peekCachedShikiTokens({ code, language: "ts", themes })).toBeNull();
  });

  it("caches resolved local image and video preview URLs across virtual-scroll remounts and evicts on error", async () => {
    const readImage = vi.fn(async (path: string) => `data:image/png;base64,${path}`);
    const readVideo = vi.fn(async (path: string) => `blob:${path}`);

    const container = render(
      <div>
        <MarkdownImage
          src="./chart.png"
          localImageBaseDir="/ws"
          readLocalImagePreviewDataUrl={readImage}
        />
        <MarkdownVideo
          src="./demo.mp4"
          localImageBaseDir="/ws"
          readLocalVideoPreviewUrl={readVideo}
        />
      </div>,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.querySelector("img")?.getAttribute("src")).toBe(
      "data:image/png;base64,/ws/chart.png",
    );
    expect(container.querySelector("video")?.getAttribute("src")).toBe("blob:/ws/demo.mp4");
    expect(readImage).toHaveBeenCalledTimes(1);
    expect(readVideo).toHaveBeenCalledTimes(1);

    // Unmount and remount: instant cache hit on render #1 with zero additional IPC calls.
    unmount();
    const remounted = render(
      <div>
        <MarkdownImage
          src="./chart.png"
          localImageBaseDir="/ws"
          readLocalImagePreviewDataUrl={readImage}
        />
        <MarkdownVideo
          src="./demo.mp4"
          localImageBaseDir="/ws"
          readLocalVideoPreviewUrl={readVideo}
        />
      </div>,
    );
    expect(remounted.querySelector("img")?.getAttribute("src")).toBe(
      "data:image/png;base64,/ws/chart.png",
    );
    expect(remounted.querySelector("video")?.getAttribute("src")).toBe("blob:/ws/demo.mp4");
    expect(readImage).toHaveBeenCalledTimes(1);
    expect(readVideo).toHaveBeenCalledTimes(1);

    // Media load error evicts the cache entry and stays unavailable without re-fetching in place.
    act(() => {
      remounted.querySelector("img")?.dispatchEvent(new Event("error"));
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(remounted.querySelector('span[role="img"]')).not.toBeNull();
    expect(readImage).toHaveBeenCalledTimes(1);

    // A subsequent mount re-fetches because the broken entry was evicted.
    unmount();
    render(
      <MarkdownImage
        src="./chart.png"
        localImageBaseDir="/ws"
        readLocalImagePreviewDataUrl={readImage}
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(readImage).toHaveBeenCalledTimes(2);
  });

  it("skips readSelectionText on selectionchange while closed and checks root containment first", () => {
    const readSelectionText = vi.fn((sel: Selection) => sel.toString().trim());
    function Probe() {
      const ref = createRef<HTMLDivElement>();
      useTextSelectionActionMenu({ rootRef: ref, readSelectionText });
      return <div ref={ref}>Inside</div>;
    }

    const outside = document.createElement("div");
    outside.textContent = "Outside selection content";
    document.body.appendChild(outside);
    try {
      render(<Probe />);
      const range = document.createRange();
      range.selectNodeContents(outside);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);

      document.dispatchEvent(new Event("selectionchange"));
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      expect(readSelectionText).not.toHaveBeenCalled();
    } finally {
      outside.remove();
    }
  });
});
