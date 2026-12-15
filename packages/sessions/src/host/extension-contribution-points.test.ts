import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, test } from "vitest";

import {
  buildExtensionDumpFromEntry,
  buildHostExtensionManifestFromDump,
  type HostInstalledExtension,
  type MarketplaceCatalogItem,
  type MarketplaceExtensionEntry,
} from "@spiritagent/extensions";

import {
  buildDesktopExtensionListItems,
  buildDesktopMarketplaceCatalogEntries,
} from "./extensions.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const SAMPLE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"></svg>';

function ownerEntry(): MarketplaceExtensionEntry {
  return {
    name: "workflow-core",
    version: "1.0.0",
    source: "extensions/workflow-core",
    defaultLocale: "en-US",
    messages: {
      "en-US": {
        metadata: { displayName: "Workflow Core", description: "Core workflow engine." },
        points: {
          triggersTitle: "Workflow Triggers",
          triggersDesc: "Registers custom triggers.",
          badgeTitle: "Status Badge",
          badgeDesc: "Displays status in the workflow header.",
        },
      },
      "zh-Hans-CN": {
        metadata: { displayName: "工作流核心", description: "核心工作流引擎。" },
        points: {
          triggersTitle: "工作流触发器",
          triggersDesc: "注册自定义触发器。",
          badgeTitle: "状态徽章",
          badgeDesc: "在工作流标题栏显示状态。",
        },
      },
    },
    displayName: { message: "metadata.displayName" },
    description: { message: "metadata.description" },
    manifest: {
      supportedHosts: ["desktop"],
      contributionPoints: [
        {
          id: "workflow.triggers",
          mode: "list",
          displayName: { message: "points.triggersTitle" },
          description: { message: "points.triggersDesc" },
          icon: { type: "file", path: "assets/trigger.svg", monochrome: true },
        },
        {
          id: "workflow.status-badge",
          mode: "declarative",
          displayName: { message: "points.badgeTitle" },
          description: { message: "points.badgeDesc" },
          icon: { type: "spirit", name: "globe" },
        },
      ],
    },
  };
}

function contributorEntry(): MarketplaceExtensionEntry {
  return {
    name: "workflow-plugin",
    version: "1.0.0",
    source: "extensions/workflow-plugin",
    defaultLocale: "en-US",
    messages: {
      "en-US": {
        metadata: { displayName: "Workflow Plugin", description: "Extends Workflow Core." },
        items: {
          dailyTitle: "Daily Digest",
          dailyDesc: "Runs every morning.",
          unownedTitle: "Orphan Item",
        },
      },
      "zh-Hans-CN": {
        metadata: { displayName: "工作流插件", description: "扩展工作流核心。" },
        items: {
          dailyTitle: "每日摘要",
          dailyDesc: "每天早晨运行。",
          unownedTitle: "独立项",
        },
      },
    },
    displayName: { message: "metadata.displayName" },
    description: { message: "metadata.description" },
    manifest: {
      supportedHosts: ["desktop"],
      contributes: {
        "workflow.triggers": [
          {
            id: "daily",
            displayName: { message: "items.dailyTitle" },
            description: { message: "items.dailyDesc" },
            icon: { type: "file", path: "assets/daily.svg" },
          },
        ],
        "workflow.status-badge": true,
        "uninstalled.items": [
          {
            displayName: { message: "items.unownedTitle" },
          },
        ],
        "uninstalled.flag": true,
      },
    },
  };
}

