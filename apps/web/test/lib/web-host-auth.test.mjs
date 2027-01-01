/** @vitest-environment jsdom */

import assert from "node:assert/strict";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { PAGE_VIEW_HEADER } from "@spiritagent/api/types";
import { createWebHostApi } from "../../src/adapters/web.ts";

const storageKey = "spirit-web-host-token";

beforeEach(() => {
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    clear: () => values.clear(),
  };
  Object.defineProperty(window, "localStorage", { value: storage, configurable: true });
  vi.stubGlobal("localStorage", storage);
  window.history.replaceState({}, "", "/");
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.history.replaceState({}, "", "/");
});

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** The view header gives the page a session, which starts its event stream. */
function bootstrapResponse() {
  const response = jsonResponse({});
  response.headers.set(
    PAGE_VIEW_HEADER,
    encodeURIComponent(JSON.stringify({ sessionId: "session-1", paneSessionIds: [] })),
  );
  return response;
}

test("consumes a query token before bootstrap and pageUrl serialization", async () => {
  window.localStorage.setItem(storageKey, "previous-fake-token");
  window.history.replaceState({}, "", "/?token=query-fake-token&keep=1#remote");
  const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
  vi.stubGlobal("fetch", fetchMock);

  const api = createWebHostApi();
  assert.equal(window.location.search, "?keep=1");
  assert.equal(window.location.hash, "#remote");
  assert.equal(window.localStorage.getItem(storageKey), "query-fake-token");
  await api.bootstrap();

  const [, init] = fetchMock.mock.calls[0];
  assert.equal(init.headers.Authorization, "Bearer query-fake-token");
  const body = JSON.parse(init.body);
  assert.equal(body.clientHost.pageUrl.includes("token="), false);
  assert.equal(body.clientHost.pageUrl.includes("keep=1"), true);
});

test("reuses a stored device token on subsequent visits", async () => {
  window.localStorage.setItem(storageKey, "stored-fake-token");
  const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
  vi.stubGlobal("fetch", fetchMock);

  createWebHostApi().bootstrap();
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  const [, init] = fetchMock.mock.calls[0];
  assert.equal(init.headers.Authorization, "Bearer stored-fake-token");
});

test("keeps arbitrary host paths and device tokens out of media URLs", async () => {
  window.localStorage.setItem(storageKey, "preview-token");
  const image = "/private/files/diagram #1.gif";
  const video = "C:\\other\\a movie.webm";
  const grant = "a_0-".repeat(8);
  const fetchMock = vi.fn(async (url) => {
    if (url === "/api/host/media/video") return jsonResponse({ grant });
    return {
      ok: true,
      headers: new Headers({ "content-type": "image/gif" }),
      blob: async () => new Blob(["GIF89a"], { type: "image/gif" }),
    };
  });
  vi.stubGlobal("fetch", fetchMock);
  const api = createWebHostApi();
  assert.equal(await api.readLocalImagePreviewDataUrl(image), "data:image/gif;base64,R0lGODlh");
  assert.equal(
    await api.readLocalVideoPreviewUrl(video),
    window.location.origin + "/api/host/media/video/" + grant,
  );
  assert.deepEqual(
    fetchMock.mock.calls.map(([url, init]) => [url, JSON.parse(init.body)]),
    [
      ["/api/host/media/image", { filePath: image }],
      ["/api/host/media/video", { filePath: video }],
    ],
  );
  for (const [, init] of fetchMock.mock.calls) {
    assert.equal(init.method, "POST");
    assert.equal(init.mode, "same-origin");
    assert.equal(init.redirect, "error");
    assert.equal(init.headers.Authorization, "Bearer preview-token");
  }
});

test("does not trust redirected responses, wrong media types or a grant containing a URL", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce({ ok: true, redirected: true })
      .mockResolvedValueOnce(jsonResponse({ grant: "https://other.invalid/" }))
      .mockResolvedValueOnce(new Response("<html>", { headers: { "Content-Type": "text/html" } }))
      .mockResolvedValueOnce(jsonResponse({}, 401)),
  );
  const api = createWebHostApi();
  assert.equal(await api.readLocalVideoPreviewUrl("/video.mp4"), null);
  assert.equal(await api.readLocalVideoPreviewUrl("/video.mp4"), null);
  assert.equal(await api.readLocalImagePreviewDataUrl("/image.gif"), null);
  assert.equal(await api.saveLocalImageAs("/image.gif"), false);
});

test("downloads the host basename without giving SVG a same-origin document URL", async () => {
  window.localStorage.setItem(storageKey, "preview-token");
  const filePath = "C:\\images\\diagram #1.svg";
  const fetchMock = vi.fn(async () => ({
    ok: true,
    headers: new Headers({ "content-type": "image/svg+xml" }),
    blob: async () => new Blob(["<svg/>"], { type: "image/svg+xml" }),
  }));
  vi.stubGlobal("fetch", fetchMock);
  const api = createWebHostApi();
  const save = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function () {
    assert.equal(this.download, "diagram #1.svg");
    assert.equal(this.href, "blob:saved-image");
  });
  const revokeObjectURL = vi.fn();
  vi.stubGlobal(
    "URL",
    Object.assign(Object.create(URL), {
      createObjectURL(blob) {
        assert.equal(blob.type, "application/octet-stream");
        assert.equal(blob.size, 6);
        return "blob:saved-image";
      },
      revokeObjectURL,
    }),
  );
  vi.useFakeTimers();
  try {
    assert.equal(await api.saveLocalImageAs(filePath), true);
    expect(save).toHaveBeenCalledOnce();
    assert.equal(fetchMock.mock.calls[0][0], "/api/host/media/image/download");
    assert.equal(fetchMock.mock.calls[0][1].headers.Authorization, "Bearer preview-token");
    await vi.runOnlyPendingTimersAsync();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:saved-image");
  } finally {
    save.mockRestore();
    vi.useRealTimers();
  }
});

