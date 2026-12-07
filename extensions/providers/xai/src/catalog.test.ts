import assert from "node:assert/strict";
import { describe, it } from "vitest";

import {
  isXaiImageGenerationModelName,
  isXaiMediaOnlyModelName,
  isXaiVideoGenerationModelName,
  parseXaiCatalogModelEntry,
  parseXaiCatalogPayload,
} from "./catalog.js";

const SAMPLE_XAI_CATALOG_PAYLOAD = {
  object: "list",
  data: [
    {
      id: "grok-4.20-0309-reasoning",
      aliases: ["grok-4.20", "grok-4.20-reasoning"],
      context_length: 1_000_000,
      created: 1773014400,
      object: "model",
      owned_by: "xai",
      prompt_text_token_price: 12500,
      cached_prompt_text_token_price: 2000,
      prompt_image_token_price: 12500,
      completion_text_token_price: 25000,
      prompt_text_token_price_long_context: 25000,
      cached_prompt_text_token_price_long_context: 4000,
      completion_text_token_price_long_context: 50000,
      long_context_threshold: 200_000,
    },
    {
      id: "grok-4.3",
      aliases: ["grok-4.3-latest"],
      context_length: 1_000_000,
      created: 1776384000,
      object: "model",
      owned_by: "xai",
      prompt_text_token_price: 12500,
      cached_prompt_text_token_price: 2000,
      prompt_image_token_price: 12500,
      completion_text_token_price: 25000,
      prompt_text_token_price_long_context: 25000,
      cached_prompt_text_token_price_long_context: 4000,
      completion_text_token_price_long_context: 50000,
      long_context_threshold: 200_000,
      capabilities: {
        reasoning_effort: ["none", "low", "medium", "high", "xhigh"],
        default_reasoning_effort: "low",
      },
    },
    {
      id: "grok-4.5",
      aliases: ["grok-4.5-latest"],
      context_length: 500_000,
      created: 1782691200,
      object: "model",
      owned_by: "xai",
      prompt_text_token_price: 20000,
      cached_prompt_text_token_price: 3000,
      prompt_image_token_price: 20000,
      completion_text_token_price: 60000,
      prompt_text_token_price_long_context: 40000,
      cached_prompt_text_token_price_long_context: 6000,
      completion_text_token_price_long_context: 120000,
      long_context_threshold: 200_000,
      capabilities: {
        reasoning_effort: ["low", "medium", "high", "xhigh"],
        default_reasoning_effort: "high",
      },
    },
    {
      id: "grok-imagine-image",
      aliases: ["grok-imagine-image-2026-03-02"],
      context_length: 16_000,
      created: 1769558400,
      object: "model",
      owned_by: "xai",
      image_price: 200_000_000,
    },
    {
      id: "grok-imagine-image-2.0",
      aliases: [],
      context_length: 64_000,
      created: 1786147200,
      object: "model",
      owned_by: "xai",
      image_price: 600_000_000,
      pricing: [
        { quality: "low", resolution: "1k", price_per_image: 400_000_000 },
        { quality: "low", resolution: "2k", price_per_image: 600_000_000 },
        { quality: "low", resolution: "1.5k", price_per_image: 500_000_000 },
        { quality: "medium", resolution: "1k", price_per_image: 600_000_000 },
        { quality: "medium", resolution: "2k", price_per_image: 800_000_000 },
        { quality: "medium", resolution: "1.5k", price_per_image: 700_000_000 },
      ],
    },
    {
      id: "grok-imagine-video",
      aliases: [],
      created: 1769558400,
      object: "model",
      owned_by: "xai",
    },
    {
      id: "grok-imagine-video-1.5",
      aliases: ["grok-imagine-video-1.5-preview"],
      created: 1779840000,
      object: "model",
      owned_by: "xai",
    },
  ],
};

