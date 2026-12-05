import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";

import { createHostExtensionManager } from "@spiritagent/extensions";

import {
  DEFAULT_CATALOG_TTL_MS,
  listProviderContributions,
  parseCatalogTtlMs,
  readConfinedProviderIconDataUrl,
} from "./catalog.js";
import { writePreparedProviderExtension } from "./test-helpers.js";

test("parseCatalogTtlMs parses duration units and falls back to 24h default", () => {
  assert.equal(parseCatalogTtlMs(undefined), DEFAULT_CATALOG_TTL_MS);
  assert.equal(parseCatalogTtlMs("30s"), 30_000);
  assert.equal(parseCatalogTtlMs("15m"), 900_000);
  assert.equal(parseCatalogTtlMs("24h"), 86_400_000);
  assert.equal(parseCatalogTtlMs("7d"), 7 * 86_400_000);
  assert.equal(parseCatalogTtlMs(3600), 3_600_000);
  assert.equal(parseCatalogTtlMs("invalid"), DEFAULT_CATALOG_TTL_MS);
});

test("listProviderContributions lists localized metadata and inlines SVG icons with ZERO extension activation", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-cat-"));
  const srcDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-cat-src-"));
  const markerKey = "__spiritProviderCatalogActivated";
  try {
    (globalThis as Record<string, unknown>)[markerKey] = false;
    const svgText = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"></svg>';
    const extDir = path.join(srcDir, "alpha-provider");
    await writePreparedProviderExtension(extDir, {
      name: "alpha-provider",
      main: "index.mjs",
      messages: {
        "en-US": {
          metadata: { displayName: "Alpha Ext", description: "Alpha", keyword: "provider" },
          provider: { displayName: "Alpha Cloud", keyLabel: "API Key" },
        },
        "zh-Hans-CN": {
          metadata: { displayName: "Alpha 扩展", description: "Alpha", keyword: "提供商" },
          provider: { displayName: "Alpha 云服务", keyLabel: "API 密钥" },
        },
      },
      manifest: {
        supportedHosts: ["cli", "desktop"],
        requestedCapabilities: ["provider"],
        contributes: {
          providers: [
            {
              id: "alpha-cloud",
              displayName: { message: "provider.displayName" },
              icon: { type: "file", path: "icons/logo.svg", monochrome: true },
              featured: true,
              capabilities: ["chat", "catalog"],
              models: { catalog: true, manual: false },
              credentialSlots: [{ key: "apiKey", envHint: "ALPHA_KEY", required: true }],
              connectForm: {
                fields: [
                  {
                    key: "apiKey",
                    kind: "secret",
                    target: "credential",
                    label: { message: "provider.keyLabel" },
                    required: true,
                  },
                ],
              },
              catalogTtl: "15m",
            },
          ],
        },
      },
      files: {
        "icons/logo.svg": svgText,
        "index.mjs": `globalThis.${markerKey} = true; export function activate() { globalThis.${markerKey} = true; return {}; }\n`,
      },
    });

    const manager = createHostExtensionManager({ spiritDataDir, locale: "zh-Hans-CN" });
    await manager.installPreparedDirectory({ preparedDirectoryPath: extDir });

    const contributions = await listProviderContributions(manager, { locale: "zh-Hans-CN" });
    assert.equal(contributions.length, 1);
    const first = contributions[0]!;
    assert.equal(first.extensionId, "built-in/alpha-provider");
    assert.equal(first.providerId, "alpha-cloud");
    assert.equal(first.displayName, "Alpha 云服务");
    assert.equal(first.defaultDisplayName, "Alpha Cloud");
    assert.equal(first.iconMonochrome, true);
    assert.equal(first.featured, true);
    assert.equal(first.catalogTtlMs, 15 * 60_000);
    assert.equal(
      first.iconDataUrl,
      `data:image/svg+xml;base64,${Buffer.from(svgText, "utf8").toString("base64")}`,
    );
    // Crucial invariant: zero extension JS was imported or executed.
    assert.equal((globalThis as Record<string, unknown>)[markerKey], false);
  } finally {
    delete (globalThis as Record<string, unknown>)[markerKey];
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(srcDir, { recursive: true, force: true });
  }
});

test("readConfinedProviderIconDataUrl rejects symlink escapes outside extension root", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "spirit-ph-svg-escape-"));
  try {
    const extDir = path.join(root, "ext");
    const secretFile = path.join(root, "outside.svg");
    await writeFile(secretFile, "<svg></svg>", "utf8");
    await writePreparedProviderExtension(extDir, {
      name: "escape-demo",
      messages: {
        "en-US": { metadata: { displayName: "Escape", description: "Desc", keyword: "demo" } },
      },
      manifest: { supportedHosts: ["cli", "desktop"] },
    });
    await symlink(secretFile, path.join(extDir, "escape.svg"));

    await assert.rejects(
      () => readConfinedProviderIconDataUrl(extDir, "escape.svg"),
      /escapes the extension directory/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
