import { describe, expect, it } from "vitest";

import type { ProviderModelCapabilityRequest } from "@spiritagent/provider";
import { providerFixture, type SavedAsset } from "../../../../packages/provider/test/fixture.js";
import {
  activate,
  DEFAULT_GOOGLE_BASE_URL,
  GOOGLE_PROVIDER_ID,
  parseGoogleCatalogPayload,
} from "./extension.js";

const baseUrl = "https://provider.invalid/v1beta";
const key = "test-credential";
const imageModel = "gemini-3.1-flash-image-preview";
const videoModel = "veo-3.1-generate-preview";

async function mediaFixture(responses: Array<Response | (() => Response)>, endpoint = baseUrl) {
  const { createTestContext } = providerFixture("google", "/v1beta", key);
  const requests: Request[] = [];
  const savedAssets: SavedAsset[] = [];
  const ctx = createTestContext(
    { baseUrl: endpoint },
    { apiKey: key },
    {
      assets: {
        source: { bytes: Uint8Array.of(9, 1, 2, 3, 9).subarray(1, 4), mimeType: "image/webp" },
        detail: { bytes: Buffer.of(9, 4, 5, 9).subarray(1, 3), mimeType: "image/png" },
        document: { bytes: Uint8Array.of(4), mimeType: "application/pdf" },
      },
      savedAssets,
      async fetch(input, init) {
        requests.push(new Request(input, init));
        const response = responses.shift();
        if (!response) throw new Error("Unexpected HTTP request");
        return typeof response === "function" ? response() : response;
      },
    },
  );
  const instance = await activate().providers[GOOGLE_PROVIDER_ID].createInstance(ctx);
  const controller = new AbortController();
  function invoke(
    operation: string,
    model: string,
    update?: Partial<ProviderModelCapabilityRequest>,
  ) {
    return instance.modelCapabilities![operation]!.invoke({
      model,
      prompt: "A moonlit boat",
      options: {},
      references: [],
      signal: controller.signal,
      ...update,
    });
  }
  return {
    requests,
    savedAssets,
    instance,
    controller,
    image: (update?: Partial<ProviderModelCapabilityRequest>) =>
      invoke("imageGeneration", imageModel, update),
    video: (update?: Partial<ProviderModelCapabilityRequest>) =>
      invoke("videoGeneration", videoModel, update),
  };
}

function videoResult(uri: string) {
  return Response.json({
    done: true,
    response: { generateVideoResponse: { generatedSamples: [{ video: { uri } }] } },
  });
}

