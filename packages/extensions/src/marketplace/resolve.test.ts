import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";

import { listInstalledExtensions } from "../extensions.js";
import { readMarketplaceSourceRegistry } from "./registry-store.js";
import {
  addMarketplaceSource,
  removeMarketplaceSource,
  type MarketplaceSourceManagerContext,
} from "./sources.js";
import {
  checkExtensionUpdate,
  installMarketplaceExtensionByName,
  resolveMarketplaceExtensionEntry,
  updateExtensionById,
  type MarketplaceHostContext,
} from "./resolve.js";
import { localizedTestFields } from "@spiritagent/extension-toolkit/test-localization";

function makeEntry(name: string, version: string): Record<string, unknown> {
  return {
    name,
    version,
    source: `./extensions/${name}`,
    ...localizedTestFields(name, `${name} extension.`),
    manifest: { supportedHosts: ["desktop"] },
  };
}

async function writeRegistry(
  root: string,
  name: string,
  entries: Record<string, unknown>[],
): Promise<void> {
  await mkdir(path.join(root, ".spirit"), { recursive: true });
  await writeFile(
    path.join(root, ".spirit", "marketplace.json"),
    `${JSON.stringify(
      { schemaVersion: 1, name, displayName: name, extensions: entries },
      null,
      2,
    )}\n`,
    "utf8",
  );
  for (const entry of entries) {
    const entryName = (entry as { name: string }).name;
    const contentDir = path.join(root, "extensions", entryName);
    await mkdir(contentDir, { recursive: true });
    await writeFile(
      path.join(contentDir, "package.json"),
      `${JSON.stringify({ name: entryName, version: "0.0.0" }, null, 2)}\n`,
      "utf8",
    );
    await writeFile(
      path.join(contentDir, "VERSION.txt"),
      `${(entry as { version: string }).version}\n`,
      "utf8",
    );
  }
}

async function fixture(): Promise<{
  spiritDataDir: string;
  registryA: string;
  registryB: string;
  context: MarketplaceHostContext & MarketplaceSourceManagerContext;
}> {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-resolve-data-"));
  const registryA = await mkdtemp(path.join(tmpdir(), "spirit-resolve-a-"));
  const registryB = await mkdtemp(path.join(tmpdir(), "spirit-resolve-b-"));
  return {
    spiritDataDir,
    registryA,
    registryB,
    context: { spiritDataDir },
  };
}

test("install resolves a unique entry across sources and records the source id", async () => {
  const { spiritDataDir, registryA, registryB, context } = await fixture();
  try {
    await writeRegistry(registryA, "registry-a", [makeEntry("extension-alpha", "1.0.0")]);
    await writeRegistry(registryB, "registry-b", [makeEntry("extension-beta", "2.0.0")]);
    await addMarketplaceSource(context, registryA);
    await addMarketplaceSource(context, registryB);

    const installed = await installMarketplaceExtensionByName(context, "extension-beta");
    const sources = await readMarketplaceSourceRegistry(spiritDataDir);
    const sourceB = sources.find((s) => s.name === "registry-b")!;
    assert.equal(installed.id, `${sourceB.id}/extension-beta`);
    assert.equal(installed.manifest.version, "2.0.0");

    await assert.rejects(
      installMarketplaceExtensionByName(context, "extension-missing"),
      /not found in any configured marketplace/,
    );
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(registryA, { recursive: true, force: true });
    await rm(registryB, { recursive: true, force: true });
  }
});

