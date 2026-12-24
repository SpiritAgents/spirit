import { expect, it, vi } from "vitest";
import {
  validateModelCapabilityOptions,
  type JsonObject,
  type ProviderConfigSchema,
} from "@spiritagent/provider";
import { modelOptions } from "./options.js";
import { bindImageGeneration } from "./provider.js";

it("keeps discovery constraints and the provider boundary in sync before dispatch", async () => {
  const signal = new AbortController().signal;
  const references = [{ id: "first" }, { id: "second" }];
  const base = { model: "studio", prompt: "Draw a tree", signal, references };
  const items = [{ asset: { id: "output" } }];
  const generate = vi.fn(async () => ({ images: items }));
  const operation = bindImageGeneration({ generate });
  const definition = {
    id: "imageGeneration",
    optionsSchema: modelOptions.imageGeneration as ProviderConfigSchema,
  };
  const invalid: JsonObject[] = [
    { count: 0 },
    { count: 1.5 },
    { count: 11 },
    { size: "wide" },
    { output_format: "unknown" },
    { aspect_ratio: " \t\n" },
  ];
  for (const options of invalid) {
    expect(() => validateModelCapabilityOptions(definition, options)).toThrow();
    await expect(operation.invoke({ ...base, options })).rejects.toThrow();
  }
  expect(generate).not.toHaveBeenCalled();
  const options = {
    size: "1536x1024",
    count: 2,
    output_format: "webp",
    response_format: "b64_json",
    aspect_ratio: " 3:2 ",
  };
  validateModelCapabilityOptions(definition, options);
  expect(await operation.invoke({ ...base, options })).toEqual(items);
  expect(generate).toHaveBeenCalledWith(
    expect.objectContaining({
      model: base.model,
      prompt: base.prompt,
      signal,
      referenceImages: references,
      size: "1536x1024",
      count: 2,
      outputFormat: "webp",
      responseFormat: "b64_json",
      aspectRatio: "3:2",
    }),
  );
});
