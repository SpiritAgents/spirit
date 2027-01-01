import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import path from "node:path";
import { test, vi } from "vitest";
import * as tabValues from "./extension-tab-values.js";

import {
  createExtensionWorkspace,
  writePreparedExtension,
} from "./test-fixtures/prepared-extension.js";

import {
  collectManifestContributionPointFileIcons,
  createHostExtensionContributionPointStore,
  createHostExtensionManager,
  installPreparedExtensionDirectory,
  type HostExtensionContributionPointEntry,
} from "./index.js";

async function writeContributionPackage(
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
  const {
    name,
    sourceId = "test",
    version = "1.0.0",
    messages,
    mainSource,
    files = {},
    ...manifest
  } = options;
  return writePreparedExtension(path.join(rootDir, name), {
    name,
    sourceId,
    version,
    messages,
    files,
    ...(mainSource ? { mainCode: mainSource } : {}),
    manifest: { supportedHosts: ["desktop", "cli"], ...manifest },
  });
}

test("host parses, localizes, and re-localizes custom contribution points in isolation without declaring owner", async () => {
  const { spiritDataDir, preparedRoot: pkgRoot } = await createExtensionWorkspace();

  const contributorDir = await writeContributionPackage(pkgRoot, {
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
      "assets/private.svg": '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    },
  });

  let activeLocale = "en-US";
  const manager = createHostExtensionManager({
    spiritDataDir,
    locale: () => activeLocale,
  });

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

  const icon = (path: string) =>
    manager.contributionPoints.resolveIcon("workflow.triggers", "test/alpha-contributor", path);
  const publicIcon = await icon("assets/daily.svg");
  assert.match(publicIcon?.dataUrl ?? "", /^data:image\/svg\+xml;base64,/u);
  assert.equal(publicIcon?.monochrome, true);
  assert.equal(await icon("assets/private.svg"), undefined);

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
  await manager.setEnabled("test/alpha-contributor", false);
  assert.equal(await icon("assets/daily.svg"), undefined);
});