describe("SpaceXSI dynamic catalog metadata parser", () => {
  it("lists both language and image-generation models while omitting video-generation models", () => {
    const models = parseXaiCatalogPayload(SAMPLE_XAI_CATALOG_PAYLOAD);
    assert.deepEqual(
      models.map((model) => model.name),
      [
        "grok-4.20-0309-reasoning",
        "grok-4.3",
        "grok-4.5",
        "grok-imagine-image",
        "grok-imagine-image-2.0",
      ],
    );

    const grok420 = models[0]!;
    assert.deepEqual(grok420.capabilities, ["languageModel", "image"]);
    assert.equal(grok420.contextLength, 1_000_000);
    assert.equal(grok420.effort, undefined);
    assert.deepEqual(grok420.serviceTiers, [{ id: "default" }, { id: "priority" }]);
    assert.deepEqual(grok420.pricing, {
      inputPerTokenUsd: "0.00000125",
      outputPerTokenUsd: "0.0000025",
      cachedInputPerTokenUsd: "0.0000002",
      additionalPricing: {
        prompt_image_tokens: "$1.25 / M tokens",
        long_context_input: "$2.50 / M tokens (>200K)",
        long_context_cached_input: "$0.40 / M tokens (>200K)",
        long_context_output: "$5.00 / M tokens (>200K)",
      },
    });

    const grok43 = models[1]!;
    assert.deepEqual(grok43.effort, {
      values: ["none", "low", "medium", "high", "xhigh"],
      default: "low",
    });

    const grok45 = models[2]!;
    assert.equal(grok45.contextLength, 500_000);
    assert.deepEqual(grok45.effort, {
      values: ["low", "medium", "high", "xhigh"],
      default: "high",
    });
    assert.deepEqual(grok45.pricing, {
      inputPerTokenUsd: "0.000002",
      outputPerTokenUsd: "0.000006",
      cachedInputPerTokenUsd: "0.0000003",
      additionalPricing: {
        prompt_image_tokens: "$2.00 / M tokens",
        long_context_input: "$4.00 / M tokens (>200K)",
        long_context_cached_input: "$0.60 / M tokens (>200K)",
        long_context_output: "$12.00 / M tokens (>200K)",
      },
    });
  });

  it("parses image-generation model metadata without language-model knowledge leakage", () => {
    const basicImage = parseXaiCatalogModelEntry(SAMPLE_XAI_CATALOG_PAYLOAD.data[3]);
    assert.deepEqual(basicImage, {
      name: "grok-imagine-image",
      capabilities: ["imageGeneration"],
      contextLength: 16_000,
      pricing: {
        imagePerUnitUsd: "0.02",
      },
    });

    const tieredImage = parseXaiCatalogModelEntry(SAMPLE_XAI_CATALOG_PAYLOAD.data[4]);
    assert.deepEqual(tieredImage, {
      name: "grok-imagine-image-2.0",
      capabilities: ["imageGeneration"],
      contextLength: 64_000,
      pricing: {
        imagePerUnitUsd: "0.06",
        additionalPricing: {
          image_low_1k: "0.04",
          "image_low_1.5k": "0.05",
          image_low_2k: "0.06",
          image_medium_1k: "0.06",
          "image_medium_1.5k": "0.07",
          image_medium_2k: "0.08",
        },
      },
    });
    assert.deepEqual(Object.keys(tieredImage?.pricing?.additionalPricing ?? {}), [
      "image_low_1k",
      "image_low_1.5k",
      "image_low_2k",
      "image_medium_1k",
      "image_medium_1.5k",
      "image_medium_2k",
    ]);

    const listed = parseXaiCatalogPayload(SAMPLE_XAI_CATALOG_PAYLOAD);
    assert.deepEqual(
      listed.map((model) => model.name),
      [
        "grok-4.20-0309-reasoning",
        "grok-4.3",
        "grok-4.5",
        "grok-imagine-image",
        "grok-imagine-image-2.0",
      ],
    );
    assert.equal(parseXaiCatalogModelEntry(SAMPLE_XAI_CATALOG_PAYLOAD.data[5]), undefined);
  });

  it("handles minimal entries, invalid effort tokens, and deduplication safely", () => {
    const models = parseXaiCatalogPayload({
      data: [
        { id: "grok-4" },
        { id: "grok-4" },
        {
          id: "grok-text-only",
          context_length: 128_000.9,
          prompt_text_token_price: 0,
          completion_text_token_price: 5_000,
          capabilities: {
            reasoning_effort: ["default", "LOW", "low", "unknown", "xhigh"],
            default_reasoning_effort: "high",
          },
        },
      ],
    });

    assert.equal(models.length, 2);
    assert.deepEqual(models[0], {
      name: "grok-4",
      capabilities: ["languageModel"],
      serviceTiers: [{ id: "default" }, { id: "priority" }],
    });
    assert.deepEqual(models[1], {
      name: "grok-text-only",
      capabilities: ["languageModel"],
      contextLength: 128_000,
      effort: {
        values: ["low", "xhigh"],
      },
      serviceTiers: [{ id: "default" }, { id: "priority" }],
      pricing: {
        inputPerTokenUsd: "0",
        outputPerTokenUsd: "0.0000005",
      },
    });

    assert.equal(isXaiImageGenerationModelName("grok-imagine-image-2.0"), true);
    assert.equal(isXaiImageGenerationModelName("grok-imagine-video-1.5"), false);
    assert.equal(isXaiVideoGenerationModelName("grok-imagine-video-1.5-lite"), true);
    assert.equal(isXaiMediaOnlyModelName("grok-imagine-image-2.0"), true);
    assert.equal(isXaiMediaOnlyModelName("grok-imagine-video-1.5-lite"), true);
    assert.equal(isXaiMediaOnlyModelName("grok-4.7"), false);
  });

  it("ignores zero long-context rates, zero long-context thresholds, and zero image-token rates", () => {
    const models = parseXaiCatalogPayload({
      data: [
        {
          id: "grok-standard-only",
          context_length: 256_000,
          prompt_text_token_price: 10_000,
          completion_text_token_price: 20_000,
          prompt_image_token_price: 0,
          prompt_text_token_price_long_context: 0,
          cached_prompt_text_token_price_long_context: 0,
          completion_text_token_price_long_context: 0,
          long_context_threshold: 0,
        },
        {
          id: "grok-disabled-threshold",
          context_length: 256_000,
          prompt_text_token_price: 10_000,
          completion_text_token_price: 20_000,
          prompt_text_token_price_long_context: 25_000,
          long_context_threshold: 0,
        },
      ],
    });

    assert.deepEqual(models[0], {
      name: "grok-standard-only",
      capabilities: ["languageModel"],
      contextLength: 256_000,
      serviceTiers: [{ id: "default" }, { id: "priority" }],
      pricing: {
        inputPerTokenUsd: "0.000001",
        outputPerTokenUsd: "0.000002",
      },
    });
    assert.deepEqual(models[1]?.pricing, {
      inputPerTokenUsd: "0.000001",
      outputPerTokenUsd: "0.000002",
    });
  });
});
