import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import {
  discoverWorkspaceHostPackages,
  parseWorkspacePatterns,
  runVendorRuntimeCheck,
} from "../packages/agent-core/scripts/check-no-vendor-runtime.mjs";

function writeFixture(root, relPath, content) {
  const fullPath = join(root, relPath);
  mkdirSync(dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, content, "utf8");
}

function createFixtureWorkspace() {
  const root = mkdtempSync(join(tmpdir(), "spirit-vendor-isolation-"));
  writeFixture(
    root,
    "pnpm-workspace.yaml",
    `packages:
  - "packages/*"
  - "extensions/*"
  - "extensions/providers/*"
  - "apps/desktop"
  - "apps/web"
`,
  );
  writeFixture(
    root,
    "extensions/providers/acme/package.json",
    JSON.stringify({ name: "@spiritagent/provider-acme", dependencies: { ai: "1.0.0" } }),
  );
  writeFixture(
    root,
    "extensions/providers/acme/src/index.ts",
    `import { generateText } from "ai";\nexport const id = "built-in/acme";\n`,
  );
  writeFixture(
    root,
    "packages/provider/package.json",
    JSON.stringify({
      name: "@spiritagent/provider",
      dependencies: {},
      peerDependencies: { ai: "^1.0.0" },
    }),
  );
  writeFixture(
    root,
    "packages/provider/src/index.ts",
    `export const contractVersion = 1;\n`,
  );
  writeFixture(
    root,
    "packages/provider/src/presets/chat.ts",
    `import { streamText } from "ai";\nexport { streamText };\n`,
  );
  return root;
}

test("dynamically discovers newly added host packages and flags SDK deps, imports, and provider branches", () => {
  const root = createFixtureWorkspace();
  try {
    writeFixture(
      root,
      "packages/brand-new-host/package.json",
      JSON.stringify({
        name: "@spiritagent/brand-new-host",
        dependencies: { "@ai-sdk/openai": "1.0.0" },
      }),
    );
    writeFixture(
      root,
      "packages/brand-new-host/src/index.ts",
      `import "@ai-sdk/anthropic";\nexport function route(providerId: string) {\n  if (providerId === "acme") return llmVendor;\n}\n`,
    );

    const discovered = discoverWorkspaceHostPackages(root);
    assert.deepEqual(discovered, ["packages/brand-new-host", "packages/provider"]);

    const result = runVendorRuntimeCheck(root);
    assert.equal(result.providerIdCount, 1);
    assert.ok(
      result.hits.some((h) => h.includes("packages/brand-new-host/package.json") && h.includes("@ai-sdk/openai")),
      `expected manifest violation, got: ${result.hits.join("\n")}`,
    );
    assert.ok(
      result.hits.some((h) => h.includes("packages/brand-new-host/src/index.ts") && h.includes("@ai-sdk/anthropic")),
      `expected side-effect import violation, got: ${result.hits.join("\n")}`,
    );
    assert.ok(
      result.hits.some((h) => h.includes("forbidden provider identity branch")),
      `expected provider branch violation, got: ${result.hits.join("\n")}`,
    );
    assert.ok(
      result.hits.some((h) => h.includes("forbidden legacy vendor token: llmVendor")),
      `expected legacy vendor token violation, got: ${result.hits.join("\n")}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("excludes extensions/providers/* and packages/provider/src/presets/* while checking packages/provider root", () => {
  const root = createFixtureWorkspace();
  try {
    const clean = runVendorRuntimeCheck(root);
    assert.deepEqual(clean.hits, []);

    writeFixture(
      root,
      "packages/provider/src/index.ts",
      `import { generateText } from "ai";\nexport { generateText };\n`,
    );
    const violated = runVendorRuntimeCheck(root);
    assert.equal(violated.hits.length, 1);
    assert.match(violated.hits[0], /packages\/provider\/src\/index\.ts:1/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("scans apps/desktop/electron and still catches SDK imports in packages/eval", () => {
  const root = createFixtureWorkspace();
  try {
    writeFixture(
      root,
      "apps/desktop/package.json",
      JSON.stringify({ name: "@spiritagent/desktop" }),
    );
    writeFixture(
      root,
      "apps/desktop/electron/main.ts",
      `export function pick(providerId: string) { return providerId === "acme"; }\n`,
    );
    writeFixture(
      root,
      "packages/eval/package.json",
      JSON.stringify({ name: "@spiritagent/eval" }),
    );
    writeFixture(
      root,
      "packages/eval/src/worker.ts",
      `import { generateText } from "ai";\nexport const p = (providerId: string) => providerId === "acme" && generateText;\n`,
    );

    const result = runVendorRuntimeCheck(root);
    assert.ok(
      result.hits.some((h) => h.includes("apps/desktop/electron/main.ts:1")),
      `expected apps/desktop/electron violation, got: ${result.hits.join("\n")}`,
    );
    assert.ok(
      result.hits.some(
        (h) => h.includes("packages/eval/src/worker.ts:1") && h.includes("forbidden provider import: ai"),
      ),
      `expected SDK import violation in packages/eval, got: ${result.hits.join("\n")}`,
    );
    assert.ok(
      !result.hits.some(
        (h) => h.includes("packages/eval/src/worker.ts") && h.includes("provider identity branch"),
      ),
      `packages/eval should allow provider identity branching for harness configs, got: ${result.hits.join("\n")}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("parseWorkspacePatterns ignores nested packages keys, handles column-0 lists, and runVendorRuntimeCheck fails closed on empty discovery", () => {
  const parsed = parseWorkspacePatterns(`overrides:
  packages:
    - "wrong/*"
packages:
- "packages/*"
- "apps/site"
otherKey: true
`);
  assert.deepEqual(parsed, ["packages/*", "apps/site"]);

  const root = mkdtempSync(join(tmpdir(), "spirit-vendor-empty-"));
  try {
    writeFixture(root, "pnpm-workspace.yaml", "packages:\n  - \"nonexistent/*\"\n");
    assert.throws(() => runVendorRuntimeCheck(root), /discovered 0 host packages/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("scans apps/site/app Next.js routes for vendor isolation", () => {
  const root = createFixtureWorkspace();
  try {
    writeFixture(
      root,
      "pnpm-workspace.yaml",
      `packages:
  - "packages/*"
  - "extensions/providers/*"
  - "apps/site"
`,
    );
    writeFixture(root, "apps/site/package.json", JSON.stringify({ name: "@spiritagent/site" }));
    writeFixture(
      root,
      "apps/site/app/route.ts",
      `import { generateText } from "ai";\nexport const fn = generateText;\n`,
    );
    const result = runVendorRuntimeCheck(root);
    assert.ok(
      result.hits.some((h) => h.includes("apps/site/app/route.ts:1")),
      `expected apps/site/app violation, got: ${result.hits.join("\n")}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
