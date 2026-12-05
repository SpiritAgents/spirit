import assert from "node:assert/strict";
import { test } from "vitest";

import {
  buildExtensionDumpFromEntry,
  buildHostExtensionManifestFromDump,
  type MarketplaceCatalogItem,
  type MarketplaceExtensionEntry,
} from "@spiritagent/extensions";

import {
  buildDesktopExtensionListItems,
  buildDesktopMarketplaceCatalogEntries,
} from "./extensions.js";

function remoteEntry(): MarketplaceExtensionEntry {
  const messages = {
    metadata: {
      displayName: "Remote Demo",
      description: "Remote extension description.",
      keyword: "remote",
    },
    contributions: {
      server: { displayName: "Docs Server" },
      hook: { displayName: "Session Start" },
      skill: { displayName: "Demo Skill", summary: "Use the demo skill." },
      rule: { displayName: "Demo Rules", summary: "Follow the demo rules." },
    },
  };
  const localized = structuredClone(messages);
  localized.metadata = {
    displayName: "远程示例",
    description: "远程扩展概述。",
    keyword: "远程",
  };
  localized.contributions = {
    server: { displayName: "文档服务器" },
    hook: { displayName: "会话开始" },
    skill: { displayName: "示例技能", summary: "使用示例技能。" },
    rule: { displayName: "示例规则", summary: "遵循示例规则。" },
  };
  return {
    name: "remote-demo",
    version: "1.0.0",
    source: { source: "npm", package: "remote-demo@1.0.0" },
    defaultLocale: "en-US",
    messages: { "en-US": messages, "zh-Hans-CN": localized },
    displayName: { message: "metadata.displayName" },
    description: { message: "metadata.description" },
    keywords: [{ message: "metadata.keyword" }],
    manifest: {
      supportedHosts: ["desktop"],
      requestedCapabilities: ["mcp", "hooks", "skills", "rules"],
      contributes: {
        mcp: [
          {
            name: "docs",
            displayName: { message: "contributions.server.displayName" },
            transport: "http",
          },
        ],
        hooks: [
          {
            event: "sessionStart",
            displayName: { message: "contributions.hook.displayName" },
          },
        ],
        skills: [
          {
            name: "demo",
            displayName: { message: "contributions.skill.displayName" },
            summary: { message: "contributions.skill.summary" },
          },
        ],
        rules: {
          displayName: { message: "contributions.rule.displayName" },
          summary: { message: "contributions.rule.summary" },
        },
      },
    },
  };
}

function remoteItem(): MarketplaceCatalogItem {
  return {
    source: {
      id: "remote",
      name: "remote",
      displayName: "Remote",
      kind: "http-index",
      locator: "https://example.test/.spirit/marketplace.json",
      addedAtUnixMs: 0,
    },
    entry: remoteEntry(),
    installed: false,
    updateAvailable: false,
  };
}

test("uninstalled http-index entries project localized concrete contributions without package files", async () => {
  const [item] = await buildDesktopMarketplaceCatalogEntries([remoteItem()], [], {
    locale: "zh-Hans-CN",
  });
  assert.ok(item);
  assert.equal(item.displayName, "远程示例");
  assert.equal(item.description, "远程扩展概述。");
  assert.deepEqual(item.keywords, ["远程"]);
  assert.deepEqual(item.instructionContributions?.mcp, [
    { name: "docs", displayName: "文档服务器", transport: "http" },
  ]);
  assert.deepEqual(item.instructionContributions?.hooks, [
    { event: "sessionStart", displayName: "会话开始" },
  ]);
  assert.deepEqual(item.instructionContributions?.skills, [
    { name: "demo", displayName: "示例技能", summary: "使用示例技能。" },
  ]);
  assert.deepEqual(item.instructionContributions?.rules, {
    displayName: "示例规则",
    summary: "遵循示例规则。",
  });
});

