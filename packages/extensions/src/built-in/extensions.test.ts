import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "vitest";

import { McpService } from "@spiritagent/agent-core";
import { parseMarketplaceIndexText, readExtensionMessage } from "@spiritagent/extension-toolkit";
import { VALID_LANGUAGES } from "@spiritagent/i18n";
import { localizedTestFields } from "@spiritagent/extension-toolkit/test-localization";

import { collectEnabledExtensionInstructionContributions } from "../extension-contributions.js";
import { createHostExtensionManager, installPreparedExtensionDirectory } from "../extensions.js";
import { loadBuiltInState } from "./state.js";
import {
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

  const packagesRoot = join(dirname(fileURLToPath(import.meta.url)), "../../..");
  for (const entry of index.extensions) {
    const contentDir = join(resolveBuiltInRegistryRoot(), "extensions", entry.name);
    const shippedPkgPath = join(contentDir, "package.json");
    assert.ok(existsSync(shippedPkgPath), `${entry.name}/package.json`);
    const artifactPkg = JSON.parse(
      await readFile(join(packagesRoot, entry.name, "dist/extension/package.json"), "utf8"),
    ) as { version: string };
    const shippedPkg = JSON.parse(await readFile(shippedPkgPath, "utf8")) as { version: string };
    assert.equal(entry.version, artifactPkg.version, entry.name);
    assert.equal(shippedPkg.version, artifactPkg.version, entry.name);
  }
});

test("every built-in extension ships complete Spirit locale catalogs", async () => {
  const index = await readBuiltInMarketplaceIndex();
  for (const entry of index.extensions) {
    assert.deepEqual(Object.keys(entry.messages).sort(), [...VALID_LANGUAGES].sort(), entry.name);
    for (const locale of VALID_LANGUAGES) {
      assert.ok(
        readExtensionMessage(entry, entry.displayName, locale).trim(),
        `${entry.name}/${locale}`,
      );
      assert.ok(
        readExtensionMessage(entry, entry.description, locale).trim(),
        `${entry.name}/${locale}`,
      );
    }
  }
});

test("the built-in GitHub metadata localizes its description and contributions", async () => {
  const index = await readBuiltInMarketplaceIndex();
  const github = index.extensions.find((entry) => entry.name === "github");
  assert.ok(github);
  assert.equal(readExtensionMessage(github, github.description, "zh-CN"), "处理拉取请求与自动化。");
  const triggers = github.manifest.contributes?.automationTriggers;
  assert.ok(Array.isArray(triggers));
  const trigger = triggers[0] as { description: { message: string } };
  assert.equal(
    readExtensionMessage(github, trigger.description, "zh-CN"),
    "接收仓库中新拉取请求或问题。",
  );
});

test("GitHub Automation uses a monochrome contribution glyph instead of the marketplace logo", async () => {
  const index = await readBuiltInMarketplaceIndex();
  const github = index.extensions.find((entry) => entry.name === "github");
  assert.ok(github);
  assert.deepEqual(github.description, { message: "metadata.description" });
  assert.equal(github.icon, "extensions/github/icon.svg");
  const triggers = github.manifest.contributes?.automationTriggers;
  assert.ok(Array.isArray(triggers));
  assert.deepEqual(triggers[0]?.icon, {
    type: "file",
    path: "icons/github.svg",
    monochrome: true,
  });
  assert.ok(existsSync(join(resolveBuiltInRegistryRoot(), "extensions/github/icons/github.svg")));
});

test("Browser is default-installed, localized, and honors removal tombstones", async () => {
  const index = await readBuiltInMarketplaceIndex();
  const browser = index.extensions.find((entry) => entry.name === "browser");
  assert.ok(browser);
  assert.equal(browser.defaultInstalled, true);
  assert.equal(browser.icon, "extensions/browser/icon.svg");
  assert.equal(readExtensionMessage(browser, browser.displayName, "en"), "Browser");
  assert.equal(readExtensionMessage(browser, browser.description, "en"), "Browse the web.");
  assert.equal(readExtensionMessage(browser, browser.displayName, "zh-CN"), "浏览器");
  assert.equal(readExtensionMessage(browser, browser.description, "zh-CN"), "浏览网页。");

  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-browser-default-"));
  try {
    const manager = createHostExtensionManager({ spiritDataDir, hostKind: "desktop" });
    const seeded = await ensureBuiltInExtensions({ spiritDataDir, hostKind: "desktop", manager });
    assert.equal(
      seeded.some((item) => item.id === "built-in/browser"),
      true,
    );
    const listed = await manager.list();
    assert.equal(
      listed.some((item) => item.id === "built-in/browser" && item.enabled),
      true,
    );

    await manager.remove("built-in/browser");
    const state = await loadBuiltInState(spiritDataDir);
    assert.ok(state.removedExtensionIds.includes("built-in/browser"));
    const reseeded = await ensureBuiltInExtensions({ spiritDataDir, hostKind: "desktop", manager });
    assert.equal(
      reseeded.some((item) => item.id === "built-in/browser"),
      false,
    );
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
  }
});

