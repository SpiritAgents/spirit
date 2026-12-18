import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "vitest";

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
