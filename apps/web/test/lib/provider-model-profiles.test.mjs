import assert from "node:assert/strict";
import { test } from "vitest";

import { buildNeutralPickerModels } from "@/lib/provider-model-profiles";

test("buildNeutralPickerModels excludes unavailable instances without leaking them from snapshot.config.models", () => {
  const instances = [
    {
      id: "provider-ready",
      extensionId: "built-in/ready",
      provider: "ready",
      label: "Ready Provider",
      enabled: true,
      status: "ready",
      configErrors: [],
      models: [
        {
          name: "ready-model",
          selection: { name: "ready-model" },
          profileSource: "catalog",
          delisted: false,
          profile: {
            name: "ready-model",
            capabilities: ["languageModel"],
          },
        },
      ],
    },
    {
      id: "provider-disabled",
      extensionId: "built-in/disabled",
      provider: "disabled",
      label: "Disabled Provider",
      enabled: true,
      status: "unavailable",
      unavailableReason: "extension-disabled",
      configErrors: [],
      models: [
        {
          name: "disabled-model",
          selection: { name: "disabled-model" },
          profileSource: "catalog",
          delisted: false,
          profile: {
            name: "disabled-model",
            capabilities: ["languageModel"],
          },
        },
      ],
    },
  ];

  const snapshotModels = [
    {
      providerId: "provider-ready",
      ref: { providerId: "provider-ready", name: "ready-model" },
      name: "ready-model",
      apiBase: "https://ready.example/v1",
    },
    {
      providerId: "provider-disabled",
      ref: { providerId: "provider-disabled", name: "disabled-model" },
      name: "disabled-model",
      apiBase: "https://disabled.example/v1",
    },
  ];

  const visibleModels = buildNeutralPickerModels(instances, snapshotModels);
  assert.deepEqual(
    visibleModels.map((model) => model.ref),
    [{ providerId: "provider-ready", name: "ready-model" }],
  );

  const allModels = buildNeutralPickerModels(instances, snapshotModels, {
    includeUnavailable: true,
  });
  assert.deepEqual(
    allModels.map((model) => model.ref),
    [
      { providerId: "provider-ready", name: "ready-model" },
      { providerId: "provider-disabled", name: "disabled-model" },
    ],
  );
});
