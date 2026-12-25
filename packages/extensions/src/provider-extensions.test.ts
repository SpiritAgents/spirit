import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { test } from "vitest";

import {
  createExtensionWorkspace,
  writePreparedExtension,
} from "./test-fixtures/prepared-extension.js";

import { collectEnabledExtensionInstructionContributions } from "./extension-contributions.js";
import {
  collectHostedMcpServerTargets,
  createHostExtensionManager,
  installPreparedExtensionDirectory,
} from "./extensions.js";
import { marketplaceSourceIdForLocator } from "./marketplace/registry-store.js";

test("listing extensions honors locale overrides and leaves the registry untouched", async () => {
  const { spiritDataDir, preparedRoot } = await createExtensionWorkspace();
  const pkgDir = path.join(preparedRoot, "locale-demo");
  await writePreparedExtension(pkgDir, {
    name: "locale-demo",
    messages: {
      "en-US": {
        metadata: { displayName: "Demo EN", description: "English desc", keyword: "demo" },
      },
      "zh-Hans-CN": {
        metadata: { displayName: "演示中文", description: "中文描述", keyword: "演示" },
      },
    },
    manifest: { supportedHosts: ["cli", "desktop"] },
  });

  const manager = createHostExtensionManager({ spiritDataDir, locale: "en-US" });
  await manager.installPreparedDirectory({ preparedDirectoryPath: pkgDir });

  const paths = manager.getPaths();
  const indexStatBefore = await stat(paths.extensionsIndexFile);
  const indexContentBefore = await readFile(paths.extensionsIndexFile, "utf8");

  await manager.list();
  const indexStatAfter = await stat(paths.extensionsIndexFile);
  assert.equal(indexStatAfter.mtimeMs, indexStatBefore.mtimeMs);
  assert.equal(await readFile(paths.extensionsIndexFile, "utf8"), indexContentBefore);

  const zhList = await manager.list({ locale: "zh-Hans-CN" });
  assert.equal(zhList[0]?.manifest.displayName, "演示中文");
  const enItem = await manager.get("personal/locale-demo", { locale: "en-US" });
  const zhItem = await manager.get("personal/locale-demo", { locale: "zh-Hans-CN" });
  assert.equal(enItem?.manifest.displayName, "Demo EN");
  assert.equal(zhItem?.manifest.displayName, "演示中文");

  await manager.setEnabled("personal/locale-demo", false);
  const afterToggle = await manager.list();
  assert.equal(afterToggle[0]?.enabled, false);
});

