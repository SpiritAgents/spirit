import assert from "node:assert/strict";
import { test } from "vitest";

import { buildModelSecretKeyPresence } from "../../../../packages/sessions/dist/host/provider-api-key.js";

const openAiProviderId = "openai";
const anthropicProviderId = "anthropic";

test("buildModelSecretKeyPresence reads each provider once", () => {
  const providerReads = [];

  const presence = buildModelSecretKeyPresence(
    [
      { providerId: openAiProviderId, name: "a" },
      { providerId: openAiProviderId, name: "b" },
      { providerId: anthropicProviderId, name: "c" },
      { providerId: "custom-local", name: "legacy-only" },
    ],
    (providerId) => {
      providerReads.push(providerId);
      return providerId === openAiProviderId;
    },
  );

  assert.deepEqual(providerReads, [openAiProviderId, anthropicProviderId, "custom-local"]);
  assert.equal(presence["openai::a"], true);
  assert.equal(presence["openai::b"], true);
  assert.equal(presence["anthropic::c"], false);
  assert.equal(presence["custom-local::legacy-only"], false);
});
