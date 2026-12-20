import assert from "node:assert/strict";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, vi } from "vitest";

import {
  createExtensionWorkspace,
  writePreparedExtension,
} from "./test-fixtures/prepared-extension.js";

import {
  collectEnabledExtensionInstructionContributions,
  collectHostedMcpServerTargets,
  createHostExtensionManager,
  installPreparedExtensionDirectory,
} from "./index.js";

const TOGGLE_EVENTS_GLOBAL = "__spiritExtensionToggleDemoEvents";

async function installToggleDemoFixture() {
  const { spiritDataDir, preparedRoot } = await createExtensionWorkspace();
  const packageDir = join(preparedRoot, "toggle-demo");
  await writePreparedExtension(packageDir, {
    name: "extension-toggle-demo",
    displayName: "Toggle demo",
    manifest: {
      supportedHosts: ["desktop"],
      activationEvents: ["onStartup"],
      requestedCapabilities: ["system-prompt"],
    },
    mainCode: `export function activate() {
  return {
    systemPrompt: "fixture prompt",
    onEvent() {
      globalThis.${TOGGLE_EVENTS_GLOBAL} = (globalThis.${TOGGLE_EVENTS_GLOBAL} ?? 0) + 1;
    },
  };
}
`,
  });

  const installed = await installPreparedExtensionDirectory(
    { spiritDataDir },
    { preparedDirectoryPath: packageDir },
  );
  return { spiritDataDir, extensionId: installed.id };
}

function readToggleEventCount(): number {
  return (globalThis as Record<string, unknown>)[TOGGLE_EVENTS_GLOBAL] as number;
}

test("extensions are enabled by default and setEnabled persists per-host overrides", async () => {
  const fixture = await installToggleDemoFixture();
  assert.equal(fixture.extensionId, "personal/extension-toggle-demo");
  const manager = createHostExtensionManager({
    spiritDataDir: fixture.spiritDataDir,
  });

  const initially = await manager.list();
  assert.equal(initially.find((item) => item.id === fixture.extensionId)?.enabled, true);

  await manager.setEnabled(fixture.extensionId, false);
  const disabled = await manager.list();
  assert.equal(disabled.find((item) => item.id === fixture.extensionId)?.enabled, false);
  const stateRaw = JSON.parse(
    await readFile(join(fixture.spiritDataDir, "extensions", "extensions-state.json"), "utf8"),
  ) as { enabledOverrides?: Record<string, boolean> };
  assert.equal(stateRaw.enabledOverrides?.[fixture.extensionId], false);

  await manager.setEnabled(fixture.extensionId, true);
  const reenabled = await manager.list();
  assert.equal(reenabled.find((item) => item.id === fixture.extensionId)?.enabled, true);
  const prunedRaw = JSON.parse(
    await readFile(join(fixture.spiritDataDir, "extensions", "extensions-state.json"), "utf8"),
  ) as { enabledOverrides?: Record<string, boolean> };
  assert.equal(fixture.extensionId in (prunedRaw.enabledOverrides ?? {}), false);

  await assert.rejects(
    () => manager.setEnabled("personal/extension-missing", false),
    /Extension not found/,
  );
});

test("disabled extensions contribute no prompts, events, or runs", async () => {
  const fixture = await installToggleDemoFixture();
  try {
    (globalThis as Record<string, unknown>)[TOGGLE_EVENTS_GLOBAL] = 0;
    const manager = createHostExtensionManager({
      spiritDataDir: fixture.spiritDataDir,
    });
    const host = {};

    assert.equal((await manager.collectSystemPromptContributions({ host })).length, 1);
    await manager.dispatchEvent({ event: { type: "onStartup" }, host });
    assert.equal(readToggleEventCount(), 1);
    await manager.run({ id: fixture.extensionId, host });

    await manager.setEnabled(fixture.extensionId, false);

    assert.equal((await manager.collectSystemPromptContributions({ host })).length, 0);
    await manager.dispatchEvent({ event: { type: "onStartup" }, host });
    assert.equal(readToggleEventCount(), 1);
    await assert.rejects(
      () => manager.run({ id: fixture.extensionId, host }),
      /The extension is disabled/,
    );

    await manager.setEnabled(fixture.extensionId, true);
    await manager.dispatchEvent({ event: { type: "onStartup" }, host });
    assert.equal(readToggleEventCount(), 2);
  } finally {
    delete (globalThis as Record<string, unknown>)[TOGGLE_EVENTS_GLOBAL];
  }
});

