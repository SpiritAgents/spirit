import { describe, expect, it } from "vitest";

import { buildModelPickerLabels } from "./labels.js";
import { buildModelCatalogDetailFields, modelHasCatalogDetail } from "./model-catalog-detail.js";

const labels = buildModelPickerLabels((key, options) =>
  options?.value ? `${key} ${options.value}` : key,
);

describe("catalog price details", () => {
  it("shows a single threshold for a partial long-context tier and keeps image input in the base rates", () => {
    const fields = buildModelCatalogDetailFields({
      labels,
      pricing: {
        inputPerTokenUsd: "0.000002",
        imageInputPerTokenUsd: "0.0000015",
        longContextPricing: {
          thresholdTokens: 200000,
          inputPerTokenUsd: "0.000004",
          cachedInputPerTokenUsd: "0.000001",
        },
      },
    });
    expect(fields).toMatchObject([
      { label: labels.detailInput, value: "$2.00 / M tokens" },
      { label: labels.detailImageInput, value: "$1.50 / M tokens" },
      { heading: true, label: `${labels.detailLongContext} (>200K)` },
      { label: labels.detailInput, value: "$4.00 / M tokens" },
      { label: labels.detailCachedInput, value: "$1.00 / M tokens" },
    ]);
  });

  it("opens tier-only details and labels image rates with quality and resolution", () => {
    const catalogEntry = {
      id: "image-model",
      pricing: {
        imagePricingTiers: [
          { quality: "medium", resolution: "1.5k", priceUsd: "0.035" },
          { resolution: "2K", priceUsd: "0.06" },
        ],
      },
    };
    expect(modelHasCatalogDetail(catalogEntry)).toBe(true);
    expect(buildModelCatalogDetailFields({ labels, catalogEntry })).toMatchObject([
      {
        label: `${labels.detailImageQuality("medium")} · 1.5K`,
        value: labels.detailPerImage("$0.035"),
      },
      { label: "2K", value: labels.detailPerImage("$0.06") },
    ]);
  });

  it("keeps zero prices and distinguishes per-minute from per-second rates", () => {
    expect(
      buildModelCatalogDetailFields({
        labels,
        pricing: {
          imagePerUnitUsd: "0",
          pricePerMinuteUsd: "0.5",
          videoDurationPricing: [{ resolution: "default", costPerSecondUsd: "0.125" }],
        },
      }),
    ).toMatchObject([
      { label: labels.detailImage, value: "$0" },
      { label: labels.detailPerMinute, value: "$0.50 / min" },
      { label: labels.detailVideo, value: labels.detailVideoPerSecond("$0.125") },
    ]);
  });
});
