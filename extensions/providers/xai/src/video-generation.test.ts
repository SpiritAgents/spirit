import { describe, expect, it } from "vitest";

import type { ProviderModelCapabilityRequest } from "@spiritagent/provider";
import { providerFixture, type SavedAsset } from "../../../../packages/provider/test/fixture.js";
import { activate, XAI_PROVIDER_ID } from "./extension.js";

const model = "grok-imagine-video-1.5";
const endpoint = "https://provider.invalid/v1";

async function videoFixture(responses: Array<Response | (() => Response)>) {
  const { createTestContext } = providerFixture(XAI_PROVIDER_ID, "/v1", "test-credential");
  const requests: Request[] = [];
  const savedAssets: SavedAsset[] = [];
  const controller = new AbortController();
  const instance = await activate().providers[XAI_PROVIDER_ID].createInstance(
    createTestContext({ baseUrl: endpoint }, undefined, {
      savedAssets,
      assets: {
        first: { bytes: Uint8Array.of(1, 2, 3), mimeType: "image/png" },
        second: { bytes: Uint8Array.of(4, 5, 6), mimeType: "image/jpeg" },
        document: { bytes: Uint8Array.of(7, 8, 9), mimeType: "application/pdf" },
      },
      async fetch(input, init) {
        requests.push(new Request(input, init));
        const response = responses.shift();
        if (!response) throw new Error("Unexpected HTTP request");
        return typeof response === "function" ? response() : response;
      },
    }),
  );
  function generate(update?: Partial<ProviderModelCapabilityRequest>) {
    return instance.modelCapabilities!.videoGeneration!.invoke({
      model,
      prompt: "A sailing boat",
      options: {},
      references: [],
      signal: controller.signal,
      ...update,
    });
  }
  return { generate, requests, savedAssets, controller };
}

describe("SpaceXSI video generation", () => {
  it("submits reference images, polls the generation and saves the asset", async () => {
    const { generate, requests, savedAssets } = await videoFixture([
      Response.json({ request_id: "job-one" }),
      Response.json({
        status: "done",
        video: { url: "data:video/mp4;base64,BwgJ", respect_moderation: true },
      }),
    ]);
    const result = await generate({
      options: { duration: 8, resolution: "1280x720", aspect_ratio: "3:2" },
      references: [{ id: "first" }, { id: "second" }],
    });
    expect(requests.map(({ url, method }) => [method, url])).toEqual([
      ["POST", endpoint + "/videos/generations"],
      ["GET", endpoint + "/videos/job-one"],
    ]);
    expect(requests.map(({ headers }) => headers.get("authorization"))).toEqual([
      "Bearer test-credential",
      "Bearer test-credential",
    ]);
    expect(await requests[0]!.json()).toEqual({
      model,
      prompt: "A sailing boat",
      duration: 8,
      resolution: "720p",
      aspect_ratio: "3:2",
      reference_images: [
        { url: "data:image/png;base64,AQID" },
        { url: "data:image/jpeg;base64,BAUG" },
      ],
    });
    expect(result).toEqual([{ asset: { id: "asset-1", mimeType: "video/mp4", byteLength: 3 } }]);
    expect([...savedAssets[0]!.bytes]).toEqual([7, 8, 9]);
  });

  it("allows native 1080p text-to-video without injecting other options", async () => {
    const { generate, requests } = await videoFixture([
      Response.json({ request_id: "job-two" }),
      Response.json({ status: "done", video: { url: "data:video/mp4;base64,BwgJ" } }),
    ]);
    await generate({ options: { resolution: "1080p" } });
    expect(await requests[0]!.json()).toEqual({
      model,
      prompt: "A sailing boat",
      resolution: "1080p",
    });
  });

  it("rejects requests the SDK would ignore or downgrade", async () => {
    const { generate, requests } = await videoFixture([]);
    const invalidRequests: Partial<ProviderModelCapabilityRequest>[] = [
      { model: "grok-imagine-video", options: { resolution: "1080p" } },
      { references: [{ id: "first" }], options: { resolution: "1080p" } },
      { references: Array.from({ length: 8 }, () => ({ id: "first" })) },
      { references: [{ id: "document" }] },
      { options: { resolution: "8k" } },
      { options: { aspect_ratio: "12:1" } },
    ];
    for (const update of invalidRequests) {
      await expect(generate(update)).rejects.toMatchObject({ kind: "invalid-request" });
    }
    expect(requests).toHaveLength(0);
  });

  it("stops at moderation and never saves a blocked result", async () => {
    const { generate, savedAssets } = await videoFixture([
      Response.json({ request_id: "job-three" }),
      Response.json({
        status: "done",
        video: { url: "data:video/mp4;base64,BwgJ", respect_moderation: false },
      }),
    ]);
    await expect(generate()).rejects.toMatchObject({ kind: "server" });
    expect(savedAssets).toHaveLength(0);
  });

  it("cancels an in-progress operation without submitting again", async () => {
    const { generate, controller, requests } = await videoFixture([
      Response.json({ request_id: "job-four" }),
      () => {
        controller.abort();
        return new Response(null, { status: 202 });
      },
    ]);
    await expect(generate()).rejects.toMatchObject({ kind: "aborted" });
    await expect(generate()).rejects.toMatchObject({ kind: "aborted" });
    expect(requests).toHaveLength(2);
  });
});
