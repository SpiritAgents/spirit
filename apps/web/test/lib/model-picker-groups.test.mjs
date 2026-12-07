import assert from "node:assert/strict";
import { test } from "vitest";

import { groupModelsForPicker } from "@spiritagent/ui/model-picker";

const CATALOG_ROWS = [
  { id: "provider-a", label: "Provider Alpha" },
  { id: "provider-b", label: "Provider Beta" },
  { id: "provider-c", label: "Provider Gamma" },
];

function model(providerId, name) {
  return {
    providerId,
    name,
    apiBase: "https://example.com/v1",
    ref: { providerId, name },
  };
}

test("groupModelsForPicker orders groups by the catalog rows and labels them", () => {
  const groups = groupModelsForPicker(
    [model("provider-c", "gamma-1"), model("provider-a", "alpha-1"), model("provider-b", "beta-1")],
    undefined,
    undefined,
    CATALOG_ROWS,
  );

  assert.deepEqual(
    groups.map((group) => `${group.providerId}:${group.label}`),
    ["provider-a:Provider Alpha", "provider-b:Provider Beta", "provider-c:Provider Gamma"],
  );
});

test("groupModelsForPicker sorts unknown providers last and prefers instance labels", () => {
  const groups = groupModelsForPicker(
    [model("my-lab", "local-model"), model("provider-a", "alpha-1")],
    undefined,
    [{ id: "my-lab", label: "Lab LLM", apiBase: "http://192.168.1.10:8000/v1" }],
    CATALOG_ROWS,
  );

  assert.deepEqual(
    groups.map((group) => group.providerId),
    ["provider-a", "my-lab"],
  );
  assert.equal(groups[1]?.label, "Lab LLM");
});

test("groupModelsForPicker falls back to providerId when neither instance nor catalog provides a label", () => {
  const groups = groupModelsForPicker([model("unlisted-provider", "m1")], undefined, undefined, []);

  assert.equal(groups[0]?.providerId, "unlisted-provider");
  assert.equal(groups[0]?.label, "unlisted-provider");
});
