import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import {
  installPreparedExtensionDirectory,
  type MarketplaceCatalogItem,
} from "@spiritagent/extensions";

import { DaemonExtensionRuntime } from "../src/extension-runtime.js";
import { serializeMarketplaceCatalogItem } from "../src/host-serializers.js";
import { configHandlers } from "../src/host-service/config.js";
import { extensionHandlers } from "../src/host-service/extensions.js";
import type { HostHandlerContext } from "../src/host-service/types.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("host.resolveExtensionUiAsset for contribution point icons", () => {
  test("allowlists file icons from contributionPoints and custom contributes while rejecting undeclared paths", async () => {
    const spiritDataDir = await makeTempDir("spirit-server-cp-data-");
    const pkgDir = await makeTempDir("spirit-server-cp-pkg-");
    const extDir = path.join(pkgDir, "workflow-ext");
    await mkdir(path.join(extDir, ".spirit"), { recursive: true });
    await mkdir(path.join(extDir, "assets"), { recursive: true });
    await writeFile(
      path.join(extDir, "package.json"),
      JSON.stringify({ name: "workflow-ext", version: "1.0.0" }),
      "utf8",
    );
    await writeFile(
      path.join(extDir, "assets", "point.svg"),
      '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
      "utf8",
    );
    await writeFile(
      path.join(extDir, "assets", "item.svg"),
      '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
      "utf8",
    );
    await writeFile(
      path.join(extDir, "assets", "secret.svg"),
      '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
      "utf8",
    );
    await writeFile(
      path.join(extDir, ".spirit", "extension.json"),
      JSON.stringify(
        {
          schemaVersion: 1,
          name: "workflow-ext",
          version: "1.0.0",
          sourceId: "test",
          defaultLocale: "en-US",
          messages: {
            "en-US": {
              metadata: { displayName: "Workflow Ext", description: "Test extension." },
              points: { triggers: "Triggers", item: "Daily Item" },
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
                displayName: { message: "points.triggers" },
                icon: { type: "file", path: "assets/point.svg", monochrome: true },
              },
            ],
            contributes: {
              "workflow.triggers": [
                {
                  displayName: { message: "points.item" },
                  icon: { type: "file", path: "assets/item.svg" },
                },
              ],
            },
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    const runtime = new DaemonExtensionRuntime({ spiritDataDir });
    try {
      await runtime.manager.installPreparedDirectory({ preparedDirectoryPath: extDir });
      const ctx = {
        spiritDataDir,
        getExtensionRuntime: () => runtime,
      } as unknown as HostHandlerContext;

      const handler = extensionHandlers["host.resolveExtensionUiAsset"]!;
      const pointAsset = (await handler(
        { kind: "icon", extensionId: "test/workflow-ext", path: "assets/point.svg" },
        ctx,
      )) as { filePath: string; extensionRoot: string } | null;
      expect(pointAsset?.filePath.endsWith(path.join("assets", "point.svg"))).toBe(true);

      const itemAsset = (await handler(
        { kind: "icon", extensionId: "test/workflow-ext", path: "assets/item.svg" },
        ctx,
      )) as { filePath: string; extensionRoot: string } | null;
      expect(itemAsset?.filePath.endsWith(path.join("assets", "item.svg"))).toBe(true);

      const deniedAsset = await handler(
        { kind: "icon", extensionId: "test/workflow-ext", path: "assets/secret.svg" },
        ctx,
      );
      expect(deniedAsset).toBeNull();
    } finally {
      await runtime.dispose();
    }
  });

  test("host.refreshExtensions refreshes contributionPoints even when ctx.sessions is absent", async () => {
    const spiritDataDir = await makeTempDir("spirit-server-cp-standalone-");
    const pkgDir = await makeTempDir("spirit-server-cp-standalone-pkg-");
    const extDir = path.join(pkgDir, "workflow-ext");
    await mkdir(path.join(extDir, ".spirit"), { recursive: true });
    await writeFile(
      path.join(extDir, "package.json"),
      JSON.stringify({ name: "workflow-ext", version: "1.0.0" }),
      "utf8",
    );
    await writeFile(
      path.join(extDir, ".spirit", "extension.json"),
      JSON.stringify(
        {
          schemaVersion: 1,
          name: "workflow-ext",
          version: "1.0.0",
          sourceId: "test",
          defaultLocale: "en-US",
          messages: {
            "en-US": {
              metadata: { displayName: "Workflow Ext", description: "Test extension." },
              points: { triggers: "Workflow Triggers" },
            },
            "zh-Hans-CN": {
              metadata: { displayName: "工作流扩展", description: "测试扩展。" },
              points: { triggers: "工作流触发器" },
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
                displayName: { message: "points.triggers" },
              },
            ],
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    const runtime = new DaemonExtensionRuntime({ spiritDataDir });
    try {
      // Install directly on disk (outside runtime.manager) and invoke standalone host.refreshExtensions.
      await installPreparedExtensionDirectory({ spiritDataDir }, { preparedDirectoryPath: extDir });
      const ctx = {
        spiritDataDir,
        getExtensionRuntime: () => runtime,
        notifyProvidersChanged: () => {},
      } as unknown as HostHandlerContext;

      await extensionHandlers["host.refreshExtensions"]!({}, ctx);
      expect(
        runtime.manager.contributionPoints.getDefinition("workflow.triggers")?.displayName,
      ).toBe("Workflow Triggers");

      // Switching uiLocale via host.replaceConfig refreshes contributionPoints to the new locale.
      await configHandlers["host.replaceConfig"]!(
        { config: { schemaVersion: 1, uiLocale: "zh-Hans-CN" } },
        ctx,
      );
      expect(
        runtime.manager.contributionPoints.getDefinition("workflow.triggers")?.displayName,
      ).toBe("工作流触发器");
    } finally {
      await runtime.dispose();
    }
  });

  test("serializeMarketplaceCatalogItem localizes contributionPoints displayName and description", () => {
    const item: MarketplaceCatalogItem = {
      source: {
        id: "official",
        name: "official",
        displayName: "Official",
        kind: "local",
        locator: "/tmp/official",
        addedAtUnixMs: 0,
      },
      entry: {
        name: "workflow-ext",
        version: "1.0.0",
        source: "extensions/workflow-ext",
        defaultLocale: "en-US",
        messages: {
          "en-US": {
            metadata: { displayName: "Workflow Ext", description: "Workflow engine." },
            points: { title: "Workflow Triggers", desc: "Registers custom triggers." },
          },
          "zh-Hans-CN": {
            metadata: { displayName: "工作流扩展", description: "工作流引擎。" },
            points: { title: "工作流触发器", desc: "注册自定义触发器。" },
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
              displayName: { message: "points.title" },
              description: { message: "points.desc" },
              icon: { type: "spirit", name: "globe" },
            },
          ],
        },
      },
      installed: false,
      updateAvailable: false,
    };

    const serialized = serializeMarketplaceCatalogItem(item, "zh-Hans-CN");
    expect(serialized["contributionPoints"]).toEqual([
      {
        id: "workflow.triggers",
        mode: "list",
        displayName: "工作流触发器",
        description: "注册自定义触发器。",
        icon: { type: "spirit", name: "globe" },
      },
    ]);
  });
});
