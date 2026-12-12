import assert from "node:assert/strict";
import { test } from "node:test";

import {
  checkTestDiscovery,
  isJsTsTestFile,
  parseVitestListOutput,
} from "./check-test-discovery.mjs";

test("isJsTsTestFile matches JS/TS test and spec files while ignoring config files", () => {
  assert.equal(isJsTsTestFile("apps/web/test/hooks/foo.test.ts"), true);
  assert.equal(isJsTsTestFile("apps/web/test/components/bar.test.tsx"), true);
  assert.equal(isJsTsTestFile("scripts/check-test-discovery.test.mjs"), true);
  assert.equal(isJsTsTestFile("packages/api/src/foo.spec.ts"), true);
  assert.equal(isJsTsTestFile("apps/web/tsconfig.test.json"), false);
  assert.equal(isJsTsTestFile("apps/web/src/index.ts"), false);
});

test("parseVitestListOutput strips project prefixes and normalizes paths", () => {
  const files = parseVitestListOutput(
    [
      "[@spiritagent/web] apps/web/test/hooks/conversation-split-uniqueness.test.ts",
      "[@spiritagent/server] packages\\server\\test\\auth-token.test.ts",
      "",
    ].join("\n"),
    "/repo",
  );
  assert.deepEqual([...files].sort(), [
    "apps/web/test/hooks/conversation-split-uniqueness.test.ts",
    "packages/server/test/auth-token.test.ts",
  ]);
});

test("checkTestDiscovery flags orphaned test files with exact paths and accepts Vitest and standalone runners", () => {
  const result = checkTestDiscovery({
    trackedFiles: [
      "apps/web/tsconfig.test.json",
      "apps/web/test/hooks/conversation-split-uniqueness.test.ts",
      "apps/web/test/hooks/orphaned-widget.test.ts",
      "apps/site/scripts/oauth-client.test.ts",
      "packages/icons/scripts/write-changed-file.test.mjs",
      "packages/product/test/product.test.mjs",
      "scripts/check-test-discovery.test.mjs",
      "packages/foo/src/uncollected.spec.ts",
    ],
    vitestFiles: new Set(["apps/web/test/hooks/conversation-split-uniqueness.test.ts"]),
  });

  assert.equal(result.trackedTestCount, 7);
  assert.equal(result.vitestCount, 1);
  assert.equal(result.standaloneCount, 4);
  assert.deepEqual(result.orphaned, [
    "apps/web/test/hooks/orphaned-widget.test.ts",
    "packages/foo/src/uncollected.spec.ts",
  ]);
});
