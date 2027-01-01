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

  it("shares concurrent reads but refreshes mutable files and grants on remount", async () => {
    const readImage = vi
      .fn()
      .mockResolvedValueOnce("data:image/png;base64,ONE")
      .mockResolvedValueOnce("data:image/png;base64,TWO");
    const readVideo = vi
      .fn()
      .mockResolvedValueOnce("/media/one")
      .mockResolvedValueOnce("/media/two")
      .mockResolvedValueOnce("/media/renewed");
    const media = (
      <div>
        <MarkdownImage src="/ws/chart.png" readLocalImagePreviewDataUrl={readImage} />
        <MarkdownImage src="/ws/chart.png" readLocalImagePreviewDataUrl={readImage} />
        <MarkdownVideo src="/ws/demo.mp4" readLocalVideoPreviewUrl={readVideo} />
      </div>
    );
    const first = render(media);
    await act(async () => {});
    expect(first.querySelectorAll("img")).toHaveLength(2);
    expect(first.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,ONE");
    expect(first.querySelector("video")?.getAttribute("src")).toBe("/media/one");
    expect(readImage).toHaveBeenCalledTimes(1);
    unmount();
    const next = render(media);
    await act(async () => {});
    expect(next.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,TWO");
    expect(next.querySelector("video")?.getAttribute("src")).toBe("/media/two");
    await act(async () => {
      next.querySelector("video")!.dispatchEvent(new Event("error"));
    });
    expect(next.querySelector("video")?.getAttribute("src")).toBe("/media/renewed");
    await act(async () => {
      next.querySelector("video")!.dispatchEvent(new Event("error"));
      next.querySelector("img")!.dispatchEvent(new Event("error"));
    });
    expect(next.querySelectorAll('span[role="img"]')).toHaveLength(2);
    expect(readImage).toHaveBeenCalledTimes(2);
    expect(readVideo).toHaveBeenCalledTimes(3);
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
