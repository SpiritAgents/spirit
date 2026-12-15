import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, test } from "vitest";

import { checkMarketplaceRegistry } from "./check-marketplace.js";
import { checkExtensionPackage } from "./check-package.js";
import {
  collectContributionPointFileIconPaths,
  isContributionPointId,
  parseExtensionDump,
  parseMarketplaceIndex,
} from "./schema.js";

const fixtureDirs: string[] = [];

async function fixture(files: Record<string, string | Uint8Array>): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "extension-toolkit-cp-"));
  fixtureDirs.push(dir);
  for (const [relativePath, content] of Object.entries(files)) {
    const target = path.join(dir, ...relativePath.split("/"));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  return dir;
}

afterEach(async () => {
  await Promise.all(fixtureDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function baseDump(manifest: Record<string, unknown>, extraMessages: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    name: "workflow-core",
    version: "1.0.0",
    sourceId: "test",
    defaultLocale: "en-US",
    messages: {
      "en-US": {
        metadata: {
          displayName: "Workflow Core",
          description: "Core workflow extension.",
        },
        points: {
          triggersTitle: "Workflow Triggers",
          triggersDesc: "Registers custom workflow triggers.",
          badgeTitle: "Status Badge",
          badgeDesc: "Declares a status badge provider.",
          itemTitle: "Daily Digest",
          itemDesc: "Runs once per day.",
          nestedLabel: "Nested localized label",
        },
        ...extraMessages,
      },
    },
    displayName: { message: "metadata.displayName" },
    description: { message: "metadata.description" },
    manifest: {
      supportedHosts: ["desktop", "cli"],
      ...manifest,
    },
  };
}

test("isContributionPointId accepts valid dot-namespaced ids and rejects single-word or malformed ids", () => {
  for (const valid of [
    "workflow.triggers",
    "workflow-core.status-badge",
    "a.b.c",
    "ext1.sub-2.point3",
  ]) {
    assert.equal(isContributionPointId(valid), true, valid);
  }
  for (const invalid of [
    "triggers",
    "Workflow.triggers",
    "workflow.Triggers",
    "workflow..triggers",
    ".workflow.triggers",
    "workflow.triggers.",
    "workflow.-triggers",
    "workflow.triggers-",
    "workflow_core.triggers",
    "",
  ]) {
    assert.equal(isContributionPointId(invalid), false, invalid);
  }
});

test("parseExtensionDump validates contributionPoints definitions (list & declarative, spirit & file icons)", () => {
  const dump = parseExtensionDump(
    baseDump({
      contributionPoints: [
        {
          id: "workflow.triggers",
          mode: "list",
          displayName: { message: "points.triggersTitle" },
          description: { message: "points.triggersDesc" },
          icon: { type: "spirit", name: "globe" },
        },
        {
          id: "workflow.status-badge",
          mode: "declarative",
          displayName: { message: "points.badgeTitle" },
          icon: { type: "file", path: "assets/badge.svg", monochrome: true },
        },
      ],
    }),
  );

  assert.deepEqual(dump.manifest.contributionPoints, [
    {
      id: "workflow.triggers",
      mode: "list",
      displayName: { message: "points.triggersTitle" },
      description: { message: "points.triggersDesc" },
      icon: { type: "spirit", name: "globe" },
    },
    {
      id: "workflow.status-badge",
      mode: "declarative",
      displayName: { message: "points.badgeTitle" },
      icon: { type: "file", path: "assets/badge.svg", monochrome: true },
    },
  ]);
});

test("parseExtensionDump rejects invalid contributionPoints definitions", () => {
  // Single-word id (must be dot-namespaced)
  assert.throws(
    () =>
      parseExtensionDump(
        baseDump({
          contributionPoints: [
            {
              id: "triggers",
              mode: "list",
              displayName: { message: "points.triggersTitle" },
            },
          ],
        }),
      ),
    /dot-namespaced/,
  );

  // Duplicate ids within manifest
  assert.throws(
    () =>
      parseExtensionDump(
        baseDump({
          contributionPoints: [
            {
              id: "workflow.triggers",
              mode: "list",
              displayName: { message: "points.triggersTitle" },
            },
            {
              id: "workflow.triggers",
              mode: "declarative",
              displayName: { message: "points.badgeTitle" },
            },
          ],
        }),
      ),
    /duplicates/,
  );

  // Invalid mode
  assert.throws(
    () =>
      parseExtensionDump(
        baseDump({
          contributionPoints: [
            {
              id: "workflow.triggers",
              mode: "singleton",
              displayName: { message: "points.triggersTitle" },
            },
          ],
        }),
      ),
    /"list" or "declarative"/,
  );

  // Unknown Spirit icon name
  assert.throws(
    () =>
      parseExtensionDump(
        baseDump({
          contributionPoints: [
            {
              id: "workflow.triggers",
              mode: "list",
              displayName: { message: "points.triggersTitle" },
              icon: { type: "spirit", name: "nonexistent-icon" },
            },
          ],
        }),
      ),
    /Spirit Icon/,
  );

  // Invalid file icon extension and path traversal
  assert.throws(
    () =>
      parseExtensionDump(
        baseDump({
          contributionPoints: [
            {
              id: "workflow.triggers",
              mode: "list",
              displayName: { message: "points.triggersTitle" },
              icon: { type: "file", path: "assets/icon.gif" },
            },
          ],
        }),
      ),
    /SVG, PNG, JPEG, or WebP/,
  );

  assert.throws(
    () =>
      parseExtensionDump(
        baseDump({
          contributionPoints: [
            {
              id: "workflow.triggers",
              mode: "list",
              displayName: { message: "points.triggersTitle" },
              icon: { type: "file", path: "../escape.svg" },
            },
          ],
        }),
      ),
    /must not contain "\.\." segments/,
  );

  // Unknown message reference
  assert.throws(
    () =>
      parseExtensionDump(
        baseDump({
          contributionPoints: [
            {
              id: "workflow.triggers",
              mode: "list",
              displayName: { message: "points.missingKey" },
            },
          ],
        }),
      ),
    /unknown message "points\.missingKey"/,
  );
});

test("parseExtensionDump preserves custom dot-namespaced contributes and validates shapes and messages", () => {
  const dump = parseExtensionDump(
    baseDump({
      contributes: {
        "workflow.triggers": [
          {
            id: "daily",
            displayName: { message: "points.itemTitle" },
            description: { message: "points.itemDesc" },
            icon: { type: "file", path: "assets/daily.png" },
            meta: {
              label: { message: "points.nestedLabel" },
              intervalSeconds: 3600,
            },
          },
        ],
        "workflow.status-badge": true,
        "workflow.theme-preset": {
          displayName: { message: "points.badgeTitle" },
          icon: { type: "spirit", name: "search" },
          accent: "primary",
        },
      },
    }),
  );

  assert.equal(dump.manifest.contributes?.["workflow.status-badge"], true);
  assert.ok(Array.isArray(dump.manifest.contributes?.["workflow.triggers"]));
  assert.deepEqual(collectContributionPointFileIconPaths(dump.manifest), [
    {
      field: 'manifest.contributes["workflow.triggers"][0].icon',
      path: "assets/daily.png",
    },
  ]);

  // Rejects null, false, primitive, array with non-objects, invalid dot key, and missing message ref
  for (const invalidValue of [null, false, "yes", 42, ["not-an-object"]]) {
    assert.throws(
      () =>
        parseExtensionDump(
          baseDump({
            contributes: {
              "workflow.triggers": invalidValue,
            },
          }),
        ),
      /must be/,
    );
  }

  assert.throws(
    () =>
      parseExtensionDump(
        baseDump({
          contributes: {
            "Workflow.BadKey": true,
          },
        }),
      ),
    /invalid dot-namespaced/,
  );

  assert.throws(
    () =>
      parseExtensionDump(
        baseDump({
          contributes: {
            "workflow.triggers": [
              {
                nested: { message: "points.nonExistent" },
              },
            ],
          },
        }),
      ),
    /unknown message "points\.nonExistent"/,
  );

  // Rejects prototype-polluting keys (__proto__, constructor, prototype) at top-level and nested levels
  const protoPayload = JSON.parse(
    '{"__proto__": {"icon": {"type": "file", "path": "package.json"}}}',
  );
  assert.throws(
    () =>
      parseExtensionDump(
        baseDump({
          contributes: {
            "workflow.triggers": [protoPayload],
          },
        }),
      ),
    /forbidden property "__proto__"/,
  );

  for (const key of ["constructor", "prototype"]) {
    assert.throws(
      () =>
        parseExtensionDump(
          baseDump({
            contributes: {
              "workflow.config": {
                nested: { [key]: { injected: true } },
              },
            },
          }),
        ),
      new RegExp(`forbidden property "${key}"`),
    );
  }
});

test("checkExtensionPackage and checkMarketplaceRegistry verify contribution point file icons", async () => {
  const validSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"></svg>\n';
  const maliciousSvg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>\n';
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const dumpContent = JSON.stringify(
    baseDump({
      contributionPoints: [
        {
          id: "workflow.triggers",
          mode: "list",
          displayName: { message: "points.triggersTitle" },
          icon: { type: "file", path: "assets/point.svg", monochrome: true },
        },
      ],
      contributes: {
        "other.items": [
          {
            displayName: { message: "points.itemTitle" },
            icon: { type: "file", path: "assets/item.png" },
          },
        ],
      },
    }),
    null,
    2,
  );

  // Valid files pass
  const validDir = await fixture({
    ".spirit/extension.json": dumpContent,
    "assets/point.svg": validSvg,
    "assets/item.png": pngBytes,
  });
  assert.deepEqual(await checkExtensionPackage(validDir), []);

  // Missing file icons fail
  const missingDir = await fixture({
    ".spirit/extension.json": dumpContent,
  });
  const missingFindings = await checkExtensionPackage(missingDir);
  assert.equal(missingFindings.length, 2);
  assert.match(missingFindings[0]!.message, /does not exist/);
  assert.match(missingFindings[1]!.message, /does not exist/);

  // Script tag in SVG fails and empty PNG fails
  const badFilesDir = await fixture({
    ".spirit/extension.json": dumpContent,
    "assets/point.svg": maliciousSvg,
    "assets/item.png": new Uint8Array(),
  });
  const badFindings = await checkExtensionPackage(badFilesDir);
  assert.equal(badFindings.length, 2);
  assert.match(badFindings[0]!.message, /<script>/);
  assert.match(badFindings[1]!.message, /must not be empty/);

  // Marketplace registry check catches missing icon in local entry
  const registryRoot = await fixture({
    ".spirit/marketplace.json": JSON.stringify(
      {
        schemaVersion: 1,
        name: "test-registry",
        displayName: "Test Registry",
        extensions: [
          {
            name: "workflow-core",
            version: "1.0.0",
            source: "extensions/workflow-core",
            defaultLocale: "en-US",
            messages: {
              "en-US": {
                metadata: { displayName: "Workflow Core", description: "Core workflow." },
                points: { triggersTitle: "Workflow Triggers" },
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
                  icon: { type: "file", path: "assets/missing.svg" },
                },
              ],
            },
          },
        ],
      },
      null,
      2,
    ),
    "extensions/workflow-core/package.json": '{"name":"workflow-core","version":"1.0.0"}\n',
  });
  const parsedIndex = parseMarketplaceIndex(
    JSON.parse(
      await (
        await import("node:fs/promises")
      ).readFile(path.join(registryRoot, ".spirit/marketplace.json"), "utf8"),
    ),
  );
  assert.equal(
    parsedIndex.extensions[0]?.manifest.contributionPoints?.[0]?.id,
    "workflow.triggers",
  );
  const registryFindings = await checkMarketplaceRegistry(registryRoot);
  assert.equal(registryFindings.length, 1);
  assert.match(registryFindings[0]!.message, /assets\/missing\.svg/);
});
