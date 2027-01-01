import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";

import { readMarketplaceCatalog, readMarketplaceCatalogForSource } from "./catalog.js";
import { localizeExtensionText } from "../localization.js";
import { importPreparedDirectoryToPersonal } from "./import-zip.js";
import { listAllMarketplaceSources, type MarketplaceHostContext } from "./resolve.js";
import { addMarketplaceSource } from "./sources.js";
import { PERSONAL_MARKETPLACE_SOURCE_ID } from "./types.js";

async function writeUserRegistry(
  root: string,
  name: string,
  entryName: string,
  entryDisplayName?: string,
): Promise<void> {
  await writeUserRegistryEntries(root, name, [[entryName, entryDisplayName ?? entryName]]);
}

async function writeUserRegistryEntries(
  root: string,
  name: string,
  entries: ReadonlyArray<
    readonly [entryName: string, entryDisplayName: string, featured?: boolean, frenchName?: string]
  >,
): Promise<void> {
  await mkdir(path.join(root, ".spirit"), { recursive: true });
  await writeFile(
    path.join(root, ".spirit", "marketplace.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        name,
        displayName: name,
        extensions: entries.map(([entryName, entryDisplayName, featured, frenchName]) => ({
          name: entryName,
          version: "1.0.0",
          source: `./extensions/${entryName}`,
          defaultLocale: "en-US",
          messages: {
            "en-US": {
              metadata: { displayName: entryDisplayName, description: `${entryName} extension.` },
            },
            ...(frenchName
              ? { fr: { metadata: { displayName: frenchName, description: entryName } } }
              : {}),
          },
          displayName: { message: "metadata.displayName" },
          description: { message: "metadata.description" },
          ...(featured ? { featured: true } : {}),
          manifest: { supportedHosts: ["desktop"] },
        })),
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  for (const [entryName] of entries) {
    const contentDir = path.join(root, "extensions", entryName);
    await mkdir(contentDir, { recursive: true });
    await writeFile(
      path.join(contentDir, "package.json"),
      `${JSON.stringify({ name: entryName, version: "1.0.0" }, null, 2)}\n`,
      "utf8",
    );
  }
}

async function importPersonalExtension(
  context: MarketplaceHostContext,
  name: string,
  displayName?: string,
): Promise<void> {
  const prepared = path.join(context.spiritDataDir, "prepared", name);
  await mkdir(path.join(prepared, ".spirit"), { recursive: true });
  await writeFile(
    path.join(prepared, ".spirit", "extension.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        name,
        version: "1.0.0",
        sourceId: "self-declared",
        defaultLocale: "en-US",
        messages: {
          "en-US": {
            metadata: { displayName: displayName ?? name, description: `${name} extension.` },
          },
        },
        displayName: { message: "metadata.displayName" },
        description: { message: "metadata.description" },
        manifest: { supportedHosts: ["desktop"] },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  await importPreparedDirectoryToPersonal(context, { preparedDirectoryPath: prepared });
}

test("readMarketplaceCatalog merges every configured source", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-catalog-all-data-"));
  const registryRoot = await mkdtemp(path.join(tmpdir(), "spirit-catalog-all-registry-"));
  try {
    const context: MarketplaceHostContext = { spiritDataDir };
    await importPersonalExtension(context, "extension-personal", "Zebra Personal");
    await writeUserRegistry(registryRoot, "registry-user", "extension-user", "Alpha User");
    await addMarketplaceSource(context, registryRoot);

    const { items, warnings } = await readMarketplaceCatalog(context);
    assert.equal(warnings.length, 0);

    const personal = items.find(
      (item) =>
        item.source.id === PERSONAL_MARKETPLACE_SOURCE_ID &&
        item.entry.name === "extension-personal",
    );
    assert.ok(personal);
    assert.equal(personal.installed, true);

    const user = items.find((item) => item.source.name === "registry-user");
    assert.ok(user);
    assert.equal(user.entry.name, "extension-user");
    assert.equal(user.installed, false);

    const displayOrder = items.map((item) =>
      localizeExtensionText(item.entry, item.entry.displayName, "en-US"),
    );
    assert.ok(
      displayOrder.indexOf("Alpha User") < displayOrder.indexOf("Zebra Personal"),
      `expected global display-name order, got: ${displayOrder.join(", ")}`,
    );
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(registryRoot, { recursive: true, force: true });
  }
});

test("readMarketplaceCatalogForSource lists featured entries first", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-catalog-featured-data-"));
  const registryRoot = await mkdtemp(path.join(tmpdir(), "spirit-catalog-featured-registry-"));
  try {
    const context: MarketplaceHostContext = { spiritDataDir };
    await writeUserRegistryEntries(registryRoot, "registry-user", [
      ["extension-alpha", "Alpha User"],
      ["extension-zebra", "Zebra User", true],
    ]);
    await addMarketplaceSource(context, registryRoot);

    const sources = await listAllMarketplaceSources(context);
    const source = sources.find((candidate) => candidate.name === "registry-user");
    assert.ok(source);

    const { items } = await readMarketplaceCatalogForSource(context, source);
    assert.deepEqual(
      items.map((item) => localizeExtensionText(item.entry, item.entry.displayName, "en-US")),
      ["Zebra User", "Alpha User"],
    );
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(registryRoot, { recursive: true, force: true });
  }
});

test("catalogs sort translated names, fallbacks and ties for the current locale", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-catalog-locale-"));
  const registryRoot = path.join(spiritDataDir, "registry");
  try {
    let locale = "fr";
    const context = { spiritDataDir, locale: () => locale };
    await writeUserRegistryEntries(registryRoot, "registry-user", [
      ["extension-z", "Archive", false, "Dossier"],
      ["extension-a", "Folder", false, "Dossier"],
      ["extension-b", "Browser"],
    ]);
    const source = await addMarketplaceSource(context, registryRoot);
    const names = async () =>
      (await readMarketplaceCatalogForSource(context, source)).items.map((item) => item.entry.name);
    assert.deepEqual(await names(), ["extension-b", "extension-a", "extension-z"]);
    const all = await readMarketplaceCatalog(context);
    assert.deepEqual(
      all.items.filter((item) => item.source.id === source.id).map((item) => item.entry.name),
      ["extension-b", "extension-a", "extension-z"],
    );
    locale = "en-US";
    assert.deepEqual(await names(), ["extension-z", "extension-b", "extension-a"]);
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
  }
});

test("readMarketplaceCatalog skips a source that fails to read", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-catalog-fail-data-"));
  const registryRoot = await mkdtemp(path.join(tmpdir(), "spirit-catalog-fail-registry-"));
  try {
    const context: MarketplaceHostContext = { spiritDataDir };
    await importPersonalExtension(context, "extension-personal");
    await writeUserRegistry(registryRoot, "registry-gone", "extension-gone");
    await addMarketplaceSource(context, registryRoot);
    await rm(registryRoot, { recursive: true, force: true });

    const { items } = await readMarketplaceCatalog(context);
    assert.ok(
      items.some(
        (item) =>
          item.source.id === PERSONAL_MARKETPLACE_SOURCE_ID &&
          item.entry.name === "extension-personal",
      ),
    );
    assert.ok(items.every((item) => item.source.name !== "registry-gone"));
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(registryRoot, { recursive: true, force: true });
  }
});
