/** @vitest-environment jsdom */

import "./setup";

import { act, render } from "@testing-library/react";
import { expect, test } from "vitest";

import { VideoGenerationToolCard } from "@/components/tool-call/video-generation-tool-card";
import { rememberLocalFilePreviewDataUrl } from "@spiritagent/ui/composer";
import type { ToolBlockSnapshot } from "@spiritagent/api/types";

function toolFor(videoPath: string): ToolBlockSnapshot {
  return {
    callId: "call-1",
    name: "generate_video",
    phase: "succeeded",
    videoPaths: [videoPath],
  } as unknown as ToolBlockSnapshot;
}

test("shows the shared-cache entry a sibling consumer fetched while this card was loading", async () => {
  const videoPath = "/tmp/cache-race-test/movie.mp4";
  const ownRead = () => new Promise<string | null>(() => {});

  const makeView = () => (
    <VideoGenerationToolCard
      tool={toolFor(videoPath)}
      readLocalVideoPreviewUrl={ownRead}
      readManagedVideoPreviewUrl={ownRead}
    />
  );
  const rendered = render(makeView());
  expect(rendered.container.querySelector("video")).toBeNull();

  // A sibling consumer of the same path resolves first and fills the shared preview cache.
  act(() => {
    rememberLocalFilePreviewDataUrl(videoPath, "data:video/mp4;base64,YWJj");
  });
  rendered.rerender(makeView());

  expect(rendered.container.querySelector("video")).not.toBeNull();
});

test("uses a 16:9 aspect-video frame for video previews instead of a square frame", () => {
  const videoPath = "/workspace/aspect-ratio-test/movie.mp4";
  rememberLocalFilePreviewDataUrl(videoPath, "data:video/mp4;base64,YWJj");

  const rendered = render(
    <VideoGenerationToolCard
      tool={toolFor(videoPath)}
      readLocalVideoPreviewUrl={async () => null}
      readManagedVideoPreviewUrl={async () => null}
    />,
  );

  expect(rendered.container.querySelector(".aspect-video")).not.toBeNull();
  expect(rendered.container.querySelector(".aspect-square")).toBeNull();
  expect(rendered.container.querySelector("video")).not.toBeNull();
});

test("renders a compact alert card with wrapped error output instead of an empty preview box on failure", () => {
  const failedTool = {
    callId: "call-failed",
    name: "generate_video",
    phase: "failed",
    outputExcerpt: "https://example.invalid/very-long-unbroken-video-error-1234567890",
  } as unknown as ToolBlockSnapshot;

  const rendered = render(
    <VideoGenerationToolCard
      tool={failedTool}
      readLocalVideoPreviewUrl={async () => null}
      readManagedVideoPreviewUrl={async () => null}
    />,
  );

  const alert = rendered.getByRole("alert");
  expect(alert.textContent).toContain("Video generation failed");
  expect(alert.className).not.toContain("destructive");
  expect(rendered.container.querySelector(".aspect-video")).toBeNull();
  expect(rendered.container.querySelector(".aspect-square")).toBeNull();
  expect(rendered.queryByText("Preview unavailable")).toBeNull();

  const pre = alert.querySelector("pre");
  expect(pre?.textContent).toContain("very-long-unbroken-video-error");
  expect(pre?.className).toContain("break-words");
  expect(pre?.className).toContain("overflow-x-auto");
});