test("installed manifests resolve localized contribution presentation from the dump", async () => {
  const manifest = await buildHostExtensionManifestFromDump(
    buildExtensionDumpFromEntry(remoteEntry(), "remote"),
    undefined,
    { locale: "zh-Hans-CN" },
  );
  assert.deepEqual(manifest.contributes?.skills?.[0], {
    name: "demo",
    displayName: "示例技能",
    summary: "使用示例技能。",
  });
});

test("relocalization reuses cached authorization/settings state and cached icon data URLs", async () => {
  let authCalls = 0;
  let settingsCalls = 0;
  const manager = {
    async getAuthorizationConfigurations() {
      authCalls += 1;
      return { api: true };
    },
    async getSettingsValues() {
      settingsCalls += 1;
      return { endpoint: "https://example.test" };
    },
  };

  const enManifest = await buildHostExtensionManifestFromDump(
    buildExtensionDumpFromEntry(remoteEntry(), "remote"),
    undefined,
    { locale: "en-US" },
  );
  enManifest.contributes = {
    ...enManifest.contributes,
    authorizations: [
      { id: "api", displayName: "API Access", action: "authorize", secretSlots: [] },
    ],
  };
  enManifest.settingsSchema = [{ key: "endpoint", type: "string", title: "Endpoint" }];

  const zhManifest = await buildHostExtensionManifestFromDump(
    buildExtensionDumpFromEntry(remoteEntry(), "remote"),
    undefined,
    { locale: "zh-Hans-CN" },
  );
  zhManifest.contributes = {
    ...zhManifest.contributes,
    authorizations: [{ id: "api", displayName: "API 授权", action: "authorize", secretSlots: [] }],
  };
  zhManifest.settingsSchema = [{ key: "endpoint", type: "string", title: "端点地址" }];

  const makeInstalled = (manifest: typeof enManifest) => ({
    id: "remote/remote-demo",
    sourceId: "remote",
    relativePath: "remote/remote-demo",
    manifest,
    directoryPath: "",
    manifestPath: "",
    installedAtUnixMs: 1,
    enabled: true,
    installSource: "marketplace" as const,
  });

  const metadataOnly = await buildDesktopExtensionListItems(manager, [makeInstalled(enManifest)], {
    metadataOnly: true,
  });
  assert.equal(authCalls, 0);
  assert.equal(settingsCalls, 0);
  assert.equal(metadataOnly[0]?.authorizations?.[0]?.configured, undefined);

  // Relocalizing after a metadataOnly snapshot must still populate live auth/settings state.
  const initial = await buildDesktopExtensionListItems(manager, [makeInstalled(enManifest)], {
    previousItems: metadataOnly,
  });
  assert.equal(authCalls, 1);
  assert.equal(settingsCalls, 1);
  assert.equal(initial[0]?.authorizations?.[0]?.configured, true);
  assert.deepEqual(initial[0]?.settingsValues, { endpoint: "https://example.test" });

  const relocalized = await buildDesktopExtensionListItems(manager, [makeInstalled(zhManifest)], {
    previousItems: initial,
  });
  assert.equal(authCalls, 1);
  assert.equal(settingsCalls, 1);
  assert.equal(relocalized[0]?.displayName, "远程示例");
  assert.equal(relocalized[0]?.authorizations?.[0]?.displayName, "API 授权");
  assert.equal(relocalized[0]?.authorizations?.[0]?.configured, true);
  assert.equal(relocalized[0]?.settingsSchema?.[0]?.title, "端点地址");
  assert.deepEqual(relocalized[0]?.settingsValues, { endpoint: "https://example.test" });

  const cachedDataUrl = "data:image/svg+xml;base64,PHN2Zy8+";
  const [catalogEntry] = await buildDesktopMarketplaceCatalogEntries(
    [{ ...remoteItem(), iconUrl: "/non-existent/path/icon.svg" }],
    relocalized,
    {
      locale: "zh-Hans-CN",
      cachedIconUrls: new Map([["remote/remote-demo@1.0.0", cachedDataUrl]]),
    },
  );
  assert.equal(catalogEntry?.displayName, "远程示例");
  assert.equal(catalogEntry?.iconUrl, cachedDataUrl);
});
