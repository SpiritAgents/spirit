import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { c as createTar } from "tar";
import { test } from "vitest";

import {
  parseExtensionDumpText,
  type MarketplaceExtensionEntry,
} from "@spiritagent/extension-toolkit";

import { listInstalledExtensions } from "../extensions.js";
import type { MarketplaceIndexFetch } from "./http-index-source.js";
import { installMarketplaceExtensionEntry } from "./install.js";
import type { MarketplaceSourceRecord } from "./types.js";

const ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"></svg>\n';

function localSource(registryRoot: string): MarketplaceSourceRecord {
  return {
    id: "test-source",
    name: "test-registry",
    displayName: "Test Registry",
    kind: "local",
    locator: registryRoot,
    addedAtUnixMs: 0,
  };
}

async function writeLocalRegistry(root: string): Promise<void> {
  const index = {
    schemaVersion: 1,
    name: "test-registry",
    displayName: "Test Registry",
    extensions: [],
  };
  await mkdir(path.join(root, ".spirit"), { recursive: true });
  await writeFile(
    path.join(root, ".spirit", "marketplace.json"),
    `${JSON.stringify(index, null, 2)}\n`,
    "utf8",
  );
  const contentDir = path.join(root, "extensions", "extension-demo");
  await mkdir(contentDir, { recursive: true });
  await writeFile(
    path.join(contentDir, "package.json"),
    `${JSON.stringify({ name: "extension-demo", version: "1.0.0", main: "index.js" }, null, 2)}\n`,
    "utf8",
  );
  await writeFile(path.join(contentDir, "index.js"), "export function activate() {}\n", "utf8");
  await writeFile(path.join(contentDir, "icon.svg"), ICON_SVG, "utf8");
}

function demoEntry(overrides?: Partial<MarketplaceExtensionEntry>): MarketplaceExtensionEntry {
  return {
    name: "extension-demo",
    version: "1.0.0",
    source: "./extensions/extension-demo",
    icon: "extensions/extension-demo/icon.svg",
    defaultLocale: "en-US",
    messages: {
      "en-US": {
        metadata: { displayName: "Demo", description: "Demo extension.", example: "example" },
      },
    },
    displayName: { message: "metadata.displayName" },
    description: { message: "metadata.description" },
    author: { name: "Spirit", email: "support@spirit.dev", url: "https://spirit.dev" },
    category: "development",
    keywords: [{ message: "metadata.example" }],
    homepage: "https://spirit.dev/extensions/extension-demo",
    manifest: { supportedHosts: ["desktop"] },
    ...overrides,
  };
}

test("local source install copies content, dumps identity + declaration + source id", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-install-data-"));
  const registryRoot = await mkdtemp(path.join(tmpdir(), "spirit-install-registry-"));
  try {
    await writeLocalRegistry(registryRoot);
    const source = localSource(registryRoot);
    const installed = await installMarketplaceExtensionEntry(
      { spiritDataDir },
      {
        source,
        registryRoot: { kind: "path", path: registryRoot },
        entry: demoEntry(),
      },
    );

    assert.equal(installed.id, "test-source/extension-demo");
    assert.equal(installed.sourceId, "test-source");
    assert.equal(installed.installSource, "marketplace");
    assert.equal(
      installed.directoryPath,
      path.join(spiritDataDir, "extensions", "test-source", "extension-demo"),
    );

    const dumpRaw = await readFile(
      path.join(installed.directoryPath, ".spirit", "extension.json"),
      "utf8",
    );
    const dump = parseExtensionDumpText(dumpRaw);
    assert.equal(dump.name, "extension-demo");
    assert.equal(dump.version, "1.0.0");
    assert.equal(dump.sourceId, "test-source");
    assert.deepEqual(dump.displayName, { message: "metadata.displayName" });
    assert.deepEqual(dump.author, {
      name: "Spirit",
      email: "support@spirit.dev",
      url: "https://spirit.dev",
    });
    assert.equal(dump.category, "development");
    assert.deepEqual(dump.keywords, [{ message: "metadata.example" }]);
    assert.equal(dump.homepage, "https://spirit.dev/extensions/extension-demo");
    assert.deepEqual(dump.manifest.supportedHosts, ["desktop"]);

    assert.equal(dump.icon, ".spirit/icon.svg");
    const iconRaw = await readFile(
      path.join(installed.directoryPath, ".spirit", "icon.svg"),
      "utf8",
    );
    assert.equal(iconRaw, ICON_SVG);

    assert.equal(installed.manifest.main, "index.js");
    assert.equal(installed.manifest.displayName, "Demo");

    const listed = await listInstalledExtensions({ spiritDataDir });
    assert.equal(listed.length, 1);
    assert.equal(listed[0]!.id, "test-source/extension-demo");

    await writeFile(
      path.join(registryRoot, "extensions", "extension-demo", "icon.svg"),
      "<svg><script>alert(1)</script></svg>",
      "utf8",
    );
    await assert.rejects(
      installMarketplaceExtensionEntry(
        { spiritDataDir },
        {
          source,
          registryRoot: { kind: "path", path: registryRoot },
          entry: demoEntry(),
          replaceExisting: true,
        },
      ),
      /<script>/,
    );
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(registryRoot, { recursive: true, force: true });
  }
});