async function writeViewPackage(dir: string, views: unknown[], files: Record<string, string> = {}) {
  await writePreparedExtension(dir, {
    name: "views",
    manifest: { requestedCapabilities: ["ui"], contributes: { ui: { views } } },
    files,
  });
}

test("sidebar pages localize their names and reject invalid or duplicate entries", async () => {
  const { spiritDataDir, preparedRoot } = await createExtensionWorkspace();
  const page = {
    id: "notes",
    name: "Notes",
    path: "ui/notes.html",
    icon: { type: "spirit", name: "globe" },
  };
  const install = async (name: string, pages: unknown[]) => {
    const directory = join(preparedRoot, name);
    await writePreparedExtension(directory, {
      name,
      manifest: { requestedCapabilities: ["ui"], contributes: { ui: { pages } } },
      files: { "ui/notes.html": "<!doctype html>" },
    });
    return installPreparedExtensionDirectory(
      { spiritDataDir },
      { preparedDirectoryPath: directory },
    );
  };
  const installed = await install("pages", [page]);
  assert.deepEqual(installed.manifest.contributes?.ui?.pages, [page]);
  await assert.rejects(install("duplicate", [page, page]), /duplicate page id/);
  await assert.rejects(install("invalid", [{ ...page, path: "ui/notes.js" }]), /HTML page/);
  await assert.rejects(install("escape", [{ ...page, path: "../notes.html" }]));
});

test("desktop views-only contributions parse and reject illegal view paths", async () => {
  const { spiritDataDir, preparedRoot } = await createExtensionWorkspace();
  const viewsOnlyDir = join(preparedRoot, "views-only");
  await writeViewPackage(
    viewsOnlyDir,
    [{ id: "enable", path: "ui/enable.html", title: "Enable", width: 480 }],
    { "ui/enable.html": "<!doctype html>" },
  );
  const installed = await installPreparedExtensionDirectory(
    { spiritDataDir },
    { preparedDirectoryPath: viewsOnlyDir },
  );
  assert.deepEqual(installed.manifest.contributes?.ui, {
    views: [{ id: "enable", path: "ui/enable.html", title: "Enable", width: 480 }],
  });

  const sourcePathDir = join(preparedRoot, "tsx-path");
  await writeViewPackage(sourcePathDir, [{ id: "enable", path: "ui/enable.tsx" }]);
  await assert.rejects(
    () =>
      installPreparedExtensionDirectory(
        { spiritDataDir },
        { preparedDirectoryPath: sourcePathDir },
      ),
    /\.html page/,
  );

  const duplicateDir = join(preparedRoot, "duplicate-id");
  await writeViewPackage(duplicateDir, [
    { id: "enable", path: "ui/a.html" },
    { id: "enable", path: "ui/b.html" },
  ]);
  await assert.rejects(
    () =>
      installPreparedExtensionDirectory({ spiritDataDir }, { preparedDirectoryPath: duplicateDir }),
    /duplicate view id/,
  );
});

