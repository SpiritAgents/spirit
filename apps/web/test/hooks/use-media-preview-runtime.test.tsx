/** @vitest-environment jsdom */

import "../components/setup";

import { render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import {
  loadCachedMarkdownMediaPreviewUrl,
  readCachedMarkdownMediaPreviewUrl,
} from "@spiritagent/ui/rendering/markdown-media-preview-cache";

import {
  createMediaPreviewCache,
  useMediaPreviewRuntime,
} from "@/hooks/desktop-runtime/use-media-preview-runtime";
import type { HostApi } from "@/host-api";

const TINY_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("createMediaPreviewCache deduplicates in-flight reads, caches hits, and evicts LRU entries", async () => {
  vi.useFakeTimers();
  let nextBlobId = 1;
  const createObjectURL = vi.fn(() => `blob:test-${nextBlobId++}`);
  const revokeObjectURL = vi.fn();
  vi.stubGlobal("URL", Object.assign(Object.create(URL), { createObjectURL, revokeObjectURL }));

  const cache = createMediaPreviewCache({
    maxEntries: 2,
    revocationGraceMs: 50,
    retryRevocationMs: 100,
  });

  const loaderA = vi.fn(async () => TINY_PNG_DATA_URL);
  const [a1, a2] = await Promise.all([
    cache.getOrLoad("img:a", loaderA),
    cache.getOrLoad("img:a", loaderA),
  ]);
  expect(loaderA).toHaveBeenCalledTimes(1);
  expect(a1).toBe("blob:test-1");
  expect(a2).toBe("blob:test-1");

  const b = await cache.getOrLoad("img:b", async () => TINY_PNG_DATA_URL);
  expect(b).toBe("blob:test-2");

  // Touch img:a so img:b becomes LRU.
  expect(await cache.getOrLoad("img:a", loaderA)).toBe("blob:test-1");
  expect(loaderA).toHaveBeenCalledTimes(1);

  // Loading img:c evicts img:b and revokes blob:test-2 after grace period when not in DOM.
  const c = await cache.getOrLoad("img:c", async () => TINY_PNG_DATA_URL);
  expect(c).toBe("blob:test-3");
  expect(cache.size()).toBe(2);
  expect(revokeObjectURL).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(60);
  expect(revokeObjectURL).toHaveBeenCalledTimes(1);
  expect(revokeObjectURL).toHaveBeenCalledWith("blob:test-2");
});

test("createMediaPreviewCache never revokes an evicted object URL while actively rendered in the DOM", async () => {
  vi.useFakeTimers();
  let nextBlobId = 1;
  const createObjectURL = vi.fn(() => `blob:active-${nextBlobId++}`);
  const revokeObjectURL = vi.fn();
  vi.stubGlobal("URL", Object.assign(Object.create(URL), { createObjectURL, revokeObjectURL }));

  const cache = createMediaPreviewCache({
    maxEntries: 1,
    revocationGraceMs: 50,
    retryRevocationMs: 100,
  });

  const firstUrl = await cache.getOrLoad("img:1", async () => TINY_PNG_DATA_URL);
  expect(firstUrl).toBe("blob:active-1");

  // Mount an active <img> referencing the first object URL.
  const img = document.createElement("img");
  img.setAttribute("src", firstUrl!);
  document.body.appendChild(img);

  // Loading img:2 evicts img:1 from the 1-entry cache.
  const secondUrl = await cache.getOrLoad("img:2", async () => TINY_PNG_DATA_URL);
  expect(secondUrl).toBe("blob:active-2");

  // Even after grace + retry ticks, blob:active-1 MUST NOT be revoked while <img> is connected.
  await vi.advanceTimersByTimeAsync(500);
  expect(revokeObjectURL).not.toHaveBeenCalledWith("blob:active-1");
  expect(cache.pendingRevocationCount()).toBe(1);

  // Once the <img> detaches from DOM, the next sweep revokes it cleanly.
  img.remove();
  await vi.advanceTimersByTimeAsync(150);
  expect(revokeObjectURL).toHaveBeenCalledTimes(1);
  expect(revokeObjectURL).toHaveBeenCalledWith("blob:active-1");
  expect(cache.pendingRevocationCount()).toBe(0);
});

test("createMediaPreviewCache honors grace delay on clear and avoids allocating blob URLs for stale in-flight loads", async () => {
  vi.useFakeTimers();
  let nextBlobId = 1;
  const createObjectURL = vi.fn(() => `blob:grace-${nextBlobId++}`);
  const revokeObjectURL = vi.fn();
  vi.stubGlobal("URL", Object.assign(Object.create(URL), { createObjectURL, revokeObjectURL }));

  const cache = createMediaPreviewCache({
    maxEntries: 2,
    revocationGraceMs: 100,
    retryRevocationMs: 100,
  });

  const deferred = Promise.withResolvers<string | null>();
  const stalePromise = cache.getOrLoad("img:stale", () => deferred.promise);
  await cache.getOrLoad("img:ready", async () => TINY_PNG_DATA_URL);
  expect(createObjectURL).toHaveBeenCalledTimes(1);

  // clear() schedules revocation after revocationGraceMs rather than synchronously.
  cache.clear();
  expect(revokeObjectURL).not.toHaveBeenCalled();

  // Stale in-flight settlement after clear() returns raw data URL without allocating a doomed blob URL.
  deferred.resolve(TINY_PNG_DATA_URL);
  expect(await stalePromise).toBe(TINY_PNG_DATA_URL);
  expect(createObjectURL).toHaveBeenCalledTimes(1);

  await vi.advanceTimersByTimeAsync(110);
  expect(revokeObjectURL).toHaveBeenCalledTimes(1);
  expect(revokeObjectURL).toHaveBeenCalledWith("blob:grace-1");
});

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

test("authenticated video blobs are reused until the runtime evicts them from both preview caches", async () => {
  vi.useFakeTimers();
  const createObjectURL = vi.fn(() => "blob:preview");
  const revokeObjectURL = vi.fn();
  vi.stubGlobal("URL", Object.assign(Object.create(URL), { createObjectURL, revokeObjectURL }));
  const video = new Blob(["preview"], { type: "video/webm" });
  const load = vi.fn(async () => video);
  const api = { readManagedVideoPreviewUrl: load } as unknown as HostApi;
  let read!: (path: string) => Promise<string | null>;
  function Harness() {
    read = useMediaPreviewRuntime({ api, setRuntimeError: () => {} }).readManagedVideoPreviewUrl;
    return null;
  }
  const { unmount } = render(<Harness />);
  const key = "clip.webm";
  expect(await read(key)).toBe("blob:preview");
  expect(await loadCachedMarkdownMediaPreviewUrl(read, key)).toBe("blob:preview");
  expect(readCachedMarkdownMediaPreviewUrl(read, key)).toBe("blob:preview");
  expect(load).toHaveBeenCalledOnce();
  expect(createObjectURL).toHaveBeenCalledExactlyOnceWith(video);
  unmount();
  expect(readCachedMarkdownMediaPreviewUrl(read, key)).toBeNull();
  await vi.runOnlyPendingTimersAsync();
  expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:preview");
});
