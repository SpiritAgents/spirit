import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  HOISTED_ONLY_SHARED_SPECIFIERS,
  SHARED_PROVIDER_RUNTIME_ENTRIES,
  SHARED_PROVIDER_RUNTIME_SPECIFIERS,
  createSharedRuntimePlugin,
  isInsideHoistedPackage,
  packageNameForSpecifier,
} from "./extensions/provider-runtime-entries.mjs";
import { emitConnectorExtension } from "./extensions/emit-connector-extension.mjs";

test("packageNameForSpecifier extracts root package names for scoped and unscoped subpaths", () => {
  assert.equal(packageNameForSpecifier("zod"), "zod");
  assert.equal(packageNameForSpecifier("zod/v4/core"), "zod");
  assert.equal(packageNameForSpecifier("@spiritagent/provider"), "@spiritagent/provider");
  assert.equal(
    packageNameForSpecifier("@spiritagent/provider/presets/chat-completions"),
    "@spiritagent/provider",
  );
  assert.equal(packageNameForSpecifier("@ai-sdk/google/internal"), "@ai-sdk/google");
});

test("isInsideHoistedPackage accepts hoisted package files and rejects nested overrides", () => {
  const nodeModules = path.resolve("/repo/node_modules");
  assert.equal(
    isInsideHoistedPackage(
      path.join(nodeModules, "@ai-sdk", "google", "dist", "internal", "index.mjs"),
      "@ai-sdk/google/internal",
      nodeModules,
    ),
    true,
  );
  assert.equal(
    isInsideHoistedPackage(
      path.join(nodeModules, "@ai-sdk", "provider-utils", "dist", "index.js?v=1"),
      "@ai-sdk/provider-utils",
      nodeModules,
    ),
    true,
  );
  assert.equal(
    isInsideHoistedPackage(
      path.join(
        nodeModules,
        "@ai-sdk",
        "google",
        "node_modules",
        "@ai-sdk",
        "provider-utils",
        "dist",
        "index.js",
      ),
      "@ai-sdk/provider-utils",
      nodeModules,
    ),
    false,
  );
});

test("createSharedRuntimePlugin rewrites shared entries and enforces hoisted-only guards", async () => {
  const nodeModules = path.resolve("/repo/node_modules");
  const plugin = createSharedRuntimePlugin({ nodeModulesDir: nodeModules });

  const resolvedOauth = await plugin.resolveId.call(
    { resolve: async () => null },
    "@spiritagent/oauth",
    "/repo/extensions/exa/src/extension.ts",
  );
  assert.deepEqual(resolvedOauth, { id: "../.shared/spirit-oauth.mjs", external: true });

  const resolvedHelpers = await plugin.resolveId.call(
    { resolve: async () => null },
    "@spiritagent/provider/helpers",
    "/repo/extensions/providers/openai/src/extension.ts",
  );
  assert.deepEqual(resolvedHelpers, {
    id: "../.shared/spirit-provider-helpers.mjs",
    external: true,
  });

  const resolvedZodCore = await plugin.resolveId.call(
    { resolve: async () => null },
    "zod/v4/core",
    "/repo/node_modules/@ai-sdk/google/node_modules/@ai-sdk/provider-utils/dist/index.js",
  );
  assert.deepEqual(resolvedZodCore, { id: "../.shared/zod-v4-core.mjs", external: true });

  // Hoisted-only specifier resolved inside root node_modules is externalized
  const hoistedUtils = await plugin.resolveId.call(
    {
      resolve: async () => ({
        id: path.join(nodeModules, "@ai-sdk", "provider-utils", "dist", "index.js"),
      }),
    },
    "@ai-sdk/provider-utils",
    "/repo/extensions/providers/openai/src/extension.ts",
  );
  assert.deepEqual(hoistedUtils, { id: "../.shared/ai-sdk-provider-utils.mjs", external: true });

  // Hoisted-only specifier resolved to a nested vendor override stays bundled
  for (const [spec, nestedPkg] of [
    ["@ai-sdk/provider-utils", "@ai-sdk/google"],
    ["@ai-sdk/openai-compatible", "@ai-sdk/cerebras"],
    ["@ai-sdk/anthropic", "@ai-sdk/google-vertex"],
  ]) {
    const nestedResolved = await plugin.resolveId.call(
      {
        resolve: async () => ({
          id: path.join(
            nodeModules,
            ...nestedPkg.split("/"),
            "node_modules",
            ...spec.split("/"),
            "dist",
            "index.js",
          ),
        }),
      },
      spec,
      "/repo/extensions/providers/cerebras/src/extension.ts",
    );
    assert.equal(nestedResolved, null, `expected nested override for ${spec} to stay bundled`);
  }

  // Unknown specifier returns null
  const unknown = await plugin.resolveId.call(
    { resolve: async () => null },
    "unrelated-package",
    "/repo/extensions/exa/src/extension.ts",
  );
  assert.equal(unknown, null);

  // Every hoisted-only specifier must exist in SHARED_PROVIDER_RUNTIME_SPECIFIERS
  for (const spec of HOISTED_ONLY_SHARED_SPECIFIERS) {
    assert.ok(SHARED_PROVIDER_RUNTIME_SPECIFIERS.has(spec), `missing ${spec}`);
  }
  assert.equal(
    SHARED_PROVIDER_RUNTIME_SPECIFIERS.size,
    Object.keys(SHARED_PROVIDER_RUNTIME_ENTRIES).length,
  );
});

