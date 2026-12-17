#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { zipSync } from "fflate";

const repo = resolve(import.meta.dirname, "../..");
const cli = join(repo, "target/debug", process.platform === "win32" ? "spirit.exe" : "spirit");
const build = { cwd: repo, stdio: "inherit" };
execFileSync("pnpm", ["run", "build:server"], build);
execFileSync("cargo", ["build", "-p", "spirit"], build);

const fixture = mkdtempDisposableSync(join(tmpdir(), "marketplace-"));
// Disconnect callbacks can still be writing config files after daemon.close() resolves.
process.once("exit", (code) => {
  fixture.remove();
  if (code === 0) console.log("[smoke] extension marketplace passed");
});
const root = fixture.path;
const dataDir = join(root, "data");
Object.assign(process.env, {
  HOME: root,
  USERPROFILE: root,
  TMPDIR: root,
  TEMP: root,
  TMP: root,
  SPIRIT_DATA_DIR: dataDir,
  SPIRIT_SERVER_DATA_DIR: dataDir,
  // A failed registry lookup must not spawn a detached daemon.
  SPIRIT_NODE_PATH: join(root, "no-fallback-node"),
});

const { localizedTestPackage } =
  await import("../../packages/extension-toolkit/dist/test-localization.js");
const {
  createFileExtensionStateStore,
  readMarketplaceSourceRegistry,
  readPersonalMarketplaceIndex,
} = await import("../../packages/extensions/dist/index.js");
const { startDaemon } = await import("../../packages/server/dist/src/daemon.js");
const { DaemonExtensionRuntime } =
  await import("../../packages/server/dist/src/extension-runtime.js");

const run = promisify(execFile);
async function extension(...args) {
  const { stdout } = await run(cli, ["extension", ...args], { cwd: root, timeout: 60_000 });
  return stdout;
}

const name = "extension-smoke";
const skillPath = "skills/demo-skill/SKILL.md";
const skill = (version) =>
  `---\nname: demo-skill\ndescription: Smoke fixture.\n---\n\nRelease ${version}.\n`;

function publish(source, version) {
  const registry = join(root, source);
  const content = `extensions/${name}`;
  const entry = {
    name,
    version,
    source: `./${content}`,
    ...localizedTestPackage(name, "Marketplace smoke fixture.", {
      supportedHosts: ["cli"],
      requestedCapabilities: ["skills"],
      contributes: {
        skills: [{ name: "demo-skill", displayName: "Demo Skill", summary: "Demo." }],
      },
    }),
  };
  mkdirSync(join(registry, content, "skills/demo-skill"), { recursive: true });
  writeFileSync(join(registry, content, skillPath), skill(version));
  mkdirSync(join(registry, ".spirit"), { recursive: true });
  writeFileSync(
    join(registry, ".spirit/marketplace.json"),
    JSON.stringify({ schemaVersion: 1, name: source, displayName: source, extensions: [entry] }),
  );
}

async function addSource(source, version) {
  publish(source, version);
  await extension("marketplace", "add", `./${source}`);
  const sources = await readMarketplaceSourceRegistry(dataDir);
  const record = sources.find((item) => item.name === source);
  assert.ok(record, `Missing marketplace ${source}`);
  return record.id;
}

const installed = (id) => join(dataDir, "extensions", id);

function checkInstall(sourceId, version) {
  const dir = installed(`${sourceId}/${name}`);
  const dump = JSON.parse(readFileSync(join(dir, ".spirit/extension.json"), "utf8"));
  assert.partialDeepStrictEqual(dump, { sourceId, name, version });
  assert.equal(readFileSync(join(dir, skillPath), "utf8"), skill(version));
}

async function checkSources() {
  const first = await addSource("registry-a", "1.0.0");
  await extension("install", name);
  checkInstall(first, "1.0.0");

  const second = await addSource("registry-b", "2.0.0");
  const sources = await extension("marketplace", "list");
  assert.match(sources, /registry-a/);
  assert.match(sources, /registry-b/);
  publish("registry-a", "1.1.0");
  await extension("update", name);
  checkInstall(first, "1.1.0");
  await extension("remove", `${first}/${name}`);

  await assert.rejects(extension("install", name), (error) => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, /registry-a/);
    assert.match(error.stderr, /registry-b/);
    return true;
  });
  assert.ok(!existsSync(installed(`${first}/${name}`)));
  await extension("install", name, "--marketplace", "registry-b");
  checkInstall(second, "2.0.0");
  await extension("remove", `${second}/${name}`);
  for (const source of ["registry-a", "registry-b"]) {
    await extension("marketplace", "remove", source);
  }
  assert.deepEqual(await readMarketplaceSourceRegistry(dataDir), []);
}

async function checkArchive() {
  const dump = {
    schemaVersion: 1,
    name: "extension-imported",
    sourceId: "self-declared",
    version: "1.0.0",
    ...localizedTestPackage("Imported", "ZIP smoke fixture.", { supportedHosts: ["cli"] }),
  };
  const id = `personal/${dump.name}`;
  const archive = join(root, "import.zip");
  writeFileSync(
    archive,
    zipSync({
      ".spirit/extension.json": Buffer.from(JSON.stringify(dump)),
      "note.txt": Buffer.from("from archive"),
    }),
  );
  await extension("import", archive);
  const { extensions } = await readPersonalMarketplaceIndex(dataDir);
  assert.deepEqual(
    extensions.map((entry) => entry.name),
    [dump.name],
  );
  const content = join(dataDir, "marketplaces/personal", extensions[0].source);
  for (const dir of [content, installed(id)]) {
    assert.equal(readFileSync(join(dir, "note.txt"), "utf8"), "from archive");
  }
  assert.ok((await extension("list")).includes(id));
  await extension("remove", id);
  assert.deepEqual((await readPersonalMarketplaceIndex(dataDir)).extensions, []);
  assert.ok(!existsSync(content) && !existsSync(installed(id)));
}

const daemon = await startDaemon({
  dataDir,
  version: "0.0.0-smoke",
  idleExitGraceMs: null,
  extensionRuntime: new DaemonExtensionRuntime({
    spiritDataDir: dataDir,
    stateStore: createFileExtensionStateStore({ spiritDataDir: dataDir }),
  }),
});
try {
  await checkSources();
  await checkArchive();
} finally {
  await daemon.close();
}
