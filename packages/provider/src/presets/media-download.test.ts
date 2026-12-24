import { describe, expect, it } from "vitest";
import { downloadProviderMedia } from "./media-download.js";

describe("provider media downloads", () => {
  const baseUrl = "http://127.0.0.1:18080/v1";
  const origin = new URL(baseUrl).origin;
  const defaults = { baseUrl, signal: new AbortController().signal, fallbackMimeType: "image/png" };

  it("permits the configured service with a relative redirect and no credentials", async () => {
    const requests: Request[] = [];
    const asset = await downloadProviderMedia({
      ...defaults,
      url: origin + "/file",
      fetch: async (input, init) => {
        const req = new Request(input, init);
        requests.push(req);
        return requests.length === 1
          ? new Response(null, { status: 302, headers: { location: "/download" } })
          : new Response(Uint8Array.of(1, 2, 3), {
              headers: { "content-type": "image/webp; charset=binary" },
            });
      },
    });
    expect(
      requests.map((req) => [req.url, req.redirect, req.headers.has("authorization")]),
    ).toEqual([
      [origin + "/file", "manual", false],
      [origin + "/download", "manual", false],
    ]);
    expect(asset).toEqual({ mediaType: "image/webp", data: Uint8Array.of(1, 2, 3) });
  });

  it("keeps an untrusted response or redirect off the host's private network", async () => {
    const requests: string[] = [];
    const fetch: typeof globalThis.fetch = async (input) => {
      requests.push(String(input));
      return new Response(null, {
        status: 307,
        headers: { location: "http://127.0.0.1:18081/other" },
      });
    };
    for (const url of [
      "http://127.0.0.1:18081/other",
      origin + "/redirect",
      "file:///local",
      "http://id:secret@127.0.0.1:18080/file",
    ]) {
      await expect(downloadProviderMedia({ ...defaults, url, fetch })).rejects.toThrow();
    }
    expect(requests).toEqual([origin + "/redirect"]);
  });

  it("rejects an error page sent with a success status and observes cancellation", async () => {
    const controller = new AbortController();
    const input = {
      ...defaults,
      url: origin + "/file",
      signal: controller.signal,
      fetch: async () => new Response("Not an image", { headers: { "content-type": "text/html" } }),
    };
    await expect(downloadProviderMedia(input)).rejects.toMatchObject({ kind: "server" });
    controller.abort();
    await expect(downloadProviderMedia(input)).rejects.toMatchObject({
      kind: "aborted",
      retryable: false,
    });
  });
});
