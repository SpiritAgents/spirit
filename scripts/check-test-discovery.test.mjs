import assert from "node:assert/strict";
import { test } from "node:test";

import { checkTestDiscovery, parseVitestListOutput } from "./check-test-discovery.mjs";

test("reports only tests missed by both Vitest and the standalone runners", () => {
  const vitestFiles = parseVitestListOutput(
    [
      "[@spiritagent/web] apps/web/test/components/example.test.tsx",
      "[@spiritagent/server] packages\\server\\test\\example.test.ts",
      "",
    ].join("\n"),
    "/repo",
  );
  const result = checkTestDiscovery({
    trackedFiles: [
      "apps/web/tsconfig.test.json",
      "apps/web/src/index.ts",
      "apps/web/test/components/example.test.tsx",
      "packages/server/test/example.test.ts",
      "apps/web/test/hooks/orphaned-widget.test.ts",
      "apps/site/scripts/example.test.ts",
      "packages/icons/scripts/example.test.mjs",
      "packages/product/test/example.test.mjs",
      "scripts/check-test-discovery.test.mjs",
      "packages/foo/src/uncollected.spec.ts",
    ],
    vitestFiles,
  });

  assert.deepEqual(result, {
    trackedTestCount: 8,
    vitestCount: 2,
    standaloneCount: 4,
    orphaned: ["apps/web/test/hooks/orphaned-widget.test.ts", "packages/foo/src/uncollected.spec.ts"],
  });
});
