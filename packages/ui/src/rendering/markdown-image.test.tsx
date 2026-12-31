/** @vitest-environment jsdom */

import { act } from "react";
import { expect, it, vi } from "vitest";

import { accessibleText, render, unmount } from "../test/render.js";
import { MarkdownImage, MarkdownImageSource } from "./markdown-image.js";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

it("keeps unavailable and loading image placeholders inline and accessible with or without alt text", () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const pendingReader = () => new Promise<string | null>(() => {});
  const container = render(
    <p>
      <MarkdownImage src="http://insecure.example/photo.png" alt="Architecture diagram" />
      <MarkdownImage src="" alt="   " />
      <MarkdownImage
        src="./preview.png"
        alt="Build chart"
        localImageBaseDir="/workspace"
        readLocalImagePreviewDataUrl={pendingReader}
      />
      <MarkdownImage
        src="./preview-no-alt.png"
        localImageBaseDir="/workspace"
        readLocalImagePreviewDataUrl={pendingReader}
      />
    </p>,
  );

  const unavailable = container.querySelectorAll('p > span[role="img"]');
  expect(Array.from(unavailable, (image) => image.getAttribute("aria-label"))).toEqual([
    "Architecture diagram — error.unavailable",
    "error.unavailable",
  ]);
  const loading = container.querySelectorAll('p > span[role="status"]');
  expect(Array.from(loading, accessibleText)).toEqual([
    "Build chart — error.loading",
    "error.loading",
  ]);
  expect(error).not.toHaveBeenCalled();
});

it("shares pending image and srcset reads only while a subscriber remains mounted", async () => {
  const reads: Array<(url: string) => void> = [];
  const reader = vi.fn(() => new Promise<string>((resolve) => reads.push(resolve)));
  const picture = (showImage: boolean) => (
    <picture>
      <MarkdownImageSource srcSet="/preview.png 2x" readLocalImagePreviewDataUrl={reader} />
      {showImage && <MarkdownImage src="/preview.png" readLocalImagePreviewDataUrl={reader} />}
    </picture>
  );

  render(picture(true));
  await Promise.resolve();
  render(picture(false));
  render(picture(true));
  await Promise.resolve();
  expect(reader).toHaveBeenCalledExactlyOnceWith("/preview.png");

  unmount();
  const container = render(picture(false));
  await Promise.resolve();
  expect(reader).toHaveBeenCalledTimes(2);
  await act(async () => reads[0]("data:image/png;base64,T0xE"));
  expect(container.querySelector("source")?.hasAttribute("srcset")).toBe(false);

  // Settling the orphaned read must not evict the replacement read.
  render(picture(true));
  await Promise.resolve();
  expect(reader).toHaveBeenCalledTimes(2);
  const fresh = "data:image/png;base64,TkVX";
  await act(async () => reads[1](fresh));
  expect(container.querySelector("source")?.getAttribute("srcset")).toBe(fresh + " 2x");
  expect(container.querySelector("img")?.getAttribute("src")).toBe(fresh);
});

it("does not evict a newer read when a settled preview unmounts", async () => {
  const reader = vi
    .fn()
    .mockResolvedValueOnce("data:image/png;base64,T0xE")
    .mockReturnValue(new Promise(() => {}));
  const images = (...keys: string[]) =>
    keys.map((key) => (
      <MarkdownImage key={key} src="/preview.png" readLocalImagePreviewDataUrl={reader} />
    ));
  const container = render(images("old"));
  await act(async () => Promise.resolve());
  expect(container.querySelector("img")).not.toBeNull();
  render(images("old", "new"));
  await Promise.resolve();
  expect(reader).toHaveBeenCalledTimes(2);
  render(images("new", "another"));
  await Promise.resolve();
  expect(reader).toHaveBeenCalledTimes(2);
});
