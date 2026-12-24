import { expect, it, vi } from "vitest";
import {
  validateModelCapabilityOptions,
  type JsonObject,
  type ProviderConfigSchema,
} from "@spiritagent/provider";
import { modelOptions } from "./options.js";
import { bindVideoGeneration } from "./provider.js";

it("keeps discovery constraints and the provider boundary in sync before dispatch", async () => {
  const signal = new AbortController().signal;
  const references = [{ id: "first" }, { id: "second" }];
  const base = { model: "studio", prompt: "Draw a tree", signal, references };
  const items = [{ asset: { id: "output" } }];
  const generate = vi.fn(async () => ({ videos: items }));
  const operation = bindVideoGeneration({ generate });
  const definition = {
    id: "videoGeneration",
    optionsSchema: modelOptions.videoGeneration as ProviderConfigSchema,
  };
  const invalid: JsonObject[] = [
    { duration: 3 },
    { duration: 4.5 },
    { duration: 16 },
    { resolution: "" },
    { resolution: " \t\n" },
    { aspect_ratio: "  " },
    { aspect_ratio: 42 },
  ];
  for (const options of invalid) {
    expect(() => validateModelCapabilityOptions(definition, options)).toThrow();
    await expect(operation.invoke({ ...base, options })).rejects.toThrow();
  }
  expect(generate).not.toHaveBeenCalled();
  const options = { duration: 7, resolution: " 720p ", aspect_ratio: " 16:9 " };
  validateModelCapabilityOptions(definition, options);
  expect(await operation.invoke({ ...base, options })).toEqual(items);
  expect(generate).toHaveBeenCalledWith(
    expect.objectContaining({
      model: base.model,
      prompt: base.prompt,
      signal,
      referenceImages: references,
      durationSeconds: 7,
      resolution: "720p",
      aspectRatio: "16:9",
    }),
  );
});
