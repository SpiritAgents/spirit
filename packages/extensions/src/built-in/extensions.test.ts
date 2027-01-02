import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { test } from "vitest";

import { McpService } from "@spiritagent/agent-core";
import { checkExtensionUpdate } from "../marketplace/resolve.js";
import { localizedTestFields } from "@spiritagent/extension-toolkit/test-localization";

import { collectEnabledExtensionInstructionContributions } from "../extension-contributions.js";
import { createHostExtensionManager } from "../extensions.js";
import { loadBuiltInState } from "./state.js";
import {
  computeBuiltInEntryContentHash,
  ensureBuiltInExtensions,
  installBuiltInExtension,
  listMarketplaceCatalog,
  readBuiltInMarketplaceIndex,
  resolveBuiltInRegistryRoot,
} from "./extensions.js";

test("the built-in registry ships the version from each extension artifact", async () => {
  const index = await readBuiltInMarketplaceIndex();
  const extensionProjectsRoot = join(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../extensions",
  );
  for (const entry of index.extensions) {
    const contentDir = join(resolveBuiltInRegistryRoot(), "extensions", entry.name);
    const shippedPkgPath = join(contentDir, "package.json");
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

test.each(["exa", "hugging-face", "parallel"])(
  "%s switches tools on OAuth connect and disconnect",
  verifyOptionalOAuth,
);

async function verifyOptionalOAuth(name: string) {
  const id = `built-in/${name}`;
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-connector-loopback-data-"));
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-connector-loopback-ws-"));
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
      res.writeHead(202, { "Mcp-Session-Id": `mock-sess-${sessionCounter}` });
      res.end();
      return;
    }
    if (msg.method === "initialize") {
      sessionCounter += 1;
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Mcp-Session-Id": `mock-sess-${sessionCounter}`,
      });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            protocolVersion: "2025-11-25",
            capabilities: { tools: {} },
            serverInfo: { name: "mock-mcp", version: "1.0.0" },
          },
        }),
      );
      return;
    }
    if (msg.method === "tools/list") {
      seenAuthorizations.push(authHeader);
      const isAuthorized = authHeader === "Bearer test-oauth-token";
      if (authHeader !== undefined && !isAuthorized) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "invalid_token" }));
        return;
      }
      const tools = isAuthorized
        ? [
            {
              name: "search",
              description: "Search the web",
              inputSchema: { type: "object" },
            },
            {
              name: "create_job",
              description: "Create a job",
              inputSchema: { type: "object" },
            },
          ]
        : [
            {
              name: "search",
              description: "Keyless web search",
              inputSchema: { type: "object" },
            },
          ];
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Mcp-Session-Id": `mock-sess-${sessionCounter}`,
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
    const index = await readBuiltInMarketplaceIndex();
    assert.equal(index.extensions.find((entry) => entry.name === name)?.defaultInstalled, false);
    const installed = await installBuiltInExtension({
      spiritDataDir,
      extensionId: id,
    });
    // Connector backends resolve their shared OAuth runtime from the installed tree.
    const backend = await import(pathToFileURL(join(installed.directoryPath, "index.mjs")).href);
    assert.equal(typeof backend.activate, "function");
    const mcpPath = join(installed.directoryPath, "mcp.json");
    const mcpConfig = JSON.parse(await readFile(mcpPath, "utf8")) as {
      servers: Record<string, { transport: { url: string } }>;
    };
    assert.deepEqual(Object.keys(mcpConfig.servers), [name]);
    const { transport } = mcpConfig.servers[name]!;
    const { pathname, search } = new URL(transport.url);
    transport.url = `http://127.0.0.1:${address.port}${pathname}${search}`;
    await writeFile(mcpPath, `${JSON.stringify(mcpConfig, null, 2)}\n`, "utf8");

    service = new McpService(workspaceRoot, false, {
      extraConfigs: async () => {
        const collected = await collectEnabledExtensionInstructionContributions(
          await manager.list(),
          undefined,
          {
            loadSecret: async (extensionId, key) =>
              extensionId === id ? secretStore.get(key) : undefined,
          },
        );
        return {
          servers: collected.mcp.servers,
          extensionServerOwnership: collected.mcpOwnership,
        };
      },
    });

    const mcp = service;
    const verifyTools = async (expected: string[], authorization?: string) => {
      const previousRequests = seenAuthorizations.length;
      const changed = await mcp.refreshConfig();
      if (previousRequests > 0) assert.equal(changed, true);
      await mcp.ensureToolingCache();
      assert.deepEqual(
        mcp
          .catalogSnapshot()
          .servers.find((entry) => entry.name === name)
          ?.tools.map((tool) => tool.name),
        expected,
      );
      assert.ok(seenAuthorizations.length > previousRequests);
      assert.equal(seenAuthorizations.at(-1), authorization);
    };

    const credential = JSON.stringify({
      accessToken: "test-oauth-token",
      refreshToken: "test-refresh-token",
      accessTokenExpiresAt: Date.now() + 3_600_000,
    });
    await verifyTools(["search"]);
    secretStore.set("oauthCredentials", credential);
    await verifyTools(["search", "create_job"], "Bearer test-oauth-token");

    // A transient failure can leave a refresh grant in place until OAuth recovers.
    secretStore.set(
      "oauthCredentials",
      JSON.stringify({
        refreshToken: "test-refresh-token",
        accessTokenExpiresAt: Date.now() - 1000,
      }),
    );
    await verifyTools(["search"]);
    secretStore.set("oauthCredentials", credential);
    await verifyTools(["search", "create_job"], "Bearer test-oauth-token");
    secretStore.delete("oauthCredentials");
    await verifyTools(["search"]);
  } finally {
    await service?.dispose();
    server.close();
    server.closeIdleConnections();
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(workspaceRoot, { recursive: true, force: true });
  }
}

interface FixtureRegistry {
  root: string;
  setVersion(version: string): Promise<void>;
}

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
    assert.equal((await manager.get("built-in/extension-fixture"))?.installSource, "built-in");

    const again = await ensureBuiltInExtensions({
      spiritDataDir,
      manager,
      registryRoot: registry.root,
    });
    assert.deepEqual(again, []);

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

    // A temporary profile can live inside the checkout. Exercise a real SDK
    // download in a child that cannot fall back to the checkout's dependencies.
    const probe = new URL("../test-fixtures/shared-runtime-download.mjs", import.meta.url);
    await promisify(execFile)(process.execPath, [fileURLToPath(probe)], {
      cwd: dirname(sharedRuntimeHashPath),
    });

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
    assert.equal(
      await checkExtensionUpdate({ spiritDataDir }, "built-in/extension-fixture"),
      undefined,
    );
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(registry.root, { recursive: true, force: true });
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
