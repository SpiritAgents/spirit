import assert from "node:assert/strict";
import { test } from "vitest";

import { providerToolInputJsonFromRequest } from "../../../../packages/sessions/dist/host/provider-tool-preview.js";

test("providerToolInputJsonFromRequest pretty-prints the call arguments JSON", () => {
  assert.equal(
    providerToolInputJsonFromRequest({
      name: "web_search",
      argumentsJson: '{"query":"spirit","max_results":5}',
    }),
    '{\n  "query": "spirit",\n  "max_results": 5\n}',
  );
  assert.equal(providerToolInputJsonFromRequest({ name: "web_search" }), undefined);
  assert.equal(providerToolInputJsonFromRequest(undefined), undefined);
  assert.equal(
    providerToolInputJsonFromRequest({ name: "web_search", argumentsJson: "{truncated" }),
    "{truncated",
  );
});
