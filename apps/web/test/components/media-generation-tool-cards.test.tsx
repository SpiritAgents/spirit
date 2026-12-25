/** @vitest-environment jsdom */

import "./setup";

import { act, fireEvent, render, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import type { ToolBlockSnapshot } from "@spiritagent/api/types";
import { rememberLocalFilePreviewDataUrl } from "@spiritagent/ui/composer";
import { ToolCallCollapsible } from "@/components/tool-call/tool-call-collapsible";
import i18n from "@/lib/i18n";

describe.each([
  { artifact: "image" as const, path: "/workspace/picture.png", tag: "img", mime: "image/png" },
  { artifact: "video" as const, path: "/workspace/movie.mp4", tag: "video", mime: "video/mp4" },
])("$artifact", ({ artifact, path, tag, mime }) => {
  function card(
    result: Partial<ToolBlockSnapshot>,
    read = async (): Promise<string | null> => null,
  ) {
    const tool: ToolBlockSnapshot = {
      toolName: "tool_call",
      artifact,
      phase: "succeeded",
      headline: "Invoke operation",
      toolCardHeadlines: {
        "en-US": { default: "Render", running: "Rendering preview", succeeded: "Rendered" },
      },
      detailLines: [],
      ...result,
    };
    return (
      <ToolCallCollapsible
        tool={tool}
        readLocalImagePreviewDataUrl={read}
        saveLocalImageAs={async () => true}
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
    expect(getByRole("group").textContent).toBe("Rendering preview");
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
      fireEvent.click(preview);
      getByRole("dialog");
    }
  });

  test.each(["preview", "running"] as const)("reports generation during the %s phase", (phase) => {
    const { getByText } = render(card({ phase }));
    getByText("Rendering preview");
  });

  test("announces the tool error on failure", () => {
    const { getByRole } = render(card({ phase: "failed", outputExcerpt: "Generation failed" }));
    expect(getByRole("alert").textContent).toContain("Generation failed");
  });
});

test("each generated image opens and saves its own file", async () => {
  const paths = ["/workspace/red.png", "/workspace/blue.png"];
  const save = vi.fn(async () => true);
  const { findAllByRole, getByRole } = render(
    <ToolCallCollapsible
      tool={{
        toolName: "tool_call",
        artifact: "image",
        phase: "succeeded",
        headline: "Rendered",
        detailLines: [],
        imagePaths: paths,
      }}
      readLocalImagePreviewDataUrl={async (path) => "data:image/png;base64," + btoa(path)}
      readLocalVideoPreviewUrl={vi.fn()}
      readManagedVideoPreviewUrl={vi.fn()}
      saveLocalImageAs={save}
    />,
  );
  const previews = await findAllByRole("button", { name: i18n.t("app.viewLargeImage") });
  expect(previews).toHaveLength(2);
  fireEvent.click(previews[1]!);
  const dialog = getByRole("dialog");
  expect(dialog.querySelector("img")?.src).toContain(btoa(paths[1]!));
  await act(async () => {
    fireEvent.click(within(dialog).getByRole("button", { name: i18n.t("app.downloadImage") }));
  });
  expect(save).toHaveBeenCalledExactlyOnceWith(paths[1]);
});
