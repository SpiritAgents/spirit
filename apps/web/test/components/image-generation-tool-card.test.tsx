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

  act(() => {
    rememberLocalFilePreviewDataUrl(imagePath, "data:image/png;base64,YWJj");
  });
  rendered.rerender(makeView());
  expect(rendered.container.querySelector("img")).not.toBeNull();

  resolveOwnRead(null);
});

test("announces the tool error on failure", () => {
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
  expect(alert.textContent).toContain(failedTool.outputExcerpt);
});