test("emitConnectorExtension writes sorted locales, manifest, and static assets deterministically", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "spirit-emit-connector-"));
  try {
    await mkdir(path.join(root, "locales"), { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ version: "2.0.0" }));
    await writeFile(
      path.join(root, "spirit-extension.json"),
      JSON.stringify({ name: "demo-connector", schemaVersion: 1 }),
    );
    await writeFile(path.join(root, "README.md"), "# Demo\n");
    await writeFile(path.join(root, "LICENSE"), "MIT\n");
    await writeFile(path.join(root, "icon.svg"), "<svg/>");
    await writeFile(path.join(root, "locales", "zh-Hans-CN.json"), JSON.stringify({ title: "演示" }));
    await writeFile(path.join(root, "locales", "en-US.json"), JSON.stringify({ title: "Demo" }));

    const outputDir = path.join(root, "dist", "extension");
    const result = await emitConnectorExtension({ root, outputDir });
    assert.deepEqual(Object.keys(result.messages), ["en-US", "zh-Hans-CN"]);

    const dump = JSON.parse(await readFile(path.join(outputDir, ".spirit", "extension.json"), "utf8"));
    assert.deepEqual(Object.keys(dump.messages), ["en-US", "zh-Hans-CN"]);
    assert.equal(dump.name, "demo-connector");
    assert.equal(
      await readFile(path.join(outputDir, "locales", "en-US.json"), "utf8"),
      JSON.stringify({ title: "Demo" }),
    );
    const outPkg = JSON.parse(await readFile(path.join(outputDir, "package.json"), "utf8"));
    assert.equal(outPkg.version, "2.0.0");
    assert.equal(outPkg.main, "index.mjs");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("emitConnectorExtension handles invalid locale JSON cleanly and avoids icon.svg write collision", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "spirit-emit-connector-err-"));
  try {
    await mkdir(path.join(root, "locales"), { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ version: "1.0.0" }));
    await writeFile(
      path.join(root, "spirit-extension.json"),
      JSON.stringify({ name: "bad-locale", schemaVersion: 1 }),
    );
    await writeFile(path.join(root, "locales", "en-US.json"), "{invalid json");

    await assert.rejects(
      () => emitConnectorExtension({ root, outputDir: path.join(root, "dist", "extension") }),
      SyntaxError,
    );

    // Fix locale and verify iconSvg takes precedence over duplicate extraAssets entry.
    await writeFile(path.join(root, "locales", "en-US.json"), JSON.stringify({ ok: true }));
    await writeFile(path.join(root, "README.md"), "# Demo\n");
    await writeFile(path.join(root, "LICENSE"), "MIT\n");
    await writeFile(path.join(root, "icon.svg"), "<svg>disk</svg>");
    const outputDir = path.join(root, "dist", "extension-ok");
    await emitConnectorExtension({
      root,
      outputDir,
      iconSvg: "<svg>override</svg>",
      extraAssets: ["icon.svg"],
    });
    assert.equal(await readFile(path.join(outputDir, "icon.svg"), "utf8"), "<svg>override</svg>");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