test("GitHub is available for manual installation but is not installed by default", async () => {
  const index = await readBuiltInMarketplaceIndex();
  const github = index.extensions.find((entry) => entry.name === "github");
  assert.ok(github);
  assert.equal(github.defaultInstalled, false);

  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-github-opt-in-"));
  try {
    const manager = createHostExtensionManager({ spiritDataDir, hostKind: "desktop" });
    const seeded = await ensureBuiltInExtensions({ spiritDataDir, hostKind: "desktop", manager });
    assert.equal(
      seeded.some((item) => item.id === "built-in/github"),
      false,
    );
    assert.equal(
      (await manager.list()).some((item) => item.id === "built-in/github"),
      false,
    );

    const catalog = await listMarketplaceCatalog({ spiritDataDir, hostKind: "desktop" });
    assert.equal(catalog.find((item) => item.id === "built-in/github")?.installed, false);

    const installed = await installBuiltInExtension({
      spiritDataDir,
      hostKind: "desktop",
      extensionId: "built-in/github",
    });
    assert.equal(installed.id, "built-in/github");
    const after = await listMarketplaceCatalog({ spiritDataDir, hostKind: "desktop" });
    assert.equal(after.find((item) => item.id === "built-in/github")?.installed, true);
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
  }
});

test("Exa is an opt-in built-in that contributes only its keyless-or-authorized MCP server", async () => {
  const index = await readBuiltInMarketplaceIndex();
  const exa = index.extensions.find((entry) => entry.name === "exa");
  assert.ok(exa);
  assert.equal(exa.defaultInstalled, false);
  assert.equal(exa.icon, "extensions/exa/icon.svg");
  assert.equal(readExtensionMessage(exa, exa.description, "zh-CN"), "搜索与抓取。");
  assert.deepEqual(Object.keys(exa.manifest.contributes ?? {}).sort(), [
    "authorizations",
    "desktop",
    "mcp",
  ]);
  assert.ok(existsSync(join(resolveBuiltInRegistryRoot(), "extensions/exa/mcp.json")));

  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-exa-opt-in-"));
  try {
    const manager = createHostExtensionManager({ spiritDataDir, hostKind: "desktop" });
    const seeded = await ensureBuiltInExtensions({ spiritDataDir, hostKind: "desktop", manager });
    assert.equal(
      seeded.some((item) => item.id === "built-in/exa"),
      false,
    );
    const installed = await installBuiltInExtension({
      spiritDataDir,
      hostKind: "desktop",
      extensionId: "built-in/exa",
    });
    assert.equal(installed.id, "built-in/exa");
    const listed = (await manager.list()).find((item) => item.id === "built-in/exa");
    assert.deepEqual(
      listed?.manifest.contributes?.authorizations?.map(({ id, action }) => ({ id, action })),
      [{ id: "oauth", action: "authorize" }],
    );
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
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
  const manager = createHostExtensionManager({ spiritDataDir, hostKind: "desktop" });
  let service: McpService | undefined;

  try {
    const installed = await installBuiltInExtension({
      spiritDataDir,
      hostKind: "desktop",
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

test("Linear is an opt-in built-in that contributes only its authorized MCP server", async () => {
  const index = await readBuiltInMarketplaceIndex();
  const linear = index.extensions.find((entry) => entry.name === "linear");
  assert.ok(linear);
  assert.equal(linear.defaultInstalled, false);
  assert.equal(linear.icon, "extensions/linear/icon.svg");
  assert.equal(readExtensionMessage(linear, linear.description, "zh-CN"), "处理议题与项目。");
  assert.deepEqual(Object.keys(linear.manifest.contributes ?? {}).sort(), [
    "authorizations",
    "desktop",
    "mcp",
  ]);
  assert.ok(existsSync(join(resolveBuiltInRegistryRoot(), "extensions/linear/mcp.json")));

  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-linear-opt-in-"));
  try {
    const manager = createHostExtensionManager({ spiritDataDir, hostKind: "desktop" });
    const seeded = await ensureBuiltInExtensions({ spiritDataDir, hostKind: "desktop", manager });
    assert.equal(
      seeded.some((item) => item.id === "built-in/linear"),
      false,
    );
    const installed = await installBuiltInExtension({
      spiritDataDir,
      hostKind: "desktop",
      extensionId: "built-in/linear",
    });
    assert.equal(installed.id, "built-in/linear");
    const listed = (await manager.list()).find((item) => item.id === "built-in/linear");
    assert.deepEqual(
      listed?.manifest.contributes?.authorizations?.map(({ id, action }) => ({ id, action })),
      [{ id: "oauth", action: "authorize" }],
    );
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
  }
});

test("Notion is an opt-in built-in that contributes only its authorized MCP server", async () => {
  const index = await readBuiltInMarketplaceIndex();
  const notion = index.extensions.find((entry) => entry.name === "notion");
  assert.ok(notion);
  assert.equal(notion.defaultInstalled, false);
  assert.equal(notion.icon, "extensions/notion/icon.svg");
  assert.equal(readExtensionMessage(notion, notion.description, "zh-CN"), "处理页面与数据库。");
  assert.deepEqual(Object.keys(notion.manifest.contributes ?? {}).sort(), [
    "authorizations",
    "desktop",
    "mcp",
  ]);
  assert.ok(existsSync(join(resolveBuiltInRegistryRoot(), "extensions/notion/mcp.json")));

  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-notion-opt-in-"));
  try {
    const manager = createHostExtensionManager({ spiritDataDir, hostKind: "desktop" });
    const seeded = await ensureBuiltInExtensions({ spiritDataDir, hostKind: "desktop", manager });
    assert.equal(
      seeded.some((item) => item.id === "built-in/notion"),
      false,
    );
    const installed = await installBuiltInExtension({
      spiritDataDir,
      hostKind: "desktop",
      extensionId: "built-in/notion",
    });
    assert.equal(installed.id, "built-in/notion");
    const listed = (await manager.list()).find((item) => item.id === "built-in/notion");
    assert.deepEqual(
      listed?.manifest.contributes?.authorizations?.map(({ id, action }) => ({ id, action })),
      [{ id: "oauth", action: "authorize" }],
    );
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
  }
});

test("Parallel is an opt-in built-in that contributes only its keyless-capable OAuth MCP server", async () => {
  const index = await readBuiltInMarketplaceIndex();
  const parallel = index.extensions.find((entry) => entry.name === "parallel");
  assert.ok(parallel);
  assert.equal(parallel.defaultInstalled, false);
  assert.equal(parallel.icon, "extensions/parallel/icon.svg");
  assert.equal(readExtensionMessage(parallel, parallel.description, "zh-CN"), "搜索与抓取。");
  assert.deepEqual(Object.keys(parallel.manifest.contributes ?? {}).sort(), [
    "authorizations",
    "desktop",
    "mcp",
  ]);
  assert.ok(existsSync(join(resolveBuiltInRegistryRoot(), "extensions/parallel/mcp.json")));

  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-parallel-opt-in-"));
  try {
    const manager = createHostExtensionManager({ spiritDataDir, hostKind: "desktop" });
    const seeded = await ensureBuiltInExtensions({ spiritDataDir, hostKind: "desktop", manager });
    assert.equal(
      seeded.some((item) => item.id === "built-in/parallel"),
      false,
    );
    const installed = await installBuiltInExtension({
      spiritDataDir,
      hostKind: "desktop",
      extensionId: "built-in/parallel",
    });
    assert.equal(installed.id, "built-in/parallel");
    const listed = (await manager.list()).find((item) => item.id === "built-in/parallel");
    assert.deepEqual(
      listed?.manifest.contributes?.authorizations?.map(({ id, action }) => ({ id, action })),
      [{ id: "oauth", action: "authorize" }],
    );
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
  }
});

test("Parallel built artifact transitions Keyless -> OAuth -> Keyless against a local Streamable HTTP MCP server", async () => {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-parallel-loopback-"));
  const recordedAuthHeaders: Array<{ method: string; authorization: string | undefined }> = [];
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
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const message = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      id?: number | string;
      method?: string;
    };
    const authorization =
      typeof req.headers.authorization === "string" ? req.headers.authorization : undefined;
    if (message.method === "notifications/initialized") {
      res.writeHead(202);
      res.end();
      return;
    }
    if (message.method === "initialize") {
      recordedAuthHeaders.push({ method: "initialize", authorization });
      res.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": "parallel-sess" });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            protocolVersion: "2025-03-26",
            capabilities: { tools: {} },
            serverInfo: { name: "parallel-mock", version: "1.0.0" },
          },
        }),
      );
      return;
    }
    if (message.method === "tools/list") {
      recordedAuthHeaders.push({ method: "tools/list", authorization });
      res.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": "parallel-sess" });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            tools: [
              {
                name: "web_search",
                description: "Search the web",
                inputSchema: { type: "object" },
              },
            ],
          },
        }),
      );
      return;
    }
    if (message.method === "tools/call") {
      recordedAuthHeaders.push({ method: "tools/call", authorization });
      res.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": "parallel-sess" });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            content: [{ type: "text", text: authorization ? "oauth-ok" : "keyless-ok" }],
          },
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const loopbackUrl = `http://127.0.0.1:${port}/mcp`;

  let storedSecret: string | undefined;
  let mcpService: McpService | undefined;
  try {
    await installBuiltInExtension({
      spiritDataDir,
      hostKind: "desktop",
      extensionId: "built-in/parallel",
    });
    const manager = createHostExtensionManager({ spiritDataDir, hostKind: "desktop" });
    const installed = await manager.list();

    mcpService = new McpService(spiritDataDir, false, {
      extraConfigs: async () => {
        const collected = await collectEnabledExtensionInstructionContributions(
          installed,
          undefined,
          {
            loadSecret: async (extensionId, key) =>
              extensionId === "built-in/parallel" && key === "oauthCredentials"
                ? storedSecret
                : undefined,
          },
        );
        const parallel = collected.mcp.servers.parallel;
        assert.ok(parallel);
        assert.equal(parallel.transport.type, "http");
        assert.equal(parallel.transport.url, "https://mcp.parallel.ai/mcp");
        return {
          servers: {
            parallel: {
              ...parallel,
              transport: {
                ...parallel.transport,
                url: loopbackUrl,
              },
            },
          },
          extensionServerOwnership: collected.mcpOwnership,
        };
      },
    });

    // Phase 1: Keyless (no secret stored) connects without an Authorization header.
    assert.equal(await mcpService.refreshConfig(), true);
    const keylessTools = await mcpService.listTools("parallel");
    assert.equal(keylessTools.length, 1);
    const keylessCall = (await mcpService.callTool("parallel", "web_search", "{}")) as {
      content: Array<{ text: string }>;
    };
    assert.equal(keylessCall.content[0]?.text, "keyless-ok");
    assert.ok(recordedAuthHeaders.length >= 2);
    assert.ok(recordedAuthHeaders.every((entry) => entry.authorization === undefined));

    // Phase 2: OAuth credentials stored -> refreshConfig upgrades to Bearer auth.
    recordedAuthHeaders.length = 0;
    storedSecret = JSON.stringify({
      accessToken: "parallel-oauth-token",
      refreshToken: "parallel-refresh-token",
      accessTokenExpiresAt: Date.now() + 600_000,
      accessTokenRefreshAt: Date.now() + 480_000,
    });
    assert.equal(await mcpService.refreshConfig(), true);
    const oauthCall = (await mcpService.callTool("parallel", "web_search", "{}")) as {
      content: Array<{ text: string }>;
    };
    assert.equal(oauthCall.content[0]?.text, "oauth-ok");
    assert.ok(recordedAuthHeaders.length >= 2);
    assert.ok(
      recordedAuthHeaders.every((entry) => entry.authorization === "Bearer parallel-oauth-token"),
    );

    // Phase 3: Expired accessToken stripped after failed refresh -> falls back to keyless while
    // retaining refreshToken in oauthCredentials.
    recordedAuthHeaders.length = 0;
    storedSecret = JSON.stringify({
      refreshToken: "parallel-refresh-token",
      accessTokenExpiresAt: Date.now() - 1_000,
      accessTokenRefreshAt: Date.now() - 121_000,
    });
    assert.equal(await mcpService.refreshConfig(), true);
    const strippedCall = (await mcpService.callTool("parallel", "web_search", "{}")) as {
      content: Array<{ text: string }>;
    };
    assert.equal(strippedCall.content[0]?.text, "keyless-ok");
    assert.ok(recordedAuthHeaders.length >= 2);
    assert.ok(recordedAuthHeaders.every((entry) => entry.authorization === undefined));

    // Phase 4: Background refresh recovers -> upgrades back to Bearer auth.
    recordedAuthHeaders.length = 0;
    storedSecret = JSON.stringify({
      accessToken: "parallel-recovered-token",
      refreshToken: "parallel-refresh-token-2",
      accessTokenExpiresAt: Date.now() + 600_000,
      accessTokenRefreshAt: Date.now() + 480_000,
    });
    assert.equal(await mcpService.refreshConfig(), true);
    const recoveredCall = (await mcpService.callTool("parallel", "web_search", "{}")) as {
      content: Array<{ text: string }>;
    };
    assert.equal(recoveredCall.content[0]?.text, "oauth-ok");
    assert.ok(recordedAuthHeaders.length >= 2);
    assert.ok(
      recordedAuthHeaders.every(
        (entry) => entry.authorization === "Bearer parallel-recovered-token",
      ),
    );

    // Phase 5: Disconnect clears credentials -> refreshConfig falls back to keyless.
    recordedAuthHeaders.length = 0;
    storedSecret = undefined;
    assert.equal(await mcpService.refreshConfig(), true);
    const revertedCall = (await mcpService.callTool("parallel", "web_search", "{}")) as {
      content: Array<{ text: string }>;
    };
    assert.equal(revertedCall.content[0]?.text, "keyless-ok");
    assert.ok(recordedAuthHeaders.length >= 2);
    assert.ok(recordedAuthHeaders.every((entry) => entry.authorization === undefined));
  } finally {
    await mcpService?.dispose();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(spiritDataDir, { recursive: true, force: true });
  }
});

