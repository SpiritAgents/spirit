import assert from "node:assert/strict";
import { it } from "vitest";
import { providerFixture, type SavedAsset } from "../../../../packages/provider/test/fixture.js";
import { customProvider } from "./extension.js";

const { createTestContext } = providerFixture("manual-media", "/v1");
const baseUrl = "http://127.0.0.1/v1";
const request = {
  model: "local-model",
  prompt: "A blue sky",
  references: [],
  options: {},
  signal: new AbortController().signal,
};

it("uses the configured base URL and credentials for direct images and asynchronous video jobs", async () => {
  const savedAssets: SavedAsset[] = [];
  const paths: string[] = [];
  const instance = await customProvider.createInstance(
    createTestContext(
      { baseUrl, protocol: "messages", headersJson: '{"X-Tenant":"local"}' },
      { apiKey: "token" },
      {
        savedAssets,
        fetch: async (url, init) => {
          const path = new URL(String(url)).pathname;
          paths.push(path);
          const headers = new Headers(init?.headers);
          assert.equal(headers.get("authorization"), "Bearer token");
          assert.equal(headers.get("x-tenant"), "local");
          assert.equal(init?.redirect, "error");
          if (path === "/v1/images/generations") {
            assert.deepEqual(JSON.parse(String(init?.body)), {
              model: request.model,
              prompt: request.prompt,
              size: "512x512",
              n: 1,
            });
            return Response.json({ data: [{ b64_json: "AQI=" }] });
          }
          if (path === "/v1/videos") {
            assert.ok(init?.body instanceof FormData);
            assert.equal(init.body.get("model"), request.model);
            assert.equal(init.body.get("prompt"), request.prompt);
            assert.equal(init.body.get("seconds"), "4");
            assert.equal(init.body.get("size"), "1280x720");
            return Response.json({ id: "job", status: "queued" });
          }
          if (path === "/v1/videos/job") return Response.json({ status: "completed" });
          if (path === "/v1/videos/job/content")
            return new Response(new Uint8Array([3, 4]), {
              headers: { "content-type": "video/mp4" },
            });
          throw new Error("Unexpected endpoint");
        },
      },
    ),
  );
  const operations = instance.modelCapabilities!;
  const images = await operations.imageGeneration.invoke({
    ...request,
    options: { size: "512x512", count: 1 },
  });
  const videos = await operations.videoGeneration.invoke({
    ...request,
    options: { duration: 4, resolution: "1280x720" },
  });
  assert.deepEqual(paths, [
    "/v1/images/generations",
    "/v1/videos",
    "/v1/videos/job",
    "/v1/videos/job/content",
  ]);
  assert.deepEqual(
    savedAssets.map((item) => [item.mimeType, ...item.bytes]),
    [
      ["image/png", 1, 2],
      ["video/mp4", 3, 4],
    ],
  );
  assert.deepEqual(
    [images[0].asset, videos[0].asset],
    savedAssets.map((item) => item.ref),
  );
});

it("stops on a failed video job before requesting content", async () => {
  const instance = await customProvider.createInstance(
    createTestContext(
      { baseUrl },
      {},
      {
        fetch: async (url) => {
          if (String(url) === baseUrl + "/videos")
            return Response.json({ id: "job", status: "queued" });
          return Response.json({ status: "failed", error: { message: "Job rejected" } });
        },
      },
    ),
  );
  await assert.rejects(instance.modelCapabilities!.videoGeneration.invoke(request), /Job rejected/);
});
