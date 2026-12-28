/** @vitest-environment jsdom */

import assert from "node:assert/strict";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { MANAGED_GENERATED_ASSET_PROTOCOL_PREFIX } from "@spiritagent/ui/rendering/managed-generated-asset";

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

test("generated previews and downloads share device access without exposing local paths or tokens in URLs", async () => {
  window.localStorage.setItem(storageKey, "preview-token");
  const image = "1ab25917-3ae5-4214-a066-d15577fe5358.gif";
  const video = "d3b6291b-24d6-43a7-b7ee-3038fe4a8868.webm";
  const fetchMock = vi.fn(async (url) => {
    const type = url.includes("kind=image") ? "image/gif" : "video/webm";
    return {
      ok: true,
      headers: new Headers({ "content-type": type }),
      blob: async () => new Blob(["GIF89a"], { type }),
    };
  });
  vi.stubGlobal("fetch", fetchMock);
  const api = createWebHostApi();
  assert.equal(await api.readLocalImagePreviewDataUrl(`/private/${image}`), null);
  assert.equal(
    await api.readManagedVideoPreviewUrl(
      `${MANAGED_GENERATED_ASSET_PROTOCOL_PREFIX}video/../${video}`,
    ),
    null,
  );
  assert.equal(await api.saveLocalImageAs(`/private/${image}`), false);
  assert.equal(fetchMock.mock.calls.length, 0);
  const path = `/private/data/generated-images/${image}`;
  const ref = `${MANAGED_GENERATED_ASSET_PROTOCOL_PREFIX}image/${image}`;
  const preview = await api.readLocalImagePreviewDataUrl(path);
  assert.equal(preview, "data:image/gif;base64,R0lGODlh");
  assert.equal(await api.readManagedImagePreviewDataUrl(ref), preview);
  assert.equal(
    (await api.readLocalVideoPreviewUrl(`C:\\data\\generated-videos\\${video}`)).type,
    "video/webm",
  );
  assert.equal(
    (
      await api.readManagedVideoPreviewUrl(
        `${MANAGED_GENERATED_ASSET_PROTOCOL_PREFIX}video/${video}`,
      )
    ).type,
    "video/webm",
  );

  const save = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function () {
    assert.equal(this.download, image);
    assert.equal(this.href, "blob:saved-image");
  });
  const revokeObjectURL = vi.fn();
  vi.stubGlobal(
    "URL",
    Object.assign(Object.create(URL), {
      createObjectURL: () => "blob:saved-image",
      revokeObjectURL,
    }),
  );
  vi.useFakeTimers();
  try {
    assert.equal(await api.saveLocalImageAs(path), true);
    expect(save).toHaveBeenCalledOnce();
    await vi.runOnlyPendingTimersAsync();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:saved-image");
  } finally {
    save.mockRestore();
    vi.useRealTimers();
  }
  for (const [url, init] of fetchMock.mock.calls) {
    assert.ok(
      [
        `/api/generated-media?kind=image&basename=${image}`,
        `/api/generated-media?kind=video&basename=${video}`,
      ].includes(url),
    );
    assert.equal(init.headers.Authorization, "Bearer preview-token");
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