test("buildDesktopExtensionListItems projects registeredContributionPoints and customContributions with pre-inlined icons and disabled owner lookup", async () => {
  const root = await makeTempDir("spirit-sessions-cp-");
  const ownerDir = path.join(root, "owner");
  const contribDir = path.join(root, "contrib");
  await mkdir(path.join(ownerDir, "assets"), { recursive: true });
  await mkdir(path.join(contribDir, "assets"), { recursive: true });
  await writeFile(path.join(ownerDir, "assets", "trigger.svg"), SAMPLE_SVG, "utf8");
  await writeFile(path.join(contribDir, "assets", "daily.svg"), SAMPLE_SVG, "utf8");

  const ownerManifest = await buildHostExtensionManifestFromDump(
    buildExtensionDumpFromEntry(ownerEntry(), "built-in"),
    ownerDir,
    { locale: "en-US" },
  );
  const contribManifest = await buildHostExtensionManifestFromDump(
    buildExtensionDumpFromEntry(contributorEntry(), "built-in"),
    contribDir,
    { locale: "en-US" },
  );

  const extensions: HostInstalledExtension[] = [
    {
      id: "built-in/workflow-core",
      sourceId: "built-in",
      relativePath: "built-in/workflow-core",
      manifest: ownerManifest,
      directoryPath: ownerDir,
      manifestPath: path.join(ownerDir, ".spirit", "extension.json"),
      installedAtUnixMs: 1,
      // Even when the declaring extension is disabled, Detail UI resolves its metadata and pre-inlined icons!
      enabled: false,
      installSource: "built-in",
    },
    {
      id: "built-in/workflow-plugin",
      sourceId: "built-in",
      relativePath: "built-in/workflow-plugin",
      manifest: contribManifest,
      directoryPath: contribDir,
      manifestPath: path.join(contribDir, ".spirit", "extension.json"),
      installedAtUnixMs: 2,
      enabled: true,
      installSource: "built-in",
    },
  ];

  const manager = {
    async getAuthorizationConfigurations() {
      return {};
    },
    async getSettingsValues() {
      return {};
    },
  };

  const listed = await buildDesktopExtensionListItems(manager, extensions);
  const ownerItem = listed.find((item) => item.id === "built-in/workflow-core");
  const contribItem = listed.find((item) => item.id === "built-in/workflow-plugin");

  assert.equal(ownerItem?.registeredContributionPoints?.length, 2);
  assert.equal(ownerItem?.registeredContributionPoints?.[0]?.id, "workflow.triggers");
  assert.equal(ownerItem?.registeredContributionPoints?.[0]?.icon?.type, "image");
  assert.equal(
    ownerItem?.registeredContributionPoints?.[0]?.icon?.type === "image"
      ? ownerItem.registeredContributionPoints[0].icon.monochrome
      : undefined,
    true,
  );
  assert.deepEqual(ownerItem?.registeredContributionPoints?.[1]?.icon, {
    type: "spirit",
    name: "globe",
  });

  // Contributor resolves list, declarative, and missing-owner entries cleanly.
  assert.equal(contribItem?.customContributions?.length, 4);
  const listContrib = contribItem?.customContributions?.find(
    (entry) => entry.pointId === "workflow.triggers",
  );
  assert.equal(listContrib?.mode, "list");
  assert.equal(listContrib?.ownerExtensionId, "built-in/workflow-core");
  assert.equal(listContrib?.ownerExtensionDisplayName, "Workflow Core");
  assert.equal(listContrib?.pointDisplayName, "Workflow Triggers");
  assert.equal(listContrib?.pointIcon?.type, "image");
  assert.equal(listContrib?.items?.[0]?.displayName, "Daily Digest");
  assert.equal(listContrib?.items?.[0]?.description, "Runs every morning.");
  assert.equal(listContrib?.items?.[0]?.icon?.type, "image");

  const declContrib = contribItem?.customContributions?.find(
    (entry) => entry.pointId === "workflow.status-badge",
  );
  assert.equal(declContrib?.mode, "declarative");
  assert.equal(declContrib?.ownerExtensionId, "built-in/workflow-core");
  assert.equal(declContrib?.ownerExtensionDisplayName, "Workflow Core");
  assert.equal(declContrib?.pointDisplayName, "Status Badge");
  assert.equal(declContrib?.pointDescription, "Displays status in the workflow header.");
  assert.deepEqual(declContrib?.pointIcon, { type: "spirit", name: "globe" });

  const unownedList = contribItem?.customContributions?.find(
    (entry) => entry.pointId === "uninstalled.items",
  );
  assert.equal(unownedList?.ownerExtensionId, undefined);
  assert.equal(unownedList?.mode, "list");
  assert.equal(unownedList?.items?.[0]?.displayName, "Orphan Item");

  const unownedFlag = contribItem?.customContributions?.find(
    (entry) => entry.pointId === "uninstalled.flag",
  );
  assert.equal(unownedFlag?.ownerExtensionId, undefined);
  assert.equal(unownedFlag?.mode, "declarative");
  assert.equal(unownedFlag?.items, undefined);

  // Subset projection with ownerLookupExtensions preserves owner resolution.
  const [singleUpdated] = await buildDesktopExtensionListItems(manager, [extensions[1]!], {
    ownerLookupExtensions: extensions,
  });
  assert.equal(
    singleUpdated?.customContributions?.find((entry) => entry.pointId === "workflow.status-badge")
      ?.ownerExtensionDisplayName,
    "Workflow Core",
  );
});