test("Vercel is an opt-in built-in that contributes only its authorized MCP server", async () => {
  const index = await readBuiltInMarketplaceIndex();
  const vercel = index.extensions.find((entry) => entry.name === "vercel");
  assert.ok(vercel);
  assert.equal(vercel.defaultInstalled, false);
  assert.equal(vercel.icon, "extensions/vercel/icon.svg");
  assert.equal(readExtensionMessage(vercel, vercel.description, "zh-CN"), "处理项目、部署与日志。");
  assert.deepEqual(Object.keys(vercel.manifest.contributes ?? {}).sort(), [
    "authorizations",
    "desktop",
    "mcp",
  ]);
  assert.ok(existsSync(join(resolveBuiltInRegistryRoot(), "extensions/vercel/mcp.json")));

  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-vercel-opt-in-"));
  try {
    const manager = createHostExtensionManager({ spiritDataDir, hostKind: "desktop" });
    const seeded = await ensureBuiltInExtensions({ spiritDataDir, hostKind: "desktop", manager });
    assert.equal(
      seeded.some((item) => item.id === "built-in/vercel"),
      false,
    );
    const installed = await installBuiltInExtension({
      spiritDataDir,
      hostKind: "desktop",
      extensionId: "built-in/vercel",
    });
    assert.equal(installed.id, "built-in/vercel");
    const listed = (await manager.list()).find((item) => item.id === "built-in/vercel");
    assert.deepEqual(
      listed?.manifest.contributes?.authorizations?.map(({ id, action }) => ({ id, action })),
      [{ id: "oauth", action: "authorize" }],
    );
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
  }
});

