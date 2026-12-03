import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";

import { localizedTestFields } from "@spiritagent/extension-toolkit/test-localization";

import { collectEnabledExtensionInstructionContributions } from "./extension-contributions.js";
import {
  collectHostedMcpServerTargets,
  createHostExtensionManager,
  installPreparedExtensionDirectory,
  listInstalledExtensions,
} from "./extensions.js";
import {
  createFileExtensionStateStore,
  migrateDualTreeExtensions,
  resolveExtensionPaths,
} from "./storage.js";

async function writePreparedExtension(
  dir: string,
  options: {
    sourceId?: string;
    name: string;
    version?: string;
    displayName?: string;
    messages?: Record<string, Record<string, unknown>>;
    main?: string;
    manifest: Record<string, unknown>;
    files?: Record<string, string>;
  },
): Promise<void> {
  await mkdir(path.join(dir, ".spirit"), { recursive: true });
  await writeFile(
    path.join(dir, "package.json"),
    `${JSON.stringify(
      {
        name: options.name,
        version: options.version ?? "1.0.0",
        ...(options.main ? { main: options.main } : {}),
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  const baseLoc = localizedTestFields(options.displayName ?? options.name, "Test extension.");
  const dump = {
    schemaVersion: 1,
    sourceId: options.sourceId ?? "personal",
    name: options.name,
    version: options.version ?? "1.0.0",
    ...baseLoc,
    ...(options.messages ? { messages: options.messages } : {}),
    manifest: options.manifest,
  };
  await writeFile(
    path.join(dir, ".spirit", "extension.json"),
    `${JSON.stringify(dump, null, 2)}\n`,
    "utf8",
  );
  for (const [relativePath, content] of Object.entries(options.files ?? {})) {
    const target = path.join(dir, ...relativePath.split("/"));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
}

test("migrateDualTreeExtensions converges desktop (priority) and cli trees into unified extensions/", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-ext-dual-tree-"));
  try {
    const desktopRoot = path.join(spiritDataDir, "extensions", "desktop");
    const cliRoot = path.join(spiritDataDir, "extensions", "cli");

    // Shared extension: desktop has v2.0.0 (enabled), cli has v1.0.0 (disabled).
    await writePreparedExtension(path.join(desktopRoot, "personal", "shared-ext"), {
      name: "shared-ext",
      version: "2.0.0",
      displayName: "Shared Desktop",
      manifest: { supportedHosts: ["cli", "desktop"] },
    });
    await writePreparedExtension(path.join(cliRoot, "personal", "shared-ext"), {
      name: "shared-ext",
      version: "1.0.0",
      displayName: "Shared CLI",
      manifest: { supportedHosts: ["cli", "desktop"] },
    });

    // CLI-only extension: disabled in CLI.
    await writePreparedExtension(path.join(cliRoot, "personal", "cli-only-ext"), {
      name: "cli-only-ext",
      version: "1.0.0",
      displayName: "CLI Only",
      manifest: { supportedHosts: ["cli"] },
    });

    // Desktop-only extension: disabled in desktop.
    await writePreparedExtension(path.join(desktopRoot, "personal", "desktop-only-ext"), {
      name: "desktop-only-ext",
      version: "1.0.0",
      displayName: "Desktop Only",
      manifest: { supportedHosts: ["desktop"] },
    });

    // Legacy registry entries
    await writeFile(
      path.join(desktopRoot, "extensions.json"),
      JSON.stringify({
        entries: [
          {
            id: "personal/shared-ext",
            relativePath: "personal/shared-ext",
            installedAtUnixMs: 200,
          },
          {
            id: "personal/desktop-only-ext",
            relativePath: "personal/desktop-only-ext",
            installedAtUnixMs: 210,
          },
        ],
      }),
    );
    await writeFile(
      path.join(cliRoot, "extensions.json"),
      JSON.stringify({
        entries: [
          {
            id: "personal/shared-ext",
            relativePath: "personal/shared-ext",
            installedAtUnixMs: 100,
          },
          {
            id: "personal/cli-only-ext",
            relativePath: "personal/cli-only-ext",
            installedAtUnixMs: 110,
          },
        ],
      }),
    );

    // Legacy toggle states
    await writeFile(
      path.join(desktopRoot, "extensions-state.json"),
      JSON.stringify({ enabledOverrides: { "personal/desktop-only-ext": false } }),
    );
    await writeFile(
      path.join(cliRoot, "extensions-state.json"),
      JSON.stringify({
        enabledOverrides: {
          "personal/shared-ext": false,
          "personal/cli-only-ext": false,
        },
      }),
    );

    // Legacy settings: desktop wins for shared-ext, cli preserved for cli-only-ext
    const sharedSettingsName = `ext-${Buffer.from("personal/shared-ext", "utf8").toString("base64url")}.json`;
    const cliSettingsName = `ext-${Buffer.from("personal/cli-only-ext", "utf8").toString("base64url")}.json`;
    await mkdir(path.join(desktopRoot, "extension-state"), { recursive: true });
    await mkdir(path.join(cliRoot, "extension-state"), { recursive: true });
    await writeFile(
      path.join(desktopRoot, "extension-state", sharedSettingsName),
      JSON.stringify({ winner: "desktop" }),
    );
    await writeFile(
      path.join(cliRoot, "extension-state", sharedSettingsName),
      JSON.stringify({ winner: "cli" }),
    );
    await writeFile(
      path.join(cliRoot, "extension-state", cliSettingsName),
      JSON.stringify({ source: "cli" }),
    );

    const result = await migrateDualTreeExtensions(spiritDataDir);
    assert.deepEqual(result, {
      migrated: true,
      mergedDesktopCount: 2,
      mergedCliCount: 1,
    });
    assert.equal(existsSync(desktopRoot), false);
    assert.equal(existsSync(cliRoot), false);

    // Steady-state re-run is a no-op
    assert.deepEqual(await migrateDualTreeExtensions(spiritDataDir), {
      migrated: false,
      mergedDesktopCount: 0,
      mergedCliCount: 0,
    });

    const paths = resolveExtensionPaths({ spiritDataDir });
    assert.equal(paths.extensionsDir, path.join(spiritDataDir, "extensions"));

    const listed = await listInstalledExtensions({ spiritDataDir });
    const byId = new Map(listed.map((item) => [item.id, item]));
    assert.equal(byId.get("personal/shared-ext")?.manifest.version, "2.0.0");
    assert.equal(byId.get("personal/shared-ext")?.installedAtUnixMs, 200);
    // Desktop had shared-ext enabled (not in desktop enabledOverrides), so desktop wins over CLI disabled.
    assert.equal(byId.get("personal/shared-ext")?.enabled, true);
    assert.equal(byId.get("personal/desktop-only-ext")?.enabled, false);
    assert.equal(byId.get("personal/cli-only-ext")?.enabled, false);
    assert.equal(byId.get("personal/cli-only-ext")?.installedAtUnixMs, 110);

    const store = createFileExtensionStateStore({ spiritDataDir });
    assert.deepEqual(await store.loadSettings("personal/shared-ext"), { winner: "desktop" });
    assert.deepEqual(await store.loadSettings("personal/cli-only-ext"), { source: "cli" });
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
  }
});

test("listInstalledExtensions caches manifests without rewriting extensions.json and supports per-request locale", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-ext-cache-"));
  const preparedRoot = await mkdtemp(path.join(tmpdir(), "spirit-ext-cache-src-"));
  try {
    const pkgDir = path.join(preparedRoot, "locale-demo");
    await writePreparedExtension(pkgDir, {
      name: "locale-demo",
      messages: {
        en: {
          metadata: { displayName: "Demo EN", description: "English desc", keyword: "demo" },
        },
        "zh-CN": {
          metadata: { displayName: "演示中文", description: "中文描述", keyword: "演示" },
        },
      },
      manifest: { supportedHosts: ["cli", "desktop"] },
    });

    const manager = createHostExtensionManager({ spiritDataDir, locale: "en" });
    await manager.installPreparedDirectory({ preparedDirectoryPath: pkgDir });

    const paths = manager.getPaths();
    const indexStatBefore = await stat(paths.extensionsIndexFile);
    const indexContentBefore = await readFile(paths.extensionsIndexFile, "utf8");

    // Repeated reads return the cached array reference and never rewrite extensions.json.
    const first = await manager.list();
    const second = await manager.list();
    assert.equal(first, second);
    const indexStatAfter = await stat(paths.extensionsIndexFile);
    assert.equal(indexStatAfter.mtimeMs, indexStatBefore.mtimeMs);
    assert.equal(await readFile(paths.extensionsIndexFile, "utf8"), indexContentBefore);

    // Per-request locale overrides manager default locale for both list() and get().
    const zhList = await manager.list({ locale: "zh-CN" });
    assert.equal(zhList[0]?.manifest.displayName, "演示中文");
    const enItem = await manager.get("personal/locale-demo", { locale: "en" });
    const zhItem = await manager.get("personal/locale-demo", { locale: "zh-CN" });
    assert.equal(enItem?.manifest.displayName, "Demo EN");
    assert.equal(zhItem?.manifest.displayName, "演示中文");

    // setEnabled invalidates the cache immediately.
    await manager.setEnabled("personal/locale-demo", false);
    const afterToggle = await manager.list();
    assert.notEqual(afterToggle, first);
    assert.equal(afterToggle[0]?.enabled, false);
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(preparedRoot, { recursive: true, force: true });
  }
});

test("dispatchExtensionEvent isolates per-extension errors and continues dispatching", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-ext-event-iso-"));
  const preparedRoot = await mkdtemp(path.join(tmpdir(), "spirit-ext-event-iso-src-"));
  const markerKey = "__spiritEventIsolationReceived";
  try {
    (globalThis as Record<string, unknown>)[markerKey] = [];
    const brokenDir = path.join(preparedRoot, "a-broken");
    const healthyDir = path.join(preparedRoot, "b-healthy");

    await writePreparedExtension(brokenDir, {
      name: "a-broken",
      displayName: "A Broken",
      main: "index.mjs",
      manifest: {
        supportedHosts: ["cli", "desktop"],
        activationEvents: ["onSessionOpened"],
      },
      files: {
        "index.mjs": `export function activate() {
          return {
            onEvent() {
              throw new Error("boom from broken extension");
            },
          };
        }\n`,
      },
    });
    await writePreparedExtension(healthyDir, {
      name: "b-healthy",
      displayName: "B Healthy",
      main: "index.mjs",
      manifest: {
        supportedHosts: ["cli", "desktop"],
        activationEvents: ["onSessionOpened"],
      },
      files: {
        "index.mjs": `export function activate() {
          return {
            onEvent(event) {
              globalThis.${markerKey}.push(event.type);
            },
          };
        }\n`,
      },
    });

    const manager = createHostExtensionManager({ spiritDataDir });
    await manager.installPreparedDirectory({ preparedDirectoryPath: brokenDir });
    await manager.installPreparedDirectory({ preparedDirectoryPath: healthyDir });

    const loggedErrors: string[] = [];
    await manager.dispatchEvent({
      event: { type: "onSessionOpened" },
      host: {},
      logger: {
        log() {},
        error(message: unknown) {
          loggedErrors.push(String(message));
        },
      },
    });

    assert.equal(loggedErrors.length, 1);
    assert.match(loggedErrors[0]!, /personal\/a-broken/);
    assert.deepEqual((globalThis as Record<string, unknown>)[markerKey], ["onSessionOpened"]);
  } finally {
    delete (globalThis as Record<string, unknown>)[markerKey];
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(preparedRoot, { recursive: true, force: true });
  }
});

test("contributes.providers parses provider declarations, validates constraints, and supports provider-instance auth", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-ext-provider-"));
  const preparedRoot = await mkdtemp(path.join(tmpdir(), "spirit-ext-provider-src-"));
  try {
    const providerMessages = {
      en: {
        metadata: {
          displayName: "Demo Provider",
          description: "Provider ext.",
          keyword: "provider",
        },
        provider: {
          displayName: "Demo AI",
          apiKeyLabel: "API Key",
          apiKeyDesc: "Enter your API key.",
          apiKeyPlaceholder: "sk-...",
          regionLabel: "Region",
          regionUs: "US",
          regionEu: "EU",
        },
        auth: { oauth: { displayName: "OAuth Sign In" } },
        views: { setup: { title: "Provider Setup" } },
      },
    };

    const validManifest = {
      supportedHosts: ["cli", "desktop"],
      requestedCapabilities: ["provider", "ui"],
      contributes: {
        authorizations: [
          {
            id: "oauth",
            displayName: { message: "auth.oauth.displayName" },
            action: "authorize",
            scope: "provider-instance",
            secretSlots: [],
          },
        ],
        ui: {
          views: [{ id: "setup", path: "ui/setup.html", title: { message: "views.setup.title" } }],
        },
        providers: [
          {
            id: "demo-ai",
            displayName: { message: "provider.displayName" },
            icon: { type: "file", path: "icon.svg", monochrome: true },
            featured: true,
            capabilities: ["chat", "jsonSchema", "catalog"],
            models: { catalog: true, manual: true },
            credentialSlots: [{ key: "apiKey", envHint: "DEMO_API_KEY", required: true }],
            configSchema: {
              type: "object",
              properties: { region: { type: "string", enum: ["us", "eu"] } },
              additionalProperties: false,
            },
            connectForm: {
              fields: [
                {
                  key: "apiKey",
                  kind: "secret",
                  target: "credential",
                  label: { message: "provider.apiKeyLabel" },
                  description: { message: "provider.apiKeyDesc" },
                  placeholder: { message: "provider.apiKeyPlaceholder" },
                  required: true,
                  envHint: "DEMO_API_KEY",
                },
                {
                  key: "region",
                  kind: "select",
                  target: "config",
                  label: { message: "provider.regionLabel" },
                  default: "us",
                  options: [
                    { value: "us", label: { message: "provider.regionUs" } },
                    { value: "eu", label: { message: "provider.regionEu" } },
                  ],
                },
              ],
            },
            authorization: "oauth",
            setupView: "setup",
            catalogTtl: 3600,
          },
        ],
      },
    };

    const validDir = path.join(preparedRoot, "valid-provider");
    await writePreparedExtension(validDir, {
      name: "valid-provider",
      messages: providerMessages,
      manifest: validManifest,
      files: {
        "icon.svg": '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
        "ui/setup.html": "<!doctype html><html></html>",
      },
    });

    const installed = await installPreparedExtensionDirectory(
      { spiritDataDir },
      { preparedDirectoryPath: validDir },
    );
    const provider = installed.manifest.contributes?.providers?.[0];
    assert.ok(provider);
    assert.equal(provider.id, "demo-ai");
    assert.equal(provider.displayName, "Demo AI");
    assert.equal(provider.featured, true);
    assert.deepEqual(provider.capabilities, ["chat", "jsonSchema", "catalog"]);
    assert.deepEqual(provider.models, { catalog: true, manual: true });
    assert.equal(provider.connectForm.fields[0]?.label, "API Key");
    assert.equal(provider.connectForm.fields[1]?.options?.[0]?.label, "US");
    assert.equal(provider.authorization, "oauth");
    assert.equal(provider.setupView, "setup");
    assert.equal(provider.catalogTtl, 3600);

    // Rejects onStartup on provider extensions
    const startupDir = path.join(preparedRoot, "startup-provider");
    await writePreparedExtension(startupDir, {
      name: "startup-provider",
      messages: providerMessages,
      manifest: { ...validManifest, activationEvents: ["onStartup"] },
    });
    await assert.rejects(
      () =>
        installPreparedExtensionDirectory({ spiritDataDir }, { preparedDirectoryPath: startupDir }),
      /Provider extensions must not declare "onStartup"/,
    );

    // Rejects setupView referencing an undeclared view
    const badViewDir = path.join(preparedRoot, "bad-view-provider");
    const badViewManifest = structuredClone(validManifest);
    badViewManifest.contributes.providers[0]!.setupView = "missing-view";
    await writePreparedExtension(badViewDir, {
      name: "bad-view-provider",
      messages: providerMessages,
      manifest: badViewManifest,
    });
    await assert.rejects(
      () =>
        installPreparedExtensionDirectory({ spiritDataDir }, { preparedDirectoryPath: badViewDir }),
      /setupView references an undeclared view/,
    );

    // Rejects provider authorization that is extension-scoped instead of provider-instance
    const badAuthScopeDir = path.join(preparedRoot, "bad-auth-scope");
    const badAuthManifest = structuredClone(validManifest);
    badAuthManifest.requestedCapabilities.push("secret-storage");
    (badAuthManifest as Record<string, unknown>).secretSlots = ["token"];
    badAuthManifest.contributes.authorizations[0] = {
      id: "oauth",
      displayName: { message: "auth.oauth.displayName" },
      action: "authorize",
      scope: "extension" as "provider-instance",
      secretSlots: ["token"] as never[],
    };
    await writePreparedExtension(badAuthScopeDir, {
      name: "bad-auth-scope",
      messages: providerMessages,
      manifest: badAuthManifest,
    });
    await assert.rejects(
      () =>
        installPreparedExtensionDirectory(
          { spiritDataDir },
          { preparedDirectoryPath: badAuthScopeDir },
        ),
      /must declare scope "provider-instance"/,
    );
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(preparedRoot, { recursive: true, force: true });
  }
});

test("requiresProviderInstance gates both hosted MCP targets and instruction contributions, and forwards providerInstances", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-ext-mcp-gate-"));
  const preparedRoot = await mkdtemp(path.join(tmpdir(), "spirit-ext-mcp-gate-src-"));
  try {
    const pkgDir = path.join(preparedRoot, "provider-mcp");
    await writePreparedExtension(pkgDir, {
      name: "provider-mcp",
      main: "index.mjs",
      messages: {
        en: {
          metadata: { displayName: "Provider MCP", description: "Gated MCP.", keyword: "mcp" },
          mcp: {
            search: { displayName: "Provider Search" },
            open: { displayName: "Always On" },
          },
        },
      },
      manifest: {
        supportedHosts: ["cli", "desktop"],
        requestedCapabilities: ["mcp"],
        contributes: {
          mcp: [
            {
              name: "search",
              displayName: { message: "mcp.search.displayName" },
              transport: "extension",
              requiresProviderInstance: "demo-ai",
            },
            {
              name: "open",
              displayName: { message: "mcp.open.displayName" },
              transport: "extension",
            },
          ],
        },
      },
      files: {
        "mcp.json": JSON.stringify({
          servers: {
            search: { transport: { type: "extension" } },
            open: { transport: { type: "extension" } },
          },
        }),
        "index.mjs": `export function activate() {
          return {
            mcpServers: {
              search: ({ providerInstances }) => ({
                providerInstances,
                async connect() {},
                async close() {},
              }),
              open: () => ({
                async connect() {},
                async close() {},
              }),
            },
          };
        }\n`,
      },
    });

    const manager = createHostExtensionManager({ spiritDataDir });
    const installed = await manager.installPreparedDirectory({ preparedDirectoryPath: pkgDir });
    const list = await manager.list();

    // Without configured provider instance, only "open" is exposed
    assert.deepEqual(collectHostedMcpServerTargets(list), [
      { extensionId: installed.id, server: "open" },
    ]);
    const contribUnconfigured = await collectEnabledExtensionInstructionContributions(list);
    assert.deepEqual(Object.keys(contribUnconfigured.mcp.servers), ["open"]);

    // With configured provider instance, both "search" and "open" are exposed
    const predicate = (extId: string, providerId: string) =>
      extId === installed.id && providerId === "demo-ai";
    assert.deepEqual(
      collectHostedMcpServerTargets(list, { isProviderInstanceConfigured: predicate }),
      [
        { extensionId: installed.id, server: "search" },
        { extensionId: installed.id, server: "open" },
      ],
    );
    const contribConfigured = await collectEnabledExtensionInstructionContributions(
      list,
      undefined,
      { isProviderInstanceConfigured: predicate },
    );
    assert.deepEqual(Object.keys(contribConfigured.mcp.servers).sort(), ["open", "search"]);

    // createMcpServer forwards providerInstances accessor to the factory
    const accessor = { listInstances: () => ["inst-1"] };
    const created = (await manager.createMcpServer({
      extensionId: installed.id,
      server: "search",
      host: {},
      providerInstances: accessor,
    })) as unknown as { providerInstances: unknown };
    assert.equal(created.providerInstances, accessor);
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(preparedRoot, { recursive: true, force: true });
  }
});