test("buildDesktopMarketplaceCatalogEntries resolves owners across catalog entries and localizes on locale switch", async () => {
  const root = await makeTempDir("spirit-sessions-catalog-cp-");
  const ownerDir = path.join(root, "owner");
  const contribDir = path.join(root, "contrib");
  await mkdir(path.join(ownerDir, "assets"), { recursive: true });
  await mkdir(path.join(contribDir, "assets"), { recursive: true });
  await writeFile(path.join(ownerDir, "assets", "trigger.svg"), SAMPLE_SVG, "utf8");
  await writeFile(path.join(contribDir, "assets", "daily.svg"), SAMPLE_SVG, "utf8");

  const source = {
    id: "built-in",
    name: "built-in",
    displayName: "Built-in",
    kind: "local" as const,
    locator: root,
    addedAtUnixMs: 0,
  };
  const items: MarketplaceCatalogItem[] = [
    {
      source,
      entry: ownerEntry(),
      contentDir: ownerDir,
      installed: false,
      updateAvailable: false,
    },
    {
      source,
      entry: contributorEntry(),
      contentDir: contribDir,
      installed: false,
      updateAvailable: false,
    },
  ];

  const zhEntries = await buildDesktopMarketplaceCatalogEntries(items, [], {
    locale: "zh-Hans-CN",
  });
  const zhOwner = zhEntries.find((entry) => entry.id === "built-in/workflow-core");
  const zhContrib = zhEntries.find((entry) => entry.id === "built-in/workflow-plugin");

  assert.equal(zhOwner?.registeredContributionPoints?.[0]?.displayName, "工作流触发器");
  assert.equal(zhOwner?.registeredContributionPoints?.[0]?.icon?.type, "image");

  const zhDecl = zhContrib?.customContributions?.find(
    (entry) => entry.pointId === "workflow.status-badge",
  );
  assert.equal(zhDecl?.ownerExtensionDisplayName, "工作流核心");
  assert.equal(zhDecl?.pointDisplayName, "状态徽章");

  const zhList = zhContrib?.customContributions?.find(
    (entry) => entry.pointId === "workflow.triggers",
  );
  assert.equal(zhList?.pointDisplayName, "工作流触发器");
  assert.equal(zhList?.items?.[0]?.displayName, "每日摘要");
});

