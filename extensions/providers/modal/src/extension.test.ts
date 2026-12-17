import assert from "node:assert/strict";
import { it } from "vitest";

import { parseModalCatalogPayload } from "./extension.js";

it("maps deployment IDs, modalities, context/output limits, reasoning efforts, and deduplicates", () => {
  const profiles = parseModalCatalogPayload({
    data: [
      null,
      { id: "   " },
      {
        id: "endpoint-multimodal.example",
        base_model_id: "org/underlying-model",
        name: "Multimodal Endpoint",
        context_length: 200000.7,
        max_output_length: 16384.2,
        input_modalities: ["text", "image", "video", "image"],
        reasoning_options: [
          { type: "budget", values: ["1024"] },
          { type: "effort", values: ["low", "MEDIUM", "high", "low", "not-a-token"] },
        ],
      },
      {
        id: "endpoint-text-only.example",
        name: "Text Only Endpoint",
        context_length: 0,
        max_output_length: -5,
        input_modalities: ["text"],
        reasoning_options: [{ type: "effort", values: ["invalid-only"] }],
      },
      {
        id: "endpoint-multimodal.example",
        name: "Duplicate Should Be Ignored",
      },
    ],
  });

  assert.equal(profiles.length, 2);

  const multimodal = profiles[0]!;
  assert.equal(multimodal.name, "endpoint-multimodal.example");
  assert.equal(multimodal.displayName, "Multimodal Endpoint");
  assert.equal(multimodal.contextLength, 200000);
  assert.equal(multimodal.outputLimit, 16384);
  assert.deepEqual(multimodal.capabilities, ["languageModel", "image", "video"]);
  assert.deepEqual(multimodal.effort, { values: ["low", "medium", "high"] });

  const textOnly = profiles[1]!;
  assert.equal(textOnly.name, "endpoint-text-only.example");
  assert.equal(textOnly.displayName, "Text Only Endpoint");
  assert.equal(textOnly.contextLength, undefined);
  assert.equal(textOnly.outputLimit, undefined);
  assert.deepEqual(textOnly.capabilities, ["languageModel"]);
  assert.equal(textOnly.effort, undefined);
});
