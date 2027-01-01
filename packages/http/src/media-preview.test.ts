import { PassThrough, Readable } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createDesktopHttpHost } from "./http-host.js";
import {
  closeAllDesktopWebHostDeviceConnections,
  closeDesktopWebHostDeviceConnections,
  closeDesktopWebHostUnlistedDeviceConnections,
} from "./web-host-state.js";

describe("Web Host local media", () => {
  const image = "/other/diagram #1.svg";
  const video = "C:\\other\\a movie.webm";
  const opened: unknown[] = [];
  const headers = { Authorization: "Bearer device-token", "Content-Type": "application/json" };
  let deviceId: string | undefined;
  let waitForAccess: (() => Promise<void>) | undefined;
  let pending: PassThrough | undefined;
  let base: string;
  const host = createDesktopHttpHost({
    host: "127.0.0.1",
    port: 0,
    auth: {
      async requestAccess(token) {
        if (!deviceId || token !== "device-token") return { code: "TOKEN_REQUIRED" };
        await waitForAccess?.();
        return {
          code: "OK",
          device: { id: deviceId, name: "Device", createdAt: new Date().toISOString() },
        };
      },
    },
    async openMediaPreview(filePath, kind, range) {
      opened.push([filePath, kind, range]);
      if (filePath === image && kind !== "video") {
        return {
          status: 200,
          headers: { "Content-Type": "image/svg+xml" },
          stream: Readable.from("<svg/>"),
        };
      }
      if (filePath !== video || kind !== "video") return undefined;
      const headers: Record<string, string> = {
        "Content-Type": "video/webm",
        "Accept-Ranges": "bytes",
      };
      if (pending && !range) return { status: 200, headers, stream: pending };
      if (!range) return { status: 200, headers, stream: Readable.from("abcd") };
      if (range !== "bytes=1-2")
        return { status: 416, headers: { ...headers, "Content-Range": "bytes */4" } };
      return {
        status: 206,
        headers: { ...headers, "Content-Range": "bytes 1-2/4" },
        stream: Readable.from("bc"),
      };
    },
    async invokeHostCommand() {
      throw new Error("Unexpected host command");
    },
    logger: { log() {}, error() {} },
  });

  async function startHost() {
    base = (await host.start()).url! + "/api/host/media/";
  }
  beforeAll(startHost);
  beforeEach(() => {
    waitForAccess = undefined;
    deviceId = "device";
    opened.length = 0;
  });
  afterAll(async () => {
    await host.stop();
  });

  function post(kind: string, filePath: unknown, requestHeaders: Record<string, string> = headers) {
    return fetch(base + kind, {
      method: "POST",
      headers: requestHeaders,
      body: JSON.stringify({ filePath }),
    });
  }

  async function grantUrl() {
    const response = await post("video", video);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const data = await response.json();
    expect(data).toEqual({ grant: expect.stringMatching(/^[\w-]{32}$/u) });
    return base + "video/" + data.grant;
  }

  async function delayedPost(kind: "image" | "video") {
    const started = new Promise<() => void>((resolve) => {
      waitForAccess = () => new Promise<void>((release) => resolve(release));
    });
    const response = post(kind, kind === "image" ? image : video, {
      ...headers,
      Connection: "close",
    });
    const release = await started;
    waitForAccess = undefined;
    return { release, response };
  }

  it.each([
    ["device", () => closeDesktopWebHostDeviceConnections("device")],
    [
      "unlisted",
      () => {
        closeDesktopWebHostUnlistedDeviceConnections(new Set(["other"]));
        closeDesktopWebHostUnlistedDeviceConnections(new Set(["device"]));
      },
    ],
    ["all", closeAllDesktopWebHostDeviceConnections],
  ] as const)(
    "rejects a late approval after %s revocation before opening files",
    async (_, revoke) => {
      for (const kind of ["image", "video"] as const) {
        const { release, response } = await delayedPost(kind);
        revoke();
        release();
        expect((await response).status).toBe(401);
        expect(opened).toEqual([]);
      }
    },
  );

  it("preserves pending approvals for devices that remain listed", async () => {
    const { release, response } = await delayedPost("image");
    closeDesktopWebHostDeviceConnections("other");
    closeDesktopWebHostUnlistedDeviceConnections(new Set(["device"]));
    release();
    expect(await (await response).text()).toBe("<svg/>");
  });

  it("rejects a late approval when the host has disposed its request handler", async () => {
    const { release, response } = await delayedPost("video");
    const stopped = host.stop();
    release();
    try {
      expect((await response).status).toBe(401);
      expect(opened).toEqual([]);
    } finally {
      await stopped;
      await startHost();
    }
  });

  it("authenticates and validates requests before opening an arbitrary host path", async () => {
    expect((await post("image", image, {})).status).toBe(401);
    expect((await post("video", video, { Authorization: "Bearer invalid" })).status).toBe(401);
    expect(
      (await post("video", video, { ...headers, Origin: "https://other.invalid" })).status,
    ).toBe(403);
    expect((await post("image", 42)).status).toBe(400);
    expect(opened).toEqual([]);
    expect((await post("video", image)).status).toBe(404);
    const response = await post("image", image, { ...headers, Origin: new URL(base).origin });
    expect(response.headers.get("content-type")).toBe("image/svg+xml");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("content-disposition")).toBe("attachment");
    expect(response.headers.get("content-security-policy")).toContain("sandbox");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await response.text()).toBe("<svg/>");
  });

  it("requires the paired device for explicit image downloads", async () => {
    expect((await post("image/download", image, {})).status).toBe(401);
    expect(opened).toEqual([]);
    const response = await post("image/download", image);
    expect(response.headers.get("content-disposition")).toBe("attachment");
    expect(await response.text()).toBe("<svg/>");
    expect(opened).toEqual([[image, "image/download", undefined]]);
  });

  it("serves only the granted path and passes ranges through without compression", async () => {
    const url = await grantUrl();
    expect(await grantUrl()).not.toBe(url);
    opened.length = 0;
    expect((await fetch(url + "?filePath=other")).ok).toBe(false);
    expect((await fetch(url, { headers: { Origin: "null" } })).status).toBe(403);
    expect((await fetch(url, { headers: { "Sec-Fetch-Site": "same-site" } })).status).toBe(403);
    expect(opened).toEqual([]);
    const seek = await fetch(url, { headers: { Range: "bytes=1-2" } });
    expect(seek.status).toBe(206);
    expect(seek.headers.get("content-range")).toBe("bytes 1-2/4");
    expect(seek.headers.get("accept-ranges")).toBe("bytes");
    expect(seek.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(seek.headers.get("referrer-policy")).toBe("no-referrer");
    expect(seek.headers.get("content-encoding")).toBeNull();
    expect(await seek.text()).toBe("bc");
    expect(opened).toEqual([[video, "video", "bytes=1-2"]]);
    const invalid = await fetch(url, { headers: { Range: "bytes=9-" } });
    expect(invalid.status).toBe(416);
    expect(invalid.headers.get("content-range")).toBe("bytes */4");
    expect(await (await fetch(url)).text()).toBe("abcd");
    expect(await (await fetch(url, { method: "HEAD" })).text()).toBe("");
  });

  it("checks the original credential and device on every seek, including after revocation", async () => {
    for (const next of [undefined, "different-device"]) {
      deviceId = "device";
      const url = await grantUrl();
      opened.length = 0;
      deviceId = next;
      expect((await fetch(url, { headers: { Range: "bytes=1-2" } })).status).toBe(401);
      deviceId = "device";
      expect((await fetch(url)).status).toBe(401);
      expect(opened).toEqual([]);
    }
    const url = await grantUrl();
    closeDesktopWebHostUnlistedDeviceConnections(new Set());
    expect((await fetch(url)).status).toBe(401);
  });

  it("starts the idle timeout only when the last overlapping playback response closes", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      const url = await grantUrl();
      pending = new PassThrough();
      pending.write("a");
      const response = await fetch(url);
      for (let i = 0; i < 2; i++) {
        vi.advanceTimersByTime(16 * 60_000);
        const seek = await fetch(url, { headers: { Range: "bytes=1-2" } });
        expect(seek.status).toBe(206);
        expect(await seek.text()).toBe("bc");
      }
      vi.advanceTimersByTime(16 * 60_000);
      pending.end("b");
      expect(await response.text()).toBe("ab");
      vi.advanceTimersByTime(14 * 60_000);
      expect((await fetch(url, { headers: { Range: "bytes=9-" } })).status).toBe(416);
      vi.advanceTimersByTime(2 * 60_000);
      expect((await fetch(url)).status).toBe(401);
    } finally {
      pending?.destroy();
      pending = undefined;
      vi.useRealTimers();
    }
  });

  it("does not restore a grant evicted while its response was streaming", async () => {
    const url = await grantUrl();
    const stream = new PassThrough();
    try {
      pending = stream;
      stream.write("a");
      const response = await fetch(url);
      pending = undefined;
      for (let i = 0; i < 256; i++) await grantUrl();
      expect((await fetch(url)).status).toBe(401);
      stream.end("b");
      expect(await response.text()).toBe("ab");
      expect((await fetch(url)).status).toBe(401);
    } finally {
      stream.destroy();
      pending = undefined;
    }
  });

  it("ends a long streaming response if the issuing device is revoked", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      const url = await grantUrl();
      pending = new PassThrough();
      pending.write("a");
      const response = await fetch(url);
      expect(response.status).toBe(200);
      vi.advanceTimersByTime(16 * 60_000);
      closeDesktopWebHostUnlistedDeviceConnections(new Set());
      await expect(response.text()).rejects.toThrow();
      expect(pending.destroyed).toBe(true);
      expect((await fetch(url, { headers: { Range: "bytes=1-2" } })).status).toBe(401);
    } finally {
      pending?.destroy();
      pending = undefined;
      vi.useRealTimers();
    }
  });

  it("renews active playback but rejects idle grants", async () => {
    const now = vi.spyOn(Date, "now");
    try {
      const start = Date.now();
      const url = await grantUrl();
      for (const minutes of [10, 20]) {
        now.mockReturnValue(start + minutes * 60_000);
        expect((await fetch(url, { headers: { Range: "bytes=1-2" } })).status).toBe(206);
      }
      now.mockReturnValue(start + 36 * 60_000);
      expect((await fetch(url)).status).toBe(401);
    } finally {
      now.mockRestore();
    }
  });
});
