/** @vitest-environment jsdom */

import "./setup";

import { act, fireEvent, render, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import type { ToolBlockSnapshot } from "@spiritagent/api/types";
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
        workspaceRoot="/workspace"
        readLocalImagePreviewDataUrl={read}
        saveLocalImageAs={async () => true}
        readLocalVideoPreviewUrl={read}
      />
    );
  }

  test("reads only through the active host and ignores late responses", async () => {
    const pending = Promise.withResolvers<string | null>();
    const read = vi.fn(() => pending.promise);
    const result = tag === "img" ? { imagePaths: [path] } : { videoPaths: [path] };
    const { container, getByRole, rerender } = render(card(result, read));
    await act(async () => {});
    expect(read).toHaveBeenCalledWith(path);
    expect(getByRole("group").textContent).toBe("Rendering preview");
    expect(container.querySelector(tag)).toBeNull();
    expect(container.querySelector("button")).toBeNull();

    const url = "data:" + mime + ";base64,YWJj";
    const next = vi.fn(async () => url);
    rerender(card(result, next));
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

  test("resolves parent paths but never reads schemes or network shares", async () => {
    const read = vi.fn(async () => null);
    const paths = [
      "../media/" + path.split("/").pop(),
      "https://host" + path,
      "custom://host" + path,
      "file://" + path,
      "//server" + path,
      "\\\\server" + path,
      "/workspace/not-an-image.txt",
      "/workspace/invalid\0" + path,
    ];
    const { container, queryAllByRole } = render(
      card(tag === "img" ? { imagePaths: paths } : { videoPaths: paths }, read),
    );
    await act(async () => {});
    expect(read).toHaveBeenCalledExactlyOnceWith("/media/" + path.split("/").pop());
    expect(container.querySelector("[src], [href], [poster], [srcset]")).toBeNull();
    expect(queryAllByRole("button", { name: i18n.t("app.downloadImage") })).toHaveLength(
      artifact === "image" ? 1 : 0,
    );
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

test("an unavailable image can be saved on demand once generation and preview loading finish", async () => {
  const path = "outputs/large.png";
  const preview = Promise.withResolvers<string | null>();
  const read = vi.fn(() => preview.promise);
  const pendingSave = Promise.withResolvers<boolean>();
  const save = vi.fn(async () => true).mockReturnValueOnce(pendingSave.promise);
  const card = (phase: "running" | "succeeded") => (
    <ToolCallCollapsible
      tool={{
        toolName: "tool_call",
        artifact: "image",
        phase,
        headline: "Render",
        detailLines: [],
        imagePaths: [path],
      }}
      workspaceRoot="/workspace"
      readLocalImagePreviewDataUrl={read}
      readLocalVideoPreviewUrl={vi.fn()}
      saveLocalImageAs={save}
    />
  );
  const { queryByRole, getByRole, getByText, rerender } = render(card("running"));
  expect(queryByRole("button")).toBeNull();
  await act(async () => preview.resolve(null));
  expect(queryByRole("button")).toBeNull();
  rerender(card("succeeded"));
  getByText(path);
  const button = getByRole("button", { name: i18n.t("app.downloadImage") });
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(button);
  expect(save).toHaveBeenCalledExactlyOnceWith("/workspace/outputs/large.png");
  expect(button.hasAttribute("disabled")).toBe(true);
  await act(async () => pendingSave.reject(new Error("Save failed")));
  await act(async () => {
    fireEvent.click(button);
  });
  expect(save).toHaveBeenCalledTimes(2);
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
