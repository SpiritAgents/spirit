/** @vitest-environment jsdom */

import "./setup";

import { act, render } from "@testing-library/react";
import { expect, test } from "vitest";

import { ImageGenerationToolCard } from "@/components/tool-call/image-generation-tool-card";
import { rememberLocalFilePreviewDataUrl } from "@spiritagent/ui/composer";
import type { ToolBlockSnapshot } from "@spiritagent/api/types";

function toolFor(imagePath: string): ToolBlockSnapshot {
  return {
    callId: "call-1",
    name: "generate_image",
    phase: "succeeded",
    imagePaths: [imagePath],
  } as unknown as ToolBlockSnapshot;
}

test("shows the shared-cache entry a sibling consumer fetched while this card was loading", async () => {
  const imagePath = "/tmp/cache-race-test/picture.png";
  let resolveOwnRead: (dataUrl: string | null) => void = () => {};
  const ownRead = () =>
    new Promise<string | null>((resolve) => {
      resolveOwnRead = resolve;
    });

  const makeView = () => (
    <ImageGenerationToolCard
      tool={toolFor(imagePath)}
      readLocalImagePreviewDataUrl={ownRead}
      saveLocalImageAs={async () => true}
    />
  );
  const rendered = render(makeView());
  expect(rendered.container.querySelector("img")).toBeNull();

  // A sibling consumer of the same path resolves first and fills the shared preview cache.
  act(() => {
    rememberLocalFilePreviewDataUrl(imagePath, "data:image/png;base64,YWJj");
  });
  rendered.rerender(makeView());
  expect(rendered.container.querySelector("img")).not.toBeNull();

  // This card's own read resolves late; the shared entry keeps showing regardless.
  resolveOwnRead(null);
});

test("exposes an accessible name, focus-visible ring, and reduced-motion guards on interactive previews", () => {
  const imagePath = "/workspace/a11y-preview-test/picture.png";
  rememberLocalFilePreviewDataUrl(imagePath, "data:image/png;base64,YWJj");

  const rendered = render(
    <ImageGenerationToolCard
      tool={toolFor(imagePath)}
      readLocalImagePreviewDataUrl={async () => null}
      saveLocalImageAs={async () => true}
    />,
  );

  const button = rendered.getByRole("button", { name: "View Large Image" });
  expect(button.className).toContain("focus-visible:ring-2");
  expect(button.className).toContain("motion-reduce:transition-none");

  const img = rendered.container.querySelector("img");
  expect(img).not.toBeNull();
  expect(img?.className).toContain("motion-reduce:transition-none");
  expect(img?.className).toContain("motion-reduce:group-hover/image-card:scale-100");
});

test("renders a compact alert card with wrapped error output instead of an empty square box on failure", () => {
  const failedTool = {
    callId: "call-failed",
    name: "generate_image",
    phase: "failed",
    outputExcerpt: "https://example.invalid/very-long-unbroken-error-token-1234567890",
  } as unknown as ToolBlockSnapshot;

  const rendered = render(
    <ImageGenerationToolCard
      tool={failedTool}
      readLocalImagePreviewDataUrl={async () => null}
      saveLocalImageAs={async () => true}
    />,
  );

  const alert = rendered.getByRole("alert");
  expect(alert.textContent).toContain("Image generation failed");
  expect(alert.className).not.toContain("destructive");
  expect(rendered.container.querySelector(".aspect-square")).toBeNull();
  expect(rendered.queryByText("Preview unavailable")).toBeNull();

  const pre = alert.querySelector("pre");
  expect(pre?.textContent).toContain("very-long-unbroken-error-token");
  expect(pre?.className).toContain("break-words");
  expect(pre?.className).toContain("overflow-x-auto");
});
