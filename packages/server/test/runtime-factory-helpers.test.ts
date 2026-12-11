import assert from "node:assert/strict";
import { describe, it } from "vitest";

import type { ExtensionSpiritConfigFile } from "@spiritagent/config/provider-config";
import type { ProviderMessage } from "@spiritagent/provider";

import { resolveRuntimeAttribution } from "../src/runtime-factory/instructions-assembly.js";
import {
  createRuntimeMediaGenerators,
  type MediaGeneratorProviderRuntime,
} from "../src/runtime-factory/media-generators.js";
import { allowMessageAssets } from "../src/runtime-factory/provider-binding.js";

describe("runtime-factory extracted helpers", () => {
  it("allowMessageAssets rewrites absolute file assets and releases handles cleanly", () => {
    const allowed: string[] = [];
    let released = 0;

    const messages: ProviderMessage[] = [
      {
        role: "user",
        content: [
          { type: "text", text: "inspect" },
          { type: "image", asset: { id: "/abs/image.png", mimeType: "image/png" } },
          { type: "image", asset: { id: "relative/image.png" } },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "tc-1",
            toolName: "read_file",
            output: [{ type: "image", asset: { id: "/abs/tool-img.jpg" } }],
          },
        ],
      },
    ];

    const bound = allowMessageAssets(messages, (input) => {
      allowed.push(input.filePath);
      return {
        id: `scoped://${allowed.length}`,
        release: () => {
          released += 1;
        },
      };
    });

    assert.deepEqual(allowed, ["/abs/image.png", "/abs/tool-img.jpg"]);
    const userMsg = bound.messages[0];
    assert.equal(userMsg?.role, "user");
    if (userMsg?.role === "user") {
      const part1 = userMsg.content[1];
      const part2 = userMsg.content[2];
      assert.equal(part1?.type === "image" ? part1.asset?.id : undefined, "scoped://1");
      assert.equal(part2?.type === "image" ? part2.asset?.id : undefined, "relative/image.png");
    }
    const toolMsg = bound.messages[1];
    assert.equal(toolMsg?.role, "tool");
    if (toolMsg?.role === "tool") {
      const out = toolMsg.content[0]?.output;
      assert.ok(Array.isArray(out));
      const outPart = out[0];
      assert.equal(outPart?.type === "image" ? outPart.asset?.id : undefined, "scoped://2");
    }

    assert.equal(released, 0);
    bound.release();
    assert.equal(released, 2);
  });

  it("createRuntimeMediaGenerators throws when models are unconfigured and releases reference assets", async () => {
    let released = 0;
    let config: ExtensionSpiritConfigFile = { schemaVersion: 1, providers: [] };

    const runtime: MediaGeneratorProviderRuntime = {
      readExtensionConfigOrEmpty: async () => config,
      registry: {
        generateImage: (async () => ({
          images: [{ asset: { id: "img-out-1", mimeType: "image/png" } }],
        })) as unknown as MediaGeneratorProviderRuntime["registry"]["generateImage"],
        generateVideo: (async () => ({
          videos: [],
        })) as unknown as MediaGeneratorProviderRuntime["registry"]["generateVideo"],
      },
      assets: {
        allowRequestAsset: () => ({
          id: "ref-handle-1",
          release: () => {
            released += 1;
          },
        }),
      },
    };

    const generators = createRuntimeMediaGenerators(runtime);
    await assert.rejects(
      generators.generateImage({ prompt: "draw a square", size: "1024x1024" }),
      /No image generation model configured/,
    );
    await assert.rejects(
      generators.generateVideo({ prompt: "animate a square" }),
      /No video generation model configured/,
    );

    config = {
      schemaVersion: 1,
      providers: [],
      imageGenerationModel: { providerId: "inst-1", name: "img-model" },
      videoGenerationModel: { providerId: "inst-1", name: "vid-model" },
    };

    const imgOutput = await generators.generateImage({
      prompt: "draw a square",
      size: "1024x1024",
      referenceImages: [{ path: "/abs/ref.png", mediaType: "image/png" }],
    });
    assert.equal(released, 1);
    assert.match(imgOutput.summaryText ?? "", /\[generated image\]/);
    assert.match(imgOutput.summaryText ?? "", /model: img-model/);

    const vidOutput = await generators.generateVideo({ prompt: "animate" });
    assert.equal(vidOutput.summaryText, "No videos were generated.");
  });

  it("resolveRuntimeAttribution respects dream-collector and host kind defaults", () => {
    const emptyConfig: ExtensionSpiritConfigFile = { schemaVersion: 1, providers: [] };
    assert.equal(
      resolveRuntimeAttribution(emptyConfig, { isDreamCollector: true, hostKind: "desktop" }),
      undefined,
    );
    assert.deepEqual(
      resolveRuntimeAttribution(emptyConfig, { isDreamCollector: false, hostKind: "desktop" }),
      { commitEnabled: true, prEnabled: true },
    );
    assert.deepEqual(
      resolveRuntimeAttribution(emptyConfig, { isDreamCollector: false, hostKind: "cli" }),
      { commitEnabled: false, prEnabled: false },
    );
  });
});
