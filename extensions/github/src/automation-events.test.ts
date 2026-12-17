import assert from "node:assert/strict";
import { test } from "vitest";

import { shouldFetchNextIssuePage } from "./automation-events.js";

const issueItem = {
  htmlUrl: "https://example.test/issues/11",
  isPullRequest: false,
  createdAt: "2026-06-01T01:00:00Z",
};

test("shouldFetchNextIssuePage stops when watermark is covered or page is short", () => {
  const fullPage = Array.from({ length: 100 }, (_, index) => ({
    ...issueItem,
    number: 200 - index,
  }));
  assert.equal(shouldFetchNextIssuePage(fullPage, 100, 100), true);
  assert.equal(shouldFetchNextIssuePage(fullPage, 150, 100), false);
  assert.equal(shouldFetchNextIssuePage([fullPage[0]!], 100, 100), false);
});
