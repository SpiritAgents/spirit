import assert from "node:assert/strict";
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import {
  EXTENSION_HOST_KINDS,
  MARKETPLACE_HOST_KINDS,
  type MarketplaceExtensionDump,
} from "@spiritagent/extension-toolkit";
import { localizedTestPackage } from "@spiritagent/extension-toolkit/test-localization";

import {
  buildHostExtensionManifestFromDump,
  CorruptExtensionRegistryError,
  createHostExtensionManager,
  installPreparedExtensionDirectory,
  SUPPORTED_EXTENSION_HOST_KINDS,
} from "./index.js";
import * as extensionsPublicApi from "./index.js";
import { loadExtensionRegistry } from "./registry.js";

async function writePreparedExtension(
  packageDir: string,
  options: {
    name: string;
    displayName: string;
    sourceId?: string;
    main?: string;
    manifest?: Record<string, unknown>;
  },
  files?: Record<string, string>,
): Promise<void> {
  await mkdir(packageDir, { recursive: true });
  await writeFile(
    join(packageDir, "package.json"),
    `${JSON.stringify(
      {
        name: options.name,
        version: "1.0.0",
        ...(options.main ? { main: options.main } : {}),
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  const dump = {
    schemaVersion: 1,
    name: options.name,
    version: "1.0.0",
    sourceId: options.sourceId ?? "personal",
    ...localizedTestPackage(
      options.displayName,
      `${options.displayName} description.`,
      options.manifest ?? { supportedHosts: ["cli", "desktop"] },
    ),
  };
  await mkdir(join(packageDir, ".spirit"), { recursive: true });
  await writeFile(
    join(packageDir, ".spirit", "extension.json"),
    `${JSON.stringify(dump, null, 2)}\n`,
    "utf8",
  );
  for (const [relativePath, content] of Object.entries(files ?? {})) {
    const filePath = join(packageDir, ...relativePath.split("/"));
    await mkdir(join(filePath, ".."), { recursive: true });
    await writeFile(filePath, content, "utf8");
  }
}

test("loadExtensionRegistry returns an empty map only on ENOENT and throws CorruptExtensionRegistryError on invalid files", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spirit-ext-registry-unit-"));
  try {
    const missingPath = join(dir, "missing.json");
    const empty = await loadExtensionRegistry(missingPath);
    assert.equal(empty.size, 0);

    const badJsonPath = join(dir, "bad-json.json");
    await writeFile(badJsonPath, "{ not valid json", "utf8");
    await assert.rejects(
      () => loadExtensionRegistry(badJsonPath),
      (error) => {
        assert.ok(error instanceof CorruptExtensionRegistryError);
        assert.equal(error.filePath, badJsonPath);
        return true;
      },
    );

    const badShapePath = join(dir, "bad-shape.json");
    await writeFile(badShapePath, JSON.stringify({ entries: "not-an-array" }), "utf8");
    await assert.rejects(() => loadExtensionRegistry(badShapePath), CorruptExtensionRegistryError);

    const badEntryPath = join(dir, "bad-entry.json");
    await writeFile(
      badEntryPath,
      JSON.stringify({ entries: [{ id: "personal/demo", relativePath: "personal/demo" }] }),
      "utf8",
    );
    await assert.rejects(() => loadExtensionRegistry(badEntryPath), CorruptExtensionRegistryError);

    const dirAsFilePath = join(dir, "directory-as-registry");
    await mkdir(dirAsFilePath);
    await assert.rejects(() => loadExtensionRegistry(dirAsFilePath), CorruptExtensionRegistryError);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("corrupt extensions.json fails install loudly without overwriting existing registry bytes", async () => {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-ext-corrupt-registry-"));
  const preparedRoot = await mkdtemp(join(tmpdir(), "spirit-ext-corrupt-registry-src-"));
  try {
    const extA = join(preparedRoot, "alpha");
    const extB = join(preparedRoot, "beta");
    await writePreparedExtension(extA, { name: "alpha", displayName: "Alpha" });
    await writePreparedExtension(extB, { name: "beta", displayName: "Beta" });

    const installedA = await installPreparedExtensionDirectory(
      { spiritDataDir },
      {
        preparedDirectoryPath: extA,
        fileName: "alpha-1.0.0.zip",
        contentHash: "sha256-alpha",
      },
    );
    assert.equal(installedA.archiveFileName, "alpha-1.0.0.zip");
    assert.equal(installedA.contentHash, "sha256-alpha");

    const registryPath = join(spiritDataDir, "extensions", "extensions.json");
    const originalValidRaw = await readFile(registryPath, "utf8");
    const corruptedRaw = `${originalValidRaw.slice(0, -5)}\n,,,corrupt`;
    await writeFile(registryPath, corruptedRaw, "utf8");

    await assert.rejects(
      () =>
        installPreparedExtensionDirectory(
          { spiritDataDir },
          { preparedDirectoryPath: extB, fileName: "beta-1.0.0.zip" },
        ),
      CorruptExtensionRegistryError,
    );

    // Crucial regression invariant: the corrupt file on disk is NOT replaced with an empty/partial map.
    assert.equal(await readFile(registryPath, "utf8"), corruptedRaw);

    // And listing installed extensions fails loudly rather than pretending registry metadata was empty.
    const manager = createHostExtensionManager({ spiritDataDir });
    await assert.rejects(() => manager.list(), CorruptExtensionRegistryError);
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(preparedRoot, { recursive: true, force: true });
  }
});

test("corrupt installed extension dump is logged and surfaced as a disabled error-state entry instead of disappearing", async () => {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-ext-corrupt-dump-"));
  const preparedRoot = await mkdtemp(join(tmpdir(), "spirit-ext-corrupt-dump-src-"));
  try {
    const extGood = join(preparedRoot, "healthy");
    const extBroken = join(preparedRoot, "broken");
    await writePreparedExtension(extGood, { name: "healthy", displayName: "Healthy" });
    await writePreparedExtension(
      extBroken,
      {
        name: "broken",
        displayName: "Broken",
        main: "index.mjs",
      },
      {
        "index.mjs": "export function activate() {}\n",
      },
    );

    const errorLogs: unknown[][] = [];
    const logger = {
      log: () => {},
      error: (...args: unknown[]) => {
        errorLogs.push(args);
      },
    };
    const manager = createHostExtensionManager({ spiritDataDir, logger });
    await manager.installPreparedDirectory({ preparedDirectoryPath: extGood });
    const installedBroken = await manager.installPreparedDirectory({
      preparedDirectoryPath: extBroken,
    });

    // Corrupt the installed extension's dump on disk.
    await writeFile(installedBroken.manifestPath, "{ invalid json", "utf8");

    const listed = await manager.list();
    assert.equal(listed.length, 2);

    const healthyEntry = listed.find((item) => item.id === "personal/healthy");
    const brokenEntry = listed.find((item) => item.id === "personal/broken");
    assert.ok(healthyEntry);
    assert.equal(healthyEntry.enabled, true);
    assert.equal(healthyEntry.loadError, undefined);

    assert.ok(brokenEntry, "corrupt installed extension must still be surfaced");
    assert.equal(brokenEntry.enabled, false);
    assert.ok(brokenEntry.loadError && brokenEntry.loadError.length > 0);
    assert.ok(
      errorLogs.some((args) => String(args[0]).includes("personal/broken")),
      "corrupt installed extension must be logged",
    );

    await assert.rejects(
      () => manager.setEnabled("personal/broken", true),
      /Cannot enable extension personal\/broken/,
    );
    await assert.rejects(() => manager.run({ id: "personal/broken", host: {} }), /failed to load/);

    // Users can still remove a corrupt installed extension cleanly.
    await manager.remove("personal/broken");
    const afterRemove = await manager.list();
    assert.deepEqual(
      afterRemove.map((item) => item.id),
      ["personal/healthy"],
    );
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(preparedRoot, { recursive: true, force: true });
  }
});

test("manifest parsing shares canonical host kinds and rejects malformed contributes.{mcp,hooks,skills}", async () => {
  assert.strictEqual(SUPPORTED_EXTENSION_HOST_KINDS, EXTENSION_HOST_KINDS);
  assert.strictEqual(SUPPORTED_EXTENSION_HOST_KINDS, MARKETPLACE_HOST_KINDS);

  const makeDump = (contributes: Record<string, unknown>): MarketplaceExtensionDump =>
    ({
      schemaVersion: 1,
      name: "schema-check",
      version: "1.0.0",
      sourceId: "personal",
      defaultLocale: "en-US",
      messages: {
        "en-US": {
          metadata: {
            displayName: "Schema Check",
            description: "Schema Check description.",
          },
        },
      },
      displayName: { message: "metadata.displayName" },
      description: { message: "metadata.description" },
      manifest: {
        supportedHosts: ["cli", "desktop"],
        contributes,
      },
    }) as unknown as MarketplaceExtensionDump;

  await assert.rejects(
    () => buildHostExtensionManifestFromDump(makeDump({ mcp: "not-an-array" })),
    /must be an array/,
  );
  await assert.rejects(
    () => buildHostExtensionManifestFromDump(makeDump({ hooks: { bad: true } })),
    /must be an array/,
  );
  await assert.rejects(
    () => buildHostExtensionManifestFromDump(makeDump({ skills: 42 })),
    /must be an array/,
  );
  await assert.rejects(
    () => buildHostExtensionManifestFromDump(makeDump({ rules: "not-an-object" })),
    /must be an object/,
  );
});

test("internal manager-only free functions are not leaked from the package root", () => {
  const api = extensionsPublicApi as Record<string, unknown>;
  const privateFunctions = [
    "removeInstalledExtension",
    "runInstalledExtension",
    "loadExtensionSettingsValues",
    "saveExtensionSettingsValues",
    "loadExtensionAuthorizationConfigurations",
    "collectExtensionSystemPromptContributions",
    "readPreparedExtensionManifestDirectory",
    "invalidateExtensionManifestCache",
  ];
  for (const name of privateFunctions) {
    assert.equal(
      api[name],
      undefined,
      `${name} must remain private behind createHostExtensionManager`,
    );
  }
});

test("replaceExisting self-heals an installed extension whose dump was corrupted on disk", async () => {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-ext-self-heal-"));
  const preparedRoot = await mkdtemp(join(tmpdir(), "spirit-ext-self-heal-src-"));
  try {
    const extDir = join(preparedRoot, "heal-me");
    await writePreparedExtension(extDir, { name: "heal-me", displayName: "Heal Me" });

    const errorLogs: unknown[][] = [];
    const logger = {
      log: () => {},
      error: (...args: unknown[]) => {
        errorLogs.push(args);
      },
    };
    const manager = createHostExtensionManager({ spiritDataDir, logger });
    const installed = await manager.installPreparedDirectory({ preparedDirectoryPath: extDir });

    await writeFile(installed.manifestPath, "{ broken json", "utf8");
    const brokenList = await manager.list();
    assert.equal(brokenList[0]?.enabled, false);
    assert.ok(brokenList[0]?.loadError);

    const healed = await manager.installPreparedDirectory({
      preparedDirectoryPath: extDir,
      replaceExisting: true,
    });
    assert.equal(healed.id, "personal/heal-me");
    assert.equal(healed.enabled, true);
    assert.equal(healed.loadError, undefined);

    const listed = await manager.list();
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.enabled, true);
    assert.equal(listed[0]?.loadError, undefined);
    assert.ok(
      errorLogs.some((args) => String(args[0]).includes("failed to read previous secret state")),
    );
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(preparedRoot, { recursive: true, force: true });
  }
});

test("concurrent installs and removals preserve all surviving entries in extensions.json", async () => {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-ext-concurrent-registry-"));
  const preparedRoot = await mkdtemp(join(tmpdir(), "spirit-ext-concurrent-registry-src-"));
  try {
    const extA = join(preparedRoot, "ext-a");
    const extB = join(preparedRoot, "ext-b");
    const extC = join(preparedRoot, "ext-c");
    await writePreparedExtension(extA, { name: "ext-a", displayName: "Ext A" });
    await writePreparedExtension(extB, { name: "ext-b", displayName: "Ext B" });
    await writePreparedExtension(extC, { name: "ext-c", displayName: "Ext C" });

    const manager = createHostExtensionManager({ spiritDataDir });
    await manager.installPreparedDirectory({
      preparedDirectoryPath: extA,
      fileName: "ext-a.zip",
      contentHash: "hash-a",
    });

    // Run two installs and a removal concurrently against the same extensions.json.
    await Promise.all([
      manager.installPreparedDirectory({
        preparedDirectoryPath: extB,
        fileName: "ext-b.zip",
        contentHash: "hash-b",
      }),
      manager.installPreparedDirectory({
        preparedDirectoryPath: extC,
        fileName: "ext-c.zip",
        contentHash: "hash-c",
      }),
      manager.remove("personal/ext-a"),
    ]);

    const registryPath = join(spiritDataDir, "extensions", "extensions.json");
    const entries = await loadExtensionRegistry(registryPath);
    assert.deepEqual(Array.from(entries.keys()).sort(), ["personal/ext-b", "personal/ext-c"]);
    assert.equal(entries.get("personal/ext-b")?.contentHash, "hash-b");
    assert.equal(entries.get("personal/ext-c")?.contentHash, "hash-c");
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(preparedRoot, { recursive: true, force: true });
  }
});

test("removing a corrupt installed extension still purges its declared secrets via registry metadata", async () => {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-ext-corrupt-secret-purge-"));
  const preparedRoot = await mkdtemp(join(tmpdir(), "spirit-ext-corrupt-secret-purge-src-"));
  try {
    const extDir = join(preparedRoot, "secret-ext");
    await writePreparedExtension(extDir, {
      name: "secret-ext",
      displayName: "Secret Ext",
      manifest: {
        supportedHosts: ["cli", "desktop"],
        requestedCapabilities: ["secret-storage"],
        secretSlots: ["oauthCredentials", "apiToken"],
      },
    });

    const deletedSecrets: Array<[string, string]> = [];
    const manager = createHostExtensionManager({
      spiritDataDir,
      stateStore: {
        async loadSettings() {
          return {};
        },
        async saveSettings() {},
        async loadSecret() {
          return "stored-token";
        },
        async saveSecret() {},
        async deleteSecret(extensionId, key) {
          deletedSecrets.push([extensionId, key]);
        },
      },
    });
    const installed = await manager.installPreparedDirectory({ preparedDirectoryPath: extDir });

    // Completely corrupt the installed dump so secretSlots cannot be parsed from disk.
    await writeFile(installed.manifestPath, "{ truncated", "utf8");

    const listed = await manager.list();
    assert.equal(listed[0]?.enabled, false);
    assert.ok(listed[0]?.loadError);

    await manager.remove(installed.id);
    assert.deepEqual(deletedSecrets, [
      ["personal/secret-ext", "oauthCredentials"],
      ["personal/secret-ext", "apiToken"],
    ]);
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(preparedRoot, { recursive: true, force: true });
  }
});

test("listInstalledExtensions fails visibly when a source directory cannot be read", async () => {
  if (process.platform === "win32" || process.getuid?.() === 0) {
    return;
  }
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-ext-unreadable-source-"));
  const preparedRoot = await mkdtemp(join(tmpdir(), "spirit-ext-unreadable-source-src-"));
  const sourceDir = join(spiritDataDir, "extensions", "personal");
  try {
    const extDir = join(preparedRoot, "visible-ext");
    await writePreparedExtension(extDir, { name: "visible-ext", displayName: "Visible Ext" });
    const manager = createHostExtensionManager({ spiritDataDir });
    await manager.installPreparedDirectory({ preparedDirectoryPath: extDir });

    await chmod(sourceDir, 0o000);
    await assert.rejects(() => manager.list(), /EACCES|EPERM/);
  } finally {
    await chmod(sourceDir, 0o755).catch(() => undefined);
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(preparedRoot, { recursive: true, force: true });
  }
});