test("marketplace staging rejects unsafe source ids before writing into the data directory", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "spirit-install-source-"));
  try {
    const registryRoot = path.join(root, "registry");
    await writeLocalRegistry(registryRoot);
    for (const id of ["../other", "..\\other", "nested/source", "."]) {
      await assert.rejects(
        installMarketplaceExtensionEntry(
          { spiritDataDir: path.join(root, "data") },
          {
            source: { ...localSource(registryRoot), id },
            registryRoot: { kind: "path", path: registryRoot },
            entry: demoEntry(),
          },
        ),
        /source id/u,
      );
    }
    assert.deepEqual(await readdir(root), ["registry"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("marketplace replacement restores the old package on cleanup failure and preserves the source", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "spirit-install-replacement-"));
  try {
    const spiritDataDir = path.join(root, "data");
    const registryRoot = path.join(root, "registry");
    await writeLocalRegistry(registryRoot);
    const request = {
      source: localSource(registryRoot),
      registryRoot: { kind: "path" as const, path: registryRoot },
      entry: demoEntry(),
    };
    const previous = await installMarketplaceExtensionEntry(
      { spiritDataDir },
      {
        ...request,
        entry: demoEntry({
          manifest: {
            supportedHosts: ["desktop"],
            requestedCapabilities: ["secret-storage"],
            secretSlots: ["retired"],
          },
        }),
      },
    );
    const sourcePath = path.join(registryRoot, "extensions", request.entry.name, "index.js");
    const originalCode = await readFile(sourcePath, "utf8");
    const updatedCode = "export function activate() { return {}; }\n";
    await writeFile(sourcePath, updatedCode);
    const replacement = {
      ...request,
      replaceExisting: true,
      entry: demoEntry({ version: "1.1.0" }),
    };
    const stateStore = {
      loadSettings: async () => ({}),
      saveSettings: async () => {},
      deleteSecret: async () => {
        throw new Error("Cleanup failed");
      },
    };
    await assert.rejects(
      installMarketplaceExtensionEntry({ spiritDataDir, stateStore }, replacement),
      /Cleanup failed/u,
    );
    assert.equal(
      await readFile(path.join(previous.directoryPath, "index.js"), "utf8"),
      originalCode,
    );
    assert.deepEqual(await readdir(path.dirname(previous.directoryPath)), [request.entry.name]);
    const installed = await installMarketplaceExtensionEntry({ spiritDataDir }, replacement);
    assert.equal(installed.directoryPath, previous.directoryPath);
    assert.equal(await readFile(sourcePath, "utf8"), updatedCode);
    assert.equal(
      await readFile(path.join(installed.directoryPath, "index.js"), "utf8"),
      updatedCode,
    );
    const [current] = await listInstalledExtensions({ spiritDataDir });
    assert.equal(current?.manifest.version, "1.1.0");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function makeNpmTarball(
  files: Record<string, string>,
): Promise<{ tgz: Buffer; sri: string }> {
  const packRoot = await mkdtemp(path.join(tmpdir(), "spirit-npm-pack-"));
  try {
    const packageDir = path.join(packRoot, "package");
    await mkdir(packageDir, { recursive: true });
    for (const [relativePath, content] of Object.entries(files)) {
      const target = path.join(packageDir, relativePath);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, content, "utf8");
    }
    const tgzPath = path.join(packRoot, "pkg.tgz");
    await createTar({ file: tgzPath, cwd: packRoot, gzip: true }, ["package"]);
    const tgz = await readFile(tgzPath);
    const sri = `sha512-${createHash("sha512").update(tgz).digest("base64")}`;
    return { tgz, sri };
  } finally {
    await rm(packRoot, { recursive: true, force: true });
  }
}

function npmFetchMock(routes: Record<string, Buffer | object>): MarketplaceIndexFetch {
  return (url) => {
    const hit = routes[url];
    if (hit === undefined) {
      return Promise.resolve({
        ok: false,
        status: 404,
        text: () => Promise.resolve("not found"),
        arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)),
      });
    }
    if (Buffer.isBuffer(hit)) {
      return Promise.resolve({
        ok: true,
        status: 200,
        text: () => Promise.resolve(hit.toString("utf8")),
        arrayBuffer: () =>
          Promise.resolve(
            hit.buffer.slice(hit.byteOffset, hit.byteOffset + hit.byteLength) as ArrayBuffer,
          ),
      });
    }
    const raw = JSON.stringify(hit);
    return Promise.resolve({
      ok: true,
      status: 200,
      text: () => Promise.resolve(raw),
      arrayBuffer: () => Promise.resolve(new TextEncoder().encode(raw).buffer as ArrayBuffer),
    });
  };
}

