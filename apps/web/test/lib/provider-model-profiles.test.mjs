import assert from "node:assert/strict";
import { test } from "vitest";

import {
  buildNeutralPickerModels,
  pickerModelsForThread,
  toProviderEntryMetas,
} from "@/lib/provider-model-profiles";

test("thread options only affect the matching model in that conversation", () => {
  const models = ["one", "two"].map((providerId) => ({
    providerId,
    name: "shared",
    effort: "low",
    thinkingEnabled: true,
    serviceTier: "standard",
  }));
  const selected = pickerModelsForThread(models, {
    providerId: "two",
    name: "shared",
    options: { effort: "high", thinkingEnabled: false },
  });
  assert.deepEqual(selected, [models[0], { ...models[1], effort: "high", thinkingEnabled: false }]);
  assert.equal(pickerModelsForThread(models, undefined)[1].effort, "low");
});

test("buildNeutralPickerModels excludes unavailable instances by default and includes them when requested", () => {
  const instances = [
    {
      id: "provider-ready",
      extensionId: "built-in/ready",
      provider: "ready",
      label: "Ready Provider",
      contribution: { capabilities: ["chat"] },
      enabled: true,
      status: "ready",
      credentialsConfigured: true,
      configErrors: [],
      models: [
        {
          name: "ready-model",
          inCatalog: true,
          isManual: false,
          preferences: {
            effort: "high",
            thinkingEnabled: false,
            serviceTier: "fast",
            mode: "pro",
          },
          profileSource: "catalog",
          profile: {
            name: "ready-model",
            displayName: "Ready Model",
            capabilities: ["languageModel"],
            contextLength: 128_000,
            outputLimit: 16_384,
            effort: { values: ["low", "high"], default: "low" },
            thinking: { switchable: true, defaultState: "on" },
            serviceTiers: [{ id: "default" }, { id: "fast" }],
            modes: ["standard", "pro"],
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
      credentialsConfigured: true,
      unavailableReason: "extension-disabled",
      configErrors: [],
      models: [
        {
          name: "disabled-model",
          inCatalog: false,
          isManual: true,
          profileSource: "user",
          profile: {
            name: "disabled-model",
            capabilities: ["languageModel"],
          },
        },
      ],
    },
  ];

  const visibleModels = buildNeutralPickerModels(instances);
  assert.deepEqual(
    visibleModels.map((model) => model.ref),
    [{ providerId: "provider-ready", name: "ready-model" }],
  );
  assert.equal(visibleModels[0].displayName, "Ready Model");
  assert.equal(visibleModels[0].inCatalog, true);
  assert.equal(visibleModels[0].isManual, false);
  assert.equal(visibleModels[0].effort, "high");
  assert.equal(visibleModels[0].thinkingEnabled, false);
  assert.equal(visibleModels[0].serviceTier, "fast");
  assert.equal(visibleModels[0].mode, "pro");
  assert.deepEqual(visibleModels[0].profile?.effort, {
    values: ["low", "high"],
    default: "low",
  });
  assert.deepEqual(visibleModels[0].profile?.thinking, {
    switchable: true,
    defaultState: "on",
  });

  const allModels = buildNeutralPickerModels(instances, {
    includeUnavailable: true,
  });
  assert.deepEqual(
    allModels.map((model) => model.ref),
    [
      { providerId: "provider-ready", name: "ready-model" },
      { providerId: "provider-disabled", name: "disabled-model" },
    ],
  );
  assert.equal(allModels[1].inCatalog, false);
  assert.equal(allModels[1].isManual, true);

  assert.deepEqual(buildNeutralPickerModels([]), []);
  assert.deepEqual(buildNeutralPickerModels(undefined), []);
});

test("the composer accepts chat, manual chat endpoints and active operations while settings show the full catalog", () => {
  const model = (name, capabilities, isManual = false) => ({
    name,
    isManual,
    inCatalog: !isManual,
    ...(capabilities ? { profile: { name, capabilities } } : {}),
  });
  const instance = {
    id: "ready",
    status: "ready",
    enabled: true,
    credentialsConfigured: true,
    configErrors: [],
    contribution: { capabilities: ["chat"] },
    modelCapabilities: [{ id: "draw", displayName: "Draw" }],
    models: [
      model("conversation", ["languageModel", "image"]),
      {
        ...model("manual", undefined, true),
        manualProfile: { displayName: "My Model", contextLength: 8096 },
      },
      model("illustrator", ["draw"]),
      model("other-operation", ["motion"]),
      model("image-input", ["image"]),
      model("no-operation", [], true),
      model("unknown"),
    ],
  };
  const names = (entry) => buildNeutralPickerModels([entry]).map(({ name }) => name);
  const manual = buildNeutralPickerModels([instance])[1];
  assert.equal(manual.displayName, "My Model");
  assert.equal(manual.contextLength, 8096);
  assert.deepEqual(names(instance), ["conversation", "manual", "illustrator"]);
  assert.deepEqual(names({ ...instance, modelCapabilities: [] }), ["conversation", "manual"]);
  assert.deepEqual(names({ ...instance, credentialsConfigured: false }), []);
  assert.deepEqual(names({ ...instance, configErrors: ["Missing endpoint"] }), []);
  assert.deepEqual(
    buildNeutralPickerModels([instance], { includeUnavailable: true }).map(({ name }) => name),
    instance.models.map(({ name }) => name),
  );
});

test("toProviderEntryMetas resolves contribution metadata by extension and provider id", () => {
  const catalog = [
    {
      extensionId: "ext/a",
      providerId: "shared",
      displayName: "Provider A",
      iconDataUrl: "data:image/svg+xml,<svg/>",
      iconMonochrome: true,
    },
    {
      extensionId: "ext/b",
      providerId: "shared",
      displayName: "Provider B",
      iconDataUrl: "data:image/svg+xml,<svg id='b'/>",
      iconMonochrome: false,
    },
  ];
  const instances = [
    {
      id: "inst-b",
      extensionId: "ext/b",
      provider: "shared",
      label: "Custom B",
      enabled: true,
      status: "ready",
      configErrors: [],
      models: [],
    },
  ];

  assert.deepEqual(toProviderEntryMetas(instances, catalog), [
    {
      id: "inst-b",
      label: "Custom B",
      displayName: "Provider B",
      iconDataUrl: "data:image/svg+xml,<svg id='b'/>",
      iconMonochrome: false,
      status: "ready",
    },
  ]);
  assert.deepEqual(toProviderEntryMetas([], catalog), []);
});