test("same-name entries in multiple sources conflict; --marketplace disambiguates", async () => {
  const { spiritDataDir, registryA, registryB, context } = await fixture();
  try {
    await writeRegistry(registryA, "registry-a", [makeEntry("extension-shared", "1.0.0")]);
    await writeRegistry(registryB, "registry-b", [makeEntry("extension-shared", "1.0.0")]);
    await addMarketplaceSource(context, registryA);
    await addMarketplaceSource(context, registryB);

    await assert.rejects(
      resolveMarketplaceExtensionEntry(context, "extension-shared"),
      /multiple marketplaces: registry-a, registry-b.*--marketplace/,
    );

    await assert.rejects(
      resolveMarketplaceExtensionEntry(context, "extension-shared", { marketplace: "nope" }),
      /No marketplace named "nope" is added/,
    );
    await assert.rejects(
      resolveMarketplaceExtensionEntry(context, "extension-beta", { marketplace: "registry-a" }),
      /does not have an extension named/,
    );

    const first = await installMarketplaceExtensionByName(context, "extension-shared", {
      marketplace: "registry-a",
    });
    const second = await installMarketplaceExtensionByName(context, "extension-shared", {
      marketplace: "registry-b",
    });
    assert.notEqual(first.id, second.id);
    await assert.rejects(
      installMarketplaceExtensionByName(context, "extension-shared", { marketplace: "registry-a" }),
      /already exists/,
    );
    const listed = await listInstalledExtensions(context);
    assert.equal(listed.filter((item) => item.manifest.name === "extension-shared").length, 2);
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(registryA, { recursive: true, force: true });
    await rm(registryB, { recursive: true, force: true });
  }
});

test("a named lookup refreshes only the requested marketplace", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-lookup-"));
  const requests: string[] = [];
  const context: MarketplaceHostContext = {
    spiritDataDir,
    fetchImpl: async (url) => {
      requests.push(url);
      const name = new URL(url).hostname.split(".")[0]!;
      return Response.json({
        schemaVersion: 1,
        name,
        displayName: name,
        extensions: [makeEntry("extension-shared", "1.0.0")],
      });
    },
  };
  try {
    await addMarketplaceSource(context, "https://first.invalid/market");
    const second = await addMarketplaceSource(context, "https://second.invalid/market");
    requests.length = 0;
    const resolved = await resolveMarketplaceExtensionEntry(context, "extension-shared", {
      marketplace: " second ",
    });
    assert.equal(resolved.source.id, second.id);
    assert.deepEqual(requests, [second.locator]);
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
  }
});

test("update routing: newer registry version updates in place through the recorded source", async () => {
  const { spiritDataDir, registryA, registryB, context } = await fixture();
  try {
    await writeRegistry(registryA, "registry-a", [makeEntry("extension-alpha", "1.0.0")]);
    await writeRegistry(registryB, "registry-b", [makeEntry("extension-alpha", "9.9.9")]);
    await addMarketplaceSource(context, registryA);
    await addMarketplaceSource(context, registryB);

    const installed = await installMarketplaceExtensionByName(context, "extension-alpha", {
      marketplace: "registry-a",
    });

    assert.equal(await checkExtensionUpdate(context, installed.id), undefined);
    assert.equal(await updateExtensionById(context, installed.id), undefined);

    // Bump the owning source; the other source's newer version must not leak in.
    await writeRegistry(registryA, "registry-a", [makeEntry("extension-alpha", "1.1.0")]);
    const update = await checkExtensionUpdate(context, installed.id);
    assert.equal(update?.entry.version, "1.1.0");
    assert.equal(update?.installedVersion, "1.0.0");

    const updated = await updateExtensionById(context, installed.id);
    assert.equal(updated?.manifest.version, "1.1.0");
    assert.equal(updated?.id, installed.id);
    const content = await readFile(path.join(updated!.directoryPath, "VERSION.txt"), "utf8");
    assert.equal(content.trim(), "1.1.0");
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(registryA, { recursive: true, force: true });
    await rm(registryB, { recursive: true, force: true });
  }
});

test("update errors when the source was removed or the entry disappeared", async () => {
  const { spiritDataDir, registryA, registryB, context } = await fixture();
  try {
    await writeRegistry(registryA, "registry-a", [makeEntry("extension-alpha", "1.0.0")]);
    const source = await addMarketplaceSource(context, registryA);
    const installed = await installMarketplaceExtensionByName(context, "extension-alpha");

    await writeRegistry(registryA, "registry-a", []);
    await assert.rejects(checkExtensionUpdate(context, installed.id), /no longer exists/);

    await writeRegistry(registryA, "registry-a", [makeEntry("extension-alpha", "1.1.0")]);
    await removeMarketplaceSource(context, source.name);
    await assert.rejects(checkExtensionUpdate(context, installed.id), /no longer added/);
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(registryA, { recursive: true, force: true });
    await rm(registryB, { recursive: true, force: true });
  }
});