test("WebView events activate the owning backend handler", async () => {
  const { spiritDataDir, preparedRoot } = await createExtensionWorkspace();
  const eventKey = "__spiritExtensionWebViewEvent";
  try {
    const packageDir = join(preparedRoot, "web-view-events");
    await writePreparedExtension(packageDir, {
      name: "web-view-events",
      displayName: "WebView events",
      manifest: {
        supportedHosts: ["desktop"],
        requestedCapabilities: ["ui", "desktop-webview-display", "desktop-webview-control"],
        contributes: {
          ui: {
            tabs: [
              {
                id: "browser",
                name: "Browser",
                path: "browser.html",
                icon: { type: "spirit", name: "globe" },
              },
            ],
          },
        },
      },
      mainCode: `export function activate() {}
export function onWebViewEvent(event) {
  globalThis.${eventKey} = {
    viewId: event.state.viewId,
    url: event.state.url,
  };
}
`,
    });
    const manager = createHostExtensionManager({ spiritDataDir });
    const installed = await manager.installPreparedDirectory({ preparedDirectoryPath: packageDir });
    await manager.dispatchWebViewEvent({
      event: {
        extensionId: installed.id,
        contributionId: "browser",
        instanceId: "instance-1",
        state: {
          viewId: "view-1",
          url: "http://127.0.0.1:4173",
          title: "Fixture",
          isLoading: false,
          canGoBack: false,
          canGoForward: false,
        },
      },
      host: { marker: "bound" },
    });
    assert.deepEqual((globalThis as Record<string, unknown>)[eventKey], {
      viewId: "view-1",
      url: "http://127.0.0.1:4173",
    });
  } finally {
    delete (globalThis as Record<string, unknown>)[eventKey];
  }
});

test("extension-transport MCP servers are collected and created from the activated backend", async () => {
  const { spiritDataDir, preparedRoot } = await createExtensionWorkspace();
  const packageDir = join(preparedRoot, "hosted-mcp");
  await writePreparedExtension(packageDir, {
    name: "hosted-mcp",
    displayName: "Hosted MCP",
    manifest: {
      supportedHosts: ["desktop"],
      requestedCapabilities: ["mcp"],
      contributes: {
        mcp: [{ name: "notes", displayName: "Notes", transport: "extension" }],
      },
    },
    files: {
      "mcp.json": JSON.stringify({
        servers: { notes: { transport: { type: "extension", extensionId: "spoofed" } } },
      }),
    },
    mainCode: `export function activate() {
          return {
            mcpServers: {
              notes: ({ host }) => ({
                host: host.marker,
                async connect() {},
                async close() {},
              }),
            },
          };
        }
`,
  });
  const manager = createHostExtensionManager({ spiritDataDir });
  const installed = await manager.installPreparedDirectory({ preparedDirectoryPath: packageDir });
  assert.deepEqual(collectHostedMcpServerTargets(await manager.list()), [
    { extensionId: installed.id, server: "notes" },
  ]);

  const server = (await manager.createMcpServer({
    extensionId: installed.id,
    server: "notes",
    host: {
      forExtension(extensionId: string) {
        return { marker: `bound:${extensionId}` };
      },
    },
  })) as unknown as { host: string };
  assert.equal(server.host, `bound:${installed.id}`);
  await assert.rejects(
    manager.createMcpServer({ extensionId: installed.id, server: "missing", host: {} }),
    /does not host the MCP server/,
  );

  const contributions = await collectEnabledExtensionInstructionContributions(await manager.list());
  assert.deepEqual(contributions.mcp.servers.notes?.transport, {
    type: "extension",
    extensionId: installed.id,
    server: "notes",
  });
});