test("clears a rejected token and stops event-stream retries", async () => {
  window.localStorage.setItem(storageKey, "revoked-fake-token");
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(bootstrapResponse())
    .mockResolvedValue(jsonResponse({ code: "TOKEN_REQUIRED", error: "Unauthorized" }, 401));
  vi.stubGlobal("fetch", fetchMock);
  const onError = vi.fn();
  const api = createWebHostApi();

  const unsubscribe = api.subscribeDreamUpdates(() => {}, onError);
  await api.bootstrap();
  await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
  assert.equal(window.localStorage.getItem(storageKey), null);
  assert.equal(fetchMock.mock.calls.length, 2);
  assert.equal(onError.mock.calls[0][0].code, "TOKEN_REQUIRED");
  unsubscribe();
});

test("an empty query token clears a stale credential before bootstrap", async () => {
  window.localStorage.setItem(storageKey, "stale-fake-token");
  window.history.replaceState({}, "", "/?token=");
  const fetchMock = vi
    .fn()
    .mockResolvedValue(jsonResponse({ code: "TOKEN_REQUIRED", error: "Unauthorized" }, 401));
  vi.stubGlobal("fetch", fetchMock);

  const api = createWebHostApi();
  assert.equal(window.location.search, "");
  assert.equal(window.localStorage.getItem(storageKey), null);
  await assert.rejects(api.bootstrap(), (error) => {
    assert.equal(error.code, "TOKEN_REQUIRED");
    return true;
  });
  const [, init] = fetchMock.mock.calls[0];
  assert.equal(init.headers.Authorization, undefined);
});

test("waits for pairing approval without clearing the device token", async () => {
  vi.useFakeTimers();
  window.localStorage.setItem(storageKey, "pending-fake-token");
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(jsonResponse({ code: "DEVICE_APPROVAL_REQUIRED" }, 403))
    .mockResolvedValueOnce(jsonResponse({}));
  vi.stubGlobal("fetch", fetchMock);

  const bootstrap = createWebHostApi().bootstrap();
  await vi.advanceTimersByTimeAsync(0);
  assert.equal(fetchMock.mock.calls.length, 1);
  await vi.advanceTimersByTimeAsync(1000);
  await bootstrap;
  assert.equal(fetchMock.mock.calls.length, 2);
  assert.equal(window.localStorage.getItem(storageKey), "pending-fake-token");
  vi.useRealTimers();
});

test("keeps waiting through approval-required before stopping on a rotated token", async () => {
  vi.useFakeTimers();
  window.localStorage.setItem(storageKey, "pending-fake-token");
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(bootstrapResponse())
    .mockResolvedValueOnce(jsonResponse({ code: "DEVICE_APPROVAL_REQUIRED" }, 403))
    .mockResolvedValueOnce(jsonResponse({ code: "TOKEN_REQUIRED", error: "Unauthorized" }, 401));
  vi.stubGlobal("fetch", fetchMock);
  const onError = vi.fn();
  const api = createWebHostApi();

  const unsubscribe = api.subscribeDreamUpdates(() => {}, onError);
  await api.bootstrap();
  await vi.advanceTimersByTimeAsync(0);
  assert.equal(fetchMock.mock.calls.length, 2);
  await vi.advanceTimersByTimeAsync(1000);
  await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
  assert.equal(fetchMock.mock.calls.length, 3);
  assert.equal(window.localStorage.getItem(storageKey), null);
  unsubscribe();
  vi.useRealTimers();
});

test("restarts the event stream on bootstrap recovery after a 401 stream exit", async () => {
  window.localStorage.setItem(storageKey, "revoked-fake-token");
  const streamClosed = new ReadableStream({
    start(controller) {
      controller.close();
    },
  });
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(bootstrapResponse())
    .mockResolvedValueOnce(jsonResponse({ code: "TOKEN_REQUIRED", error: "Unauthorized" }, 401))
    .mockResolvedValueOnce(bootstrapResponse())
    .mockResolvedValueOnce(new Response(streamClosed, { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  const onError = vi.fn();
  const api = createWebHostApi();

  // Keep both a dream listener and workspace-tool-tabs listener mounted across auth recovery.
  const unsubDream = api.subscribeDreamUpdates(() => {}, onError);
  const unsubTools = api.subscribeWorkspaceToolTabsUpdates(() => {});
  await api.bootstrap();
  await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1));

  window.localStorage.setItem(storageKey, "fresh-fake-token");
  await api.bootstrap();
  await vi.waitFor(() =>
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/api/events")).length).toBe(
      2,
    ),
  );

  const secondEventsCall = fetchMock.mock.calls.filter(([url]) =>
    String(url).endsWith("/api/events"),
  )[1];
  assert.equal(secondEventsCall[1].headers.Authorization, "Bearer fresh-fake-token");

  unsubDream();
  unsubTools();
});