test("registry handles deterministic point collisions, shape mismatches, and live onDidChange notifications", async () => {
  const { spiritDataDir, preparedRoot: pkgRoot } = await createExtensionWorkspace();
  const warnings: string[] = [];

  const ownerADir = await writeContributionPackage(pkgRoot, {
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

  const ownerBDir = await writeContributionPackage(pkgRoot, {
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

  const contribDir = await writeContributionPackage(pkgRoot, {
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

  const def = manager.contributionPoints.getDefinition("shared.triggers");
  assert.equal(def?.ownerExtensionId, "test/owner-a");
  assert.equal(def?.displayName, "A Triggers");
  assert.ok(
    warnings.some((line) => line.includes('Duplicate contribution point "shared.triggers"')),
  );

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

  await manager.setEnabled("test/contrib-one", false);
  assert.equal(snapshots.length, 2);
  assert.deepEqual(snapshots[1], []);

  await manager.setEnabled("test/contrib-one", true);
  assert.equal(snapshots.length, 3);
  assert.equal(snapshots[2]?.length, 2);

  const contribTwoDir = await writeContributionPackage(pkgRoot, {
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
  const { spiritDataDir, preparedRoot: pkgRoot } = await createExtensionWorkspace();

  const hostExtDir = await writeContributionPackage(pkgRoot, {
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

  const peerExtDir = await writeContributionPackage(pkgRoot, {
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

  await manager.installPreparedDirectory({ preparedDirectoryPath: peerExtDir });
  assert.equal(recorded.length, 2);
  assert.equal(recorded[1]?.event, "change");
  assert.equal((recorded[1]?.payload as unknown[] | undefined)?.length, 1);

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
  const { spiritDataDir, preparedRoot: pkgRoot } = await createExtensionWorkspace();

  const hostExtV1 = await writeContributionPackage(pkgRoot, {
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

  const peerExtDir = await writeContributionPackage(pkgRoot, {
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

  await manager.installPreparedDirectory({
    preparedDirectoryPath: hostExtV1,
    replaceExisting: true,
  });
  await manager.installPreparedDirectory({ preparedDirectoryPath: peerExtDir });
  assert.equal(recorded.length, 0);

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

test("pending icons stay scoped to declared contributions and cannot overwrite a new read", async () => {
  const { spiritDataDir, preparedRoot } = await createExtensionWorkspace();
  const preparedDirectoryPath = await writePreparedExtension(preparedRoot, {
    name: "icons",
    manifest: {
      contributes: { "demo.items": [{ icon: { type: "file", path: "icon.svg" } }] },
    },
    files: { "icon.svg": "<svg/>" },
  });
  const installed = await installPreparedExtensionDirectory(
    { spiritDataDir },
    { preparedDirectoryPath },
  );
  const store = createHostExtensionContributionPointStore();
  const resolve = (point = "demo.items") => store.resolveIcon(point, installed.id, "icon.svg");
  const loader = vi.spyOn(tabValues, "inlineContributionIcon");
  try {
    store.sync([installed]);
    loader.mockResolvedValueOnce(undefined);
    assert.deepEqual(await Promise.all([resolve(), resolve()]), [undefined, undefined]);
    assert.equal(loader.mock.calls.length, 1);

    let release!: () => void;
    const gate = new Promise<void>((accept) => {
      release = accept;
    });
    loader.mockImplementationOnce(async () => {
      await gate;
      return { type: "image", dataUrl: "data:image/svg+xml;base64,PA==" };
    });
    const pending = resolve();
    const concurrent = resolve();
    assert.equal(await resolve("other.items"), undefined);
    store.sync([]);
    assert.equal(await resolve(), undefined);
    store.sync([installed]);
    const current = await resolve();
    assert.ok(current);
    release();
    const [old, copy] = await Promise.all([pending, concurrent]);
    assert.ok(old);
    assert.deepEqual(copy, old);
    assert.notEqual(copy, old);
    assert.notEqual(current.dataUrl, old.dataUrl);
    assert.deepEqual(await resolve(), current);
    assert.equal(loader.mock.calls.length, 3);
  } finally {
    loader.mockRestore();
  }
});

test("sync skips redundant work on identical array reference and memoizes resolveIcon until replacement or disable", async () => {
  const { spiritDataDir, preparedRoot: pkgRoot } = await createExtensionWorkspace();
  const v1Dir = await writeContributionPackage(path.join(pkgRoot, "v1"), {
    name: "icon-cache-v1",
    version: "1.0.0",
    messages: {
      "en-US": {
        metadata: { displayName: "Icon Cache", description: "Tests icon caching." },
        item: { title: "Trigger" },
      },
    },
    contributes: {
      "cache.triggers": [
        {
          id: "t-mono",
          title: { message: "item.title" },
          icon: { type: "file", path: "assets/icon.svg", monochrome: true },
        },
        {
          id: "t-color",
          title: { message: "item.title" },
          icon: { type: "file", path: "assets/icon.svg" },
        },
      ],
    },
    files: {
      "assets/icon.svg":
        '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>',
    },
  });
  const v2Dir = await writeContributionPackage(path.join(pkgRoot, "v2"), {
    name: "icon-cache-v1",
    version: "2.0.0",
    messages: {
      "en-US": {
        metadata: { displayName: "Icon Cache", description: "Tests icon caching v2." },
        item: { title: "Trigger v2" },
      },
    },
    contributes: {
      "cache.triggers": [
        {
          id: "t-mono",
          title: { message: "item.title" },
          icon: { type: "file", path: "assets/icon.svg", monochrome: true },
        },
      ],
    },
    files: {
      "assets/icon.svg": '<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>',
    },
  });

  const manager = createHostExtensionManager({ spiritDataDir, locale: "en-US" });
  await manager.installPreparedDirectory({ preparedDirectoryPath: v1Dir });
  const listed = await manager.list();

  const store = createHostExtensionContributionPointStore();
  let changeCalls = 0;
  store.onDidChange("cache.triggers", () => {
    changeCalls += 1;
  });

  store.sync(listed);
  assert.equal(changeCalls, 1);

  // Same reference hits O(1) fast path; different reference with identical content hits snapshot cache without firing.
  store.sync(listed);
  store.sync([...listed]);
  assert.equal(changeCalls, 1);

  // First resolveIcon reads disk; second call hits memoization cache with zero fs/promises calls.
  const firstIcon = await store.resolveIcon(
    "cache.triggers",
    "test/icon-cache-v1",
    "assets/icon.svg",
  );
  assert.ok(firstIcon);
  assert.ok(firstIcon.dataUrl.startsWith("data:image/svg+xml;base64,"));

  let fsOpsOnSecondCall = 0;
  const hook = createHook({
    init(_id, type) {
      if (type === "FSREQPROMISE") fsOpsOnSecondCall += 1;
    },
  });
  hook.enable();
  let secondIcon;
  try {
    secondIcon = await store.resolveIcon("cache.triggers", "test/icon-cache-v1", "assets/icon.svg");
  } finally {
    hook.disable();
  }
  assert.equal(fsOpsOnSecondCall, 0);
  assert.deepEqual(secondIcon, firstIcon);
  assert.notEqual(secondIcon, firstIcon);

  // Replacing the extension bumps installedAtUnixMs and invalidates the cached icon.
  await manager.installPreparedDirectory({
    preparedDirectoryPath: v2Dir,
    replaceExisting: true,
  });
  store.sync(await manager.list());
  const replacedIcon = await store.resolveIcon(
    "cache.triggers",
    "test/icon-cache-v1",
    "assets/icon.svg",
  );
  assert.ok(replacedIcon);
  assert.notEqual(replacedIcon.dataUrl, firstIcon.dataUrl);

  // Disabling the extension clears the icon entry.
  await manager.setEnabled("test/icon-cache-v1", false);
  store.sync(await manager.list());
  assert.equal(
    await store.resolveIcon("cache.triggers", "test/icon-cache-v1", "assets/icon.svg"),
    undefined,
  );
});