test("dispatchExtensionEvent isolates per-extension errors and continues dispatching", async () => {
  const { spiritDataDir, preparedRoot } = await createExtensionWorkspace();
  const markerKey = "__spiritEventIsolationReceived";
  try {
    (globalThis as Record<string, unknown>)[markerKey] = [];
    const brokenDir = path.join(preparedRoot, "a-broken");
    const healthyDir = path.join(preparedRoot, "b-healthy");

    await writePreparedExtension(brokenDir, {
      name: "a-broken",
      displayName: "A Broken",
      manifest: {
        supportedHosts: ["cli", "desktop"],
        activationEvents: ["onSessionOpened"],
      },
      mainCode: `export function activate() {
          return {
            onEvent() {
              throw new Error("boom from broken extension");
            },
          };
        }\n`,
    });
    await writePreparedExtension(healthyDir, {
      name: "b-healthy",
      displayName: "B Healthy",
      manifest: {
        supportedHosts: ["cli", "desktop"],
        activationEvents: ["onSessionOpened"],
      },
      mainCode: `export function activate() {
          return {
            onEvent(event) {
              globalThis.${markerKey}.push(event.type);
            },
          };
        }\n`,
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
  }
});

test("contributes.providers parses provider declarations, validates constraints, and supports provider-instance auth", async () => {
  const { spiritDataDir, preparedRoot } = await createExtensionWorkspace();
  const providerMessages = {
    "en-US": {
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
});

test("requiresProviderInstance gates both hosted MCP targets and instruction contributions, and forwards providerInstances", async () => {
  const { spiritDataDir, preparedRoot } = await createExtensionWorkspace();
  const pkgDir = path.join(preparedRoot, "provider-mcp");
  await writePreparedExtension(pkgDir, {
    name: "provider-mcp",
    messages: {
      "en-US": {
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
    },
    mainCode: `export function activate() {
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
  });

  const manager = createHostExtensionManager({ spiritDataDir });
  const installed = await manager.installPreparedDirectory({ preparedDirectoryPath: pkgDir });
  const list = await manager.list();

  assert.deepEqual(collectHostedMcpServerTargets(list), [
    { extensionId: installed.id, server: "open" },
  ]);
  const contribUnconfigured = await collectEnabledExtensionInstructionContributions(list);
  assert.deepEqual(Object.keys(contribUnconfigured.mcp.servers), ["open"]);

  const predicate = (extId: string, providerId: string) =>
    extId === installed.id && providerId === "demo-ai";
  assert.deepEqual(
    collectHostedMcpServerTargets(list, { isProviderInstanceConfigured: predicate }),
    [
      { extensionId: installed.id, server: "search" },
      { extensionId: installed.id, server: "open" },
    ],
  );
  const contribConfigured = await collectEnabledExtensionInstructionContributions(list, undefined, {
    isProviderInstanceConfigured: predicate,
  });
  assert.deepEqual(Object.keys(contribConfigured.mcp.servers).sort(), ["open", "search"]);

  const accessor = {
    async listInstances() {
      return [{ instanceId: "inst-1", provider: "demo-provider", config: {} }];
    },
    async getInstanceConfig() {
      return {};
    },
    async getCredential() {
      return undefined;
    },
  };
  const created = (await manager.createMcpServer({
    extensionId: installed.id,
    server: "search",
    host: {},
    providerInstances: accessor,
  })) as unknown as { providerInstances: unknown };
  assert.equal(created.providerInstances, accessor);
});

test("provider bindings preserve the case-sensitive marketplace identity of their owner", async () => {
  const { spiritDataDir, preparedRoot } = await createExtensionWorkspace();
  const sourceId = marketplaceSourceIdForLocator(preparedRoot);
  const manager = createHostExtensionManager({ spiritDataDir });
  const owner = await manager.installPreparedDirectory({
    preparedDirectoryPath: await writePreparedExtension(path.join(preparedRoot, "owner"), {
      name: "studio-render",
      sourceId,
    }),
  });
  const installProvider = async (extensionId: string) => {
    const preparedDirectoryPath = await writePreparedExtension(
      path.join(preparedRoot, "provider"),
      {
        name: "studio-provider",
        sourceId,
        manifest: {
          requestedCapabilities: ["provider"],
          contributes: {
            providers: [
              {
                id: "studio",
                displayName: "Studio",
                icon: { type: "file", path: "icon.svg" },
                capabilities: [],
                modelCapabilities: { render: { extensionId, options: [] } },
                models: { catalog: false, manual: true },
                connectForm: { fields: [] },
              },
            ],
          },
        },
        files: { "icon.svg": "<svg/>" },
      },
    );
    return manager.installPreparedDirectory({ preparedDirectoryPath });
  };
  await assert.rejects(installProvider(`${sourceId}/studio.render`), /Invalid owner/);
  await assert.rejects(installProvider("../studio-render"), /Invalid owner/);
  const installed = await installProvider(owner.id);
  const provider = (await manager.get(installed.id))?.manifest.contributes?.providers?.[0];
  assert.equal(provider?.modelCapabilities?.render?.extensionId, `${sourceId}/studio-render`);
});

test("contributes.providers rejects malformed configSchema properties and required arrays", async () => {
  const { spiritDataDir, preparedRoot } = await createExtensionWorkspace();
  const messages = {
    "en-US": {
      metadata: { displayName: "Demo", description: "Demo.", keyword: "demo" },
      provider: { displayName: "Demo AI" },
    },
  };
  const makeManifest = (configSchema: unknown) => ({
    supportedHosts: ["cli", "desktop"],
    requestedCapabilities: ["provider"],
    contributes: {
      providers: [
        {
          id: "demo-ai",
          displayName: { message: "provider.displayName" },
          icon: { type: "file", path: "icon.svg" },
          capabilities: ["chat"],
          models: { catalog: false, manual: true },
          credentialSlots: [],
          configSchema,
          connectForm: { fields: [] },
        },
      ],
    },
  });

  for (const [schema, error] of [
    [
      { properties: { baseUrl: { type: "not-a-type" } } },
      /configSchema\.properties\.baseUrl\.type/,
    ],
    [
      { properties: { baseUrl: { type: "string", format: "url" } }, required: [123] },
      /configSchema\.required\[0\]/,
    ],
    [{ properties: { ["__proto__"]: { type: "string" } } }, /forbidden key/],
  ] as const) {
    await writePreparedExtension(preparedRoot, {
      name: "bad-schema",
      messages,
      manifest: makeManifest({ type: "object", ...schema }),
      files: { "icon.svg": '<svg xmlns="http://www.w3.org/2000/svg"></svg>' },
    });
    await assert.rejects(
      installPreparedExtensionDirectory({ spiritDataDir }, { preparedDirectoryPath: preparedRoot }),
      error,
    );
  }
});

test("contributes.providers parses and localizes builtinTools across all declared locales", async () => {
  const { spiritDataDir, preparedRoot } = await createExtensionWorkspace();
  const messages = {
    "en-US": {
      metadata: { displayName: "Demo", description: "Demo.", keyword: "demo" },
      provider: {
        displayName: "Demo AI",
        tools: {
          webSearch: {
            default: "Search",
            running: "Searching",
            succeeded: "Searched",
          },
        },
      },
    },
    "zh-Hans-CN": {
      metadata: { displayName: "演示", description: "演示。", keyword: "演示" },
      provider: {
        displayName: "演示 AI",
        tools: {
          webSearch: {
            default: "搜索",
            running: "搜索",
            succeeded: "搜索",
          },
        },
      },
    },
  };

  const validDir = path.join(preparedRoot, "builtin-tools-provider");
  await writePreparedExtension(validDir, {
    name: "builtin-tools-provider",
    messages,
    manifest: {
      supportedHosts: ["cli", "desktop"],
      requestedCapabilities: ["provider"],
      contributes: {
        providers: [
          {
            id: "demo-ai",
            displayName: { message: "provider.displayName" },
            icon: { type: "file", path: "icon.svg" },
            capabilities: ["chat"],
            models: { catalog: false, manual: true },
            credentialSlots: [],
            configSchema: { type: "object", properties: {}, additionalProperties: false },
            connectForm: { fields: [] },
            builtinTools: {
              web_search: {
                headline: {
                  default: { message: "provider.tools.webSearch.default" },
                  running: { message: "provider.tools.webSearch.running" },
                  succeeded: { message: "provider.tools.webSearch.succeeded" },
                },
                detailArguments: ["query", "queries.0"],
                matchPrefix: true,
              },
            },
          },
        ],
      },
    },
    files: { "icon.svg": '<svg xmlns="http://www.w3.org/2000/svg"></svg>' },
  });

  const installed = await installPreparedExtensionDirectory(
    { spiritDataDir },
    { preparedDirectoryPath: validDir },
  );
  const builtinTool = installed.manifest.contributes?.providers?.[0]?.builtinTools?.web_search;
  assert.deepEqual(builtinTool, {
    headlines: {
      "en-US": { default: "Search", running: "Searching", succeeded: "Searched" },
      "zh-Hans-CN": { default: "搜索" },
    },
    detailArguments: ["query", "queries.0"],
    matchPrefix: true,
  });

  const invalidDir = path.join(preparedRoot, "invalid-builtin-tools-provider");
  await writePreparedExtension(invalidDir, {
    name: "invalid-builtin-tools-provider",
    messages,
    manifest: {
      supportedHosts: ["cli", "desktop"],
      requestedCapabilities: ["provider"],
      contributes: {
        providers: [
          {
            id: "demo-ai",
            displayName: { message: "provider.displayName" },
            icon: { type: "file", path: "icon.svg" },
            capabilities: ["chat"],
            models: { catalog: false, manual: true },
            credentialSlots: [],
            configSchema: { type: "object", properties: {}, additionalProperties: false },
            connectForm: { fields: [] },
            builtinTools: {
              web_search: {
                headline: {
                  default: { message: "provider.tools.webSearch.default" },
                },
                detailArguments: ["bad path!"],
              },
            },
          },
        ],
      },
    },
    files: { "icon.svg": '<svg xmlns="http://www.w3.org/2000/svg"></svg>' },
  });
  await assert.rejects(
    installPreparedExtensionDirectory({ spiritDataDir }, { preparedDirectoryPath: invalidDir }),
    /detailArguments/,
  );
});
