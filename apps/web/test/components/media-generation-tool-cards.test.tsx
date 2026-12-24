/** @vitest-environment jsdom */

import "./setup";

import { act, fireEvent, render } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import type { ToolBlockSnapshot } from "@spiritagent/api/types";
import { rememberLocalFilePreviewDataUrl } from "@spiritagent/ui/composer";
import { ImageGenerationToolCard } from "@/components/tool-call/image-generation-tool-card";
import { VideoGenerationToolCard } from "@/components/tool-call/video-generation-tool-card";
import i18n from "@/lib/i18n";

describe.each([
  { toolName: "generate_image", path: "/workspace/picture.png", tag: "img", mime: "image/png" },
  { toolName: "generate_video", path: "/workspace/movie.mp4", tag: "video", mime: "video/mp4" },
])("$toolName", ({ toolName, path, tag, mime }) => {
  function card(
    result: Partial<ToolBlockSnapshot>,
    read = async (): Promise<string | null> => null,
  ) {
    const tool: ToolBlockSnapshot = {
      toolName,
      phase: "succeeded",
      headline: toolName,
      detailLines: [],
      ...result,
    };
    return tag === "img" ? (
      <ImageGenerationToolCard
        tool={tool}
        readLocalImagePreviewDataUrl={read}
        saveLocalImageAs={async () => true}
      />
    ) : (
      <VideoGenerationToolCard
        tool={tool}
        readLocalVideoPreviewUrl={read}
        readManagedVideoPreviewUrl={read}
      />
    );
  }

  test("uses a preview cached by another reader even when its own read returns nothing", async () => {
    const pending = Promise.withResolvers<string | null>();
    const read = vi.fn(() => pending.promise);
    const result = tag === "img" ? { imagePaths: [path] } : { videoPaths: [path] };
    const { container, getByRole, rerender } = render(card(result, read));
    expect(read).toHaveBeenCalledWith(path);
    expect(container.querySelector(tag)).toBeNull();

    const url = `data:${mime};base64,YWJj`;
    rememberLocalFilePreviewDataUrl(path, url);
    rerender(card(result, read));
    expect(container.querySelector(tag)?.getAttribute("src")).toBe(url);
    await act(async () => pending.resolve(null));
    expect(container.querySelector(tag)?.getAttribute("src")).toBe(url);

    if (tag === "img") {
      const preview = getByRole("button", { name: /\S/ });
      preview.focus();
      expect(document.activeElement).toBe(preview);
      fireEvent.keyDown(preview, { key: "Enter" });
      getByRole("dialog");
    }
  });

  test.each(["preview", "running"] as const)("reports generation during the %s phase", (phase) => {
    const { getByText } = render(card({ phase }));
    const key = tag === "img" ? "tool.generateImage" : "tool.generateVideo";
    getByText(i18n.t(key, { context: "running" }));
  });

  test("announces the tool error on failure", () => {
    const { getByRole } = render(card({ phase: "failed", outputExcerpt: "Generation failed" }));
    expect(getByRole("alert").textContent).toContain("Generation failed");
  });
});
