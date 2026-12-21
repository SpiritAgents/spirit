import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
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
      providers: [
        {
          id: "alpha-cloud",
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
      files: { "icons/logo.svg": svgText },
      entry: `globalThis.${markerKey} = true; export function activate() { globalThis.${markerKey} = true; return {}; }\n`,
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
    await mkdir(extDir);
    await symlink(secretFile, path.join(extDir, "escape.svg"));

    await assert.rejects(
      () => readConfinedProviderIconDataUrl(extDir, "escape.svg"),
      /escapes the extension directory/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("listProviderContributions skips second English locale scan and refreshes icon cache on reinstall", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-cat-cache-"));
  const srcDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-cat-cache-src-"));
  try {
    const extDir = path.join(srcDir, "icon-provider");
    const svgV1 = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>';
    const svgV2 = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>';

    await writePreparedProviderExtension(extDir, {
      name: "icon-provider",
      messages: {
        "en-US": {
          metadata: { displayName: "Icon Ext", description: "Icon", keyword: "provider" },
          provider: { displayName: "Icon Cloud", keyLabel: "API Key" },
        },
        "zh-Hans-CN": {
          metadata: { displayName: "图标扩展", description: "Icon", keyword: "提供商" },
          provider: { displayName: "图标云", keyLabel: "API 密钥" },
        },
      },
      providers: [
        {
          id: "icon-cloud",
          icon: { type: "file", path: "icons/logo.svg", monochrome: false },
          capabilities: ["chat"],
          models: { catalog: false, manual: true },
          credentialSlots: [],
        },
      ],
      files: { "icons/logo.svg": svgV1 },
    });

    const manager = createHostExtensionManager({ spiritDataDir, locale: "zh-Hans-CN" });
    await manager.installPreparedDirectory({ preparedDirectoryPath: extDir });

    let listCalls = 0;
    const wrappedManager = {
      async list(options?: { locale?: string }) {
        listCalls += 1;
        return manager.list(options);
      },
    };

    const enResult = await listProviderContributions(wrappedManager, { locale: "en-US" });
    assert.equal(listCalls, 1);
    assert.equal(enResult[0]?.displayName, "Icon Cloud");
    assert.equal(enResult[0]?.defaultDisplayName, "Icon Cloud");
    assert.equal(
      enResult[0]?.iconDataUrl,
      `data:image/svg+xml;base64,${Buffer.from(svgV1, "utf8").toString("base64")}`,
    );

    // Omitted locale inherits manager's non-English locale, so English defaultDisplayName still requires a second scan
    listCalls = 0;
    const defaultResult = await listProviderContributions(wrappedManager);
    assert.equal(listCalls, 2);
    assert.equal(defaultResult[0]?.displayName, "图标云");
    assert.equal(defaultResult[0]?.defaultDisplayName, "Icon Cloud");
    assert.equal(defaultResult[0]?.iconDataUrl, enResult[0]?.iconDataUrl);

    listCalls = 0;
    const zhResult = await listProviderContributions(wrappedManager, { locale: "zh-Hans-CN" });
    assert.equal(listCalls, 2);
    assert.equal(zhResult[0]?.displayName, "图标云");
    assert.equal(zhResult[0]?.defaultDisplayName, "Icon Cloud");

    // Reinstall with updated SVG and new installedAtUnixMs must bust icon cache
    await new Promise((resolve) => setTimeout(resolve, 10));
    await writeFile(path.join(extDir, "icons", "logo.svg"), svgV2, "utf8");
    await manager.remove("built-in/icon-provider");
    await manager.installPreparedDirectory({ preparedDirectoryPath: extDir });

    const refreshed = await listProviderContributions(wrappedManager, { locale: "en" });
    assert.equal(
      refreshed[0]?.iconDataUrl,
      `data:image/svg+xml;base64,${Buffer.from(svgV2, "utf8").toString("base64")}`,
    );
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(srcDir, { recursive: true, force: true });
  }
});