test("npm source install fetches the packument, verifies SRI, and extracts package/", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-install-npm-data-"));
  try {
    const { tgz, sri } = await makeNpmTarball({
      "package.json": `${JSON.stringify({ name: "@spiritagents/extension-npm-demo", version: "1.2.3", main: "index.js" }, null, 2)}\n`,
      "index.js": "export function activate() {}\n",
    });
    const packument = {
      name: "@spiritagents/extension-npm-demo",
      versions: {
        "1.2.3": {
          dist: {
            tarball:
              "https://registry.npmjs.org/@spiritagents/extension-npm-demo/-/extension-npm-demo-1.2.3.tgz",
            integrity: sri,
          },
        },
      },
    };
    const fetchImpl = npmFetchMock({
      "https://registry.npmjs.org/@spiritagents%2Fextension-npm-demo": packument,
      "https://registry.npmjs.org/@spiritagents/extension-npm-demo/-/extension-npm-demo-1.2.3.tgz":
        tgz,
    });

    const source: MarketplaceSourceRecord = {
      id: "npm-source",
      name: "npm-registry",
      displayName: "NPM Registry",
      kind: "http-index",
      locator: "https://example.com/.spirit/marketplace.json",
      addedAtUnixMs: 0,
    };
    const { icon: _icon, ...entryWithoutIcon } = demoEntry();
    const installed = await installMarketplaceExtensionEntry(
      { spiritDataDir, fetchImpl },
      {
        source,
        registryRoot: { kind: "url", url: "https://example.com/" },
        entry: {
          ...entryWithoutIcon,
          source: { source: "npm", package: "@spiritagents/extension-npm-demo@1.2.3" },
        },
      },
    );

    assert.equal(installed.id, "npm-source/extension-demo");
    assert.equal(installed.manifest.version, "1.0.0");
    assert.equal(installed.manifest.main, "index.js");
    const indexJs = await readFile(path.join(installed.directoryPath, "index.js"), "utf8");
    assert.match(indexJs, /activate/);
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
  }
});

test("npm source install rejects SRI mismatch and missing dist fields", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-install-npm-bad-"));
  try {
    const { tgz, sri } = await makeNpmTarball({ "index.js": "x" });
    const tarballUrl =
      "https://registry.npmjs.org/extension-npm-demo/-/extension-npm-demo-1.2.3.tgz";
    const packumentUrl = "https://registry.npmjs.org/extension-npm-demo";
    const source: MarketplaceSourceRecord = {
      id: "npm-source",
      name: "npm-registry",
      displayName: "NPM Registry",
      kind: "http-index",
      locator: "https://example.com/.spirit/marketplace.json",
      addedAtUnixMs: 0,
    };
    const { icon: _icon, ...entryWithoutIcon } = demoEntry();
    const entry = {
      ...entryWithoutIcon,
      source: { source: "npm" as const, package: "extension-npm-demo@1.2.3" },
    };

    const badSriFetch = npmFetchMock({
      [packumentUrl]: {
        versions: { "1.2.3": { dist: { tarball: tarballUrl, integrity: "sha512-AAAA" } } },
      },
      [tarballUrl]: tgz,
    });
    await assert.rejects(
      installMarketplaceExtensionEntry(
        { spiritDataDir, fetchImpl: badSriFetch },
        { source, registryRoot: { kind: "url", url: "https://example.com/" }, entry },
      ),
      /integrity verification failed/,
    );

    const noIntegrityFetch = npmFetchMock({
      [packumentUrl]: { versions: { "1.2.3": { dist: { tarball: tarballUrl } } } },
      [tarballUrl]: tgz,
    });
    await assert.rejects(
      installMarketplaceExtensionEntry(
        { spiritDataDir, fetchImpl: noIntegrityFetch },
        { source, registryRoot: { kind: "url", url: "https://example.com/" }, entry },
      ),
      /missing dist.integrity/,
    );

    const noVersionFetch = npmFetchMock({
      [packumentUrl]: { versions: { "9.9.9": { dist: { tarball: tarballUrl, integrity: sri } } } },
      [tarballUrl]: tgz,
    });
    await assert.rejects(
      installMarketplaceExtensionEntry(
        { spiritDataDir, fetchImpl: noVersionFetch },
        { source, registryRoot: { kind: "url", url: "https://example.com/" }, entry },
      ),
      /missing dist.tarball/,
    );
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
  }
});