test("manifest discovery cache returns stable frozen list on hit and invalidates on install, replace, toggle, remove, and disk edits", async () => {
  const { spiritDataDir, preparedRoot } = await createExtensionWorkspace();
  const alphaV1Dir = join(preparedRoot, "alpha-v1");
  const alphaV2Dir = join(preparedRoot, "alpha-v2");
  const betaDir = join(preparedRoot, "beta");

  await writePreparedExtension(alphaV1Dir, {
    name: "cache-alpha",
    version: "1.0.0",
    displayName: "Cache Alpha",
  });
  await writePreparedExtension(alphaV2Dir, {
    name: "cache-alpha",
    version: "2.0.0",
    displayName: "Cache Alpha",
  });
  await writePreparedExtension(betaDir, {
    name: "cache-beta",
    version: "1.0.0",
    displayName: "Cache Beta",
  });

  const manager = createHostExtensionManager({ spiritDataDir });
  await manager.installPreparedDirectory({ preparedDirectoryPath: alphaV1Dir });

  // Cache hit returns the exact same frozen array reference and resolves via O(1) index.
  const firstList = await manager.list();
  const secondList = await manager.list();
  assert.equal(firstList, secondList);
  assert.equal(Object.isFrozen(firstList), true);
  assert.equal((await manager.get("personal/cache-alpha"))?.manifest.version, "1.0.0");

  // Install invalidates cache immediately.
  await manager.installPreparedDirectory({ preparedDirectoryPath: betaDir });
  const afterInstall = await manager.list();
  assert.notEqual(afterInstall, firstList);
  assert.deepEqual(
    afterInstall.map((item) => item.id),
    ["personal/cache-alpha", "personal/cache-beta"],
  );

  // Replace invalidates cache immediately.
  await manager.installPreparedDirectory({
    preparedDirectoryPath: alphaV2Dir,
    replaceExisting: true,
  });
  assert.equal((await manager.get("personal/cache-alpha"))?.manifest.version, "2.0.0");

  // Toggle disable/enable invalidates cache immediately.
  await manager.setEnabled("personal/cache-alpha", false);
  assert.equal((await manager.get("personal/cache-alpha"))?.enabled, false);
  await manager.setEnabled("personal/cache-alpha", true);
  assert.equal((await manager.get("personal/cache-alpha"))?.enabled, true);

  // Simulated cross-process toggle write to extensions-state.json is visible immediately (0ms lag).
  const statePath = join(spiritDataDir, "extensions", "extensions-state.json");
  await writeFile(
    statePath,
    JSON.stringify({ enabledOverrides: { "personal/cache-beta": false } }),
    "utf8",
  );
  assert.equal((await manager.get("personal/cache-beta"))?.enabled, false);

  // Out-of-band direct edit to an installed dump is picked up automatically by the fs watcher.
  const alphaEntry = await manager.get("personal/cache-alpha");
  assert.ok(alphaEntry);
  await writeFile(alphaEntry.manifestPath, "{ invalid json", "utf8");
  await vi.waitFor(
    async () => {
      const updated = await manager.get("personal/cache-alpha");
      assert.equal(updated?.enabled, false);
      assert.ok(updated?.loadError);
    },
    { timeout: 3_000, interval: 25 },
  );

  // Remove invalidates cache immediately.
  await manager.remove("personal/cache-alpha");
  assert.equal(await manager.get("personal/cache-alpha"), undefined);
  assert.deepEqual(
    (await manager.list()).map((item) => item.id),
    ["personal/cache-beta"],
  );

  // Deleting and recreating extensionsDir replaces the directory watcher cleanly (new inode).
  await rm(join(spiritDataDir, "extensions"), { recursive: true, force: true });
  assert.deepEqual(await manager.list(), []);
  await manager.installPreparedDirectory({ preparedDirectoryPath: betaDir });
  const reinstalledBeta = await manager.get("personal/cache-beta");
  assert.ok(reinstalledBeta);
  await writeFile(reinstalledBeta.manifestPath, "{ invalid json", "utf8");
  await vi.waitFor(
    async () => {
      const updated = await manager.get("personal/cache-beta");
      assert.equal(updated?.enabled, false);
      assert.ok(updated?.loadError);
    },
    { timeout: 3_000, interval: 25 },
  );
});

