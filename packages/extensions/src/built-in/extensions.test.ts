import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "vitest";

import { McpService } from "@spiritagent/agent-core";
import { parseMarketplaceIndexText } from "@spiritagent/extension-toolkit";
import { localizedTestFields } from "@spiritagent/extension-toolkit/test-localization";

import { collectEnabledExtensionInstructionContributions } from "../extension-contributions.js";
import { createHostExtensionManager, installPreparedExtensionDirectory } from "../extensions.js";
import { loadBuiltInState } from "./state.js";
import {
  computeBuiltInEntryContentHash,
  ensureBuiltInExtensions,
  installBuiltInExtension,
  listMarketplaceCatalog,
  readBuiltInMarketplaceIndex,
  resolveBuiltInRegistryRoot,
} from "./extensions.js";

test("the shipped built-in registry is a valid marketplace.json (dogfood)", async () => {
  const index = await readBuiltInMarketplaceIndex();
  assert.equal(index.schemaVersion, 1);
  assert.equal(index.name, "built-in");
  assert.ok(Array.isArray(index.extensions));

  const raw = await readFile(
    join(resolveBuiltInRegistryRoot(), ".spirit", "marketplace.json"),
    "utf8",
  );
  assert.equal(parseMarketplaceIndexText(raw).name, "built-in");

  const extensionProjectsRoot = join(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../extensions",
  );
  for (const entry of index.extensions) {
    const contentDir = join(resolveBuiltInRegistryRoot(), "extensions", entry.name);
    const shippedPkgPath = join(contentDir, "package.json");
    assert.ok(existsSync(shippedPkgPath), `${entry.name}/package.json`);
    const featureArtifactPkgPath = join(
      extensionProjectsRoot,
      entry.name,
      "dist/extension/package.json",
    );
    const providerArtifactPkgPath = join(
      extensionProjectsRoot,
      "providers",
      entry.name,
      "dist/extension/package.json",
    );
    const artifactPkgPath = existsSync(featureArtifactPkgPath)
      ? featureArtifactPkgPath
      : providerArtifactPkgPath;
    const artifactPkg = JSON.parse(await readFile(artifactPkgPath, "utf8")) as { version: string };
    const shippedPkg = JSON.parse(await readFile(shippedPkgPath, "utf8")) as { version: string };
    assert.equal(entry.version, artifactPkg.version, entry.name);
    assert.equal(shippedPkg.version, artifactPkg.version, entry.name);
  }
});