describe("Google media capabilities", () => {
  it("keeps exact image and video model IDs separate from chat and unsupported output types", async () => {
    const { instance } = await mediaFixture([]);
    const images = [
      "gemini-2.5-flash-image",
      "gemini-3-pro-image-preview",
      imageModel,
      "gemini-nano-banana-2.1",
      "gemini-nano-banana-3",
      "nano-banana-pro-preview",
    ];
    const models = parseGoogleCatalogPayload({
      models: [
        ...images.map((id) => ({
          name: "models/" + id,
          baseModelId: "gemini-2.5-flash",
          supportedGenerationMethods: ["generateContent"],
        })),
        { name: "models/" + videoModel, supportedGenerationMethods: ["predictLongRunning"] },
        { name: "models/veo-2.0-generate-001", supportedGenerationMethods: ["predictLongRunning"] },
        ...[
          "gemini-2.5-flash-tts",
          "gemini-3.5-transcribe",
          "gemini-embedding-001",
          "lyria-3",
          "imagen-4",
          "gemini-3.1-flash-stt",
        ].map((id) => ({ name: "models/" + id, supportedGenerationMethods: ["generateContent"] })),
        {
          name: "models/audio-output",
          outputModalities: ["AUDIO"],
          supportedGenerationMethods: ["generateContent"],
        },
        {
          name: "models/gemini-2.5-flash",
          inputModalities: ["TEXT", "IMAGE", "VIDEO"],
          supportedGenerationMethods: ["generateContent"],
        },
      ],
    });
    expect(models.map((m) => m.name)).toEqual([
      ...images,
      videoModel,
      "veo-2.0-generate-001",
      "gemini-2.5-flash",
    ]);
    for (const entry of models.slice(0, images.length)) {
      expect(entry).toEqual({ name: entry.name, capabilities: ["image", "imageGeneration"] });
      expect(instance.describeModel!(entry.name)).toEqual(entry);
    }
    expect(models.at(-3)?.capabilities).toEqual(["image", "videoGeneration"]);
    expect(models.at(-2)?.capabilities).toEqual(["videoGeneration"]);
    expect(models.at(-1)?.capabilities).toEqual(["languageModel", "image", "video"]);
    expect(models.at(-1)?.effort?.values).toContain("high");
  });

  it("limits extreme aspect ratios to models that can accept them", async () => {
    const { image, requests } = await mediaFixture([
      Response.json({
        candidates: [
          { content: { parts: [{ inlineData: { mimeType: "image/png", data: "AQID" } }] } },
        ],
      }),
    ]);
    const options = { aspect_ratio: "1:8" };
    for (const model of [
      "gemini-2.5-flash-image",
      "gemini-3-pro-image-preview",
      "gemini-3.1-flash-image-preview",
    ]) {
      await expect(image({ model, options })).rejects.toMatchObject({ kind: "invalid-request" });
    }
    await image({ model: "gemini-nano-banana-2.1", options });
    expect(requests).toHaveLength(1);
    expect(await requests[0].json()).toMatchObject({
      generationConfig: { imageConfig: { aspectRatio: "1:8" } },
    });
  });

  it("posts inline image references and saves only final Gemini images", async () => {
    const { image, requests, savedAssets } = await mediaFixture([
      Response.json({
        candidates: [
          {
            finishReason: "SAFETY",
            content: { parts: [{ inlineData: { mimeType: "image/png", data: "AAAA" } }] },
          },
          {
            finishReason: "STOP",
            content: {
              parts: [
                { thought: true, inlineData: { mimeType: "image/png", data: "AAAA" } },
                { text: "description" },
                { inlineData: { mimeType: "image/png", data: "BAUG" } },
              ],
            },
          },
        ],
      }),
    ]);
    const output = await image({
      model: "nano-banana-pro-preview",
      references: [{ id: "source" }, { id: "detail" }],
      options: { aspect_ratio: "16:9" },
    });
    expect(requests[0].url).toBe(baseUrl + "/models/nano-banana-pro-preview:generateContent");
    expect(requests[0].headers.get("x-goog-api-key")).toBe(key);
    expect(requests[0].redirect).toBe("error");
    expect(await requests[0].json()).toEqual({
      contents: [
        {
          role: "user",
          parts: [
            { text: "A moonlit boat" },
            { inlineData: { mimeType: "image/webp", data: "AQID" } },
            { inlineData: { mimeType: "image/png", data: "BAU=" } },
          ],
        },
      ],
      generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: "16:9" } },
    });
    expect(output).toEqual([{ asset: { id: "asset-1", mimeType: "image/png", byteLength: 3 } }]);
    expect([...savedAssets[0].bytes]).toEqual([4, 5, 6]);
  });

  it("rejects malformed or empty Gemini output", async () => {
    const { image, savedAssets } = await mediaFixture([
      Response.json({
        candidates: [
          { content: { parts: [{ inlineData: { mimeType: "image/png", data: "bad!" } }] } },
        ],
      }),
      Response.json({ candidates: [{ finishReason: "SAFETY" }] }),
    ]);
    await expect(image()).rejects.toMatchObject({ kind: "server" });
    await expect(image()).rejects.toMatchObject({ kind: "server" });
    expect(savedAssets).toHaveLength(0);
  });

  it("submits a Veo reference, polls the operation and downloads the video", async () => {
    const operation = "models/" + videoModel + "/operations/job-1";
    const uri = baseUrl + "/files/result:download?alt=media";
    const { video, requests, savedAssets } = await mediaFixture([
      Response.json({ name: operation }),
      videoResult(uri),
      new Response(Uint8Array.of(4, 5, 6), { headers: { "content-type": "video/mp4" } }),
    ]);
    const output = await video({
      references: [{ id: "source" }],
      options: { aspect_ratio: "16:9", duration: 8, resolution: "1920x1080" },
    });
    expect(requests.map(({ url, method }) => [method, url])).toEqual([
      ["POST", baseUrl + "/models/" + videoModel + ":predictLongRunning"],
      ["GET", baseUrl + "/" + operation],
      ["GET", uri],
    ]);
    for (const request of requests) expect(request.headers.get("x-goog-api-key")).toBe(key);
    expect(await requests[0].json()).toEqual({
      instances: [
        {
          prompt: "A moonlit boat",
          referenceImages: [
            {
              image: { bytesBase64Encoded: "AQID", mimeType: "image/webp" },
              referenceType: "asset",
            },
          ],
        },
      ],
      parameters: { sampleCount: 1, durationSeconds: 8, aspectRatio: "16:9", resolution: "1080p" },
    });
    expect(output).toEqual([{ asset: { id: "asset-1", mimeType: "video/mp4", byteLength: 3 } }]);
    expect([...savedAssets[0].bytes]).toEqual([4, 5, 6]);
  });

  it("does not send API credentials on a signed storage redirect", async () => {
    const { video, requests } = await mediaFixture(
      [
        videoResult(DEFAULT_GOOGLE_BASE_URL + "/files/result:download"),
        Response.redirect("https://storage.googleapis.com/example/video", 302),
        new Response(Uint8Array.of(4)),
      ],
      DEFAULT_GOOGLE_BASE_URL,
    );
    await video();
    expect(requests[1].redirect).toBe("manual");
    expect(requests[2].headers.has("x-goog-api-key")).toBe(false);
    expect(await requests[0].json()).toMatchObject({ parameters: { sampleCount: 1 } });
    expect(requests[2].url).toBe("https://storage.googleapis.com/example/video");
  });

  it("rejects untrusted download locations and invalid operation paths", async () => {
    const { video, requests } = await mediaFixture([
      videoResult("https://another.invalid/output"),
      Response.json({ name: "models/../operations/unknown" }),
    ]);
    await expect(video()).rejects.toMatchObject({ kind: "server" });
    await expect(video()).rejects.toMatchObject({ kind: "server" });
    expect(requests).toHaveLength(2);
  });

  it("rejects unsupported settings and references before submitting a request", async () => {
    const { image, video, requests } = await mediaFixture([]);
    await expect(image({ options: { count: 2 } })).rejects.toMatchObject({
      kind: "invalid-request",
    });
    await expect(image({ references: [{ id: "document" }] })).rejects.toMatchObject({
      kind: "invalid-request",
    });
    await expect(
      video({ model: "veo-3.0-generate-001", references: [{ id: "source" }] }),
    ).rejects.toMatchObject({ kind: "invalid-request" });
    await expect(video({ options: { duration: 7 } })).rejects.toMatchObject({
      kind: "invalid-request",
    });
    expect(requests).toHaveLength(0);
  });

  it("stops polling on cancellation and avoids submitting a cancelled follow-up", async () => {
    const { video, image, requests, controller } = await mediaFixture([
      Response.json({ name: "operations/job-2" }),
      () => {
        controller.abort();
        return Response.json({ done: false });
      },
    ]);
    await expect(video()).rejects.toMatchObject({ kind: "aborted" });
    await expect(image()).rejects.toMatchObject({ kind: "aborted" });
    expect(requests).toHaveLength(2);
  });
});
