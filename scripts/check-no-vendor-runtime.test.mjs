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
  - "apps/site"
`,
  );
  writeFixture(
    root,
    "extensions/providers/suite/package.json",
    JSON.stringify({ name: "@spiritagent/provider-acme", dependencies: { ai: "1.0.0" } }),
  );
  writeFixture(
    root,
    "extensions/providers/suite/spirit-extension.json",
    JSON.stringify({
      name: "acme-provider",
      manifest: { contributes: { providers: [{ id: "acme" }, { id: "acme-secondary" }] } },
    }),
  );
  writeFixture(
    root,
    "extensions/providers/suite/src/index.ts",
    `import { generateText } from "ai";\nexport const id = "built-in/acme-provider";\n`,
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

    const violations = runVendorRuntimeCheck(root).hits.join("\n");
    assert.match(violations, /packages\/brand-new-host\/package\.json.*@ai-sdk\/openai/);
    assert.match(violations, /packages\/brand-new-host\/src\/index\.ts.*@ai-sdk\/anthropic/);
    assert.match(violations, /forbidden provider identity branch/);
    assert.match(violations, /forbidden legacy vendor token: llmVendor/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("checks the declared extension name and every contributed provider ID independently of the directory", () => {
  const root = createFixtureWorkspace();
  try {
    writeFixture(
      root,
      "packages/provider/src/index.ts",
      `export const extension = "built-in/acme-provider";
export const matches = (providerId: string) =>
  providerId === "acme" ||
  providerId === "acme-secondary";
`,
    );
    const violations = runVendorRuntimeCheck(root).hits.join("\n");
    assert.match(violations, /forbidden provider identity branch: "built-in\/acme-provider"/);
    assert.match(violations, /forbidden provider identity branch: providerId === "acme"/);
    assert.match(violations, /forbidden provider identity branch: providerId === "acme-secondary"/);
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

test("checks desktop and site entries while allowing provider selection in eval", () => {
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

    writeFixture(root, "apps/site/package.json", JSON.stringify({ name: "@spiritagent/site" }));
    writeFixture(root, "apps/site/app/route.ts", `import { generateText } from "ai";\n`);

    const { hits } = runVendorRuntimeCheck(root);
    const violations = hits.join("\n");
    assert.match(violations, /apps\/desktop\/electron\/main\.ts:1/);
    assert.match(violations, /apps\/site\/app\/route\.ts:1/);
    assert.match(violations, /packages\/eval\/src\/worker\.ts:1.*forbidden provider import: ai/);
    assert.doesNotMatch(violations, /packages\/eval\/src\/worker\.ts.*provider identity branch/);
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

test("preserves unquoted legacy tokens and diagnostic order alongside quoted imports and branches", () => {
  const root = createFixtureWorkspace();
  try {
    const file = "packages/provider/src/index.ts";
    writeFixture(
      root,
      file,
      [
        "const id = 42;",
        "const result = providerUi(llmVendor, llmVendor);",
        "const other = llmVendor;",
        "import 'ai'; const flag = providerId === 'acme';",
        "if (providerId === \"acme-secondary\") return providerUi;",
      ].join("\r\n"),
    );
    assert.deepEqual(runVendorRuntimeCheck(root).hits, [
      `${file}:2 — forbidden legacy vendor token: llmVendor`,
      `${file}:2 — forbidden legacy vendor token: providerUi`,
      `${file}:3 — forbidden legacy vendor token: llmVendor`,
      `${file}:4 — forbidden provider import: ai`,
      `${file}:4 — forbidden provider identity branch: providerId === 'acme'`,
      `${file}:5 — forbidden legacy vendor token: providerUi`,
      `${file}:5 — forbidden provider identity branch: providerId === "acme-secondary"`,
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
