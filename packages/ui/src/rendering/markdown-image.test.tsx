/** @vitest-environment jsdom */

import { expect, it, vi } from "vitest";

import { accessibleText, render } from "../test/render.js";
import { MarkdownImage } from "./markdown-image.js";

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