test("Exa built-in artifact transitions Keyless -> OAuth -> Keyless against a local Streamable HTTP MCP server", async () => {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-exa-loopback-data-"));
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-exa-loopback-ws-"));
  const seenAuthorizations: Array<string | undefined> = [];
  let sessionCounter = 0;

  const server = createServer(async (req, res) => {
    if (req.method === "DELETE") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method === "GET") {
      res.writeHead(405);
      res.end();
      return;
    }
    const authHeader = req.headers.authorization;
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const msg = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      id?: number;
      method?: string;
    };
    if (msg.method === "notifications/initialized") {
      res.writeHead(202, { "Mcp-Session-Id": `exa-sess-${sessionCounter}` });
      res.end();
      return;
    }
    if (msg.method === "initialize") {
      sessionCounter += 1;
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Mcp-Session-Id": `exa-sess-${sessionCounter}`,
      });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            protocolVersion: "2025-11-25",
            capabilities: { tools: {} },
            serverInfo: { name: "mock-exa-mcp", version: "1.0.0" },
          },
        }),
      );
      return;
    }
    if (msg.method === "tools/list") {
      seenAuthorizations.push(authHeader);
      const isAuthorized = authHeader === "Bearer exa-oauth-token";
      if (authHeader !== undefined && !isAuthorized) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "invalid_token" }));
        return;
      }
      const tools = isAuthorized
        ? [
            {
              name: "web_search_exa",
              description: "Search the web",
              inputSchema: { type: "object" },
            },
            {
              name: "deep_researcher_start",
              description: "Authenticated deep research",
              inputSchema: { type: "object" },
            },
          ]
        : [
            {
              name: "web_search_exa",
              description: "Keyless web search",
              inputSchema: { type: "object" },
            },
          ];
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Mcp-Session-Id": `exa-sess-${sessionCounter}`,
      });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools } }));
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");

  const secretStore = new Map<string, string>();
  const manager = createHostExtensionManager({ spiritDataDir });
  let service: McpService | undefined;

  try {
    const installed = await installBuiltInExtension({
      spiritDataDir,
      extensionId: "built-in/exa",
    });
    const mcpPath = join(installed.directoryPath, "mcp.json");
    const mcpConfig = JSON.parse(await readFile(mcpPath, "utf8")) as {
      servers: {
        exa: {
          displayName: string;
          transport: { type: "http"; url: string; headers?: Record<string, string> };
        };
      };
    };
    assert.equal(mcpConfig.servers.exa.transport.url, "https://mcp.exa.ai/mcp");
    assert.equal(
      mcpConfig.servers.exa.transport.headers?.Authorization,
      "Bearer ${extension-secret?:oauthCredentials:accessToken}",
    );
    mcpConfig.servers.exa.transport.url = `http://127.0.0.1:${address.port}/mcp`;
    await writeFile(mcpPath, `${JSON.stringify(mcpConfig, null, 2)}\n`, "utf8");

    service = new McpService(workspaceRoot, false, {
      extraConfigs: async () => {
        const collected = await collectEnabledExtensionInstructionContributions(
          await manager.list(),
          undefined,
          {
            loadSecret: async (extensionId, key) =>
              extensionId === "built-in/exa" ? secretStore.get(key) : undefined,
          },
        );
        return {
          servers: collected.mcp.servers,
          extensionServerOwnership: collected.mcpOwnership,
        };
      },
    });

    // 1. Keyless before authorization: no Authorization header is sent and keyless tools load.
    await service.refreshConfig();
    await service.ensureToolingCache();
    assert.deepEqual(
      service
        .catalogSnapshot()
        .servers.find((entry) => entry.name === "exa")
        ?.tools.map((tool) => tool.name),
      ["web_search_exa"],
    );
    assert.equal(seenAuthorizations.at(-1), undefined);

    // 2. OAuth stored: refresh attaches Bearer token and exposes authenticated tools.
    secretStore.set(
      "oauthCredentials",
      JSON.stringify({
        accessToken: "exa-oauth-token",
        refreshToken: "exa-refresh-token",
        accessTokenExpiresAt: Date.now() + 3_600_000,
      }),
    );
    assert.equal(await service.refreshConfig(), true);
    await service.ensureToolingCache();
    assert.deepEqual(
      service
        .catalogSnapshot()
        .servers.find((entry) => entry.name === "exa")
        ?.tools.map((tool) => tool.name),
      ["web_search_exa", "deep_researcher_start"],
    );
    assert.equal(seenAuthorizations.at(-1), "Bearer exa-oauth-token");

    // 3. Disconnected: secret removed, header omitted again, and keyless tools return.
    secretStore.delete("oauthCredentials");
    assert.equal(await service.refreshConfig(), true);
    await service.ensureToolingCache();
    assert.deepEqual(
      service
        .catalogSnapshot()
        .servers.find((entry) => entry.name === "exa")
        ?.tools.map((tool) => tool.name),
      ["web_search_exa"],
    );
    assert.equal(seenAuthorizations.at(-1), undefined);
  } finally {
    await service?.dispose();
    server.close();
    server.closeIdleConnections();
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

interface FixtureRegistry {
  root: string;
  setVersion(version: string): Promise<void>;
}

/** A temp registry in the built-in layout: `.spirit/marketplace.json` + `extensions/<name>/`. */
async function writeFixtureRegistry(root: string, version: string): Promise<void> {
  const index = {
    schemaVersion: 1,
    name: "built-in",
    displayName: "Built-in",
    extensions: [
      {
        name: "extension-fixture",
        version,
        source: "./extensions/extension-fixture",
        ...localizedTestFields("Fixture", "Built-in fixture extension."),
        defaultInstalled: true,
        manifest: { supportedHosts: ["desktop"] },
      },
      {
        name: "extension-opt-in",
        version,
        source: "./extensions/extension-opt-in",
        ...localizedTestFields("Opt-in", "Opt-in fixture extension."),
        defaultInstalled: false,
        manifest: { supportedHosts: ["desktop"] },
      },
      {
        name: "extension-cli-only",
        version,
        source: "./extensions/extension-cli-only",
        ...localizedTestFields("CLI only", "CLI-only fixture extension."),
        defaultInstalled: true,
        manifest: { supportedHosts: ["cli"] },
      },
    ],
  };
  await mkdir(join(root, ".spirit"), { recursive: true });
  await writeFile(
    join(root, ".spirit", "marketplace.json"),
    `${JSON.stringify(index, null, 2)}\n`,
    "utf8",
  );
  for (const name of ["extension-fixture", "extension-opt-in", "extension-cli-only"]) {
    const contentDir = join(root, "extensions", name);
    await mkdir(contentDir, { recursive: true });
    await writeFile(
      join(contentDir, "package.json"),
      `${JSON.stringify({ name, version }, null, 2)}\n`,
      "utf8",
    );
    await writeFile(join(contentDir, "VERSION.txt"), `${version}\n`, "utf8");
  }
}

async function makeFixtureRegistry(version: string): Promise<FixtureRegistry> {
  const root = await mkdtemp(join(tmpdir(), "spirit-built-in-registry-"));
  await writeFixtureRegistry(root, version);
  return {
    root,
    async setVersion(next: string) {
      await writeFixtureRegistry(root, next);
    },
  };
}

test("ensureBuiltInExtensions seeds defaultInstalled entries across hosts and skips unchanged recopies", async () => {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-built-in-seed-"));
  const registry = await makeFixtureRegistry("1.0.0");
  try {
    const manager = createHostExtensionManager({ spiritDataDir });
    const seeded = await ensureBuiltInExtensions({
      spiritDataDir,
      manager,
      registryRoot: registry.root,
    });
    assert.deepEqual(seeded.map((item) => item.id).sort(), [
      "built-in/extension-cli-only",
      "built-in/extension-fixture",
    ]);
    const firstInstalledAt = (await manager.list()).find(
      (item) => item.id === "built-in/extension-fixture",
    )?.installedAtUnixMs;
    assert.ok(firstInstalledAt);

    // Identical version + contentHash skips copying and preserves installedAtUnixMs.
    await new Promise((resolve) => setTimeout(resolve, 10));
    const again = await ensureBuiltInExtensions({
      spiritDataDir,
      manager,
      registryRoot: registry.root,
    });
    assert.deepEqual(again, []);
    const secondInstalledAt = (await manager.list()).find(
      (item) => item.id === "built-in/extension-fixture",
    )?.installedAtUnixMs;
    assert.equal(secondInstalledAt, firstInstalledAt);

    await manager.remove("built-in/extension-fixture");
    await manager.remove("built-in/extension-cli-only");
    const state = await loadBuiltInState(spiritDataDir);
    assert.ok(state.removedExtensionIds.includes("built-in/extension-fixture"));
    const afterRemoval = await ensureBuiltInExtensions({
      spiritDataDir,
      manager,
      registryRoot: registry.root,
    });
    assert.equal(afterRemoval.length, 0);
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(registry.root, { recursive: true, force: true });
  }
});

test("ensureBuiltInExtensions recopies installed built-ins when version or content changes", async () => {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-built-in-update-"));
  const registry = await makeFixtureRegistry("1.0.0");
  try {
    const manager = createHostExtensionManager({ spiritDataDir });
    await ensureBuiltInExtensions({
      spiritDataDir,
      manager,
      registryRoot: registry.root,
    });

    await registry.setVersion("1.1.0");
    const updated = await ensureBuiltInExtensions({
      spiritDataDir,
      manager,
      registryRoot: registry.root,
    });
    assert.deepEqual(updated.map((item) => item.id).sort(), [
      "built-in/extension-cli-only",
      "built-in/extension-fixture",
    ]);
    const listed = await manager.list();
    const fixture = listed.find((item) => item.id === "built-in/extension-fixture");
    assert.equal(fixture?.manifest.version, "1.1.0");
    const content = await readFile(join(fixture!.directoryPath, "VERSION.txt"), "utf8");
    assert.equal(content.trim(), "1.1.0");

    await writeFile(join(registry.root, "extensions/extension-fixture/VERSION.txt"), "1.1.0-hot\n");
    const sameVersion = await ensureBuiltInExtensions({
      spiritDataDir,
      manager,
      registryRoot: registry.root,
    });
    assert.deepEqual(
      sameVersion.map((item) => item.id),
      ["built-in/extension-fixture"],
    );
    const hotContent = await readFile(join(fixture!.directoryPath, "VERSION.txt"), "utf8");
    assert.equal(hotContent.trim(), "1.1.0-hot");
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(registry.root, { recursive: true, force: true });
  }
});

test("ensureBuiltInExtensions honors precomputed contentHash fast-path and reinstalls on hash mismatch", async () => {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-built-in-precomputed-"));
  const registryRoot = await mkdtemp(join(tmpdir(), "spirit-built-in-precomputed-reg-"));
  try {
    const writePrecomputedRegistry = async (contentHash: string, marker: string) => {
      const index = {
        schemaVersion: 1,
        name: "built-in",
        displayName: "Built-in",
        extensions: [
          {
            name: "fast-fixture",
            version: "1.0.0",
            source: "./extensions/fast-fixture",
            ...localizedTestFields("Fast Fixture", "Precomputed hash fixture."),
            defaultInstalled: true,
            contentHash,
            manifest: { supportedHosts: ["desktop"] },
          },
        ],
      };
      await mkdir(join(registryRoot, ".spirit"), { recursive: true });
      await writeFile(
        join(registryRoot, ".spirit", "marketplace.json"),
        `${JSON.stringify(index, null, 2)}\n`,
        "utf8",
      );
      const extDir = join(registryRoot, "extensions", "fast-fixture");
      await mkdir(extDir, { recursive: true });
      await writeFile(
        join(extDir, "package.json"),
        `${JSON.stringify({ name: "fast-fixture", version: "1.0.0" }, null, 2)}\n`,
        "utf8",
      );
      await writeFile(join(extDir, "MARKER.txt"), marker, "utf8");
    };

    const manager = createHostExtensionManager({ spiritDataDir });
    await writePrecomputedRegistry("hash-v1", "payload-v1");
    const initial = await ensureBuiltInExtensions({
      spiritDataDir,
      manager,
      registryRoot,
    });
    assert.deepEqual(
      initial.map((item) => item.id),
      ["built-in/fast-fixture"],
    );
    const firstInstalledAt = (await manager.list())[0]?.installedAtUnixMs;
    assert.ok(firstInstalledAt);

    // Mutate disk file WITHOUT changing precomputed contentHash: fast-path trusts manifest hash
    // and skips re-hashing/recopying from disk.
    await writeFile(join(registryRoot, "extensions", "fast-fixture", "MARKER.txt"), "disk-only");
    const skipped = await ensureBuiltInExtensions({
      spiritDataDir,
      manager,
      registryRoot,
    });
    assert.deepEqual(skipped, []);
    const afterSkip = (await manager.list())[0];
    assert.equal(afterSkip?.installedAtUnixMs, firstInstalledAt);
    assert.equal(
      await readFile(join(afterSkip!.directoryPath, "MARKER.txt"), "utf8"),
      "payload-v1",
    );

    // Updating the precomputed contentHash triggers reinstall and refreshes the payload.
    await writePrecomputedRegistry("hash-v2", "payload-v2");
    const refreshed = await ensureBuiltInExtensions({
      spiritDataDir,
      manager,
      registryRoot,
    });
    assert.deepEqual(
      refreshed.map((item) => item.id),
      ["built-in/fast-fixture"],
    );
    const afterRefresh = (await manager.list())[0];
    assert.equal(afterRefresh?.contentHash, "hash-v2");
    assert.equal(
      await readFile(join(afterRefresh!.directoryPath, "MARKER.txt"), "utf8"),
      "payload-v2",
    );
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(registryRoot, { recursive: true, force: true });
  }
});

test("shipped built-in registry has precomputed contentHashes matching live hashes and synced shared runtime", async () => {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-built-in-shared-"));
  try {
    const index = await readBuiltInMarketplaceIndex();
    for (const entry of index.extensions) {
      assert.ok(
        typeof entry.contentHash === "string" && entry.contentHash.length === 64,
        `${entry.name} should have a 64-char sha256 contentHash`,
      );
      const computed = await computeBuiltInEntryContentHash(entry);
      assert.equal(
        entry.contentHash,
        computed,
        `${entry.name} precomputed contentHash must match computeBuiltInEntryContentHash`,
      );
    }

    const optInEntry = index.extensions.find((entry) => entry.defaultInstalled === false);
    assert.ok(optInEntry, "expected at least one non-defaultInstalled built-in extension");

    const manager = createHostExtensionManager({ spiritDataDir });
    await Promise.all([
      ensureBuiltInExtensions({ spiritDataDir, manager }),
      installBuiltInExtension({
        spiritDataDir,
        extensionId: `built-in/${optInEntry.name}`,
      }),
    ]);

    const sharedRuntimeHashPath = join(
      spiritDataDir,
      "extensions",
      "built-in",
      ".shared",
      ".content-hash",
    );
    assert.equal(existsSync(sharedRuntimeHashPath), true);

    // .shared must not appear as an installed extension in manager.list().
    const installed = await manager.list();
    assert.equal(
      installed.some((item) => item.id.includes(".shared")),
      false,
    );
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
  }
});

test("listMarketplaceCatalog merges built-in entries with installed state", async () => {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-built-in-catalog-"));
  const registry = await makeFixtureRegistry("1.0.0");
  try {
    const before = await listMarketplaceCatalog({
      spiritDataDir,
      registryRoot: registry.root,
    });
    const names = before.map((item) => item.id).sort();
    assert.deepEqual(names, [
      "built-in/extension-cli-only",
      "built-in/extension-fixture",
      "built-in/extension-opt-in",
    ]);
    assert.equal(before.find((item) => item.id === "built-in/extension-fixture")?.installed, false);
    assert.equal(
      before.find((item) => item.id === "built-in/extension-fixture")?.manifest.displayName,
      "Fixture",
    );

    await installBuiltInExtension({
      spiritDataDir,
      extensionId: "built-in/extension-fixture",
      registryRoot: registry.root,
    });
    const after = await listMarketplaceCatalog({
      spiritDataDir,
      registryRoot: registry.root,
    });
    assert.equal(after.find((item) => item.id === "built-in/extension-fixture")?.installed, true);
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(registry.root, { recursive: true, force: true });
  }
});

test("marketplace catalog keeps installed personal extensions and drops them after uninstall", async () => {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-marketplace-catalog-"));
  const preparedRoot = await mkdtemp(join(tmpdir(), "spirit-marketplace-zip-"));
  try {
    const manager = createHostExtensionManager({
      spiritDataDir,
    });

    await ensureBuiltInExtensions({ spiritDataDir, manager });

    const packageDir = join(preparedRoot, "zip-ext");
    await mkdir(join(packageDir, ".spirit"), { recursive: true });
    await writeFile(
      join(packageDir, "package.json"),
      `${JSON.stringify({ name: "extension-catalog-zip-demo", version: "0.0.1" }, null, 2)}\n`,
      "utf8",
    );
    await writeFile(
      join(packageDir, ".spirit", "extension.json"),
      `${JSON.stringify(
        {
          schemaVersion: 1,
          name: "extension-catalog-zip-demo",
          version: "0.0.1",
          sourceId: "personal",
          ...localizedTestFields("Catalog zip demo", "archive catalog fixture"),
          manifest: { supportedHosts: ["desktop"] },
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    const zipInstalled = await installPreparedExtensionDirectory(
      { spiritDataDir },
      { preparedDirectoryPath: packageDir },
    );
    assert.equal(zipInstalled.id, "personal/extension-catalog-zip-demo");
    const withZip = await listMarketplaceCatalog({ spiritDataDir });
    assert.equal(withZip.find((item) => item.id === zipInstalled.id)?.installed, true);

    await manager.remove(zipInstalled.id);
    const withoutZip = await listMarketplaceCatalog({ spiritDataDir });
    assert.equal(
      withoutZip.some((item) => item.id === zipInstalled.id),
      false,
    );
    const state = await loadBuiltInState(spiritDataDir);
    assert.equal(state.removedExtensionIds.includes(zipInstalled.id), false);
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(preparedRoot, { recursive: true, force: true });
  }
});

test("ensureBuiltInExtensions upgrades remaining built-in entries even if a replaced extension's deactivate throws", async () => {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-builtin-deactivate-err-"));
  const registryRoot = await mkdtemp(join(tmpdir(), "spirit-builtin-reg-"));

  async function writeTwoEntryRegistry(versionA: string, versionB: string): Promise<void> {
    for (const [name, version] of [
      ["extension-alpha", versionA],
      ["extension-beta", versionB],
    ] as const) {
      const extDir = join(registryRoot, "extensions", name);
      await mkdir(extDir, { recursive: true });
      await writeFile(
        join(extDir, "package.json"),
        `${JSON.stringify({ name, version }, null, 2)}\n`,
        "utf8",
      );
    }
    await mkdir(join(registryRoot, ".spirit"), { recursive: true });
    await writeFile(
      join(registryRoot, ".spirit", "marketplace.json"),
      `${JSON.stringify(
        {
          schemaVersion: 1,
          name: "built-in",
          displayName: "Built-in",
          extensions: [
            {
              name: "extension-alpha",
              version: versionA,
              source: "./extensions/extension-alpha",
              ...localizedTestFields("Alpha", "Alpha fixture"),
              manifest: { supportedHosts: ["desktop"] },
            },
            {
              name: "extension-beta",
              version: versionB,
              source: "./extensions/extension-beta",
              ...localizedTestFields("Beta", "Beta fixture"),
              manifest: { supportedHosts: ["desktop"] },
            },
          ],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
  }

  try {
    await writeTwoEntryRegistry("1.0.0", "1.0.0");
    const manager = createHostExtensionManager({ spiritDataDir });
    await ensureBuiltInExtensions({ spiritDataDir, manager, registryRoot });

    // Upgrade both built-ins while deactivating the first throws (simulating a broken dependent's dispose()).
    await writeTwoEntryRegistry("2.0.0", "2.0.0");
    const deactivated: string[] = [];
    await assert.rejects(
      () =>
        ensureBuiltInExtensions({
          spiritDataDir,
          registryRoot,
          manager: {
            list: (options) => manager.list(options),
            async deactivate(id) {
              deactivated.push(id);
              if (id === "built-in/extension-alpha") {
                throw new Error("dependent dispose failed");
              }
            },
          },
        }),
      /dependent dispose failed/,
    );

    assert.deepEqual(deactivated, ["built-in/extension-alpha", "built-in/extension-beta"]);
    const installed = await manager.list();
    assert.equal(
      installed.find((item) => item.id === "built-in/extension-alpha")?.manifest.version,
      "2.0.0",
    );
    assert.equal(
      installed.find((item) => item.id === "built-in/extension-beta")?.manifest.version,
      "2.0.0",
    );
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(registryRoot, { recursive: true, force: true });
  }
});
