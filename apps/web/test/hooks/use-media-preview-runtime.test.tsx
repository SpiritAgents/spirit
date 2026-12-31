/** @vitest-environment jsdom */

import "../components/setup";

import { render } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { useMediaPreviewRuntime } from "@/hooks/desktop-runtime/use-media-preview-runtime";
import type { HostApi } from "@/host-api";

test("useMediaPreviewRuntime keeps local image reads raw and uncached so overwritten files stay fresh", async () => {
  let version = 1;
  const readLocalImagePreviewDataUrl = vi.fn(async () => `data:image/png;base64,v${version++}`);
  const apiMock = { readLocalImagePreviewDataUrl } as unknown as HostApi;
  let readLocal!: (path: string) => Promise<string | null>;

  function Harness() {
    const runtime = useMediaPreviewRuntime({ api: apiMock, setRuntimeError: () => {} });
    readLocal = runtime.readLocalImagePreviewDataUrl;
    return null;
  }

  render(<Harness />);
  expect(await readLocal("/repo/out.png")).toBe("data:image/png;base64,v1");
  expect(await readLocal("/repo/out.png")).toBe("data:image/png;base64,v2");
  expect(readLocalImagePreviewDataUrl).toHaveBeenCalledTimes(2);
});

test("each video read requests a fresh playback grant and handles host failures", async () => {
  const load = vi
    .fn()
    .mockResolvedValueOnce("/media/one")
    .mockResolvedValueOnce("/media/two")
    .mockRejectedValueOnce(new Error("Missing file"));
  const api = { readLocalVideoPreviewUrl: load } as unknown as HostApi;
  let read!: (path: string) => Promise<string | null>;
  function Harness() {
    read = useMediaPreviewRuntime({ api, setRuntimeError: () => {} }).readLocalVideoPreviewUrl;
    return null;
  }
  render(<Harness />);
  expect(await read("/repo/clip.webm")).toBe("/media/one");
  expect(await read("/repo/clip.webm")).toBe("/media/two");
  expect(await read("/repo/clip.webm")).toBeNull();
  expect(await read("//host/clip.webm")).toBeNull();
  expect(load).toHaveBeenCalledTimes(3);
});
