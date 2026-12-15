import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, test } from "vitest";

import {
  collectManifestContributionPointFileIcons,
  createHostExtensionContributionPointStore,
  createHostExtensionManager,
  installPreparedExtensionDirectory,
  type HostExtensionContributionPointEntry,
} from "./index.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function writePreparedExtension(
  rootDir: string,
  options: {
    name: string;
    sourceId?: string;
    version?: string;
    messages: Record<string, Record<string, unknown>>;
    contributionPoints?: unknown[];
    contributes?: Record<string, unknown>;
    activationEvents?: string[];
    mainSource?: string;
    files?: Record<string, string>;
  },
): Promise<string> {
  const dir = path.join(rootDir, options.name);
  await mkdir(path.join(dir, ".spirit"), { recursive: true });
  await writeFile(
    path.join(dir, "package.json"),
    `${JSON.stringify(
      {
        name: options.name,
        version: options.version ?? "1.0.0",
        type: "module",
        ...(options.mainSource ? { main: "index.mjs" } : {}),
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  if (options.mainSource) {
    await writeFile(path.join(dir, "index.mjs"), options.mainSource, "utf8");
  }
  for (const [relativePath, content] of Object.entries(options.files ?? {})) {
    const target = path.join(dir, ...relativePath.split("/"));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
  const dump = {
    schemaVersion: 1,
    name: options.name,
    version: options.version ?? "1.0.0",
    sourceId: options.sourceId ?? "test",
    defaultLocale: "en-US",
    messages: options.messages,
    displayName: { message: "metadata.displayName" },
    description: { message: "metadata.description" },
    manifest: {
      supportedHosts: ["desktop", "cli"],
      ...(options.activationEvents ? { activationEvents: options.activationEvents } : {}),
      ...(options.contributionPoints ? { contributionPoints: options.contributionPoints } : {}),
      ...(options.contributes ? { contributes: options.contributes } : {}),
    },
  };
  await writeFile(
    path.join(dir, ".spirit", "extension.json"),
    `${JSON.stringify(dump, null, 2)}\n`,
    "utf8",
  );
  return dir;
}

test("host parses, localizes, and re-localizes custom contribution points in isolation without declaring owner", async () => {
  const spiritDataDir = await makeTempDir("spirit-cp-data-");
  const pkgRoot = await makeTempDir("spirit-cp-pkg-");

  const contributorDir = await writePreparedExtension(pkgRoot, {
    name: "alpha-contributor",
    messages: {
      "en-US": {
        metadata: { displayName: "Alpha Contributor", description: "Contributes custom items." },
        custom: {
          title: "Daily Digest",
          desc: "Sends a daily summary.",
          tagLabel: "Scheduled",
        },
      },
      "zh-Hans-CN": {
        metadata: { displayName: "Alpha 贡献者", description: "贡献自定义项。" },
        custom: {
          title: "每日摘要",
          desc: "每天发送摘要。",
          tagLabel: "定时",
        },
      },
    },
    contributes: {
      "workflow.triggers": [
        {
          id: "daily",
          displayName: { message: "custom.title" },
          description: { message: "custom.desc" },
          icon: { type: "file", path: "assets/daily.svg", monochrome: true },
          nested: {
            tags: [{ label: { message: "custom.tagLabel" }, priority: 1 }],
          },
        },
      ],
      "workflow.flag": true,
    },
    files: {
      "assets/daily.svg": '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    },
  });

  let activeLocale = "en-US";
  const manager = createHostExtensionManager({
    spiritDataDir,
    locale: () => activeLocale,
  });

  // Declaring extension "workflow" is NOT installed; parsing still succeeds cleanly.
  await manager.installPreparedDirectory({ preparedDirectoryPath: contributorDir });

  const enListed = await manager.list();
  assert.equal(enListed.length, 1);
  const enCustom = enListed[0]?.manifest.contributes?.custom;
  assert.ok(enCustom);
  assert.equal(enCustom["workflow.flag"], true);
  assert.deepEqual(enCustom["workflow.triggers"], [
    {
      id: "daily",
      displayName: "Daily Digest",
      description: "Sends a daily summary.",
      icon: { type: "file", path: "assets/daily.svg", monochrome: true },
      nested: {
        tags: [{ label: "Scheduled", priority: 1 }],
      },
    },
  ]);

  assert.deepEqual(collectManifestContributionPointFileIcons(enListed[0]!.manifest), [
    { type: "file", path: "assets/daily.svg", monochrome: true },
  ]);

  // Switch locale and verify re-localization.
  activeLocale = "zh-Hans-CN";
  await manager.refreshContributionPoints();
  const zhEntries = manager.contributionPoints.list<{
    id: string;
    displayName: string;
    nested: { tags: Array<{ label: string; priority: number }> };
  }>("workflow.triggers");
  assert.equal(zhEntries.length, 1);
  assert.equal(zhEntries[0]?.extensionName, "Alpha 贡献者");
  assert.equal(zhEntries[0]?.value.displayName, "每日摘要");
  assert.equal(zhEntries[0]?.value.nested.tags[0]?.label, "定时");
});

test("registry handles deterministic point collisions, shape mismatches, and live onDidChange notifications", async () => {
  const spiritDataDir = await makeTempDir("spirit-cp-reg-");
  const pkgRoot = await makeTempDir("spirit-cp-reg-pkg-");
  const warnings: string[] = [];

  const ownerADir = await writePreparedExtension(pkgRoot, {
    name: "owner-a",
    messages: {
      "en-US": {
        metadata: { displayName: "Owner A", description: "First owner." },
        points: { triggers: "A Triggers", badge: "A Badge" },
      },
    },
    contributionPoints: [
      {
        id: "shared.triggers",
        mode: "list",
        displayName: { message: "points.triggers" },
        icon: { type: "spirit", name: "globe" },
      },
      {
        id: "shared.badge",
        mode: "declarative",
        displayName: { message: "points.badge" },
      },
    ],
  });

  const ownerBDir = await writePreparedExtension(pkgRoot, {
    name: "owner-b",
    messages: {
      "en-US": {
        metadata: { displayName: "Owner B", description: "Colliding owner." },
        points: { triggers: "B Triggers" },
      },
    },
    contributionPoints: [
      {
        id: "shared.triggers",
        mode: "list",
        displayName: { message: "points.triggers" },
      },
    ],
  });

  const contribDir = await writePreparedExtension(pkgRoot, {
    name: "contrib-one",
    messages: {
      "en-US": {
        metadata: { displayName: "Contrib One", description: "Contributes triggers and badge." },
        items: { first: "First Trigger", second: "Second Trigger" },
      },
    },
    contributes: {
      "shared.triggers": [
        { id: "t1", displayName: { message: "items.first" } },
        { id: "t2", displayName: { message: "items.second" } },
      ],
      "shared.badge": { color: "green" },
    },
  });

  const manager = createHostExtensionManager({
    spiritDataDir,
    locale: "en-US",
    logger: {
      log: () => {},
      error: (message: unknown) => warnings.push(String(message)),
    },
  });

  const snapshots: Array<readonly HostExtensionContributionPointEntry<{ id: string }>[]> = [];
  const unsubscribe = manager.contributionPoints.onDidChange<{ id: string }>(
    "shared.triggers",
    (entries) => {
      snapshots.push(entries);
    },
  );

  await manager.installPreparedDirectory({ preparedDirectoryPath: ownerBDir });
  await manager.installPreparedDirectory({ preparedDirectoryPath: ownerADir });

  // Deterministic winner: "test/owner-a" < "test/owner-b"
  const def = manager.contributionPoints.getDefinition("shared.triggers");
  assert.equal(def?.ownerExtensionId, "test/owner-a");
  assert.equal(def?.displayName, "A Triggers");
  assert.ok(
    warnings.some((line) => line.includes('Duplicate contribution point "shared.triggers"')),
  );

  // Install contributor -> fires onDidChange
  await manager.installPreparedDirectory({ preparedDirectoryPath: contribDir });
  assert.equal(snapshots.length, 1);
  assert.deepEqual(
    snapshots[0]?.map((entry) => entry.value.id),
    ["t1", "t2"],
  );
  assert.deepEqual(manager.contributionPoints.list("shared.badge"), [
    {
      extensionId: "test/contrib-one",
      extensionName: "Contrib One",
      value: { color: "green" },
    },
  ]);

  // Disable contributor -> fires onDidChange with empty list
  await manager.setEnabled("test/contrib-one", false);
  assert.equal(snapshots.length, 2);
  assert.deepEqual(snapshots[1], []);

  // Re-enable contributor -> fires onDidChange with entries again
  await manager.setEnabled("test/contrib-one", true);
  assert.equal(snapshots.length, 3);
  assert.equal(snapshots[2]?.length, 2);

  // External install outside manager + refreshContributionPoints() -> fires onDidChange
  const contribTwoDir = await writePreparedExtension(pkgRoot, {
    name: "contrib-two",
    messages: {
      "en-US": {
        metadata: { displayName: "Contrib Two", description: "Second contributor." },
        items: { third: "Third Trigger" },
      },
    },
    contributes: {
      "shared.triggers": [{ id: "t3", displayName: { message: "items.third" } }],
    },
  });
  await installPreparedExtensionDirectory(
    { spiritDataDir },
    { preparedDirectoryPath: contribTwoDir },
  );
  await manager.refreshContributionPoints();
  assert.equal(snapshots.length, 4);
  assert.deepEqual(
    snapshots[3]?.map((entry) => entry.value.id),
    ["t1", "t2", "t3"],
  );

  // Remove contributor -> fires onDidChange
  await manager.remove("test/contrib-one");
  assert.equal(snapshots.length, 5);
  assert.deepEqual(
    snapshots[4]?.map((entry) => entry.value.id),
    ["t3"],
  );

  unsubscribe();
  await manager.remove("test/contrib-two");
  assert.equal(snapshots.length, 5);
});

test("runtime SpiritExtensionContext.contributionPoints exposes live registry and auto-cleans subscriptions on disable", async () => {
  const spiritDataDir = await makeTempDir("spirit-cp-runtime-");
  const pkgRoot = await makeTempDir("spirit-cp-runtime-pkg-");

  const hostExtDir = await writePreparedExtension(pkgRoot, {
    name: "host-ext",
    messages: {
      "en-US": {
        metadata: { displayName: "Host Ext", description: "Consumes custom contributions." },
        points: { items: "Host Items" },
      },
    },
    contributionPoints: [
      {
        id: "host.items",
        mode: "list",
        displayName: { message: "points.items" },
      },
    ],
    mainSource: `
      export async function activate(context) {
        const def = context.contributionPoints.getDefinition("host.items");
        const initial = context.contributionPoints.list("host.items");
        context.host.record("initial", { def, initial });
        context.contributionPoints.onDidChange("host.items", (entries) => {
          context.host.record("change", entries);
        });
      }
    `,
  });

  const peerExtDir = await writePreparedExtension(pkgRoot, {
    name: "peer-ext",
    messages: {
      "en-US": {
        metadata: { displayName: "Peer Ext", description: "Contributes an item." },
        items: { one: "Peer Item One" },
      },
    },
    contributes: {
      "host.items": [{ id: "one", displayName: { message: "items.one" } }],
    },
  });

  const manager = createHostExtensionManager({ spiritDataDir, locale: "en-US" });
  await manager.installPreparedDirectory({ preparedDirectoryPath: hostExtDir });

  const recorded: Array<{ event: string; payload: unknown }> = [];
  await manager.run({
    id: "test/host-ext",
    host: {
      record(event: string, payload: unknown) {
        recorded.push({ event, payload });
      },
    },
  });

  assert.equal(recorded.length, 1);
  assert.equal(recorded[0]?.event, "initial");
  const initialPayload = recorded[0]?.payload as {
    def: { id: string; ownerExtensionId: string };
    initial: unknown[];
  };
  assert.equal(initialPayload.def.id, "host.items");
  assert.equal(initialPayload.def.ownerExtensionId, "test/host-ext");
  assert.deepEqual(initialPayload.initial, []);

  // Installing peer fires the activated extension's onDidChange callback.
  await manager.installPreparedDirectory({ preparedDirectoryPath: peerExtDir });
  assert.equal(recorded.length, 2);
  assert.equal(recorded[1]?.event, "change");
  assert.equal((recorded[1]?.payload as unknown[] | undefined)?.length, 1);

  // Disabling host-ext aborts its lifecycle signal and unsubscribes its listener.
  await manager.setEnabled("test/host-ext", false);
  await manager.remove("test/peer-ext");
  assert.equal(recorded.length, 2);
});

test("store isolates shape mismatches without throwing", () => {
  const warnings: string[] = [];
  const store = createHostExtensionContributionPointStore({
    warn: (message: unknown) => warnings.push(String(message)),
  });
  store.sync([
    {
      id: "test/owner",
      sourceId: "test",
      relativePath: "test/owner",
      directoryPath: "/tmp/owner",
      manifestPath: "/tmp/owner/.spirit/extension.json",
      installedAtUnixMs: 1,
      enabled: true,
      installSource: "marketplace",
      manifest: {
        schemaVersion: 1,
        id: "test/owner",
        sourceId: "test",
        name: "owner",
        displayName: "Owner",
        version: "1.0.0",
        supportedHosts: ["desktop"],
        contributionPoints: [
          { id: "owner.list-point", mode: "list", displayName: "List Point" },
          { id: "owner.decl-point", mode: "declarative", displayName: "Decl Point" },
        ],
      },
    },
    {
      id: "test/mismatched",
      sourceId: "test",
      relativePath: "test/mismatched",
      directoryPath: "/tmp/mismatched",
      manifestPath: "/tmp/mismatched/.spirit/extension.json",
      installedAtUnixMs: 2,
      enabled: true,
      installSource: "marketplace",
      manifest: {
        schemaVersion: 1,
        id: "test/mismatched",
        sourceId: "test",
        name: "mismatched",
        displayName: "Mismatched",
        version: "1.0.0",
        supportedHosts: ["desktop"],
        contributes: {
          custom: {
            "owner.list-point": true,
            "owner.decl-point": [{ id: "wrong" }],
          },
        },
      },
    },
  ]);

  assert.deepEqual(store.list("owner.list-point"), []);
  assert.deepEqual(store.list("owner.decl-point"), []);
  assert.equal(warnings.length, 2);
});

test("parse rejects __proto__/constructor/prototype in custom payloads and collectManifestContributionPointFileIcons ignores inherited icon", async () => {
  const { buildHostExtensionManifestFromDump } = await import("./manifest/parse.js");
  const rawPayload = JSON.parse(
    '{"__proto__": {"icon": {"type": "file", "path": "package.json"}}}',
  ) as Record<string, unknown>;
  await assert.rejects(
    () =>
      buildHostExtensionManifestFromDump({
        schemaVersion: 1,
        name: "bad-ext",
        version: "1.0.0",
        sourceId: "test",
        defaultLocale: "en-US",
        messages: {
          "en-US": {
            metadata: { displayName: "Bad Ext", description: "Bad payload." },
          },
        },
        displayName: { message: "metadata.displayName" },
        description: { message: "metadata.description" },
        manifest: {
          supportedHosts: ["desktop"],
          contributes: {
            "workflow.items": [rawPayload],
          },
        },
      }),
    /forbidden property "__proto__"/,
  );

  const inheritedEntry = Object.create({
    icon: { type: "file", path: "package.json" },
  }) as Record<string, unknown>;
  assert.deepEqual(
    collectManifestContributionPointFileIcons({
      contributes: {
        custom: {
          "workflow.items": [inheritedEntry],
        },
      },
    }),
    [],
  );
});

test("replacing or externally updating an activated extension aborts its lifecycle and stops leaked onDidChange listeners", async () => {
  const spiritDataDir = await makeTempDir("spirit-cp-replace-");
  const pkgRoot = await makeTempDir("spirit-cp-replace-pkg-");

  const hostExtV1 = await writePreparedExtension(pkgRoot, {
    name: "host-ext",
    version: "1.0.0",
    messages: {
      "en-US": {
        metadata: { displayName: "Host Ext", description: "Host." },
        points: { items: "Items" },
      },
    },
    contributionPoints: [
      { id: "host.items", mode: "list", displayName: { message: "points.items" } },
    ],
    mainSource: `
      export async function activate(context) {
        context.contributionPoints.onDidChange("host.items", (entries) => {
          context.host.record("v1", entries.length);
        });
      }
    `,
  });

  const peerExtDir = await writePreparedExtension(pkgRoot, {
    name: "peer-ext",
    messages: {
      "en-US": {
        metadata: { displayName: "Peer Ext", description: "Peer." },
        items: { one: "One" },
      },
    },
    contributes: {
      "host.items": [{ id: "one", displayName: { message: "items.one" } }],
    },
  });

  const manager = createHostExtensionManager({ spiritDataDir, locale: "en-US" });
  await manager.installPreparedDirectory({ preparedDirectoryPath: hostExtV1 });

  const recorded: Array<{ version: string; count: number }> = [];
  await manager.run({
    id: "test/host-ext",
    host: {
      record(version: string, count: number) {
        recorded.push({ version, count });
      },
    },
  });

  // Replace host-ext in-place via installPreparedDirectory: v1 listener must be aborted before further events.
  await manager.installPreparedDirectory({
    preparedDirectoryPath: hostExtV1,
    replaceExisting: true,
  });
  await manager.installPreparedDirectory({ preparedDirectoryPath: peerExtDir });
  assert.equal(recorded.length, 0);

  // Re-activate host-ext, then simulate an external update on disk followed by refreshContributionPoints().
  await manager.run({
    id: "test/host-ext",
    host: {
      record(version: string, count: number) {
        recorded.push({ version, count });
      },
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 5));
  await installPreparedExtensionDirectory(
    { spiritDataDir },
    { preparedDirectoryPath: hostExtV1, replaceExisting: true },
  );
  await manager.refreshContributionPoints();
  await manager.remove("test/peer-ext");
  assert.equal(recorded.length, 0);
});

test("onDidChange keeps duplicate registrations independent and skips listeners unsubscribed during emit", () => {
  const store = createHostExtensionContributionPointStore();
  const calls: string[] = [];

  const shared = (entries: readonly HostExtensionContributionPointEntry<unknown>[]) => {
    calls.push(`shared:${entries.length}`);
  };
  const unsub1 = store.onDidChange("demo.items", shared);
  const unsub2 = store.onDidChange("demo.items", shared);

  let unsubSecond: (() => void) | undefined;
  const unsubFirst = store.onDidChange("demo.items", () => {
    calls.push("first");
    unsubSecond?.();
  });
  unsubSecond = store.onDidChange("demo.items", () => {
    calls.push("second");
  });

  // Unsubscribing the first duplicate registration leaves the second registration active.
  unsub1();

  store.sync([
    {
      id: "test/contrib",
      sourceId: "test",
      relativePath: "test/contrib",
      directoryPath: "/tmp/contrib",
      manifestPath: "/tmp/contrib/.spirit/extension.json",
      installedAtUnixMs: 1,
      enabled: true,
      installSource: "marketplace",
      manifest: {
        schemaVersion: 1,
        id: "test/contrib",
        sourceId: "test",
        name: "contrib",
        displayName: "Contrib",
        version: "1.0.0",
        supportedHosts: ["desktop"],
        contributes: {
          custom: {
            "demo.items": [{ id: "a" }],
          },
        },
      },
    },
  ]);

  assert.deepEqual(calls, ["shared:1", "first"]);
  unsub2();
  unsubFirst();
});
