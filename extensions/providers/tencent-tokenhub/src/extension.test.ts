import assert from "node:assert/strict";
import { it } from "vitest";

import {
  resolveTencentTokenHubBaseUrl,
  TENCENT_TOKENHUB_CN_BASE_URL,
  TENCENT_TOKENHUB_INTL_BASE_URL,
} from "./endpoints.js";
import { parseTencentTokenHubCatalogPayload } from "./extension.js";

it("selects the regional endpoint unless overridden by a custom base URL", () => {
  assert.equal(resolveTencentTokenHubBaseUrl({}), TENCENT_TOKENHUB_CN_BASE_URL);
  assert.equal(
    resolveTencentTokenHubBaseUrl({ site: "intl", baseUrl: "   " }),
    TENCENT_TOKENHUB_INTL_BASE_URL,
  );
  assert.equal(
    resolveTencentTokenHubBaseUrl({
      site: "intl",
      baseUrl: "  https://proxy.example/tokenhub/v1/// ",
    }),
    "https://proxy.example/tokenhub/v1",
  );
});

it("skips pre-offline entries, maps display names, and deduplicates by trimmed id", () => {
  const profiles = parseTencentTokenHubCatalogPayload({
    data: [
      null,
      { id: "   " },
      { id: "example-retiring", name: "Retiring", status: "pre-offline" },
      { id: "example-retiring-mixed", name: "Retiring Mixed", status: "Pre-Offline" },
      { id: " example-active ", name: "Example Active", status: "online" },
      { id: "example-active", name: "Duplicate Should Be Ignored", status: "online" },
      { id: "example-no-status", name: "   " },
    ],
  });

  assert.equal(profiles.length, 2);
  assert.equal(profiles[0]?.name, "example-active");
  assert.equal(profiles[0]?.displayName, "Example Active");

  assert.equal(profiles[1]?.name, "example-no-status");
  assert.equal(profiles[1]?.displayName, undefined);
  assert.deepEqual(profiles[1]?.capabilities, ["languageModel"]);
});
