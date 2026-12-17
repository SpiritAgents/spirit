import assert from "node:assert/strict";
import { it } from "vitest";

import { parseMistralCatalogPayload } from "./extension.js";

it("filters non-chat models, maps vision and metadata, deduplicates, and sorts by name", () => {
  const profiles = parseMistralCatalogPayload({
    data: [
      null,
      { id: "   ", capabilities: { completion_chat: true } },
      {
        id: "example-embed",
        name: "Example Embed",
        capabilities: { completion_chat: false },
      },
      {
        id: "example-no-caps",
        name: "No Capabilities",
      },
      {
        id: "example-vision",
        name: "Example Vision",
        description: "Multimodal chat model",
        max_context_length: 128000.9,
        capabilities: { completion_chat: true, vision: true },
      },
      {
        id: " example-chat ",
        name: "Example Chat",
        description: "   ",
        max_context_length: -10,
        capabilities: { completion_chat: true, vision: false },
      },
      {
        id: "example-chat",
        name: "Duplicate Should Be Ignored",
        max_context_length: 64000,
        capabilities: { completion_chat: true, vision: true },
      },
    ],
  });

  assert.deepEqual(
    profiles.map((p) => p.name),
    ["example-chat", "example-vision"],
  );

  const chat = profiles[0]!;
  assert.equal(chat.displayName, "Example Chat");
  assert.equal(chat.description, undefined);
  assert.equal(chat.contextLength, undefined);
  assert.deepEqual(chat.capabilities, ["languageModel"]);

  const vision = profiles[1]!;
  assert.equal(vision.displayName, "Example Vision");
  assert.equal(vision.description, "Multimodal chat model");
  assert.equal(vision.contextLength, 128000);
  assert.deepEqual(vision.capabilities, ["languageModel", "image"]);
});