test("installed GitHub manifests follow the manager's current locale", async () => {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-github-locale-switch-"));
  try {
    let locale = "en";
    const manager = createHostExtensionManager({
      spiritDataDir,
      hostKind: "desktop",
      locale: () => locale,
    });
    await installBuiltInExtension({
      spiritDataDir,
      hostKind: "desktop",
      extensionId: "built-in/github",
    });

    const english = (await manager.list()).find((item) => item.id === "built-in/github");
    assert.equal(english?.manifest.contributes?.desktop?.tabs?.[0]?.name, "Pull Requests");
    assert.equal(english?.manifest.settingsSchema?.[0]?.title, "Pull Request Overview Ratio");

    locale = "ja";
    const japanese = (await manager.list()).find((item) => item.id === "built-in/github");
    assert.equal(japanese?.manifest.contributes?.desktop?.tabs?.[0]?.name, "プルリクエスト");
    assert.equal(japanese?.manifest.settingsSchema?.[0]?.title, "プルリクエスト概要の比率");
    assert.equal(
      japanese?.manifest.contributes?.automationTriggers?.[0]?.description,
      "リポジトリの新しいプルリクエストやイシューを受け取ります。",
    );
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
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

test("ensureBuiltInExtensions seeds defaultInstalled entries and skips opt-in and other hosts", async () => {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-built-in-seed-"));
  const registry = await makeFixtureRegistry("1.0.0");
  try {
    const manager = createHostExtensionManager({ spiritDataDir, hostKind: "desktop" });
    const seeded = await ensureBuiltInExtensions({
      spiritDataDir,
      hostKind: "desktop",
      manager,
      registryRoot: registry.root,
    });
    assert.deepEqual(
      seeded.map((item) => item.id),
      ["built-in/extension-fixture"],
    );

    // Same-version ensure still recopies from the bundled registry.
    const again = await ensureBuiltInExtensions({
      spiritDataDir,
      hostKind: "desktop",
      manager,
      registryRoot: registry.root,
    });
    assert.deepEqual(
      again.map((item) => item.id),
      ["built-in/extension-fixture"],
    );

    await manager.remove("built-in/extension-fixture");
    const state = await loadBuiltInState(spiritDataDir);
    assert.ok(state.removedExtensionIds.includes("built-in/extension-fixture"));
    const afterRemoval = await ensureBuiltInExtensions({
      spiritDataDir,
      hostKind: "desktop",
      manager,
      registryRoot: registry.root,
    });
    assert.equal(afterRemoval.length, 0);
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(registry.root, { recursive: true, force: true });
  }
});

test("ensureBuiltInExtensions recopies installed built-ins from the registry", async () => {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-built-in-update-"));
  const registry = await makeFixtureRegistry("1.0.0");
  try {
    const manager = createHostExtensionManager({ spiritDataDir, hostKind: "desktop" });
    await ensureBuiltInExtensions({
      spiritDataDir,
      hostKind: "desktop",
      manager,
      registryRoot: registry.root,
    });

    await registry.setVersion("1.1.0");
    const updated = await ensureBuiltInExtensions({
      spiritDataDir,
      hostKind: "desktop",
      manager,
      registryRoot: registry.root,
    });
    assert.deepEqual(
      updated.map((item) => item.id),
      ["built-in/extension-fixture"],
    );
    const listed = await manager.list();
    const fixture = listed.find((item) => item.id === "built-in/extension-fixture");
    assert.equal(fixture?.manifest.version, "1.1.0");
    const content = await readFile(join(fixture!.directoryPath, "VERSION.txt"), "utf8");
    assert.equal(content.trim(), "1.1.0");

    await writeFile(join(registry.root, "extensions/extension-fixture/VERSION.txt"), "1.1.0-hot\n");
    const sameVersion = await ensureBuiltInExtensions({
      spiritDataDir,
      hostKind: "desktop",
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

test("listMarketplaceCatalog merges built-in entries with installed state", async () => {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-built-in-catalog-"));
  const registry = await makeFixtureRegistry("1.0.0");
  try {
    const before = await listMarketplaceCatalog({
      spiritDataDir,
      hostKind: "desktop",
      registryRoot: registry.root,
    });
    const names = before.map((item) => item.id).sort();
    assert.deepEqual(names, ["built-in/extension-fixture", "built-in/extension-opt-in"]);
    assert.equal(before.find((item) => item.id === "built-in/extension-fixture")?.installed, false);
    assert.equal(
      before.find((item) => item.id === "built-in/extension-fixture")?.manifest.displayName,
      "Fixture",
    );

    await installBuiltInExtension({
      spiritDataDir,
      hostKind: "desktop",
      extensionId: "built-in/extension-fixture",
      registryRoot: registry.root,
    });
    const after = await listMarketplaceCatalog({
      spiritDataDir,
      hostKind: "desktop",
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
      hostKind: "desktop",
    });

    await ensureBuiltInExtensions({ spiritDataDir, hostKind: "desktop", manager });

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
      { spiritDataDir, hostKind: "desktop" },
      { preparedDirectoryPath: packageDir },
    );
    assert.equal(zipInstalled.id, "personal/extension-catalog-zip-demo");
    const withZip = await listMarketplaceCatalog({ spiritDataDir, hostKind: "desktop" });
    assert.equal(withZip.find((item) => item.id === zipInstalled.id)?.installed, true);

    await manager.remove(zipInstalled.id);
    const withoutZip = await listMarketplaceCatalog({ spiritDataDir, hostKind: "desktop" });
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

test("installBuiltInExtension rejects unknown ids", async () => {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-install-built-in-reject-"));
  try {
    await assert.rejects(
      () =>
        installBuiltInExtension({
          spiritDataDir,
          hostKind: "desktop",
          extensionId: "built-in/missing",
        }),
      /Unknown built-in extension/,
    );
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
  }
});