test("parallel consumes validation fails before activating sibling providers when a required dependency is missing", async () => {
  const { spiritDataDir, preparedRoot } = await createExtensionWorkspace();
  const providerActivatedKey = "__spiritPreselectSiblingProviderActivated";
  try {
    (globalThis as Record<string, unknown>)[providerActivatedKey] = 0;
    const providerDir = join(preparedRoot, "valid-provider");
    await writePreparedExtension(providerDir, {
      name: "valid-provider",
      displayName: "Valid Provider",
      manifest: {
        supportedHosts: ["desktop"],
        exports: { "test.valid": { version: "1.0.0" } },
      },
      mainCode: `
export function activate() {
  globalThis.${providerActivatedKey} = (globalThis.${providerActivatedKey} ?? 0) + 1;
  return { exports: { "test.valid": { ok: true } } };
}
`,
    });
    const consumerDir = join(preparedRoot, "broken-consumer");
    await writePreparedExtension(consumerDir, {
      name: "broken-consumer",
      displayName: "Broken Consumer",
      manifest: {
        supportedHosts: ["desktop"],
        consumes: {
          "test.valid": "^1.0.0",
          "test.missing": "^1.0.0",
        },
      },
      mainCode: `export function activate() {}`,
    });

    const manager = createHostExtensionManager({ spiritDataDir });
    await manager.installPreparedDirectory({ preparedDirectoryPath: providerDir });
    await manager.installPreparedDirectory({ preparedDirectoryPath: consumerDir });

    await assert.rejects(
      () => manager.run({ id: "personal/broken-consumer", host: {} }),
      /Missing required extension API "test\.missing"/,
    );
    assert.equal((globalThis as Record<string, unknown>)[providerActivatedKey], 0);
    await manager.deactivateAll();
  } finally {
    delete (globalThis as Record<string, unknown>)[providerActivatedKey];
  }
});

test("parallel onStartup dispatch and system-prompt collection preserve deterministic sorted order", async () => {
  const { spiritDataDir, preparedRoot } = await createExtensionWorkspace();
  const completionTraceKey = "__spiritParallelPromptCompletionTrace";
  const startupTraceKey = "__spiritParallelStartupTrace";
  try {
    (globalThis as Record<string, unknown>)[completionTraceKey] = [];
    (globalThis as Record<string, unknown>)[startupTraceKey] = [];

    // Deliberately make alphabetically earlier extensions slower so parallel execution finishes out of order.
    const specs = [
      { name: "order-a", displayName: "Order A", delayMs: 60 },
      { name: "order-b", displayName: "Order B", delayMs: 30 },
      { name: "order-c", displayName: "Order C", delayMs: 5 },
    ];
    for (const spec of specs) {
      const pkgDir = join(preparedRoot, spec.name);
      await writePreparedExtension(pkgDir, {
        name: spec.name,
        displayName: spec.displayName,
        manifest: {
          supportedHosts: ["desktop"],
          activationEvents: ["onStartup"],
          requestedCapabilities: ["system-prompt"],
        },
        mainCode: `
export async function activate() {
  return {
    async onEvent() {
      await new Promise((resolve) => setTimeout(resolve, ${spec.delayMs}));
      globalThis.${startupTraceKey}.push("${spec.name}");
    },
    async getSystemPrompt() {
      await new Promise((resolve) => setTimeout(resolve, ${spec.delayMs}));
      globalThis.${completionTraceKey}.push("${spec.name}");
      return "Prompt from ${spec.displayName}";
    },
  };
}
`,
      });
      await installPreparedExtensionDirectory({ spiritDataDir }, { preparedDirectoryPath: pkgDir });
    }

    const manager = createHostExtensionManager({ spiritDataDir });
    await manager.dispatchEvent({ event: { type: "onStartup" }, host: {} });
    const startupTrace = (globalThis as Record<string, unknown>)[startupTraceKey] as string[];
    assert.deepEqual([...startupTrace].sort(), ["order-a", "order-b", "order-c"]);

    const prompts = await manager.collectSystemPromptContributions({ host: {} });
    assert.deepEqual(
      prompts.map((entry) => entry.extensionId),
      ["personal/order-a", "personal/order-b", "personal/order-c"],
    );
    assert.deepEqual(
      prompts.map((entry) => entry.content),
      ["Prompt from Order A", "Prompt from Order B", "Prompt from Order C"],
    );
    // Verify execution actually overlapped (fastest finished before slowest).
    const completionTrace = (globalThis as Record<string, unknown>)[completionTraceKey] as string[];
    assert.equal(completionTrace[0], "order-c");
    assert.equal(completionTrace[completionTrace.length - 1], "order-a");

    await manager.deactivateAll();
  } finally {
    delete (globalThis as Record<string, unknown>)[completionTraceKey];
    delete (globalThis as Record<string, unknown>)[startupTraceKey];
  }
});