test("inlineContributionIcon rejects symlink escapes and returns undefined for missing/remote file icons", async () => {
  const root = await makeTempDir("spirit-sessions-cp-symlink-");
  const outsideFile = path.join(root, "outside.svg");
  const ownerDir = path.join(root, "owner");
  await mkdir(path.join(ownerDir, "assets"), { recursive: true });
  await writeFile(outsideFile, SAMPLE_SVG, "utf8");
  await symlink(outsideFile, path.join(ownerDir, "assets", "trigger.svg"));

  const ownerManifest = await buildHostExtensionManifestFromDump(
    buildExtensionDumpFromEntry(ownerEntry(), "built-in"),
    ownerDir,
    { locale: "en-US" },
  );

  const manager = {
    async getAuthorizationConfigurations() {
      return {};
    },
    async getSettingsValues() {
      return {};
    },
  };

  const [symlinkResult] = await buildDesktopExtensionListItems(manager, [
    {
      id: "built-in/workflow-core",
      sourceId: "built-in",
      relativePath: "built-in/workflow-core",
      manifest: ownerManifest,
      directoryPath: ownerDir,
      manifestPath: path.join(ownerDir, ".spirit", "extension.json"),
      installedAtUnixMs: 1,
      enabled: true,
      installSource: "built-in",
    },
  ]);

  // Symlink escaping extension root must NOT be inlined and must fall back to undefined (not `{ type: "file" }`).
  assert.equal(symlinkResult?.registeredContributionPoints?.[0]?.icon, undefined);

  // Remote catalog entry without contentDir also falls back to undefined (never `{ type: "file" }`).
  const [remoteResult] = await buildDesktopMarketplaceCatalogEntries(
    [
      {
        source: {
          id: "remote",
          name: "remote",
          displayName: "Remote",
          kind: "http-index",
          locator: "https://example.test/.spirit/marketplace.json",
          addedAtUnixMs: 0,
        },
        entry: ownerEntry(),
        installed: false,
        updateAvailable: false,
      },
    ],
    [],
    { locale: "en-US" },
  );
  assert.equal(remoteResult?.registeredContributionPoints?.[0]?.icon, undefined);
});

test("projectCustomContributions omits mode-mismatched entries, omits empty arrays, and resolves owners across catalog sources", async () => {
  const root = await makeTempDir("spirit-sessions-cp-cross-");
  const ownerDir = path.join(root, "owner");
  const contribDir = path.join(root, "contrib");
  await mkdir(path.join(ownerDir, "assets"), { recursive: true });
  await mkdir(path.join(contribDir, "assets"), { recursive: true });
  await writeFile(path.join(ownerDir, "assets", "trigger.svg"), SAMPLE_SVG, "utf8");

  const mismatchedAndEmptyContributor: MarketplaceExtensionEntry = {
    name: "cross-source-plugin",
    version: "1.0.0",
    source: "extensions/cross-source-plugin",
    defaultLocale: "en-US",
    messages: {
      "en-US": {
        metadata: { displayName: "Cross Source Plugin", description: "Cross-source contributor." },
        items: { valid: "Valid Trigger" },
      },
    },
    displayName: { message: "metadata.displayName" },
    description: { message: "metadata.description" },
    manifest: {
      supportedHosts: ["desktop"],
      contributes: {
        // Valid list contribution to an owner living in a DIFFERENT catalog source ("official" vs "personal")
        "workflow.triggers": [{ displayName: { message: "items.valid" } }],
        // Mode mismatch: array contributed to declarative point -> must be omitted
        "workflow.status-badge": [{ id: "wrong" }],
        // Empty array to unowned point -> must be omitted
        "uninstalled.empty-list": [],
      },
    },
  };

  const entries = await buildDesktopMarketplaceCatalogEntries(
    [
      {
        source: {
          id: "official",
          name: "official",
          displayName: "Official",
          kind: "local",
          locator: root,
          addedAtUnixMs: 0,
        },
        entry: ownerEntry(),
        contentDir: ownerDir,
        installed: false,
        updateAvailable: false,
      },
      {
        source: {
          id: "personal",
          name: "personal",
          displayName: "Personal",
          kind: "local",
          locator: root,
          addedAtUnixMs: 0,
        },
        entry: mismatchedAndEmptyContributor,
        contentDir: contribDir,
        installed: false,
        updateAvailable: false,
      },
    ],
    [],
    { locale: "en-US" },
  );

  const pluginEntry = entries.find((entry) => entry.id === "personal/cross-source-plugin");
  assert.equal(pluginEntry?.customContributions?.length, 1);
  assert.equal(pluginEntry?.customContributions?.[0]?.pointId, "workflow.triggers");
  assert.equal(pluginEntry?.customContributions?.[0]?.ownerExtensionId, "official/workflow-core");
  assert.equal(pluginEntry?.customContributions?.[0]?.ownerExtensionDisplayName, "Workflow Core");
  assert.equal(pluginEntry?.customContributions?.[0]?.pointIcon?.type, "image");
});
